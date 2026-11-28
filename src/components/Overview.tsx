import type { Analysis, Issue } from '../engine/types';

interface Props {
  analysis: Analysis;
  onSelectIssue: (issue: Issue) => void;
  onSelectFunction: (name: string) => void;
}

function polar(cx: number, cy: number, r: number, angle: number) {
  return { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r };
}

export default function Overview({ analysis, onSelectIssue, onSelectFunction }: Props) {
  const m = analysis.metrics;
  const axes = [
    { label: 'branching', value: m.decisions / 14 },
    { label: 'nesting', value: m.maxNesting / 5 },
    { label: 'size', value: m.lines / 220 },
    { label: 'coupling', value: analysis.calls.length / 24 },
    { label: 'exits', value: m.returns / 8 },
  ].map((a) => ({ ...a, value: Math.max(0.06, Math.min(1, a.value)) }));

  const cx = 118;
  const cy = 112;
  const R = 78;
  const points = axes
    .map((a, i) => polar(cx, cy, R * a.value, (i / axes.length) * Math.PI * 2 - Math.PI / 2))
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' ');

  const tone = m.health >= 70 ? 'good' : m.health >= 45 ? 'warn' : 'bad';
  const circumference = 2 * Math.PI * 34;

  return (
    <div className="overview">
      <div className="score-row">
        <div className={`score-ring ${tone}`}>
          <svg viewBox="0 0 90 90">
            <circle cx="45" cy="45" r="34" className="ring-bg" />
            <circle
              cx="45"
              cy="45"
              r="34"
              className="ring-fg"
              strokeDasharray={`${(m.health / 100) * circumference} ${circumference}`}
            />
          </svg>
          <div className="score-num">
            <strong>{m.health}</strong>
            <span>health</span>
          </div>
        </div>
        <div className="score-copy">
          <h3>{tone === 'good' ? 'Readable and mostly linear' : tone === 'warn' ? 'Getting tangled' : 'Hard to reason about'}</h3>
          <p>
            {m.functions} function{m.functions === 1 ? '' : 's'}, {m.decisions} decisions, {m.loops} loop
            {m.loops === 1 ? '' : 's'} and {m.returns} exit{m.returns === 1 ? '' : 's'} across {m.lines} lines.
          </p>
        </div>
      </div>

      <div className="radar-block">
        <svg viewBox="0 0 236 224" className="radar">
          {[0.25, 0.5, 0.75, 1].map((ring) => (
            <polygon
              key={ring}
              className="radar-ring"
              points={axes
                .map((_, i) => polar(cx, cy, R * ring, (i / axes.length) * Math.PI * 2 - Math.PI / 2))
                .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                .join(' ')}
            />
          ))}
          {axes.map((_, i) => {
            const p = polar(cx, cy, R, (i / axes.length) * Math.PI * 2 - Math.PI / 2);
            return <line key={i} className="radar-spoke" x1={cx} y1={cy} x2={p.x} y2={p.y} />;
          })}
          <polygon className="radar-shape" points={points} />
          {axes.map((a, i) => {
            const p = polar(cx, cy, R + 18, (i / axes.length) * Math.PI * 2 - Math.PI / 2);
            return (
              <text key={a.label} className="radar-label" x={p.x} y={p.y} textAnchor="middle" dy="3">
                {a.label}
              </text>
            );
          })}
        </svg>
      </div>

      <div className="stat-grid">
        <Stat label="nodes" value={m.nodes} />
        <Stat label="decisions" value={m.decisions} />
        <Stat label="max depth" value={m.maxNesting} />
        <Stat label="unreachable" value={m.unreachable} warn={m.unreachable > 0} />
      </div>

      <div className="issue-block">
        <h4>
          Findings <span>{analysis.issues.length}</span>
        </h4>
        {analysis.issues.length === 0 && <p className="issue-empty">Nothing to flag — the flow is clean.</p>}
        {analysis.issues.map((issue, i) => (
          <button key={i} className={`issue ${issue.severity}`} onClick={() => onSelectIssue(issue)}>
            <span className="issue-sev">{issue.severity}</span>
            <span className="issue-body">
              <strong>{issue.title}</strong>
              <em>{issue.detail}</em>
            </span>
          </button>
        ))}
      </div>

      <div className="fn-block">
        <h4>Functions</h4>
        {analysis.functions
          .filter((f) => f.defined)
          .map((f) => (
            <button key={f.id} className="fn-row" onClick={() => onSelectFunction(f.name)}>
              <span className="fn-name">{f.name}</span>
              <span className="fn-meta">
                L{f.line}–{f.endLine}
              </span>
              <span className="fn-bar">
                <i style={{ width: `${Math.min(100, f.complexity * 9)}%` }} />
              </span>
              <span className="fn-cx">{f.complexity}</span>
            </button>
          ))}
      </div>
    </div>
  );
}

function Stat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className={`stat ${warn ? 'is-warn' : ''}`}>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}
