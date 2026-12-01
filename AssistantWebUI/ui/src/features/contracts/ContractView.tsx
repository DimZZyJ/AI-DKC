import { useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useConfig } from '../../shared/api/config';
import { useContractStore, type PanelHooks } from './store';
import '../../styles/contracts.css';

function groupThousands(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

export function ContractView({ panel }: { panel: PanelHooks }) {
  const config = useConfig();
  const fileName = useContractStore((s) => s.fileName);
  const doc = useContractStore((s) => s.document);
  const result = useContractStore((s) => s.result);
  const warnings = useContractStore((s) => s.warnings);
  const busy = useContractStore((s) => s.busy);
  const status = useContractStore((s) => s.status);
  const error = useContractStore((s) => s.error);
  const selected = useContractStore((s) => s.selected);
  const load = useContractStore((s) => s.load);
  const recheck = useContractStore((s) => s.recheck);
  const select = useContractStore((s) => s.select);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const onFileChange = () => {
    const input = inputRef.current;
    const file = input?.files?.[0];
    if (input) input.value = '';
    if (file) void load(file, config.contracts, panel);
  };

  return (
    <section className="contracts">
      <h1>Проверка договоров</h1>
      <p className="contract-intro">
        Загрузите DOCX или PDF, включая скан. Предварительная проверка ошибок и противоречий, правила ДКС
        и юридическая экспертиза пока не подключены.
      </p>
      <div className="contract-toolbar">
        <label className="contract-upload">
          Загрузить договор
          <input
            ref={inputRef}
            type="file"
            accept=".docx,.pdf"
            aria-label="Загрузить договор"
            disabled={busy}
            onChange={onFileChange}
          />
        </label>
        <span className="contract-file-name">{fileName}</span>
        {doc && (
          <button className="soft" type="button" disabled={busy} onClick={() => void recheck(config.contracts, panel)}>
            Повторить проверку
          </button>
        )}
      </div>
      <p className="contract-panel-hint">
        Пилот: до {config.contracts.maxFileMb} МБ и {groupThousands(config.contracts.maxChars)} символов текста.
        Сканы распознаются автоматически, цифры и реквизиты нужно сверить с оригиналом. Файл не добавляется
        в общую БЗ. После перезагрузки страницы потребуется загрузить договор заново.
      </p>
      <div className="contract-status" role="status" aria-live="polite" data-error={String(error)}>
        {busy && <span className="contract-busy" />}
        {status}
      </div>
      {[...warnings, ...(result?.warnings ?? [])].map((warning, index) => (
        <p key={index} className="contract-warning">{warning}</p>
      ))}
      {doc && (
        <div className="contract-document">
          {doc.blocks.map((block) => {
            const blockIssues = (result?.issues ?? []).filter((issue) => issue.block_id === block.id);
            const selectedIssue = result?.issues.find((issue) => issue.id === selected && issue.block_id === block.id);
            const classes =
              'contract-block' + (blockIssues.length ? ' has-issue' : '') + (selectedIssue ? ' selected' : '');
            const offset = selectedIssue ? block.text.indexOf(selectedIssue.quote) : -1;
            const openFirst = () => blockIssues.length && select(blockIssues[0].id, 'block', panel);
            return (
              <div
                key={block.id}
                id={'contract-' + block.id}
                className={classes}
                {...(blockIssues.length
                  ? {
                      tabIndex: 0,
                      role: 'button' as const,
                      'aria-label': `${block.location}, замечаний: ${blockIssues.length}`,
                      onClick: openFirst,
                      onKeyDown: (event: ReactKeyboardEvent) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          openFirst();
                        }
                      },
                    }
                  : {})}
              >
                <small className="block-location">{block.location}</small>
                <span>
                  {selectedIssue && offset >= 0 ? (
                    <>
                      {block.text.slice(0, offset)}
                      <mark>{selectedIssue.quote}</mark>
                      {block.text.slice(offset + selectedIssue.quote.length)}
                    </>
                  ) : (
                    block.text
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
