/* Chat state. Storage key and record shape stay compatible with the legacy web/ UI (dkc-assistant-live-v1). */
import { create } from 'zustand';
import type { Answer, Chat, Turn, UiConfig } from '../../types';
import { sendChat } from './stream';

const STORAGE_KEY = 'dkc-assistant-live-v1';

function randomId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : Date.now() + '-' + Math.random().toString(36).slice(2);
}

function loadChats(): Chat[] {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(saved)) return [];
    return saved.filter((chat: any) => chat && typeof chat.id === 'string' && Array.isArray(chat.turns));
  } catch {
    return [];
  }
}

function persist(chats: Chat[]) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(chats));
  } catch {
    /* storage unavailable */
  }
}

export type Pending = { chatId: string; turnIndex: number; controller: AbortController };

type ChatState = {
  chats: Chat[];
  active: string | null;
  draft: string;
  pending: Pending | null;
  setDraft: (value: string) => void;
  selectChat: (id: string) => void;
  resetChat: () => void;
  ask: (question: string, chatConfig: UiConfig['chat']) => Promise<void>;
};

export const useChatStore = create<ChatState>()((set, get) => {
  const patchAnswer = (chatId: string, turnIndex: number, mutator: (answer: Answer) => Answer) =>
    set((state) => ({
      chats: state.chats.map((chat) =>
        chat.id !== chatId
          ? chat
          : {
              ...chat,
              turns: chat.turns.map((turn, index) =>
                index !== turnIndex || !turn.a ? turn : { ...turn, a: mutator(turn.a) }),
            },
      ),
    }));

  return {
    chats: loadChats(),
    active: null,
    draft: '',
    pending: null,

    setDraft: (value) => set({ draft: value }),
    selectChat: (id) => set({ active: id }),
    resetChat: () => {
      get().pending?.controller.abort();
      set({ active: null, draft: '', pending: null });
    },

    ask: async (question, chatConfig) => {
      if (!question || get().pending) return;
      let chat = get().chats.find((c) => c.id === get().active);
      if (!chat) {
        const created: Chat = {
          id: randomId(),
          sessionId: 'ui-' + Date.now() + '-' + Math.random().toString(36).slice(2),
          turns: [],
        };
        chat = created;
        set((state) => ({ chats: [created, ...state.chats], active: created.id }));
      }
      const chatId = chat.id;
      const sessionId = chat.sessionId;
      const turnIndex = chat.turns.length;
      const turn: Turn = { q: question, a: { kind: 'answer', text: '', sources: [] } };
      set((state) => ({
        chats: state.chats.map((c) => (c.id !== chatId ? c : { ...c, turns: [...c.turns, turn] })),
        draft: '',
      }));

      const controller = new AbortController();
      set({ pending: { chatId, turnIndex, controller } });

      let lastPaint = 0;
      const paintText = (text: string) => {
        lastPaint = Date.now();
        patchAnswer(chatId, turnIndex, (a) => ({ ...a, text }));
      };
      const timer = setTimeout(() => controller.abort('timeout'), chatConfig.streamTimeoutMs);

      try {
        const finalText = await sendChat(
          question,
          sessionId,
          controller.signal,
          (text) => {
            // Throttle intermediate paints like the legacy UI (≈120 ms), keep the final text.
            if (Date.now() - lastPaint >= 100) paintText(text);
          },
          (sources) => patchAnswer(chatId, turnIndex, (a) => ({ ...a, sources })),
        );
        paintText(finalText);
        if (!finalText.trim()) throw new Error('Помощник вернул пустой ответ. Попробуйте уточнить вопрос.');
        patchAnswer(chatId, turnIndex, (a) => ({ kind: a.kind, text: a.text, sources: a.sources }));
      } catch (error) {
        const current = get().chats.find((c) => c.id === chatId)?.turns[turnIndex]?.a;
        const reason = controller.signal.aborted
          ? 'Запрос остановлен или превышено время ожидания. Можно отправить вопрос заново.'
          : error instanceof Error
            ? error.message
            : String(error);
        patchAnswer(chatId, turnIndex, (a) => ({
          kind: 'error',
          title: 'Не удалось получить полный ответ',
          text: (current?.text ? current.text + '\n\n' : '') + reason,
          sources: a.sources,
        }));
      } finally {
        clearTimeout(timer);
        const pending = get().pending;
        if (pending && pending.chatId === chatId && pending.turnIndex === turnIndex) set({ pending: null });
        persist(get().chats);
      }
    },
  };
});
