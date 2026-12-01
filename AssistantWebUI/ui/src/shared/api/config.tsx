import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { UiConfig } from '../../types';

const ConfigContext = createContext<UiConfig | null>(null);

/** Loads /api/config once at startup; the UI renders no business data without it. */
export function ConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<UiConfig | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/config')
      .then((response) => (response.ok ? (response.json() as Promise<UiConfig>) : Promise.reject(new Error('config'))))
      .then((data) => {
        if (!cancelled) setConfig(data);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (failed) {
    return (
      <div className="boot">
        <h1>Не удалось загрузить настройки интерфейса.</h1>
        <button className="soft" type="button" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>
          Повторить
        </button>
      </div>
    );
  }
  if (!config) {
    return <div className="boot">Загрузка интерфейса…</div>;
  }
  return <ConfigContext.Provider value={config}>{children}</ConfigContext.Provider>;
}

export function useConfig(): UiConfig {
  const config = useContext(ConfigContext);
  if (!config) throw new Error('useConfig вне ConfigProvider');
  return config;
}
