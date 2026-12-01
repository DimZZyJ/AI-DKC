import { useConfig } from '../shared/api/config';
import { useChatStore } from '../features/chat/store';
import { Icon } from '../shared/icons';
import type { ProjectItem, UiMode } from '../types';

type Props = {
  open: boolean;
  mode: UiMode;
  onProject: (project: ProjectItem) => void;
  onNew: () => void;
  onProfile: () => void;
  onCloseSidebar: () => void;
};

export function Sidebar({ open, mode, onProject, onNew, onProfile, onCloseSidebar }: Props) {
  const config = useConfig();
  const chats = useChatStore((s) => s.chats);
  const active = useChatStore((s) => s.active);
  const selectChat = useChatStore((s) => s.selectChat);

  return (
    <aside id="sidebar" className={open ? 'sidebar' : 'sidebar compact'} aria-label="Боковая панель">
      <button className="new rail-item" type="button" aria-label="Новый диалог" title="Новый диалог" onClick={onNew}>
        <span>
          <Icon name="plus" />
        </span>
        <span className="rail-label">Новый диалог</span>
      </button>
      <nav className="project-nav" aria-label="ИИ-проекты">
        {config.projects.map((project) => (
          <button
            key={project.id}
            type="button"
            className="rail-item"
            title={project.label}
            aria-label={project.label}
            aria-current={project.mode && project.mode === mode ? 'page' : undefined}
            onClick={() => onProject(project)}
          >
            <span>
              <Icon name={project.icon} />
            </span>
            <span className="rail-label">{project.label}</span>
          </button>
        ))}
      </nav>
      <div className="sidebar-details" hidden={!open || mode !== 'assistant'}>
        <div className="caption">История</div>
        <nav className="history" aria-label="История диалогов">
          {chats.length
            ? chats.map((chat) => (
                <button
                  key={chat.id}
                  type="button"
                  aria-current={chat.id === active ? 'true' : 'false'}
                  onClick={() => {
                    selectChat(chat.id);
                    if (window.innerWidth <= 780) onCloseSidebar();
                  }}
                >
                  {chat.turns[0]?.q ?? 'Диалог'}
                </button>
              ))
            : <div className="empty">Здесь будут ваши диалоги</div>}
        </nav>
      </div>
      <footer className="profile-bar">
        <button
          className="profile-button"
          type="button"
          title="Пользователь"
          aria-label="Личный кабинет пользователя"
          aria-haspopup="dialog"
          onClick={onProfile}
        >
          <span className="profile-avatar" aria-hidden="true">ДК</span>
          <span className="rail-label">Пользователь</span>
          <span className="profile-settings">
            <Icon name="settings" />
          </span>
        </button>
      </footer>
    </aside>
  );
}
