/* Client-side validation ported from web/contracts.js: the review result is accepted
   only when every issue quote is confirmed inside its referenced block. */
import type { ContractDocument, ContractResult } from '../../types';

export function validateExtract(data: unknown): { document: ContractDocument; warnings: string[] } {
  const raw = data as any;
  const document = raw?.document;
  if (
    !document ||
    typeof document.name !== 'string' ||
    !Array.isArray(document.blocks) ||
    document.blocks.some((block: any) => !block || typeof block.id !== 'string' || typeof block.text !== 'string')
  ) {
    throw new Error('Не удалось извлечь текст. Проверьте файл DOCX или PDF');
  }
  const warnings = Array.isArray(raw.warnings) ? raw.warnings.filter((w: unknown) => typeof w === 'string') : [];
  return {
    document: {
      name: document.name,
      blocks: document.blocks.map((block: any) => ({
        id: block.id,
        text: block.text,
        location: typeof block.location === 'string' ? block.location : '',
      })),
    },
    warnings,
  };
}

export function validateReview(result: unknown, document: ContractDocument | null): ContractResult {
  const raw = result as any;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.issues) || typeof raw.summary !== 'string') {
    throw new Error('Получен некорректный результат проверки');
  }
  const blocks = new Map((document?.blocks ?? []).map((block) => [block.id, block]));
  const bound = raw.issues.every(
    (issue: any) =>
      blocks.has(issue?.block_id) &&
      typeof issue.quote === 'string' &&
      (blocks.get(issue.block_id) as { text: string }).text.includes(issue.quote),
  );
  if (!bound) {
    throw new Error('Не удалось подтвердить привязку замечаний к договору');
  }
  return {
    issues: raw.issues,
    summary: raw.summary,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.filter((w: unknown) => typeof w === 'string') : [],
    scope: typeof raw.scope === 'string' ? raw.scope : '',
  };
}
