import type { Analysis } from './types';

export type ViewMode = 'flow' | 'calls' | 'conditions' | 'variables' | 'trace' | 'overview';

export interface AnswerBullet {
  text: string;
  line?: number;
  nodeId?: string;
  fn?: string;
}

export interface Answer {
  headline: string;
  detail: string;
  bullets: AnswerBullet[];
  view: ViewMode;
  fn?: string;
  focusNodes: string[];
  query: string;
}

const STOP = new Set([
  'the', 'what', 'does', 'this', 'that', 'script', 'code', 'function', 'show', 'me', 'in', 'is',
  'are', 'how', 'why', 'for', 'with', 'and', 'explain', 'give', 'visual', 'visualise', 'visualize',
  'can', 'you', 'please', 'about', 'which', 'where', 'when', 'do', 'it', 'to', 'of', 'a', 'an',
]);

function tokens(q: string): string[] {
  return q
    .toLowerCase()
    .replace(/[^\w\s$.-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

function findFunction(q: string, analysis: Analysis): string | undefined {
  const lower = q.toLowerCase();
  let best: { name: string; len: number } | undefined;
  for (const f of analysis.functions) {
    if (f.name === 'top level') continue;
    if (new RegExp(`\\b${f.name.toLowerCase()}\\b`).test(lower)) {
      if (!best || f.name.length > best.len) best = { name: f.name, len: f.name.length };
    }
  }
  return best?.name;
}

function findVariable(q: string, analysis: Analysis): string | undefined {
  const lower = q.toLowerCase();
  let best: { name: string; len: number } | undefined;
  for (const v of analysis.variables) {
    if (v.name.length < 2) continue;
    if (new RegExp(`\\b${v.name.toLowerCase()}\\b`).test(lower)) {
      if (!best || v.name.length > best.len) best = { name: v.name, len: v.name.length };
    }
  }
  return best?.name;
}

function nodesOf(analysis: Analysis, fn?: string): string[] {
  return analysis.nodeOrder.filter((id) => !fn || analysis.nodes[id].fn === fn);
}

export function answerQuery(q: string, analysis: Analysis, activeFn?: string): Answer {
  const lower = q.toLowerCase().trim();
  const fn = findFunction(q, analysis) ?? (activeFn && activeFn !== 'top level' ? activeFn : undefined);
  const variable = findVariable(q, analysis);
  const lineMatch = lower.match(/line\s+(\d+)/);
  const wantedLine = lineMatch ? Number(lineMatch[1]) : undefined;
  const scope = nodesOf(analysis, fn);
  const fnInfo = analysis.functions.find((f) => f.name === fn);

  const base = { query: q, fn };

  if (wantedLine) {
    const near = scope
      .map((id) => analysis.nodes[id])
      .filter((n) => Math.abs(n.line - wantedLine) <= 2)
      .map((n) => n.id);
    return {
      ...base,
      view: 'flow',
      headline: `Line ${wantedLine}${fn ? ` in ${fn}()` : ''}`,
      detail: near.length
        ? 'Highlighted below. Neighbours on the same step are included so you can see the decision it belongs to.'
        : 'No node maps to that line — it may be a comment, a brace, or a multi-line expression.',
      bullets: near.map((id) => ({ text: analysis.nodes[id].label, line: analysis.nodes[id].line, nodeId: id, fn: analysis.nodes[id].fn })),
      focusNodes: near,
    };
  }

  if (/unreachable|dead code|never run|never reach/.test(lower)) {
    const dead = scope.filter((id) => analysis.nodes[id].meta?.unreachable);
    return {
      ...base,
      view: 'flow',
      headline: dead.length ? `${dead.length} unreachable step${dead.length === 1 ? '' : 's'}` : 'No dead code found',
      detail: dead.length
        ? 'These nodes have no path from the entry point — a return, throw, or loop that never breaks sits above them.'
        : 'Every statement in scope is reachable from the entry node.',
      bullets: dead.map((id) => ({ text: analysis.nodes[id].label, line: analysis.nodes[id].line, nodeId: id })),
      focusNodes: dead,
    };
  }

  if (/recurs|self.?call|cycle/.test(lower)) {
    const cyc = analysis.recursion;
    return {
      ...base,
      view: 'calls',
      headline: cyc.length ? `${cyc.length} recursive cycle${cyc.length === 1 ? '' : 's'}` : 'No recursion detected',
      detail: cyc.length
        ? 'A function reaches itself through the call graph. Traced below with the loop it forms.'
        : 'The call graph is acyclic — no function eventually calls itself.',
      bullets: cyc.map((c) => ({ text: c.join(' → ') })),
      focusNodes: [],
    };
  }

  if (/variable|assign|state|mutat|value of|holding|stored/.test(lower) || (variable && !/if|loop|branch/.test(lower))) {
    const vars = analysis.variables.filter((v) => !fn || v.fn === fn);
    const target = variable ? vars.find((v) => v.name === variable) : undefined;
    return {
      ...base,
      view: 'variables',
      headline: target
        ? `${target.name} is reassigned ${target.assignments.length} time${target.assignments.length === 1 ? '' : 's'}`
        : `${vars.length} tracked variables${fn ? ` in ${fn}()` : ''}`,
      detail: target
        ? `First written at line ${target.assignments[0]?.line ?? target.line}, read about ${target.reads} times after assignment.`
        : 'Each lane below is one variable, ordered by the line where it is first written. Dots are writes; select one to jump to it.',
      bullets: (target ? [target] : vars).slice(0, 10).map((v) => ({
        text: `${v.name} — written ${v.assignments.length}× at line${v.assignments.length === 1 ? '' : 's'} ${v.assignments.map((a) => a.line).join(', ') || v.line}`,
        line: v.assignments[0]?.line ?? v.line,
        fn: v.fn,
      })),
      focusNodes: (target?.assignments ?? []).map((a) => {
        return analysis.nodeOrder.find((id) => analysis.nodes[id].line === a.line && analysis.nodes[id].fn === (target?.fn ?? fn));
      }).filter((x): x is string => Boolean(x)),
    };
  }

  if (/call graph|who calls|depend|invoke|called by|coupling/.test(lower)) {
    const callers = analysis.calls.filter((c) => fn && c.callee.split('.').pop() === fn).map((c) => c.fn);
    const f = fnInfo;
    return {
      ...base,
      view: 'calls',
      headline: fn ? `${fn}() is called by ${new Set(callers).size} function${new Set(callers).size === 1 ? '' : 's'}` : 'Call graph',
      detail: fn
        ? `${fn}() calls ${new Set(f?.calls ?? []).size} target${new Set(f?.calls ?? []).size === 1 ? '' : 's'} and is reached from ${new Set(callers).size} call site${new Set(callers).size === 1 ? '' : 's'}.`
        : 'Arrows follow real call sites inside the script. Dashed nodes are external libraries.',
      bullets: [
        ...(f?.calls ?? []).map((c) => ({ text: `${fn} → ${c}`, fn })),
        ...callers.map((c) => ({ text: `${c} → ${fn}`, fn: c })),
      ].slice(0, 12),
      focusNodes: [],
    };
  }

  if (/loop|iterat|repeat|for each|each item|while/.test(lower)) {
    const loops = scope.filter((id) => analysis.nodes[id].kind === 'loop');
    return {
      ...base,
      view: 'conditions',
      headline: loops.length ? `${loops.length} loop${loops.length === 1 ? '' : 's'}${fn ? ` in ${fn}()` : ''}` : 'No loops in scope',
      detail: loops.length
        ? 'Loops are the only places the flow graph travels backwards. The dashed violet edges below mark each repeat.'
        : 'This scope runs straight through with no repetition.',
      bullets: loops.map((id) => ({ text: analysis.nodes[id].label, line: analysis.nodes[id].line, nodeId: id, fn: analysis.nodes[id].fn })),
      focusNodes: loops,
    };
  }

  if (/if|condit|branch|decision|check|guard|else|compare|threshold/.test(lower)) {
    const conds = analysis.conditions.filter((c) => !fn || c.fn === fn);
    return {
      ...base,
      view: 'conditions',
      headline: `${conds.length} decision point${conds.length === 1 ? '' : 's'}${fn ? ` in ${fn}()` : ''}`,
      detail: 'Every branch the script can take, with the operator it tests and where it leads. Conjunctions are split, because `&&` is really two decisions.',
      bullets: conds.slice(0, 12).map((c) => ({
        text: `${c.expr}  ·  ${c.operator}`,
        line: c.line,
        nodeId: c.nodeId,
        fn: c.fn,
      })),
      focusNodes: conds.map((c) => c.nodeId),
    };
  }

  if (/return|exit|throw|error|fail|guard/.test(lower)) {
    const exits = scope.filter((id) => ['return', 'throw', 'exit'].includes(analysis.nodes[id].kind));
    return {
      ...base,
      view: 'flow',
      headline: `${exits.length} exit point${exits.length === 1 ? '' : 's'}${fn ? ` in ${fn}()` : ''}`,
      detail: 'Exits are where control leaves this scope. Highlighted below with the path that reaches each one.',
      bullets: exits.map((id) => ({ text: analysis.nodes[id].label, line: analysis.nodes[id].line, nodeId: id })),
      focusNodes: exits,
    };
  }

  if (/complex|risk|health|quality|maintain|test|hard|smell/.test(lower)) {
    const hot = [...analysis.functions].filter((f) => f.defined).sort((a, b) => b.complexity - a.complexity).slice(0, 4);
    return {
      ...base,
      view: 'overview',
      headline: `Health ${analysis.metrics.health}/100 · ${analysis.issues.length} finding${analysis.issues.length === 1 ? '' : 's'}`,
      detail: `Total cyclomatic complexity is ${analysis.metrics.complexity} across ${analysis.metrics.functions} function${analysis.metrics.functions === 1 ? '' : 's'}. The graph needs ${analysis.metrics.decisions} decisions to describe every path.`,
      bullets: hot.map((f) => ({ text: `${f.name}() — complexity ${f.complexity}, nesting ${f.maxNesting}`, line: f.line, fn: f.name })),
      focusNodes: [],
    };
  }

  if (/run|trace|execut|walk|path|step through|flow of|happens/.test(lower)) {
    return {
      ...base,
      view: 'trace',
      headline: fn ? `Tracing ${fn}()` : 'Trace the script',
      detail: 'Pick a branch at every decision and the execution path redraws. Steps appear in the order the interpreter would hit them.',
      bullets: [],
      focusNodes: [],
    };
  }

  if (/summar|overview|what does|explain|describe|tell me about|understand/.test(lower)) {
    const steps = analysis.narrative.find((n) => n.fn === (fn ?? 'top level'))?.steps ?? [];
    return {
      ...base,
      view: 'flow',
      headline: fn ? `${fn}() explained` : 'What this script does',
      detail: steps[0]?.text ?? 'Read the flow below: each card is one executable step, arrows are control transfer.',
      bullets: steps.slice(1, 9).map((s) => ({ text: s.text, line: s.line, nodeId: s.nodeId })),
      focusNodes: steps.map((s) => s.nodeId).filter((x): x is string => Boolean(x)),
    };
  }

  // Fuzzy fallback: match tokens against node labels and conditions.
  const toks = tokens(q);
  const matches = scope.filter((id) => {
    const n = analysis.nodes[id];
    const hay = `${n.label} ${n.kind}`.toLowerCase();
    return toks.some((t) => hay.includes(t));
  });
  if (matches.length) {
    return {
      ...base,
      view: 'flow',
      headline: `${matches.length} matching step${matches.length === 1 ? '' : 's'}`,
      detail: `Matched "${toks.join(' ')}" against step text. Highlighted in the flow graph${fn ? ` for ${fn}()` : ''}.`,
      bullets: matches.slice(0, 8).map((id) => ({ text: analysis.nodes[id].label, line: analysis.nodes[id].line, nodeId: id })),
      focusNodes: matches,
    };
  }

  return {
    ...base,
    view: 'flow',
    headline: 'Here is the whole picture',
    detail: `I could not map that to a specific construct. ${analysis.metrics.nodes} steps, ${analysis.metrics.decisions} decisions, ${analysis.metrics.functions} functions. Try "show the conditions", "where does it loop", "trace priceOrder", or a variable name.`,
    bullets: [],
    focusNodes: [],
  };
}

export const SUGGESTIONS = [
  'Explain this script',
  'Show every condition',
  'Where does it loop?',
  'Trace the main function',
  'Any unreachable code?',
  'How complex is it?',
  'Show the call graph',
  'Which variables change?',
];
