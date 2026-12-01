/* Markdown parsed by marked, sanitized by DOMPurify with the same allowlist as web/markdown.js. */
import { marked } from 'marked';
import DOMPurify from 'dompurify';

const ALLOWED_TAGS = [
  'p', 'br', 'strong', 'em', 'del', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'hr',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a',
];
const ALLOWED_ATTR = ['href', 'title', 'start', 'align', 'colspan', 'rowspan'];

export function renderMarkdown(text: unknown): HTMLElement {
  const container = document.createElement('div');
  container.className = 'answer-text markdown-body';
  let html: string;
  try {
    html = marked.parse(String(text ?? ''), { gfm: true, breaks: true, async: false }) as string;
  } catch {
    container.textContent = String(text ?? '');
    return container;
  }
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  container.append(fragment);
  for (const anchor of Array.from(container.querySelectorAll('a'))) {
    const href = anchor.getAttribute('href');
    try {
      const url = new URL(href ?? '', window.location.href);
      if (!href || !['http:', 'https:'].includes(url.protocol)) {
        anchor.removeAttribute('href');
        continue;
      }
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
    } catch {
      anchor.removeAttribute('href');
    }
  }
  for (const table of Array.from(container.querySelectorAll('table'))) {
    const scroll = document.createElement('div');
    scroll.className = 'markdown-table-scroll';
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', 'Таблица в ответе');
    table.replaceWith(scroll);
    scroll.append(table);
  }
  return container;
}
