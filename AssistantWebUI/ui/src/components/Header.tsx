import type { RefObject } from 'react';
import { Icon } from '../shared/icons';

type Props = {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onHome: () => void;
  title: string;
  sourcesOpen: boolean;
  onToggleSources: () => void;
  toggleRef: RefObject<HTMLButtonElement>;
};

export function Header({ sidebarOpen, onToggleSidebar, onHome, title, sourcesOpen, onToggleSources, toggleRef }: Props) {
  const label = sidebarOpen ? 'Свернуть боковую панель' : 'Раскрыть боковую панель';
  return (
    <header>
      <div className="brand">
        <button
          className="icon"
          id="menu"
          type="button"
          aria-label={label}
          title={label}
          aria-expanded={sidebarOpen}
          onClick={onToggleSidebar}
        >
          <Icon name="menu" />
        </button>
        <button className="brand-home" type="button" aria-label="ДКС, на стартовый экран" onClick={onHome}>
          <img src="/dkc.png" alt="ДКС" />
        </button>
        <span className="separator" aria-hidden="true" />
        <span className="name">{title}</span>
      </div>
      <button
        className="soft"
        type="button"
        ref={toggleRef}
        aria-controls="sourcesPanel"
        aria-expanded={sourcesOpen}
        onClick={onToggleSources}
      >
        {sourcesOpen ? 'Скрыть панель' : 'Показать панель'}
      </button>
    </header>
  );
}
