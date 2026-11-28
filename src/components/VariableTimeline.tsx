import type { Analysis, VariableInfo } from '../engine/types';

interface Props {
  analysis: Analysis;
  activeFn?: string;
  onSelectLine: (line: number) => void;
}

export default function VariableTimeline({ analysis, activeFn, onSelectLine }: Props) {
  const fn = analysis.functions.find((f) => f.name === activeFn);
  const vars = analysis.variables.filter((v) => !activeFn || v.fn === activeFn);

  if (!vars.length) {
    return (
      <div className="empty-state">
        <p>No tracked variables.</p>
        <span>Assignments and parameters show up here as lanes over time.</span>
      </div>
    );
  }

  const start = fn?.line ?? 1;
  const end = Math.max(fn?.endLine ?? analysis.metrics.lines, start + 1);

  return (
    <div className="varlanes">
      <div className="varlanes-head">
        <span>variable</span>
        <span className="axis">
          <em>line {start}</em>
          <em>line {end}</em>
        </span>
      </div>
      {vars.map((v) => (
        <Lane key={`${v.fn}:${v.name}`} v={v} start={start} end={end} onSelectLine={onSelectLine} />
      ))}
      <p className="varlanes-hint">
        Each dot is a write. Hover it for the expression; click to jump to that line in the editor.
      </p>
    </div>
  );
}

function Lane({
  v,
  start,
  end,
  onSelectLine,
}: {
  v: VariableInfo;
  start: number;
  end: number;
  onSelectLine: (line: number) => void;
}) {
  const span = Math.max(1, end - start);
  const pct = (line: number) => Math.max(2, Math.min(98, ((line - start) / span) * 100));
  const unused = !v.isParam && v.reads === 0 && v.assignments.length > 0;
  return (
    <div className={`lane ${unused ? 'is-unused' : ''}`}>
      <div className="lane-name">
        <span>{v.name}</span>
        {v.isParam && <span className="tag tag-param">param</span>}
        {unused && <span className="tag tag-warn">unread</span>}
      </div>
      <div className="lane-track">
        <div className="lane-line" />
        {v.assignments.map((a, i) => (
          <button
            key={`${a.line}-${i}`}
            className="lane-dot"
            style={{ left: `${pct(a.line)}%` }}
            title={`line ${a.line}: ${v.name} = ${a.expr}`}
            onClick={() => onSelectLine(a.line)}
            aria-label={`${v.name} assigned at line ${a.line}`}
          >
            <span className="lane-tip">
              L{a.line} · {a.expr}
            </span>
          </button>
        ))}
        <span className="lane-reads">{v.reads} read{v.reads === 1 ? '' : 's'}</span>
      </div>
    </div>
  );
}
