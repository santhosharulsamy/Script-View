import { isDelugeSource, parseDeluge } from './deluge';
import { parseScript, type CaseClause, type ParsedFunction, type Stmt } from './parse';
import type {
  Analysis,
  CFGEdge,
  CFGNode,
  CallInfo,
  ConditionInfo,
  EdgeKind,
  FunctionInfo,
  Issue,
  Metrics,
  NarrativeStep,
  NodeKind,
  VariableInfo,
} from './types';

interface Pending {
  node: string;
  label?: string;
  kind?: EdgeKind;
}

interface LoopCtx {
  continueTarget: string;
  breaks: string[];
}

const MAX_LABEL = 74;

function short(text: string, max = MAX_LABEL): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function unquote(text: string): string {
  return text.trim();
}

export function splitAnd(cond: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < cond.length; i++) {
    const ch = cond[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    if (depth === 0 && cond.slice(i, i + 2) === '&&') {
      parts.push(cur);
      cur = '';
      i++;
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => unquote(p.replace(/^\((.*)\)$/s, '$1'))).filter(Boolean);
}

/** Find an operator that sits outside every bracket, so `a && (b === c)` reports `&&`. */
function topLevelOperator(expr: string, ops: string[]): { op: string; idx: number } | null {
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    if (depth !== 0) continue;
    for (const op of ops) {
      if (expr.startsWith(op, i)) return { op, idx: i };
    }
  }
  return null;
}

function detectOperator(expr: string): { op: string; operands: string[] } {
  // Low precedence first: the operator a reader sees as "the" operator.
  const groups = [
    ['||'],
    ['&&'],
    ['===', '!==', '==', '!=', '>=', '<=', '>', '<', 'instanceof', ' in '],
  ];
  for (const ops of groups) {
    const hit = topLevelOperator(expr, ops);
    if (hit && hit.idx > 0) {
      const left = unquote(expr.slice(0, hit.idx).replace(/^\(+|\)+$/g, ''));
      const right = unquote(expr.slice(hit.idx + hit.op.length).replace(/^\(+|\)+$/g, ''));
      return { op: hit.op.trim(), operands: [left, right].filter(Boolean) };
    }
  }
  if (expr.trim().startsWith('!')) return { op: '!', operands: [unquote(expr.trim().slice(1))] };
  return { op: 'truthy', operands: [unquote(expr)] };
}

class Builder {
  nodes: Record<string, CFGNode> = {};
  edges: CFGEdge[] = [];
  conditions: ConditionInfo[] = [];
  order: string[] = [];
  private seq = 0;
  private edgeSeq = 0;
  private loopStack: LoopCtx[] = [];

  private prefix: string;

  constructor(private fnName: string) {
    this.prefix = fnName.replace(/[^A-Za-z0-9]/g, '_');
  }

  node(kind: NodeKind, label: string, line: number, meta?: CFGNode['meta']): CFGNode {
    const id = `${this.prefix}:n${++this.seq}`;
    const n: CFGNode = {
      id,
      kind,
      label,
      line,
      fn: this.fnName,
      order: this.order.length,
      meta,
    };
    this.nodes[id] = n;
    this.order.push(id);
    return n;
  }

  link(from: string, to: string, label?: string, kind: EdgeKind = 'normal', back = false): void {
    if (from === to) return;
    const existing = this.edges.find((e) => e.from === from && e.to === to && e.label === label);
    if (existing) return;
    this.edges.push({
      id: `${this.prefix}:e${++this.edgeSeq}`,
      from,
      to,
      label,
      kind,
      back,
    });
  }

  linkMany(pending: Pending[], to: string): void {
    for (const p of pending) this.link(p.node, to, p.label, p.kind);
  }

  buildSeq(stmts: Stmt[], pending: Pending[]): Pending[] {
    let rest = pending;
    for (const stmt of stmts) {
      rest = this.buildStmt(stmt, rest);
    }
    return rest;
  }

  private stmtKind(text: string): { kind: NodeKind; label: string } {
    const t = text.trim();
    if (
      /^(const|let|var|final|val|auto)\s/.test(t) ||
      /(?<![=!<>+\-*/])=(?!=)/.test(t) ||
      /:=/.test(t) ||
      /(\+=|-=|\*=|\/=|%=|\+\+|--)\s*;?$/.test(t) ||
      /^[A-Za-z_$][\w$.\[\]'\"]*\s*(\+=|-=|\*=|\/=|\+\+|--)/.test(t)
    ) {
      return { kind: 'assign', label: short(t) };
    }
    if (/^(await\s+)?(new\s+)?[A-Za-z_$][\w$.]*\s*\(/.test(t) || /\)\s*\.\w+\(/.test(t)) {
      return { kind: 'call', label: short(t) };
    }
    return { kind: 'stmt', label: short(t) };
  }

  private buildStmt(stmt: Stmt, pending: Pending[]): Pending[] {
    if (!stmt.header && stmt.kind === 'simple') return pending;

    if (stmt.kind === 'simple') {
      const { kind, label } = this.stmtKind(stmt.header);
      const n = this.node(kind, label, stmt.line);
      this.linkMany(pending, n.id);
      return [{ node: n.id }];
    }

    if (stmt.kind === 'if') {
      const parts = splitAnd(stmt.cond || stmt.header.replace(/^if\s*/, ''));
      let lastId = '';
      let prevId = '';
      for (let i = 0; i < parts.length; i++) {
        const n = this.node('cond', `${i === 0 ? 'if' : 'and'} ${short(parts[i], 60)}`, stmt.line, {
          expr: parts[i],
          index: i,
        });
        if (prevId) this.link(prevId, n.id, 'yes', 'true');
        else this.linkMany(pending, n.id);
        prevId = n.id;
        lastId = n.id;
        const { op, operands } = detectOperator(parts[i]);
        this.conditions.push({
          id: `c${this.conditions.length + 1}`,
          nodeId: n.id,
          fn: this.fnName,
          line: stmt.line,
          expr: parts[i],
          operator: op,
          operands,
        });
      }
      const falseExits: Pending[] = parts.map((_, i) => ({
        node: this.order[this.order.length - parts.length + i],
        label: 'no',
        kind: 'false' as EdgeKind,
      }));
      const thenExits = this.buildSeq(stmt.body ?? [], [{ node: lastId, label: 'yes', kind: 'true' }]);
      const elseExits = stmt.elseBody?.length
        ? this.buildSeq(stmt.elseBody, falseExits)
        : falseExits;
      return [...thenExits, ...elseExits];
    }

    if (stmt.kind === 'while' || stmt.kind === 'for' || stmt.kind === 'do') {
      const isFor = stmt.kind === 'for';
      const condText = stmt.cond || 'true';
      const headerLabel = isFor
        ? `for ${short(stmt.header.replace(/^for\s*/, ''), 62)}`
        : `while ${short(condText, 58)}`;
      const n = this.node('loop', headerLabel, stmt.line, {
        cond: condText,
        loopKind: stmt.loopKind ?? 'while',
      });
      this.linkMany(pending, n.id);
      {
        const { op, operands } = detectOperator(condText);
        const loopOp =
          stmt.loopKind === 'foreach' ? 'each' : stmt.kind === 'for' ? 'for' : stmt.kind === 'do' ? 'do' : 'while';
        this.conditions.push({
          id: `c${this.conditions.length + 1}`,
          nodeId: n.id,
          fn: this.fnName,
          line: stmt.line,
          expr: condText,
          operator: loopOp,
          operands,
        });
        void op;
      }
      const after = this.node('merge', '', stmt.line, { afterLoop: true });
      const ctx: LoopCtx = { continueTarget: n.id, breaks: [] };
      this.loopStack.push(ctx);
      let exits: Pending[];
      if (stmt.kind === 'do') {
        const bodyEntry = this.node('merge', '', stmt.line, { afterLoop: false });
        this.linkMany(pending, bodyEntry.id);
        exits = this.buildSeq(stmt.body ?? [], [{ node: bodyEntry.id }]);
        for (const e of exits) this.link(e.node, n.id, e.label, e.kind);
        this.link(n.id, bodyEntry.id, 'yes', 'true', true);
      } else {
        exits = this.buildSeq(stmt.body ?? [], [{ node: n.id, label: 'yes', kind: 'true' }]);
        for (const e of exits) if (e.node !== n.id) this.link(e.node, n.id, e.label, 'loop', true);
      }
      this.loopStack.pop();
      for (const b of ctx.breaks) this.link(b, after.id, '', 'break');
      this.link(n.id, after.id, 'no', 'false');
      void exits;
      return [{ node: after.id }];
    }

    if (stmt.kind === 'switch') {
      const n = this.node('cond', `switch ${short(stmt.cond ?? '', 58)}`, stmt.line, {
        expr: stmt.cond ?? '',
        switch: true,
      });
      this.linkMany(pending, n.id);
      this.conditions.push({
        id: `c${this.conditions.length + 1}`,
        nodeId: n.id,
        fn: this.fnName,
        line: stmt.line,
        expr: stmt.cond ?? '',
        operator: 'switch',
        operands: [stmt.cond ?? ''],
      });
      const after = this.node('merge', '', stmt.line, { afterSwitch: true });
      const ctx: LoopCtx = { continueTarget: this.loopStack[this.loopStack.length - 1]?.continueTarget ?? n.id, breaks: [] };
      this.loopStack.push(ctx);
      let prevExits: Pending[] = [];
      for (const clause of stmt.cases ?? []) {
        const caseNode = this.node('case', short(clause.label, 44), clause.line);
        this.link(n.id, caseNode.id, clause.label.replace(/^case\s*/, '').replace(/:$/, ''), 'true');
        const incoming: Pending[] = [...prevExits, { node: caseNode.id }];
        prevExits = this.buildSeq(clause.body, incoming);
      }
      this.loopStack.pop();
      for (const e of prevExits) this.link(e.node, after.id, e.label, e.kind);
      for (const b of ctx.breaks) this.link(b, after.id, '', 'break');
      this.link(n.id, after.id, 'no match', 'false');
      return [{ node: after.id }];
    }

    if (stmt.kind === 'try') {
      const n = this.node('try', 'try', stmt.line);
      this.linkMany(pending, n.id);
      const bodyExits = this.buildSeq(stmt.body ?? [], [{ node: n.id }]);
      let catchExits: Pending[] = [];
      if (stmt.catchBody) {
        const c = this.node('catch', 'catch error', stmt.line);
        this.link(n.id, c.id, 'throws', 'false');
        catchExits = this.buildSeq(stmt.catchBody, [{ node: c.id }]);
      }
      let tail: Pending[] = [...bodyExits, ...catchExits];
      if (stmt.finallyBody) {
        const f = this.node('finally', 'finally', stmt.line);
        for (const e of tail) this.link(e.node, f.id, e.label, e.kind);
        tail = this.buildSeq(stmt.finallyBody, [{ node: f.id }]);
      }
      const after = this.node('merge', '', stmt.line, { afterTry: true });
      for (const e of tail) this.link(e.node, after.id, e.label, e.kind);
      return [{ node: after.id }];
    }

    if (stmt.kind === 'return' || stmt.kind === 'throw') {
      const n = this.node(stmt.kind, short(stmt.header, 66), stmt.line);
      this.linkMany(pending, n.id);
      // Control leaves the function here, so nothing after this falls through.
      return [];
    }

    if (stmt.kind === 'break' || stmt.kind === 'continue') {
      const ctx = this.loopStack[this.loopStack.length - 1];
      const n = this.node(stmt.kind, stmt.kind, stmt.line);
      this.linkMany(pending, n.id);
      if (ctx) {
        if (stmt.kind === 'break') ctx.breaks.push(n.id);
        else this.link(n.id, ctx.continueTarget, '', 'continue', true);
      }
      return [];
    }

    return pending;
  }
}

function walkStatementLines(params: {
  stmts: Stmt[];
  depth: number;
  steps: NarrativeStep[];
  nodeIdByLine?: Map<number, string>;
  nodesByLine: Map<number, string>;
}): void {
  const { stmts, depth, steps, nodesByLine } = params;
  for (const stmt of stmts) {
    const nid = nodesByLine.get(stmt.line);
    if (stmt.kind === 'if') {
      steps.push({
        depth,
        text: `Checks whether ${humanize(stmt.cond || 'the condition holds')}.`,
        line: stmt.line,
        nodeId: nid,
      });
      if (stmt.body?.length) {
        steps.push({ depth: depth + 1, text: 'If yes:', line: stmt.line, nodeId: nid });
        walkStatementLines({ ...params, stmts: stmt.body, depth: depth + 2 });
      }
      if (stmt.elseBody?.length) {
        steps.push({ depth: depth + 1, text: 'Otherwise:', line: stmt.line, nodeId: nid });
        walkStatementLines({ ...params, stmts: stmt.elseBody, depth: depth + 2 });
      }
      continue;
    }
    if (stmt.kind === 'while' || stmt.kind === 'for' || stmt.kind === 'do') {
      const isEach = /\bof\b|\bin\b|range/.test(stmt.cond || '');
      steps.push({
        depth,
        text: isEach
          ? `Repeats the block once for each item (${humanize(stmt.cond || '')}).`
          : `Repeats the block while ${humanize(stmt.cond || 'the condition holds')}${stmt.kind === 'do' ? ' — at least once' : ''}.`,
        line: stmt.line,
        nodeId: nid,
      });
      walkStatementLines({ ...params, stmts: stmt.body ?? [], depth: depth + 1 });
      continue;
    }
    if (stmt.kind === 'switch') {
      steps.push({
        depth,
        text: `Branches on ${humanize(stmt.cond || 'the value')} across ${stmt.cases?.length ?? 0} case${(stmt.cases?.length ?? 0) === 1 ? '' : 's'}.`,
        line: stmt.line,
        nodeId: nid,
      });
      for (const c of stmt.cases ?? []) {
        steps.push({ depth: depth + 1, text: `${c.label}:`, line: c.line });
        walkStatementLines({ ...params, stmts: c.body, depth: depth + 2 });
      }
      continue;
    }
    if (stmt.kind === 'try') {
      steps.push({ depth, text: 'Runs the protected block and recovers if it throws.', line: stmt.line, nodeId: nid });
      walkStatementLines({ ...params, stmts: stmt.body ?? [], depth: depth + 1 });
      if (stmt.catchBody?.length) {
        steps.push({ depth: depth + 1, text: 'If it throws:', line: stmt.line });
        walkStatementLines({ ...params, stmts: stmt.catchBody, depth: depth + 2 });
      }
      if (stmt.finallyBody?.length) {
        steps.push({ depth: depth + 1, text: 'Always afterwards:', line: stmt.line });
        walkStatementLines({ ...params, stmts: stmt.finallyBody, depth: depth + 2 });
      }
      continue;
    }
    if (stmt.kind === 'return' || stmt.kind === 'throw') {
      const val = stmt.cond ? ` ${humanize(stmt.cond)}` : '';
      steps.push({
        depth,
        text: `${stmt.kind === 'return' ? 'Returns' : 'Throws'}${val}.`,
        line: stmt.line,
        nodeId: nid,
      });
      continue;
    }
    if (stmt.kind === 'break' || stmt.kind === 'continue') {
      steps.push({ depth, text: stmt.kind === 'break' ? 'Exits the loop.' : 'Skips to the next iteration.', line: stmt.line });
      continue;
    }
    steps.push({ depth, text: describeSimple(stmt.header), line: stmt.line, nodeId: nid });
  }
}

function describeSimple(header: string): string {
  const t = header.trim().replace(/\s+·\s+[A-Za-z][A-Za-z ]*$/, '');
  const log = t.match(/^info\s+(.+)$/s);
  if (log) return `Logs ${humanize(log[1])}.`;
  const decl = t.match(/^(?:const|let|var|final|val)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(.+)$/);
  if (decl) return `Sets ${decl[1]} to ${humanize(decl[2])}.`;
  const assign = t.match(/^([A-Za-z_$][\w$.[\]'"]*)\s*(=|\+=|-=|\*=|\/=)\s*(.+)$/);
  if (assign) {
    const verb = assign[2] === '=' ? 'Sets' : `${assign[2] === '+=' ? 'Adds to' : assign[2] === '-=' ? 'Subtracts from' : 'Updates'}`;
    return `${verb} ${assign[1]}${assign[2] === '=' ? ' to ' : ' by '}${humanize(assign[3])}.`;
  }
  const call = t.match(/^((?:await\s+)?(?:new\s+)?[A-Za-z_$][\w$.]*)\s*\((.*)\)$/);
  if (call) return `Calls ${call[1].replace(/^await\s+/, '')}()${call[2].trim() ? ` with ${humanize(call[2])}` : ''}.`;
  if (/^console\.log/.test(t)) return `Logs ${humanize(t.replace(/^console\.log\s*\(/, '').replace(/\)$/, ''))}.`;
  if (/^(i|j|k)\+\+$/.test(t)) return `Advances the counter (${t}).`;
  return `Runs ${humanize(t)}.`;
}

function humanize(expr: string): string {
  const e = expr.replace(/\s+/g, ' ').trim().replace(/;$/, '');
  if (!e) return 'it';
  if (/^[A-Za-z_$][\w$.]*$/.test(e)) return e;
  const map: [RegExp, (m: RegExpMatchArray) => string][] = [
    [/^(.+?)\s*(===|==)\s*(.+)$/, (m) => `${humanize(m[1])} is equal to ${humanize(m[3])}`],
    [/^(.+?)\s*(!==|!=)\s*(.+)$/, (m) => `${humanize(m[1])} is not ${humanize(m[3])}`],
    [/^(.+?)\s*>=\s*(.+)$/, (m) => `${humanize(m[1])} is at least ${humanize(m[2])}`],
    [/^(.+?)\s*<=\s*(.+)$/, (m) => `${humanize(m[1])} is at most ${humanize(m[2])}`],
    [/^(.+?)\s*>\s*(.+)$/, (m) => `${humanize(m[1])} is greater than ${humanize(m[2])}`],
    [/^(.+?)\s*<\s*(.+)$/, (m) => `${humanize(m[1])} is less than ${humanize(m[2])}`],
    [/^(.+?)\s*&&\s*(.+)$/, (m) => `${humanize(m[1])} and ${humanize(m[2])}`],
    [/^(.+?)\s*\|\|\s*(.+)$/, (m) => `${humanize(m[1])} or ${humanize(m[2])}`],
    [/^!\s*(.+)$/, (m) => `not ${humanize(m[1])}`],
    [/^(.+?)\s*\+\s*(.+)$/, (m) => `${humanize(m[1])} plus ${humanize(m[2])}`],
    [/^(.+?)\s*\.\s*(.+)$/, (m) => `${m[1]}'s ${m[2]}`],
  ];
  for (const [re, fn] of map) {
    const m = e.match(re);
    if (m) return fn(m);
  }
  return e.length > 60 ? e.slice(0, 59) + '…' : e;
}

function countNesting(stmts: Stmt[], depth = 0): number {
  let max = depth;
  for (const s of stmts) {
    const nested = s.body ?? [];
    const childDepth = s.kind === 'simple' ? depth : depth + 1;
    max = Math.max(max, countNesting(nested, childDepth));
    if (s.elseBody?.length) max = Math.max(max, countNesting(s.elseBody, depth + 1));
    for (const c of s.cases ?? []) max = Math.max(max, countNesting(c.body, depth + 1));
    if (s.catchBody?.length) max = Math.max(max, countNesting(s.catchBody, depth + 1));
  }
  return max;
}

function collectConditions(stmts: Stmt[]): number {
  let count = 0;
  for (const s of stmts) {
    if (s.kind === 'if') count += splitAnd(s.cond ?? '').length;
    if (s.kind === 'while' || s.kind === 'for' || s.kind === 'do') count += 1;
    if (s.kind === 'switch') count += Math.max(1, s.cases?.length ?? 0);
    if (s.kind === 'try' && s.catchBody) count += 1;
    count += collectConditions(s.body ?? []);
    count += collectConditions(s.elseBody ?? []);
    for (const c of s.cases ?? []) count += collectConditions(c.body);
    count += collectConditions(s.catchBody ?? []);
    count += collectConditions(s.finallyBody ?? []);
  }
  return count;
}

/** Index just past the quoted run at `start`, where `src[start]` is the quote. */
function quoteEnd(src: string, start: number): number {
  const quote = src[start];
  for (let i = start + 1; i < src.length; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === quote) return i + 1;
  }
  return src.length;
}

/** Index of the `}` closing the `{` at `open`, ignoring braces inside strings. */
function braceEnd(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      i = quoteEnd(src, i) - 1;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

/**
 * Blank the inside of quoted strings, so a name that only appears in a message
 * or a map key is not counted as a read. A `${…}` interpolation in a template
 * literal is real code and stays visible.
 */
function maskQuoted(src: string): string {
  const out = src.split('');
  const blank = (from: number, to: number) => {
    for (let k = Math.max(0, from); k < to && k < out.length; k++) {
      if (out[k] !== '\n') out[k] = ' ';
    }
  };
  let i = 0;
  while (i < src.length) {
    const quote = src[i];
    if (quote !== '"' && quote !== "'" && quote !== '`') {
      i++;
      continue;
    }
    let segment = i;
    let j = i + 1;
    while (j < src.length) {
      if (src[j] === '\\') {
        j += 2;
        continue;
      }
      if (quote === '`' && src[j] === '$' && src[j + 1] === '{') {
        blank(segment, j + 1);
        const end = braceEnd(src, j + 1);
        if (end < 0) {
          j = src.length;
          break;
        }
        j = end + 1;
        segment = j;
        continue;
      }
      if (src[j] === quote) break;
      j++;
    }
    blank(segment, Math.min(j, src.length));
    i = Math.min(j + 1, src.length);
  }
  return out.join('');
}

function extractVariables(
  text: string,
  params: string[],
  fnName: string,
  lineOfOffset: (offset: number) => number,
  typedDecl = false,
): VariableInfo[] {
  const map = new Map<string, VariableInfo>();
  const add = (name: string, line: number, expr: string, isParam = false) => {
    if (!name || /^(if|for|while|switch|return|function|const|let|var|new|typeof|else|catch|try)$/.test(name)) return;
    let v = map.get(name);
    if (!v) {
      v = { name, fn: fnName, line, assignments: [], reads: 0, isParam };
      map.set(name, v);
    }
    v.assignments.push({ line, expr: short(expr, 54) });
    v.line = Math.min(v.line, line);
  };

  for (const p of params) add(p, 1, 'parameter', true);

  const declWords = typedDecl
    ? 'const|let|var|final|val|auto|map|list|collection|date|datetime|string|int|long|double|decimal|bool|boolean|any|file|json'
    : 'const|let|var|final|val|auto';
  const declRe = new RegExp(`\\b(?:${declWords})\\s+([A-Za-z_$][\\w$]*)\\s*(?::[^=;\\n]+)?=\\s*([^;\\n]*)`, 'g');
  let m: RegExpExecArray | null;
  while ((m = declRe.exec(text))) {
    add(m[1], lineOfOffset(m.index), m[2]);
  }
  const assignRe = /(?:^|[;{}\n])\s*([A-Za-z_$][\w$]*)\s*(?:\+\+|--|\+=|-=|\*=|\/=|=(?!=))\s*([^;\n]*)/g;
  while ((m = assignRe.exec(text))) {
    add(m[1], lineOfOffset(m.index + m[0].indexOf(m[1])), m[2]);
  }
  // Count reads in code only: a name repeated inside a string is not a read.
  // `$` is part of an identifier here, so `\b` would miss a name like `$el`.
  const code = maskQuoted(text);
  for (const v of map.values()) {
    const name = v.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const uses = code.match(new RegExp(`(?<![\\w$])${name}(?![\\w$])`, 'g'))?.length ?? 0;
    // A parameter's declaration is not a write in the body, so it must not cancel a read.
    const writes = v.assignments.length - (v.isParam ? 1 : 0);
    v.reads = Math.max(0, uses - writes);
    v.assignments.sort((a, b) => a.line - b.line);
    const deduped = v.assignments.filter((a, i) => i === 0 || a.line !== v.assignments[i - 1].line);
    v.assignments = deduped;
  }
  return [...map.values()].sort((a, b) => a.line - b.line);
}

function extractCalls(text: string, fnName: string, lineOfOffset: (o: number) => number): CallInfo[] {
  const out: CallInfo[] = [];
  const re = /((?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const callee = m[1];
    const before = text.slice(Math.max(0, m.index - 12), m.index);
    if (/function\s*$/.test(before) || /\bnew\s+$/.test(before)) {
      if (!/\bnew\s+$/.test(before)) continue;
    }
    const base = callee.split('.').pop() ?? callee;
    if (/^(if|for|while|switch|catch|return|function|typeof|await|super|this|constructor)$/.test(base)) continue;
    if (base === fnName && /^\s*$/.test(before)) continue;
    out.push({ fn: fnName, callee, line: lineOfOffset(m.index) });
  }
  return out;
}

function detectRecursion(functions: FunctionInfo[], calls: CallInfo[]): string[][] {
  const names = new Set(functions.map((f) => f.name));
  const adj = new Map<string, Set<string>>();
  for (const f of functions) adj.set(f.name, new Set());
  for (const c of calls) {
    const base = c.callee.split('.').pop() ?? c.callee;
    if (names.has(base) && adj.has(c.fn)) adj.get(c.fn)!.add(base);
  }
  const cycles: string[][] = [];
  const seen = new Set<string>();
  const visit = (start: string, node: string, path: string[], depth: number) => {
    if (depth > 8) return;
    for (const next of adj.get(node) ?? []) {
      if (next === start && path.length >= 1) {
        const key = [...path].sort().join('>');
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push([...path, next]);
        }
        continue;
      }
      if (path.includes(next)) continue;
      visit(start, next, [...path, next], depth + 1);
    }
  };
  for (const f of functions) visit(f.name, f.name, [f.name], 0);
  return cycles;
}

function bfsReach(entry: string, edges: CFGEdge[]): Set<string> {
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from)!.push(e.to);
  }
  const seen = new Set<string>([entry]);
  const queue = [entry];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const next of adj.get(cur) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

export function analyze(source: string): Analysis {
  const parsed = isDelugeSource(source) ? parseDeluge(source) : parseScript(source);
  const builder = new Builder('top level');

  const functions: FunctionInfo[] = [];
  const narrative: { fn: string; steps: NarrativeStep[] }[] = [];
  const allVars: VariableInfo[] = [];
  const allCalls: CallInfo[] = [];
  const lineOffset = (offset: number) => {
    let count = 1;
    for (let i = 0; i < offset && i < parsed.clean.length; i++) if (parsed.clean[i] === '\n') count++;
    return count;
  };

  if (parsed.topLevel.length) {
    const entry = builder.node('entry', 'top level', 1);
    const exit = builder.node('exit', 'end', parsed.lines);
    const rest = builder.buildSeq(parsed.topLevel, [{ node: entry.id }]);
    for (const p of rest) builder.link(p.node, exit.id, '', 'return');
    for (const id of builder.order) {
      if (builder.nodes[id].kind === 'return' || builder.nodes[id].kind === 'throw') {
        builder.link(id, exit.id, '', 'return');
      }
    }
    functions.push({
      id: 'fn:top level',
      name: 'top level',
      params: [],
      line: 1,
      endLine: parsed.lines,
      entryId: entry.id,
      exitId: exit.id,
      nodeIds: [...builder.order],
      complexity: 1 + collectConditions(parsed.topLevel),
      maxNesting: countNesting(parsed.topLevel),
      calls: [],
      defined: false,
      order: 0,
    });
    narrative.push({
      fn: 'top level',
      steps: [{ depth: 0, text: 'Script entry point — runs from the first line down.', line: 1, nodeId: entry.id }],
    });
  }

  for (const pf of parsed.functions) {
    const fnName = pf.def.name;
    const local = new Builder(fnName);
    const entry = local.node('entry', `${fnName}(${pf.def.params.join(', ')})`, pf.def.line);
    const exit = local.node('exit', 'end', pf.def.endLine);
    const nested = pf.body.some((s) => s.kind === 'simple' && /=>|function\s/.test(s.header));
    void nested;
    const rest = local.buildSeq(pf.body, [{ node: entry.id }]);
    for (const p of rest) local.link(p.node, exit.id, '', 'return');
    for (const id of local.order) {
      if (local.nodes[id].kind === 'return' || local.nodes[id].kind === 'throw') {
        local.link(id, exit.id, '', 'return');
      }
    }

    Object.assign(builder.nodes, local.nodes);
    builder.edges.push(...local.edges);
    builder.order.push(...local.order);
    builder.conditions.push(...local.conditions);

    const complexity = 1 + collectConditions(pf.body);
    const fnInfo: FunctionInfo = {
      id: `fn:${fnName}`,
      name: fnName,
      params: pf.def.params,
      line: pf.def.line,
      endLine: pf.def.endLine,
      entryId: entry.id,
      exitId: exit.id,
      nodeIds: local.order,
      complexity,
      maxNesting: countNesting(pf.body),
      calls: [],
      defined: true,
      order: functions.length,
    };
    functions.push(fnInfo);

    const bodyText = source.slice(pf.def.bodyStart, pf.def.bodyEnd);
    const lineOfOffset = (offset: number) => {
      const abs = pf.def.bodyStart + offset;
      let count = 1;
      for (let i = 0; i < abs && i < parsed.clean.length; i++) if (parsed.clean[i] === '\n') count++;
      return count;
    };
    const vars = extractVariables(
      parsed.clean.slice(pf.def.bodyStart, pf.def.bodyEnd),
      pf.def.params,
      fnName,
      lineOfOffset,
      parsed.language === 'Deluge',
    );
    allVars.push(...vars);
    const calls = extractCalls(parsed.clean.slice(pf.def.bodyStart, pf.def.bodyEnd), fnName, lineOfOffset);
    allCalls.push(...calls.filter((c) => !vars.some((v) => v.name === c.callee)));
    fnInfo.calls = calls.map((c) => c.callee);

    const nodesByLine = new Map<number, string>();
    for (const id of local.order) {
      const n = local.nodes[id];
      if (!nodesByLine.has(n.line) && (n.kind === 'cond' || n.kind === 'loop' || n.kind === 'case')) {
        nodesByLine.set(n.line, id);
      }
    }
    const steps: NarrativeStep[] = [
      {
        depth: 0,
        text: `${fnName}() takes ${pf.def.params.length ? pf.def.params.join(', ') : 'no arguments'} and runs ${pf.body.length} top-level step${pf.body.length === 1 ? '' : 's'}.`,
        line: pf.def.line,
        nodeId: entry.id,
      },
    ];
    walkStatementLines({ stmts: pf.body, depth: 1, steps, nodesByLine });
    narrative.push({ fn: fnName, steps });
    void bodyText;
  }

  const nodes = builder.nodes;
  const edges = builder.edges.filter((e) => nodes[e.from] && nodes[e.to]);
  const nodeOrder = builder.order;

  // Internal call edges + reachability
  const fnNames = new Set(functions.map((f) => f.name));
  for (const c of allCalls) {
    const base = c.callee.split('.').pop() ?? c.callee;
    if (fnNames.has(base)) {
      const caller = functions.find((f) => f.name === c.fn);
      const target = functions.find((f) => f.name === base);
      if (caller && target && !caller.calls.includes(base)) caller.calls.push(base);
    }
  }

  let unreachable = 0;
  for (const f of functions) {
    const reach = bfsReach(f.entryId, edges);
    for (const id of nodeOrder) {
      const n = nodes[id];
      if (n.fn !== f.name) continue;
      if (n.kind === 'merge') continue;
      if (!reach.has(id)) {
        n.meta = { ...(n.meta ?? {}), unreachable: true };
        unreachable++;
      }
    }
  }

  const nonLoopConds = builder.conditions.filter((c) => !['each', 'for', 'while', 'do'].includes(c.operator));
  const decisions = nonLoopConds.length > 0 ? nonLoopConds.length : functions.reduce((a, f) => a + f.complexity - 1, 0);
  const loops = nodeOrder.filter((id) => nodes[id].kind === 'loop').length;
  const returns = nodeOrder.filter((id) => nodes[id].kind === 'return').length;
  const maxNesting = functions.reduce((a, f) => Math.max(a, f.maxNesting), 0);
  const complexity = Math.max(...functions.map((f) => f.complexity), 1);

  const issues: Issue[] = [];
  for (const f of functions) {
    if (!f.defined) continue;
    if (f.complexity >= 10) {
      issues.push({
        severity: 'high',
        title: `${f.name}() has ${f.complexity} independent paths`,
        detail: `Cyclomatic complexity ${f.complexity} — hard to test exhaustively. Consider extracting guarded steps into helpers.`,
        fn: f.name,
        line: f.line,
      });
    } else if (f.complexity >= 6) {
      issues.push({
        severity: 'medium',
        title: `${f.name}() branches ${f.complexity} ways`,
        detail: `Above the comfortable range. Each extra branch is another path a reviewer has to hold in their head.`,
        fn: f.name,
        line: f.line,
      });
    }
    if (f.maxNesting >= 4) {
      issues.push({
        severity: 'medium',
        title: `${f.name}() nests ${f.maxNesting} levels deep`,
        detail: 'Deep nesting hides the happy path. Early returns usually flatten this.',
        fn: f.name,
        line: f.line,
      });
    }
    if (f.endLine - f.line > 45) {
      issues.push({
        severity: 'low',
        title: `${f.name}() spans ${f.endLine - f.line} lines`,
        detail: 'Long bodies tend to mix concerns.',
        fn: f.name,
        line: f.line,
      });
    }
    if (f.params.length > 4) {
      issues.push({
        severity: 'low',
        title: `${f.name}() takes ${f.params.length} parameters`,
        detail: 'Consider an options object to keep call sites readable.',
        fn: f.name,
        line: f.line,
      });
    }
    if (f.params.length >= 2) {
      const reads = new Set<string>();
      for (const id of f.nodeIds) {
        // The entry label is the signature, so it mentions every parameter.
        if (nodes[id]?.kind === 'entry') continue;
        const label = nodes[id]?.label ?? '';
        for (const p of f.params) {
          // `$` is part of an identifier here, so `\b` would miss a name like `$x`.
          const name = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (new RegExp(`(?<![\\w$])${name}(?![\\w$])`).test(label)) reads.add(p);
        }
      }
      const unused = f.params.filter((p) => !reads.has(p));
      if (unused.length && f.nodeIds.length > 2) {
        issues.push({
          severity: 'low',
          title: `${f.name}() never reads ${unused.join(', ')}`,
          detail: 'Parameters that are never used in the body add noise to every call site.',
          fn: f.name,
          line: f.line,
        });
      }
    }
  }
  for (const v of allVars) {
    if (!v.isParam && v.assignments.length > 0 && v.reads === 0) {
      issues.push({
        severity: 'low',
        title: `${v.name} is written but never read`,
        detail: `Assigned at line ${v.assignments[0].line} in ${v.fn}().`,
        fn: v.fn,
        line: v.assignments[0].line,
      });
    }
  }
  if (unreachable > 0) {
    issues.push({
      severity: 'medium',
      title: `${unreachable} statement${unreachable === 1 ? '' : 's'} can never run`,
      detail: 'Nothing links these steps back to an entry point — usually a return or throw above them.',
    });
  }

  const recursion = detectRecursion(functions, allCalls);
  for (const cycle of recursion) {
    issues.push({
      severity: 'low',
      title: `${cycle[0]}() calls itself recursively`,
      detail: `Cycle: ${cycle.join(' → ')}. Verify the base case terminates.`,
      fn: cycle[0],
    });
  }

  const health = Math.max(
    8,
    Math.min(
      100,
      100 -
        issues.reduce((a, i) => a + (i.severity === 'high' ? 16 : i.severity === 'medium' ? 8 : 3), 0) -
        Math.max(0, complexity - 6) * 2,
    ),
  );

  const metrics: Metrics = {
    lines: parsed.lines,
    functions: functions.filter((f) => f.defined).length,
    nodes: nodeOrder.length,
    decisions,
    loops,
    returns,
    maxNesting,
    complexity,
    unreachable,
    health,
  };

  return {
    language: parsed.language,
    source,
    functions,
    nodes,
    nodeOrder,
    edges,
    conditions: builder.conditions,
    variables: allVars,
    calls: allCalls,
    issues,
    metrics,
    narrative,
    recursion,
    unsupported: parsed.unsupported,
  };
}

export type { CaseClause, ParsedFunction };
