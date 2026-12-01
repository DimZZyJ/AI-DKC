/* NDJSON chat protocol ported from web/chat-api.js. Wire format is unchanged. */
import type { ChatSource } from '../../types';

export function normalizeSources(sources: unknown): ChatSource[] {
  if (!Array.isArray(sources)) return [];
  const seen = new Set<string>();
  const mapped = sources.map((raw): ChatSource | null => {
    let source: any = raw;
    if (typeof source === 'string') source = { name: source };
    if (!source || typeof source !== 'object') return null;
    const m = source.metadata || {};
    let name: string = source.name || source.title || source.filename || source.file || m.filename || m.source || '';
    if (typeof name !== 'string') name = '';
    name = (name.split(/[\\/]/).pop() ?? '').trim();
    if (/^blob(?::|$)/i.test(name)) return null;
    name = name.replace(/^(?:DKC-)?[a-f0-9]{10,64}__?/i, '').replace(/_+$/, '').trim();
    const rawURL = source.url || m.url || '';
    const url = typeof rawURL === 'string' && /^https?:\/\//i.test(rawURL) ? rawURL : '';
    if (!name && !url) return null;
    const page = source.page ?? m.page ?? m.loc?.pageNumber;
    const location = source.location || source.section || (page != null ? 'Страница ' + page : '');
    const excerpt = source.excerpt || source.pageContent || '';
    return {
      name: name || 'Документ',
      location: typeof location === 'string' ? location : '',
      url,
      excerpt: typeof excerpt === 'string' ? excerpt.slice(0, 2000) : '',
    };
  });
  return mapped.filter((source): source is ChatSource => {
    if (!source) return false;
    const key = JSON.stringify(source);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function answerWithoutSources(text: unknown, sources: unknown = []): string {
  const names = normalizeSources(sources)
    .map((s) => s.name.replace(/_\([^)]*\)(?:\.[a-z0-9]+)?$/i, '').replace(/\.(?:pdf|docx?|txt)$/i, '').toLowerCase());
  const lines = String(text ?? '').split('\n');
  let depth = 0;
  const kept: string[] = [];
  for (const line of lines) {
    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    const title = (heading ? heading[2] : line).replace(/\*\*/g, '').replace(/:\s*$/, '').trim();
    if (/^(?:(?:использованные|используемые)\s+)?(?:источники(?:\s+ответа)?|документы)$|^список\s+(?:источников|документов)$/i.test(title)) {
      depth = heading ? heading[1].length : 1;
      continue;
    }
    if (depth) {
      if (heading && heading[1].length <= depth) depth = 0;
      else continue;
    }
    kept.push(line);
  }
  return kept
    .join('\n')
    .replace(/\[([^\]\n]+)\](?!\()/g, (all, label: string) =>
      names.some((name) => label.toLowerCase().startsWith(name)) ? '' : all)
    .replace(/[ \t]+([.,])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export type ChatParser = { push(chunk: string): void; finish(): string };

export function createParser(onText: (text: string) => void, onSources: (sources: ChatSource[]) => void = () => {}): ChatParser {
  let buffer = '';
  let text = '';
  let ended = false;

  function item(line: string) {
    if (!line.trim()) return;
    let data: any;
    try {
      data = JSON.parse(line);
    } catch {
      throw new Error('Сервер вернул ответ в неизвестном формате.');
    }
    if (data.type === 'error') throw new Error('Помощник сообщил об ошибке. Попробуйте позже.');
    const sources = data.sources ?? data.sourceDocuments ?? data.documents ?? data.metadata?.sources ?? data.metadata?.sourceDocuments;
    if (Array.isArray(sources)) onSources(normalizeSources(sources));
    if (data.type === 'item' && typeof data.content === 'string') {
      text += data.content;
      onText(text);
    } else if (data.type === 'end') {
      ended = true;
    } else if (!data.type && typeof data.output === 'string') {
      text += data.output;
      onText(text);
      ended = true;
    }
  }

  return {
    push(chunk: string) {
      buffer += chunk;
      if (buffer.length > 2000000) throw new Error('Ответ превышает допустимый размер.');
      let n: number;
      while ((n = buffer.indexOf('\n')) !== -1) {
        item(buffer.slice(0, n));
        buffer = buffer.slice(n + 1);
      }
    },
    finish() {
      if (buffer.trim()) item(buffer);
      if (!ended) throw new Error('Соединение прервалось до завершения ответа.');
      return text;
    },
  };
}

export async function sendChat(
  question: string,
  sessionId: string,
  signal: AbortSignal,
  onText: (text: string) => void,
  onSources: (sources: ChatSource[]) => void,
): Promise<string> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'sendMessage', sessionId, chatInput: question }),
    signal,
  });
  if (!response.ok) {
    throw new Error(
      response.status === 429
        ? 'Помощник занят. Попробуйте немного позже.'
        : 'Сервис временно недоступен. Попробуйте позже.',
    );
  }
  const parser = createParser(onText, onSources);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    return parser.finish();
  } finally {
    reader.releaseLock();
  }
}
