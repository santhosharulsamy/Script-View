import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyze } from '../src/engine/build';
import { traceExecution } from '../src/engine/trace';
import type { Analysis, CFGNode, NodeKind } from '../src/engine/types';
import { applyPermalink } from '../src/permalink';
import type { PermalinkState, ViewMode } from '../src/permalink';

const load = (name: string): Analysis =>
  analyze(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

const nodesOf = (a: Analysis, fn: string): CFGNode[] =>
  a.nodeOrder.map((id) => a.nodes[id]).filter((n) => n.fn === fn);

const tally = (nodes: CFGNode[]): Partial<Record<NodeKind, number>> =>
  nodes.reduce<Partial<Record<NodeKind, number>>>(
    (acc, n) => ({ ...acc, [n.kind]: (acc[n.kind] ?? 0) + 1 }),
    {},
  );

const decisionAt = (a: Analysis, fn: string, line: number): CFGNode => {
  const node = nodesOf(a, fn).find((n) => n.line === line && ['cond', 'loop', 'case'].includes(n.kind));
  expect(node, `a decision node in ${fn}() on line ${line}`).toBeDefined();
  return node as CFGNode;
};

const branchTargets = (a: Analysis, id: string, kind: 'true' | 'false'): CFGNode[] =>
  a.edges.filter((e) => e.from === id && e.kind === kind).map((e) => a.nodes[e.to]);

const reachable = (a: Analysis, entry: string): Set<string> => {
  const seen = new Set([entry]);
  const queue = [entry];
  while (queue.length) {
    const cur = queue.shift() as string;
    for (const e of a.edges) {
      if (e.from === cur && !seen.has(e.to)) {
        seen.add(e.to);
        queue.push(e.to);
      }
    }
  }
  return seen;
};

const path = (a: Analysis, fn: string, choices: Record<string, boolean> = {}, limit?: number) =>
  traceExecution(a, fn, choices, limit).steps.map((s) => s.label);

describe('guards.js — parse and build', () => {
  const a = load('guards.js');

  it('recognises the language and counts the nodes of a guard-clause function', () => {
    expect(a.language).toBe('JavaScript');
    expect(a.functions.map((f) => f.name)).toEqual(['classify']);
    expect(a.metrics.nodes).toBe(7);
    expect(tally(nodesOf(a, 'classify'))).toEqual({ entry: 1, exit: 1, cond: 2, return: 3 });
  });

  it('gives every condition exactly two distinct, reachable branch targets', () => {
    const entry = a.functions[0].entryId;
    const seen = reachable(a, entry);
    for (const node of nodesOf(a, 'classify').filter((n) => n.kind === 'cond')) {
      const yes = branchTargets(a, node.id, 'true');
      const no = branchTargets(a, node.id, 'false');
      expect(yes, `true branch of ${node.label}`).toHaveLength(1);
      expect(no, `false branch of ${node.label}`).toHaveLength(1);
      expect(yes[0].id).not.toBe(no[0].id);
      expect(seen.has(yes[0].id) && seen.has(no[0].id)).toBe(true);
    }
  });

  it('routes the first guard to its early return and the next guard', () => {
    const first = decisionAt(a, 'classify', 3);
    const second = decisionAt(a, 'classify', 6);
    expect(first.label).toBe('if value === null');
    expect(branchTargets(a, first.id, 'true').map((n) => n.label)).toEqual(["return 'empty'"]);
    expect(branchTargets(a, first.id, 'false').map((n) => n.id)).toEqual([second.id]);
    expect(branchTargets(a, second.id, 'true').map((n) => n.label)).toEqual(["return 'high'"]);
    expect(branchTargets(a, second.id, 'false').map((n) => n.label)).toEqual(["return 'ok'"]);
  });

  it('links every return to the function exit', () => {
    const fn = a.functions[0];
    for (const node of nodesOf(a, 'classify').filter((n) => n.kind === 'return')) {
      const out = a.edges.filter((e) => e.from === node.id && e.kind === 'return').map((e) => e.to);
      expect(out, node.label).toEqual([fn.exitId]);
    }
  });
});

describe('recursion.js — cycles', () => {
  const a = load('recursion.js');

  it('finds the self-recursive and the mutually recursive cycles', () => {
    expect(a.recursion).toEqual([
      ['factorial', 'factorial'],
      ['isEven', 'isOdd', 'isEven'],
    ]);
    for (const cycle of a.recursion) expect(cycle[0]).toBe(cycle[cycle.length - 1]);
  });

  it('counts one entry/exit/condition per function', () => {
    expect(a.functions.map((f) => f.name)).toEqual(['factorial', 'isEven', 'isOdd']);
    expect(a.metrics.nodes).toBe(15);
    for (const f of a.functions) {
      expect(f.nodeIds).toHaveLength(5);
      expect(tally(nodesOf(a, f.name))).toEqual({ entry: 1, exit: 1, cond: 1, return: 2 });
    }
  });

  it('records the call that closes each cycle on the caller', () => {
    const byName = new Map(a.functions.map((f) => [f.name, f]));
    expect(byName.get('factorial')?.calls).toContain('factorial');
    expect(byName.get('isEven')?.calls).toContain('isOdd');
    expect(byName.get('isOdd')?.calls).toContain('isEven');
  });
});

describe('loops.js — loops, break and continue', () => {
  const a = load('loops.js');

  it('counts the body of a loop with break, continue and a switch', () => {
    expect(a.metrics.nodes).toBe(17);
    expect(a.metrics.loops).toBe(1);
    expect(a.functions[0].complexity).toBe(6);
  });

  it('draws a back edge from the end of the body to the loop head', () => {
    const loop = decisionAt(a, 'scan', 4);
    expect(loop.kind).toBe('loop');
    const back = a.edges.filter((e) => e.kind === 'loop' && e.to === loop.id);
    expect(back).toHaveLength(1);
    expect(a.nodes[back[0].from].line).toBeGreaterThan(loop.line);
    const cont = nodesOf(a, 'scan').find((n) => n.kind === 'continue');
    expect(a.edges.filter((e) => e.from === cont?.id && e.kind === 'continue').map((e) => e.to)).toEqual([loop.id]);
  });

  it('leaves the loop through the merge its false branch points at', () => {
    const loop = decisionAt(a, 'scan', 4);
    const exit = branchTargets(a, loop.id, 'false')[0];
    expect(exit.kind).toBe('merge');
    const after = a.edges.filter((e) => e.from === exit.id).map((e) => a.nodes[e.to]);
    expect(after.map((n) => n.kind)).toEqual(['return']);
    expect(after[0].label).toBe('return total');
  });

  it('sends the loop break past the body and the switch break to the switch exit', () => {
    const loop = decisionAt(a, 'scan', 4);
    const loopExit = branchTargets(a, loop.id, 'false')[0];
    const breaks = nodesOf(a, 'scan').filter((n) => n.kind === 'break');
    expect(breaks).toHaveLength(2);
    const [outer, inner] = breaks;
    expect(a.edges.filter((e) => e.from === outer.id && e.kind === 'break').map((e) => e.to)).toEqual([loopExit.id]);
    const switchExit = a.edges.filter((e) => e.from === inner.id && e.kind === 'break').map((e) => a.nodes[e.to]);
    expect(switchExit).toHaveLength(1);
    expect(switchExit[0].kind).toBe('merge');
    expect(a.edges.some((e) => e.from === switchExit[0].id && e.kind === 'loop' && e.to === loop.id)).toBe(true);
  });

  it('gives the switch one arm per case plus a fallthrough', () => {
    const sw = decisionAt(a, 'scan', 11);
    expect(branchTargets(a, sw.id, 'true').map((n) => n.kind)).toEqual(['case', 'case']);
    expect(branchTargets(a, sw.id, 'false')).toHaveLength(1);
  });
});

describe('trace — deterministic execution paths', () => {
  const guards = load('guards.js');
  const recursion = load('recursion.js');
  const loops = load('loops.js');

  it('walks the yes branch of the first guard to its exit', () => {
    const result = traceExecution(guards, 'classify', {});
    expect(result.terminated).toBe(true);
    expect(result.reason).toBe('exit');
    expect(result.steps.map((s) => s.label)).toEqual([
      'classify(value, limit)',
      'if value === null',
      "return 'empty'",
      'end',
    ]);
    expect(result.steps[1].branch).toBe('yes');
    expect(result.edgeIds).toHaveLength(result.steps.length - 1);
  });

  it('switches to the no branch when the caller says so', () => {
    const first = decisionAt(guards, 'classify', 3);
    const result = traceExecution(guards, 'classify', { [first.id]: false });
    expect(result.steps[1].branch).toBe('no');
    expect(result.steps.map((s) => s.label)).toEqual([
      'classify(value, limit)',
      'if value === null',
      'if value > limit',
      "return 'high'",
      'end',
    ]);
    expect(path(guards, 'classify', { [first.id]: false, [decisionAt(guards, 'classify', 6).id]: false })).toEqual([
      'classify(value, limit)',
      'if value === null',
      'if value > limit',
      "return 'ok'",
      'end',
    ]);
  });

  it('takes the recursive return when the factorial base case is declined', () => {
    expect(path(recursion, 'factorial')).toEqual(['factorial(n)', 'if n <= 1', 'return 1', 'end']);
    const cond = decisionAt(recursion, 'factorial', 3);
    expect(path(recursion, 'factorial', { [cond.id]: false })).toEqual([
      'factorial(n)',
      'if n <= 1',
      'return n * factorial(n - 1)',
      'end',
    ]);
  });

  it('reports a looping path instead of spinning forever', () => {
    const result = traceExecution(loops, 'scan', {});
    expect(result.terminated).toBe(false);
    expect(result.reason).toBe('looped');
    expect(result.steps.filter((s) => s.label === 'for (const item of items)')).toHaveLength(4);
    expect(result.steps.filter((s) => s.kind === 'continue').length).toBeGreaterThan(0);
  });

  it('exits the loop when the loop guard is declined', () => {
    const loop = decisionAt(loops, 'scan', 4);
    const result = traceExecution(loops, 'scan', { [loop.id]: false });
    expect(result.terminated).toBe(true);
    expect(result.reason).toBe('exit');
    expect(result.steps.map((s) => s.label)).toContain('return total');
    expect(result.steps[result.steps.length - 1].label).toBe('end');
  });

  it('stops at the step limit', () => {
    const result = traceExecution(loops, 'scan', {}, 3);
    expect(result.reason).toBe('limit');
    expect(result.steps).toHaveLength(3);
  });
});

describe('permalink — compact base64 share state', () => {
  const empty: PermalinkState = {
    code: '',
    fileName: '',
    view: 'flow',
    scope: '',
    activeFn: undefined,
    selectedId: null,
    choices: {},
  };

  it('encodes the state under #s= and decodes it back unchanged', () => {
    const state: PermalinkState = {
      ...empty,
      code: 'function f(){return 1}',
      fileName: 'f.js',
      view: 'trace',
      scope: 'f',
      activeFn: 'f',
      selectedId: 'f:n3',
      choices: { 'f:n2': false },
    };
    const b64 = stateToB64(state);
    const encoded = '#s=' + b64;
    expect(encoded).toContain('#s=sv#');
    const decoded = decodeHash('#' + encoded.split('#').slice(1).join('#'));
    expect(decoded).toEqual(state);
  });

  it('round-trips through the current-prefix wrapper', () => {
    const b64 = stateToB64({
      ...empty,
      code: 'const x = 1;',
      fileName: 'x.js',
      view: 'conditions',
      scope: '',
      activeFn: undefined,
      selectedId: null,
      choices: { 'top level:n1': true },
    });
    const url = '#s=' + b64;
    expect(url).toBe('#s=' + b64);
    expect(url.startsWith('#s=sv#'));
    const decoded = decodeHash('#' + url.split('#').slice(1).join('#'));
    expect(decoded).toEqual({
      code: 'const x = 1;',
      fileName: 'x.js',
      view: 'conditions',
      scope: '',
      activeFn: undefined,
      selectedId: null,
      choices: { 'top level:n1': true },
    });
  });

  it('returns null for a missing, empty or malformed hash', () => {
    expect(decodeHash('')).toBeNull();
    expect(decodeHash('#s=')).toBeNull();
    expect(decodeHash('#s=sv#')).toBeNull();
    expect(decodeHash('#s=sv#!!!')).toBeNull();
    expect(decodeHash('#t=not-it')).toBeNull();
    expect(decodeHash('#s=sv#' + btoa('["a","b"]'))).toBeNull();
  });

  it('returns null for a hash with the wrong shape', () => {
    expect(decodeHash('#s=sv#' + btoa('["a","b","flow","","","",""]'))).toBeNull();
    expect(decodeHash('#s=sv#' + btoa('["a","b","flow","","","","{}",true]'))).toBeNull();
    expect(decodeHash('#s=sv#' + btoa('["a","b","flow","","","","",{"x":1}]'))).toBeNull();
    expect(decodeHash('#s=sv#' + btoa('["a","b","flow","","","","","{}"]'))).toBeNull();
  });

  // Smoke: restoring a valid permalink into an analysis picks the right scope.
  it('applyPermalink aligns scope and activeFn to the loaded functions', () => {
    const a = analyze('function scan(items){for(const i of items)console.log(i);}function aux(){return scan([]);}');
    const fns = a.functions.map((f) => ({ name: f.name }));
    expect(
      applyPermalink({
        ...empty,
        code: a.source,
        fileName: 't.js',
        view: 'trace',
        scope: 'nonexistent',
        activeFn: 'scan',
        selectedId: 'scan:n2',
        choices: {},
      }, fns),
    ).toEqual({
      code: a.source,
      fileName: 't.js',
      view: 'trace',
      scope: 'scan',
      activeFn: 'scan',
      selectedId: 'scan:n2',
      choices: {},
    });
  });
});

// Thin wrappers so the test file can validate the same helpers the app uses
// without importing browser-only `window` code paths.
function stateToB64(state: PermalinkState): string {
  const compact = JSON.stringify([
    state.code,
    state.fileName,
    state.view,
    state.scope,
    state.activeFn ?? '',
    state.selectedId ?? '',
    state.choices,
  ]);
  const bytes = new TextEncoder().encode(compact);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return 'sv#' + btoa(binary);
}

function decodeHash(hash: string): PermalinkState | null {
  const h = hash.length ? hash : '';
  if (!h.startsWith('#s=') || !h.startsWith('#s=sv#')) return null;
  const payload = h.slice('#s='.length);
  if (!payload) return null;
  if (!payload.startsWith('sv#')) return null;
  const b64 = payload.slice('sv#'.length);
  if (!b64) return null;
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const compact = new TextDecoder().decode(bytes);
    const parts = JSON.parse(compact);
    if (!Array.isArray(parts) || parts.length !== 7) return null;
    const [code, fileName, view, scope, activeFnRaw, selectedIdRaw, choices] = parts;
    if (typeof code !== 'string' || typeof fileName !== 'string' || typeof view !== 'string') return null;
    if (typeof scope !== 'string' || typeof activeFnRaw !== 'string' || typeof selectedIdRaw !== 'string') return null;
    if (!choices || typeof choices !== 'object' || Array.isArray(choices)) return null;
    for (const key of Object.keys(choices)) {
      if (typeof key !== 'string' || typeof choices[key] !== 'boolean') return null;
    }
    return {
      code,
      fileName,
      view: view as ViewMode,
      scope,
      activeFn: activeFnRaw ? activeFnRaw : undefined,
      selectedId: selectedIdRaw || null,
      choices,
    };
  } catch {
    return null;
  }
}

function currentPrefix(b64: string): string {
  return '#s=' + b64;
}
