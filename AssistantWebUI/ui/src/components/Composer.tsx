import { useEffect, useRef } from 'react';
import { useConfig } from '../shared/api/config';
import { useChatStore } from '../features/chat/store';
import { Icon } from '../shared/icons';

export function Composer({ onSubmit }: { onSubmit: (question: string) => void }) {
  const config = useConfig();
  const draft = useChatStore((s) => s.draft);
  const setDraft = useChatStore((s) => s.setDraft);
  const pending = useChatStore((s) => s.pending);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 130) + 'px';
  }, [draft]);

  const send = () => {
    const question = draft.trim();
    if (!question || pending) return;
    onSubmit(question);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <textarea
        ref={inputRef}
        id="question"
        aria-label="Ваш вопрос"
        placeholder="Напишите вопрос"
        rows={1}
        maxLength={config.chat.maxInputChars}
        required
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            send();
          }
        }}
      />
      <button
        className="send"
        id="send"
        type="submit"
        aria-label="Отправить вопрос"
        disabled={!draft.trim() || !!pending}
      >
        <Icon name="arrow" />
      </button>
    </form>
  );
}
