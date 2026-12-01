import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfigProvider } from './shared/api/config';
import { useChatStore } from './features/chat/store';
import { Header } from './components/Header';
import { Sidebar } from './components/Sidebar';
import { ChatArea, DockArea } from './components/ChatView';
import { ContractView } from './features/contracts/ContractView';
import { SourcesPanel } from './components/SourcesPanel';
import { Modal, type ModalContent } from './components/Modal';
import type { ProjectItem, UiMode } from './types';

export default function App() {
  return (
    <ConfigProvider>
      <Shell />
    </ConfigProvider>
  );
}

function Shell() {
  const viewportRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const focusOnOpen = useRef(false);
  const [mode, setMode] = useState<UiMode>('assistant');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [modalContent, setModalContent] = useState<ModalContent | null>(null);
  const chats = useChatStore((s) => s.chats);
  const active = useChatStore((s) => s.active);
  const resetChat = useChatStore((s) => s.resetChat);

  const currentAnswer = chats.find((c) => c.id === active)?.turns.at(-1)?.a ?? null;

  const openSources = (trigger: HTMLElement | null, focus = true) => {
    triggerRef.current = trigger;
    focusOnOpen.current = focus;
    setSourcesOpen(true);
  };

  const closeSources = (restoreFocus = false) => {
    setSourcesOpen(false);
    if (restoreFocus && triggerRef.current?.isConnected) triggerRef.current.focus();
    triggerRef.current = null;
  };

  const panel = useMemo(
    () => ({
      openPanel: () => openSources(toggleRef.current, false),
      closePanel: () => closeSources(),
    }),
    [],
  );

  useEffect(() => {
    if (sourcesOpen && focusOnOpen.current) {
      focusOnOpen.current = false;
      closeRef.current?.focus();
    }
  }, [sourcesOpen]);

  const selectProject = (project: ProjectItem) => {
    if (!project.enabled || !project.mode) {
      setModalContent({ title: project.label, body: ['Раздел проекта появится после подключения сервиса.'] });
      return;
    }
    setMode(project.mode);
    if (window.innerWidth <= 780) setSidebarOpen(false);
  };

  const startNew = () => {
    if (mode === 'contracts') {
      setMode('assistant');
      return;
    }
    resetChat();
    if (window.innerWidth <= 780) setSidebarOpen(false);
    requestAnimationFrame(() =>
      (document.getElementById('question') as HTMLTextAreaElement | null)?.focus(),
    );
  };

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('dialog[open]')) return;
      if (sourcesOpen) closeSources(true);
      else setSidebarOpen(false);
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [sourcesOpen]);

  return (
    <>
      <a className="skip" href="#question">К полю вопроса</a>
      <Header
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((value) => !value)}
        onHome={() => setMode('assistant')}
        title={mode === 'contracts' ? 'Проверка договоров' : 'ИИ-помощник'}
        sourcesOpen={sourcesOpen}
        onToggleSources={() => (sourcesOpen ? closeSources() : openSources(toggleRef.current, false))}
        toggleRef={toggleRef}
      />
      <div className="shell">
        <Sidebar
          open={sidebarOpen}
          mode={mode}
          onProject={selectProject}
          onNew={startNew}
          onProfile={() =>
            setModalContent({
              title: 'Личный кабинет',
              body: [
                'Текущий сеанс',
                'История доступна в текущей вкладке браузера. Вход через корпоративную учётную запись пока не подключён.',
              ],
            })
          }
          onCloseSidebar={() => setSidebarOpen(false)}
        />
        <main ref={mainRef}>
          <div className="viewport" id="viewport" ref={viewportRef}>
            {mode === 'assistant' ? <ChatArea viewportRef={viewportRef} /> : <ContractView panel={panel} />}
          </div>
          {mode === 'assistant' && <DockArea />}
          <SourcesPanel
            mode={mode}
            open={sourcesOpen}
            answer={currentAnswer}
            mainRef={mainRef}
            closeRef={closeRef}
            panel={panel}
            onOpen={openSources}
            onClose={closeSources}
          />
        </main>
      </div>
      <Modal content={modalContent} onClose={() => setModalContent(null)} />
    </>
  );
}
