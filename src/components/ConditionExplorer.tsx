import type { Analysis, ConditionInfo } from '../engine/types';

interface Props {
  analysis: Analysis;
  activeFn?: string;
  focus: Set<string>;
  selectedId?: string | null;
  onSelectNode: (id: string) => void;
  onSelectFunction: (name: string) => void;
}

function targets(analysis: Analysis, cond: ConditionInfo) {
  const yes = analysis.edges.find((e) => e.from === cond.nodeId && e.kind === 'true');
  const no = analysis.edges.find((e) => e.from === cond.nodeId && e.kind === 'false');
  const label = (id?: string) => (id ? analysis.nodes[id]?.label || 'next step' : 'next step');
  return { yes: label(yes?.to), no: label(no?.to), hasYes: Boolean(yes), hasNo: Boolean(no) };
}

export default function ConditionExplorer({ analysis, activeFn, focus, selectedId, onSelectNode, onSelectFunction }: Props) {
  const groups = analysis.functions
    .filter((f) => f.defined)
    .map((f) => ({
      fn: f,
      conds: analysis.conditions.filter((c) => c.fn === f.name),
    }))
    .filter((g) => g.conds.length > 0);

  const scoped = activeFn ? groups.filter((g) => g.fn.name === activeFn) : groups;
  const shown = (scoped.length ? scoped : groups).slice(0, activeFn ? 99 : 6);

  if (!shown.length) {
    return (
      <div className="empty-state">
        <p>No decisions in this script yet.</p>
        <span>Add an <code>if</code>, a loop or a <code>switch</code> and they will appear here.</span>
      </div>
    );
  }

  return (
    <div className="conditions">
      {shown.map(({ fn, conds }) => (
        <section key={fn.name} className="cond-group">
          <header className="cond-group-head">
            <button onClick={() => onSelectFunction(fn.name)}>
              <span className="fn-dot" />
              {fn.name}
            </button>
            <span className="cond-count">{conds.length} decision{conds.length === 1 ? '' : 's'}</span>
          </header>
          <div className="cond-rail">
            {conds.map((c) => {
              const t = targets(analysis, c);
              const active = focus.has(c.nodeId);
              return (
                <button
                  key={c.id}
                  className={`cond-card ${active ? 'is-active' : ''} ${selectedId === c.nodeId ? 'is-selected' : ''}`}
                  onClick={() => onSelectNode(c.nodeId)}
                >
                  <div className="cond-top">
                    <span className="cond-op">{c.operator}</span>
                    <span className="cond-line">line {c.line}</span>
                  </div>
                  <div className="cond-expr">{c.expr}</div>
                  <div className="cond-paths">
                    <span className="path-yes">yes → {t.yes}</span>
                    {t.hasNo && <span className="path-no">no → {t.no}</span>}
                  </div>
                  {c.operands.length > 1 && (
                    <div className="cond-operands">
                      {c.operands.map((o, i) => (
                        <span key={i} className="operand">{o}</span>
                      ))}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
