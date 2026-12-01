import { describe, expect, it } from 'vitest';
import { answerWithoutSources, createParser, normalizeSources } from './stream';

describe('createParser', () => {
  it('accumulates item content, accepts sources and ends', () => {
    let text = '';
    const sources: unknown[] = [];
    const parser = createParser((value) => { text = value; }, (list) => sources.push(...list));
    parser.push('{"type":"item","content":"При"}\n{"type":"item","content":"вет"}\n');
    parser.push('{"sources":[{"name":"act.pdf","metadata":{"page":2}}]}\n{"type":"end"}\n');
    expect(parser.finish()).toBe('Привет');
    expect(text).toBe('Привет');
    expect(sources[0]).toMatchObject({ name: 'act.pdf', location: 'Страница 2' });
  });

  it('reassembles lines split across chunks', () => {
    let text = '';
    const parser = createParser((value) => { text = value; });
    parser.push('{"type":"item","con');
    parser.push('tent":"ok"}\n{"type":"end"}\n');
    expect(parser.finish()).toBe('ok');
    expect(text).toBe('ok');
  });

  it('accepts legacy output payload', () => {
    const parser = createParser(() => {});
    parser.push('{"output":"готово"}');
    expect(parser.finish()).toBe('готово');
  });

  it('throws on error event', () => {
    const parser = createParser(() => {});
    expect(() => parser.push('{"type":"error"}\n')).toThrowError(/сообщил об ошибке/);
  });

  it('throws when finished without end event', () => {
    const parser = createParser(() => {});
    parser.push('{"type":"item","content":"x"}\n');
    expect(() => parser.finish()).toThrowError(/прервалось до завершения/);
  });

  it('throws on unknown line format', () => {
    const parser = createParser(() => {});
    expect(() => parser.push('не json\n')).toThrowError(/неизвестном формате/);
  });
});

describe('normalizeSources', () => {
  it('strips hash prefixes, drops blob names and duplicates', () => {
    const result = normalizeSources([
      'DKC-1a2b3c4d5e6f__position.pdf',
      'blob:1a2b3c4d-5e6f',
      { metadata: { filename: 'a9f8e7d6c5b4__doc.pdf', url: 'https://dks.example/doc.pdf', page: 3 } },
      { name: 'DKC-1a2b3c4d5e6f__position.pdf' },
    ]);
    expect(result.map((source) => source.name)).toEqual(['position.pdf', 'doc.pdf']);
    expect(result[1]).toMatchObject({ url: 'https://dks.example/doc.pdf', location: 'Страница 3' });
  });

  it('drops entries without a name and an URL', () => {
    expect(normalizeSources([{ size: 1 }])).toEqual([]);
  });

  it('keeps only http(s) urls', () => {
    const [source] = normalizeSources([{ name: 'act.txt', url: 'javascript:alert(1)' }]);
    expect(source.url).toBe('');
  });
});

describe('answerWithoutSources', () => {
  it('removes generated sources section and inline source labels', () => {
    const cleaned = answerWithoutSources('Ответ по регламенту.\n\n## Источники\n- [Регламент.pdf]\n', [{ name: 'Регламент.pdf' }]);
    expect(cleaned).toBe('Ответ по регламенту.');
  });

  it('keeps markdown links and unrelated brackets', () => {
    const text = 'См. [Ссылку](https://dks.ru) и [1].';
    expect(answerWithoutSources(text, [])).toBe(text);
  });
});
