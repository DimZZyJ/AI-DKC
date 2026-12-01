import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react';
import type { Answer, ChatSource, UiMode } from '../types';
import { ContractIssues } from '../features/contracts/ContractIssues';
import type { PanelHooks } from '../features/contracts/store';

type Props = {
  mode: UiMode;
  open: boolean;
  answer: Answer | null;
  mainRef: RefObject<HTMLElement>;
  closeRef: RefObject<HTMLButtonElement>;
  panel: PanelHooks;
  onOpen: (trigger: HTMLElement | null, focus: boolean) => void;
  onClose: (restoreFocus: boolean) => void;
};

function safeUrl(raw: string): string {
  if (!raw) return '';
  try {
    const url = new URL(raw, window.location.href);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function SourceCard({ source }: { source: ChatSource }) {
  const url = safeUrl(source.url);
  return (
    <div className="source">
      <span className="source-name">{source.name || 'Документ'}</span>
      {source.location && <small>{source.location}</small>}
      {source.excerpt && <p className="source-excerpt">{source.excerpt}</p>}
      {url && (
        <a className="soft source-download" href={url} target="_blank" rel="noopener noreferrer">
          Открыть источник
        </a>
      )}
    </div>
  );
}

export function SourcesPanel({ mode, open, answer, mainRef, closeRef, panel, onOpen, onClose }: Props) {
  const [width, setWidth] = useState(370);
  const dragStart = useRef<{ x: number; width: number } | null>(null);
  const handleRef = useRef<HTMLDivElement>(null);

  const available = mainRef.current?.clientWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const maximum = Math.floor(available * (window.innerWidth >= 1000 ? 0.65 : 0.92));
  const minimum = Math.min(260, maximum);
  const clamped = Math.max(minimum, Math.min(maximum, Math.round(width)));
  const apply = (next: number) => setWidth(Math.max(minimum, Math.min(maximum, Math.round(next))));

  useEffect(() => {
    mainRef.current?.style.setProperty('--sources-width', clamped + 'px');
  }, [clamped, mainRef]);

  useEffect(() => {
    const onResize = () => apply(clamped);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  });

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    dragStart.current = { x: event.clientX, width: open ? clamped : 0 };
    handleRef.current?.setPointerCapture(event.pointerId);
    mainRef.current?.classList.add('resizing-sources');
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = dragStart.current;
    if (!start || handleRef.current?.hasPointerCapture(event.pointerId) !== true) return;
    const next = start.width + start.x - event.clientX;
    if (next > 12) {
      if (!open) onOpen(handleRef.current, false);
      apply(next);
    }
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = dragStart.current;
    if (!start || handleRef.current?.hasPointerCapture(event.pointerId) !== true) return;
    const next = start.width + start.x - event.clientX;
    if (next < 150) onClose(true);
    else apply(next);
  };

  const onLostCapture = () => {
    dragStart.current = null;
    mainRef.current?.classList.remove('resizing-sources');
    if (open) apply(width);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (open) onClose(true);
      else onOpen(handleRef.current, true);
      return;
    }
    if (event.key === 'ArrowLeft' && !open) {
      event.preventDefault();
      onOpen(handleRef.current, true);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      onClose(true);
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    apply(clamped + (event.key === 'ArrowLeft' ? 32 : -32));
  };

  const sources = answer?.sources ?? [];

  return (
    <>
      <div
        className="sources-handle"
        ref={handleRef}
        role="separator"
        tabIndex={0}
        aria-label="Ширина панели источников"
        aria-orientation="vertical"
        aria-controls="sourcesPanel"
        aria-expanded={open}
        aria-valuemin={minimum}
        aria-valuemax={maximum}
        aria-valuenow={clamped}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onLostPointerCapture={onLostCapture}
        onKeyDown={onKeyDown}
      />
      <section className="sources-panel" id="sourcesPanel" aria-labelledby="sourcesHeading" hidden={!open}>
        <div className="sources-header">
          <h2 id="sourcesHeading">{mode === 'contracts' ? 'Замечания к договору' : 'Источники ответа'}</h2>
          <button className="icon" ref={closeRef} type="button" aria-label="Скрыть панель" title="Скрыть панель" onClick={() => onClose(true)}>
            ✕
          </button>
        </div>
        <div id="sourcesList">
          {mode === 'contracts' ? (
            <ContractIssues panel={panel} />
          ) : sources.length ? (
            sources.map((source, index) => <SourceCard key={index} source={source} />)
          ) : (
            <p className="sources-empty">
              {answer?.text
                ? 'Список источников для этого ответа не передан.'
                : 'Задайте вопрос — здесь появятся документы, на которых основан ответ.'}
            </p>
          )}
        </div>
      </section>
    </>
  );
}
