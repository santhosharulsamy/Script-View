import type { Analysis } from '../engine/types';

interface Props {
  analysis: Analysis;
  activeFn?: string;
  selectedId: string | null;
  onSelectFunction: (name: string) => void;
  onSelectNode: (id: string) => void;
}

export default function ExplainPanel({ analysis, activeFn, selectedId, onSelectFunction, onSelectNode }: Props) {
  const groups = analysis.narrative.filter((n) => analysis.functions.find((f) => f.name === n.fn)?.defined);
  const scoped = activeFn ? groups.filter((g) => g.fn === activeFn) : [];
  const shown = scoped.length ? scoped : groups;

  return (
    <div className="explain">
      {groups.length > 1 && (
        <div className="explain-tabs">
          <button className={!activeFn ? 'is-on' : ''} onClick={() => onSelectFunction('top level')}>
            all
          </button>
          {groups.map((g) => (
            <button
              key={g.fn}
              className={activeFn === g.fn ? 'is-on' : ''}
              onClick={() => onSelectFunction(g.fn)}
            >
              {g.fn}
            </button>
          ))}
        </div>
      )}

      {shown.map((group) => (
        <section key={group.fn} className="explain-group">
          <h4>
            {group.fn}
            <span>{group.steps.length} steps</span>
          </h4>
          {group.steps.map((s, i) => (
            <button
              key={i}
              className={`explain-step ${selectedId && selectedId === s.nodeId ? 'is-selected' : ''}`}
              style={{ paddingLeft: 12 + s.depth * 14 }}
              onClick={() => s.nodeId && onSelectNode(s.nodeId)}
            >
              <span className={`step-mark d${Math.min(s.depth, 4)}`} />
              <span className="explain-text">{s.text}</span>
              {s.line && <span className="explain-line">L{s.line}</span>}
            </button>
          ))}
        </section>
      ))}

      {shown.length === 0 && (
        <div className="empty-state">
          <p>Nothing to explain yet.</p>
          <span>Paste a script with at least one function.</span>
        </div>
      )}
    </div>
  );
}
