import { useContractStore, type PanelHooks } from './store';

const SEVERITY_LABELS: Record<string, string> = {
  high: 'Высокая важность',
  medium: 'Средняя важность',
  low: 'Низкая важность',
};

export function ContractIssues({ panel }: { panel: PanelHooks }) {
  const status = useContractStore((s) => s.status);
  const result = useContractStore((s) => s.result);
  const selected = useContractStore((s) => s.selected);
  const select = useContractStore((s) => s.select);

  if (!result) {
    return <p className="contract-panel-hint">{status}</p>;
  }
  return (
    <>
      <p className="contract-summary">{result.summary}</p>
      <p className="contract-panel-hint">{result.scope || 'Предварительная проверка текста.'}</p>
      {!result.issues.length && (
        <p className="contract-panel-hint">Подтверждённых замечаний нет. Проверьте договор вручную.</p>
      )}
      {result.issues.map((issue) => (
        <button
          key={issue.id}
          type="button"
          className="contract-issue"
          data-issue-id={issue.id}
          aria-pressed={selected === issue.id}
          onClick={() => select(issue.id, 'card', panel)}
        >
          <span className={'issue-severity ' + issue.severity}>{SEVERITY_LABELS[issue.severity] ?? 'Замечание'}</span>
          <h3>{issue.title}</h3>
          <div className="issue-location">{issue.location}</div>
          <blockquote>{issue.quote}</blockquote>
          <p>{issue.comment}</p>
          <p>
            <strong>Предложение: </strong>
            {issue.suggestion}
          </p>
        </button>
      ))}
    </>
  );
}
