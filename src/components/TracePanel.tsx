import { useEffect, useMemo, useState } from 'react';
import { describeStep, traceExecution } from '../engine/trace';
import type { Analysis } from '../engine/types';

interface Props {
  analysis: Analysis;
  fn: string;
  choices: Record<string, boolean>;
  onChoice: (nodeId: string, value: boolean) => void;
  onReset: () => void;
  onSelectNode: (id: string) => void;
  selectedId: string | null;
}

export default function TracePanel({ analysis, fn, choices, onChoice, onReset, onSelectNode, selectedId }: Props) {
  const [playing, setPlaying] = useState(false);
  const [revealed, setRevealed] = useState(6);
  const [collapsed, setCollapsed] = useState(false);
  const trace = useMemo(() => traceExecution(analysis, fn, choices), [analysis, fn, choices]);

  useEffect(() => {
    setRevealed(trace.steps.length > 8 ? 3 : trace.steps.length);
    setPlaying(false);
  }, [fn, analysis]);

  useEffect(() => {
    if (!playing) return;
    if (revealed >= trace.steps.length) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setRevealed((r) => r + 1), 620);
    return () => clearTimeout(t);
  }, [playing, revealed, trace.steps.length]);

  const decisions = analysis.nodeOrder
    .filter((id) => analysis.nodes[id].fn === fn && ['cond', 'loop'].includes(analysis.nodes[id].kind))
    .slice(0, 7);

  const shown = trace.steps.slice(0, revealed);

  return (
    <div className={`trace ${collapsed ? 'is-collapsed' : ''}`}>
      <div className="trace-head">
        <div>
          <h4>Execution path</h4>
          <p>
            {trace.steps.length} steps · {trace.terminated ? 'ends at exit' : 'runs until the limit'}
          </p>
        </div>
        <div className="trace-actions">
          <button
            className="trace-collapse"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Expand execution panel' : 'Collapse execution panel'}
          >
            {collapsed ? '+' : '–'}
          </button>
          <button
            className={`btn-play ${playing ? 'is-playing' : ''}`}
            onClick={() => {
              if (revealed >= trace.steps.length) setRevealed(1);
              setPlaying((p) => !p);
            }}
          >
            {playing ? 'Pause' : 'Play'}
          </button>
          <button className="btn-ghost" onClick={onReset}>
            Reset
          </button>
        </div>
      </div>

      {decisions.length > 0 && (
        <div className="trace-switches">
          {decisions.map((id) => {
            const n = analysis.nodes[id];
            const on = choices[id] ?? true;
            return (
              <div key={id} className="switch-row">
                <span className="switch-label" title={n.label}>
                  {n.label}
                </span>
                <button
                  className={`toggle ${on ? 'on' : 'off'}`}
                  onClick={() => onChoice(id, !on)}
                  aria-label={`Flip branch for ${n.label}`}
                >
                  <span className="toggle-a">yes</span>
                  <span className="toggle-b">no</span>
                  <i />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <ol className="trace-steps">
        {shown.map((s) => (
          <li
            key={`${s.index}-${s.nodeId}`}
            className={`${selectedId === s.nodeId ? 'is-selected' : ''} ${s.repeat ? 'is-repeat' : ''}`}
            onClick={() => onSelectNode(s.nodeId)}
          >
            <span className="step-i">{s.index + 1}</span>
            <span className="step-text">
              {describeStep(s)}
              {s.repeat && <em className="step-repeat">↻ repeat</em>}
            </span>
            <span className="step-line">L{s.line}</span>
          </li>
        ))}
      </ol>
      {revealed < trace.steps.length && (
        <button className="trace-more" onClick={() => setRevealed(trace.steps.length)}>
          show all {trace.steps.length} steps
        </button>
      )}
    </div>
  );
}
