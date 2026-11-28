import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import AskPanel from './components/AskPanel';
import CallGraph from './components/CallGraph';
import CodeEditor from './components/CodeEditor';
import ConditionExplorer from './components/ConditionExplorer';
import ExplainPanel from './components/ExplainPanel';
import FlowGraph from './components/FlowGraph';
import Overview from './components/Overview';
import TracePanel from './components/TracePanel';
import VariableTimeline from './components/VariableTimeline';
import { analyze } from './engine/build';
import { layoutFlow } from './engine/layout';
import { answerQuery, type Answer, type ViewMode } from './engine/query';
import Permalink from './components/Permalink';
import { applyPermalink, currentPermalink, readPermalink } from './permalink';
import { DEFAULT_SAMPLE, SAMPLES } from './engine/samples';
import { traceExecution } from './engine/trace';
import type { Issue } from './engine/types';

const VIEWS: { id: ViewMode; label: string; hint: string }[] = [
  { id: 'flow', label: 'Flow', hint: 'Every step and the arrows control takes · scroll to zoom, drag to pan' },
  { id: 'conditions', label: 'Conditions', hint: 'Each branch, its operator and both outcomes' },
  { id: 'variables', label: 'Data', hint: 'Variables as lanes over the lines that change them' },
  { id: 'calls', label: 'Calls', hint: 'Which function reaches which' },
  { id: 'trace', label: 'Trace', hint: 'Walk a real path, branch by branch' },
  { id: 'overview', label: 'Insights', hint: 'Health, risk shape and findings' },
];

export default function App() {
  const [code, setCode] = useState(DEFAULT_SAMPLE.code);
  const deferred = useDeferredValue(code);
  const analysis = useMemo(() => analyze(deferred), [deferred]);

  const [view, setView] = useState<ViewMode>('flow');
  const [tab, setTab] = useState<'ask' | 'explain' | 'insights'>('ask');
  const [activeFn, setActiveFn] = useState<string | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const [sampleOpen, setSampleOpen] = useState(false);
  const [fileName, setFileName] = useState(DEFAULT_SAMPLE.name);
  const pendingPermalink = useRef(readPermalink());
  const permalinkRef = useRef<string | null>(null);

  const scope =
    activeFn && analysis.functions.some((f) => f.name === activeFn)
      ? activeFn
      : analysis.functions.find((f) => f.defined)?.name ?? analysis.functions[0]?.name ?? '';

  useEffect(() => {
    const p = pendingPermalink.current;
    if (!p) return;
    pendingPermalink.current = null;
    const applied = applyPermalink(p, analysis.functions);
    if (applied.code !== code) setCode(applied.code);
    if (applied.fileName !== fileName) setFileName(applied.fileName);
    if (applied.view !== view) setView(applied.view);
    if (applied.scope !== scope) setActiveFn(applied.activeFn);
    if (applied.selectedId !== selectedId) setSelectedId(applied.selectedId);
    if (JSON.stringify(applied.choices) !== JSON.stringify(choices)) setChoices(applied.choices);
  }, [analysis.functions]);

  const scopedNodes = useMemo(
    () => analysis.nodeOrder.map((id) => analysis.nodes[id]).filter((n) => n.fn === scope),
    [analysis, scope],
  );
  const scopedEdges = useMemo(() => {
    const ids = new Set(scopedNodes.map((n) => n.id));
    return analysis.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
  }, [analysis, scopedNodes]);
  const layout = useMemo(() => layoutFlow(scopedNodes, scopedEdges), [scopedNodes, scopedEdges]);

  const trace = useMemo(
    () => (view === 'trace' ? traceExecution(analysis, scope, choices) : null),
    [analysis, scope, choices, view],
  );

  const latest = useMemo(
    () => ({
      code,
      fileName,
      view,
      scope,
      activeFn,
      selectedId,
      choices,
    }),
    [code, fileName, view, scope, activeFn, selectedId, choices],
  );
  useEffect(() => {
    if (latest.code || latest.fileName || latest.view || latest.scope || latest.activeFn || latest.selectedId || Object.keys(latest.choices).length) {
      permalinkRef.current = currentPermalink(latest);
      window.history.replaceState(null, '', permalinkRef.current);
    } else if (window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, [latest]);

  const answerFocus = useMemo(() => new Set(answer?.focusNodes ?? []) as Set<string>, [answer]);
  const traceNodes = useMemo(() => new Set(trace?.nodeIds ?? []) as Set<string>, [trace]);
  const activeEdges = useMemo(() => new Set(trace?.edgeIds ?? []) as Set<string>, [trace]);
  const focus = view === 'trace' && trace ? traceNodes : answerFocus;

  const selected = selectedId ? analysis.nodes[selectedId] : null;
  const selectedLine = selected?.line ?? null;
  const activeLines = useMemo(() => {
    const lines = new Set<number>();
    for (const id of answerFocus) {
      const n = analysis.nodes[id];
      if (n) lines.add(n.line);
    }
    if (selected) lines.add(selected.line);
    return lines;
  }, [answerFocus, analysis, selected]);

  useEffect(() => {
    setChoices({});
    permalinkRef.current = null;
  }, [scope, code]);

  const selectNode = (id: string) => {
    setSelectedId(id);
    const n = analysis.nodes[id];
    if (n && n.fn !== scope) setActiveFn(n.fn);
  };

  const selectFunction = (name: string) => {
    setActiveFn(name);
    setSelectedId(null);
    if (view === 'calls') setView('flow');
  };

  const selectLine = (line: number) => {
    const hit =
      analysis.nodeOrder
        .map((id) => analysis.nodes[id])
        .find((n) => n.fn === scope && n.line === line) ??
      analysis.nodeOrder.map((id) => analysis.nodes[id]).find((n) => n.line === line);
    if (hit) setSelectedId(hit.id);
  };

  const ask = (q: string) => {
    const result = answerQuery(q, analysis, scope);
    setAnswer(result);
    setTab('ask');
    if (result.fn && result.fn !== scope) setActiveFn(result.fn);
    if (result.view !== view) setView(result.view);
    if (result.focusNodes[0]) {
      const n = analysis.nodes[result.focusNodes[0]];
      if (n?.fn) setActiveFn(n.fn);
      setSelectedId(result.focusNodes[0]);
    }
  };

  const handleIssue = (issue: Issue) => {
    if (issue.fn) setActiveFn(issue.fn);
    if (issue.nodeId) setSelectedId(issue.nodeId);
    if (issue.line) {
      const hit = analysis.nodeOrder.map((id) => analysis.nodes[id]).find((n) => n.line === issue.line);
      if (hit) setSelectedId(hit.id);
    }
    setView('flow');
  };

  const loadSample = (id: string) => {
    const s = SAMPLES.find((x) => x.id === id);
    if (!s) return;
    setCode(s.code);
    setFileName(s.name);
    setActiveFn(undefined);
    setSelectedId(null);
    setAnswer(null);
    setView('flow');
    setSampleOpen(false);
  };

  const m = analysis.metrics;
  const tone = m.health >= 70 ? 'good' : m.health >= 45 ? 'warn' : 'bad';

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">
            <i />
            <i />
            <i />
          </span>
          <div>
            <strong>Script-View</strong>
            <em>read code as a map, not a wall</em>
          </div>
        </div>

        <div className="topbar-stats">
          <span><b>{m.lines}</b> lines</span>
          <span><b>{m.functions}</b> functions</span>
          <span><b>{m.decisions}</b> decisions</span>
          <span><b>{m.nodes}</b> nodes</span>
        </div>

        <div className="topbar-right">
          <span className={`health-pill ${tone}`}>
            <i />
            health {m.health}
          </span>
          <span className="lang-pill">{analysis.language}</span>
          <Permalink />
          <div className="menu">
            <button className="btn-ghost" onClick={() => setSampleOpen((o) => !o)}>
              Samples ▾
            </button>
            {sampleOpen && (
              <div className="menu-pop">
                {SAMPLES.map((s) => (
                  <button key={s.id} onClick={() => loadSample(s.id)}>
                    <strong>{s.label}</strong>
                    <span>{s.blurb}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="workspace">
        <section className="pane editor-pane">
          <div className="pane-head">
            <div className="pane-title">
              <span className="eyebrow">source</span>
              <h2>{fileName}</h2>
            </div>
            <div className="pane-actions">
              <button
                className="btn-ghost"
                onClick={() => {
                  setCode('');
                  setAnswer(null);
                  setSelectedId(null);
                }}
              >
                Clear
              </button>
              <button className="btn-primary" onClick={() => ask('Explain this script')}>
                Explain
              </button>
            </div>
          </div>
          <CodeEditor
            code={code}
            fileName={fileName}
            onChange={setCode}
            activeLines={activeLines}
            selectedLine={selectedLine}
            onSelectLine={selectLine}
          />
          <div className="editor-foot">
            <span>{analysis.unsupported ? '⚠ ' + analysis.unsupported : 'Live analysis — edits re-render the graph'}</span>
            <span>{m.lines} lines</span>
          </div>
        </section>

        <section className="stage">
          <div className="stage-head">
            <nav className="view-tabs">
              {VIEWS.map((v) => (
                <button
                  key={v.id}
                  className={view === v.id ? 'is-on' : ''}
                  onClick={() => setView(v.id)}
                  title={v.hint}
                >
                  {v.label}
                </button>
              ))}
            </nav>
            <div className="scope">
              <label htmlFor="scope">scope</label>
              <select id="scope" value={scope} onChange={(e) => selectFunction(e.target.value)}>
                {analysis.functions.map((f) => (
                  <option key={f.id} value={f.name}>
                    {f.defined ? `${f.name}()` : f.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {answer && (
            <div className="stage-banner">
              <span className="pulse-dot" />
              <div>
                <strong>{answer.headline}</strong>
                <em>
                  {answer.focusNodes.length
                    ? `${answer.focusNodes.length} step${answer.focusNodes.length === 1 ? '' : 's'} highlighted`
                    : answer.view === 'flow'
                      ? 'flow redrawn'
                      : `${answer.view} view`}
                </em>
              </div>
              <button
                onClick={() => {
                  setAnswer(null);
                  setSelectedId(null);
                }}
                aria-label="Clear highlights"
              >
                ✕
              </button>
            </div>
          )}

          <div className={`stage-body view-${view}`}>
            {analysis.metrics.nodes === 0 && (
              <div className="stage-empty">
                <div className="orb" />
                <h3>Paste a script on the left</h3>
                <p>
                  The analyzer looks for functions, conditions, loops, switches and calls, then draws the
                  control flow. Edits redraw instantly.
                </p>
              </div>
            )}
            {view === 'flow' && (
              <FlowGraph
                key={`flow-${scope}`}
                nodes={scopedNodes}
                edges={scopedEdges}
                layout={layout}
                focus={focus}
                activeEdges={activeEdges}
                selectedId={selectedId}
                onSelect={selectNode}
              />
            )}
            {view === 'trace' && (
              <>
                <FlowGraph
                  key={`trace-${scope}`}
                  nodes={scopedNodes}
                  edges={scopedEdges}
                  layout={layout}
                  focus={focus}
                  activeEdges={activeEdges}
                  selectedId={selectedId}
                  onSelect={selectNode}
                />
                <TracePanel
                  analysis={analysis}
                  fn={scope}
                  choices={choices}
                  onChoice={(id, value) => setChoices((c) => ({ ...c, [id]: value }))}
                  onReset={() => setChoices({})}
                  onSelectNode={selectNode}
                  selectedId={selectedId}
                />
              </>
            )}
            {view === 'calls' && (
              <CallGraph analysis={analysis} activeFn={scope} onSelectFunction={selectFunction} />
            )}
            {view === 'conditions' && (
              <ConditionExplorer
                analysis={analysis}
                activeFn={scope}
                focus={answerFocus}
                selectedId={selectedId}
                onSelectNode={selectNode}
                onSelectFunction={selectFunction}
              />
            )}
            {view === 'variables' && (
              <VariableTimeline analysis={analysis} activeFn={scope} onSelectLine={selectLine} />
            )}
            {view === 'overview' && (
              <Overview analysis={analysis} onSelectIssue={handleIssue} onSelectFunction={selectFunction} />
            )}
          </div>

          <div className="stage-foot">
            <span>{VIEWS.find((v) => v.id === view)?.hint}</span>
            <span>{scopedNodes.length} steps in scope</span>
          </div>
        </section>

        <aside className="pane insight-pane">
          <div className="insight-tabs">
            <button className={tab === 'ask' ? 'is-on' : ''} onClick={() => setTab('ask')}>
              Ask
            </button>
            <button className={tab === 'explain' ? 'is-on' : ''} onClick={() => setTab('explain')}>
              Explain
            </button>
            <button className={tab === 'insights' ? 'is-on' : ''} onClick={() => setTab('insights')}>
              Insights
            </button>
          </div>
          <div className="insight-body">
            {tab === 'ask' && (
              <AskPanel
                answer={answer}
                onAsk={ask}
                onPickBullet={(b) => {
                  if (b.nodeId) selectNode(b.nodeId);
                  else if (b.line) selectLine(b.line);
                  if (b.fn && b.fn !== scope) setActiveFn(b.fn);
                }}
              />
            )}
            {tab === 'explain' && (
              <ExplainPanel
                analysis={analysis}
                activeFn={scope}
                selectedId={selectedId}
                onSelectFunction={selectFunction}
                onSelectNode={selectNode}
              />
            )}
            {tab === 'insights' && (
              <Overview
                analysis={analysis}
                onSelectIssue={handleIssue}
                onSelectFunction={selectFunction}
              />
            )}
          </div>
        </aside>
      </main>
    </div>
  );
}
