import { useEffect } from 'react';
import type { RefObject } from 'react';
import { useConfig } from '../shared/api/config';
import { useChatStore } from '../features/chat/store';
import { Composer } from './Composer';
import { ChatMessage } from './ChatMessage';
import { Icon } from '../shared/icons';

export function ChatArea({ viewportRef }: { viewportRef: RefObject<HTMLDivElement> }) {
  const config = useConfig();
  const chats = useChatStore((s) => s.chats);
  const active = useChatStore((s) => s.active);
  const pending = useChatStore((s) => s.pending);
  const ask = useChatStore((s) => s.ask);
  const setDraft = useChatStore((s) => s.setDraft);
  const chat = chats.find((c) => c.id === active);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [chats, active, viewportRef]);

  const submit = (question: string) => {
    const trimmed = question.trim();
    if (trimmed) ask(trimmed, config.chat);
  };

  if (!chat) {
    return (
      <section className="welcome">
        <h1>Чем помочь?</h1>
        <Composer onSubmit={submit} />
        <div className="chips">
          {config.samples.map((sample) => (
            <button key={sample} type="button" className="chip" onClick={() => submit(sample)}>
              <span>
                <Icon name="spark" />
              </span>
              {sample}
            </button>
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className="thread" aria-label="Диалог" aria-live="polite">
      {chat.turns.map((turn, index) => (
        <ChatMessage
          key={index}
          turn={turn}
          streaming={pending?.chatId === chat.id && pending.turnIndex === index}
          onClarify={(question) => {
            setDraft(question);
            requestAnimationFrame(() =>
              (document.getElementById('question') as HTMLTextAreaElement | null)?.focus(),
            );
          }}
        />
      ))}
    </section>
  );
}

export function DockArea() {
  const config = useConfig();
  const ask = useChatStore((s) => s.ask);
  const hasChat = useChatStore((s) => !!s.chats.find((c) => c.id === s.active));
  if (!hasChat) return null;
  return (
    <div className="dock">
      <div>
        <Composer onSubmit={(question) => ask(question, config.chat)} />
      </div>
    </div>
  );
}

export function ContractsPlaceholder() {
  return (
    <section className="contracts-placeholder">
      <h1>Проверка договоров</h1>
      <p>
        Модуль проверки подключается следующим этапом: загрузка DOCX/PDF, блоки текста и замечания
        появятся здесь. Юридические оговорки и предупреждения об OCR будут перенесены без изменений.
      </p>
    </section>
  );
}
