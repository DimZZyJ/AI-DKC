/* Contract review workflow ported from web/contracts.js. Timeouts and size limits
   come from GET /api/config (UiConfig['contracts']) so client and server stay in sync. */
import { create } from 'zustand';
import type { ContractDocument, ContractResult, UiConfig } from '../../types';
import { validateExtract, validateReview } from './validate';

const DEFAULT_STATUS = 'Загрузите договор. Замечания появятся в панели справа.';

export type PanelHooks = { openPanel: () => void; closePanel: () => void };

type ContractState = {
  fileName: string;
  document: ContractDocument | null;
  result: ContractResult | null;
  warnings: string[];
  busy: boolean;
  status: string;
  error: boolean;
  selected: string | null;
  load: (file: File, cfg: UiConfig['contracts'], panel: PanelHooks) => Promise<void>;
  recheck: (cfg: UiConfig['contracts'], panel: PanelHooks) => Promise<void>;
  select: (issueId: string, from: 'card' | 'block', panel: PanelHooks) => void;
};

async function postJson(path: string, body: unknown, timeoutMs: number): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    let data: any;
    try {
      data = await response.json();
    } catch {
      throw new Error('Сервис вернул неполный ответ. Повторите проверку.');
    }
    if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'Не удалось выполнить проверку');
    return data;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('Время ожидания истекло. Попробуйте меньший документ.');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const useContractStore = create<ContractState>()((set, get) => ({
  fileName: 'Файл не выбран',
  document: null,
  result: null,
  warnings: [],
  busy: false,
  status: DEFAULT_STATUS,
  error: false,
  selected: null,

  load: async (file, cfg, panel) => {
    if (get().busy) return;
    if (!/\.(docx|pdf)$/i.test(file.name) || !file.size || file.size > cfg.maxFileMb * 1024 * 1024) {
      set({ status: `Выберите DOCX или PDF размером до ${cfg.maxFileMb} МБ.`, error: true });
      return;
    }
    set({
      document: null,
      result: null,
      warnings: [],
      selected: null,
      busy: true,
      error: false,
      status: 'Читаю договор. Распознавание скана может занять до трёх минут…',
      fileName: file.name,
    });
    panel.openPanel();
    try {
      const extracted = validateExtract(
        await postJson(
          '/api/contracts/extract',
          { name: file.name, content: await toBase64(file) },
          cfg.extractTimeoutMs + 15000,
        ),
      );
      set({ document: extracted.document, warnings: extracted.warnings, busy: false });
      await get().recheck(cfg, panel);
    } catch (error) {
      set({ busy: false, error: true, status: message(error) });
    }
  },

  recheck: async (cfg, panel) => {
    const state = get();
    if (state.busy || !state.document) return;
    set({ busy: true, error: false, result: null, selected: null, status: 'Проверяю договор. Обычно это занимает до нескольких минут…' });
    panel.openPanel();
    try {
      const result = validateReview(
        await postJson('/api/contracts/review', { document: state.document }, cfg.reviewTimeoutMs),
        state.document,
      );
      set({
        result,
        status: result.issues.length
          ? 'Проверка завершена. Замечаний: ' + result.issues.length + '. Откройте панель справа.'
          : 'Проверка завершена. Модель не вернула подтверждённых замечаний, это не означает отсутствие рисков.',
      });
    } catch (error) {
      set({ error: true, status: message(error) });
    } finally {
      set({ busy: false });
    }
  },

  select: (issueId, from, panel) => {
    set({ selected: issueId });
    const issue = get().result?.issues.find((i) => i.id === issueId);
    if (from === 'card' && issue) {
      if (window.innerWidth < 1000) panel.closePanel();
      document.getElementById('contract-' + issue.block_id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      document
        .querySelector(`.contract-issue[data-issue-id="${issueId}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    }
  },
}));
