import { describe, expect, it } from 'vitest';
import { validateExtract, validateReview } from './validate';

const document = {
  name: 'dogovor.pdf',
  blocks: [
    { id: 'b1', text: 'Поставщик обязуется поставить оборудование в срок 30 дней.', location: 'Страница 1, фрагмент 1' },
    { id: 'b2', text: 'Покупатель принимает товар по накладной.', location: 'Страница 1, фрагмент 2' },
  ],
};

describe('validateExtract', () => {
  it('accepts a well-formed document and keeps warnings', () => {
    const extracted = validateExtract({ document, warnings: ['OCR может ошибаться', 42] });
    expect(extracted.document.blocks).toHaveLength(2);
    expect(extracted.warnings).toEqual(['OCR может ошибаться']);
  });

  it('rejects a payload without blocks', () => {
    expect(() => validateExtract({ document: { name: 'x.pdf' } })).toThrowError(/извлечь текст/);
  });
});

describe('validateReview', () => {
  it('accepts issues whose quotes exist in their blocks', () => {
    const result = validateReview(
      { issues: [{ id: 'i1', block_id: 'b1', quote: 'поставить оборудование' }], summary: 'Найдено 1 замечание' },
      document,
    );
    expect(result.issues).toHaveLength(1);
    expect(result.scope).toBe('');
  });

  it('rejects a malformed result', () => {
    expect(() => validateReview({ summary: 'без замечаний' }, document)).toThrowError(/некорректный результат/);
  });

  it('rejects an issue with an unconfirmed quote', () => {
    expect(() =>
      validateReview(
        { issues: [{ id: 'i1', block_id: 'b1', quote: 'несуществующая цитата' }], summary: 's' },
        document,
      ),
    ).toThrowError(/привязку замечаний/);
  });

  it('rejects an issue bound to an unknown block', () => {
    expect(() =>
      validateReview({ issues: [{ id: 'i1', block_id: 'b9', quote: 'поставить' }], summary: 's' }, document),
    ).toThrowError(/привязку замечаний/);
  });
});
