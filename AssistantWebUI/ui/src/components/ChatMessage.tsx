import { memo, useEffect, useRef } from 'react';
import type { Turn } from '../types';
import { answerWithoutSources } from '../features/chat/stream';
import { renderMarkdown } from '../shared/markdown';

type Props = { turn: Turn; streaming: boolean; onClarify: (question: string) => void };

export const ChatMessage = memo(function ChatMessage({ turn, streaming, onClarify }: Props) {
  const answer = turn.a;
  const bodyRef = useRef<HTMLDivElement>(null);
  const showStatus = !answer || streaming || answer.kind === 'error';
  const statusText = answer?.kind === 'error'
    ? answer.title ?? 'Не удалось получить полный ответ'
    : 'Помощник отвечает…';

  useEffect(() => {
    const host = bodyRef.current;
    if (!host || !answer) return;
    host.replaceChildren(renderMarkdown(answerWithoutSources(answer.text, answer.sources)));
  }, [answer]);

  return (
    <div className="turn">
      <div className="question">{turn.q}</div>
      <div className={'answer' + (answer?.kind === 'conflict' ? ' notice' : '')}>
        {showStatus && (
          <div className="answer-title">
            <span className="dot" />
            {statusText}
          </div>
        )}
        {answer && <div ref={bodyRef} />}
        {answer?.kind === 'missing' && (
          <button type="button" className="soft" onClick={() => onClarify(turn.q)}>
            Уточнить вопрос
          </button>
        )}
      </div>
    </div>
  );
});
