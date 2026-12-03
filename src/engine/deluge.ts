/**
 * Deluge (Zoho) front end.
 *
 * Deluge blocks are brace-delimited like the JS/TS parser expects, but the
 * statements inside are not: loops are `for each x in y` with no parentheses,
 * and Zoho work arrives as task calls (`zoho.crm.*`, `invokeurl [...]`,
 * `thisapp.*`) plus map/list data. This module recovers the same
 * `ParsedScript` / `Stmt` shape `build.ts` already consumes, so the CFG
 * builder, trace walker and layouts stay unchanged.
 *
 * Scope is the documented Deluge subset: if/else, for each, try/catch,
 * return/throw/break/continue, info, and simple statements (assignments, task
 * calls, bracket task blocks). `while` is read only so an unexpected loop
 * cannot corrupt the rest of a block; it is not part of the supported set and
 * no sample or test relies on it.
 */

import {
  collapse,
  maskSource,
  stripComments,
  type FunctionDef,
  type ParsedFunction,
  type ParsedScript,
  type Stmt,
} from './parse';

const MAX_SOURCE = 400_000;

const DELUGE_TYPES = new Set([
  'void',
  'int',
  'long',
  'double',
  'decimal',
  'string',
  'boolean',
  'bool',
  'date',
  'datetime',
  'map',
  'list',
  'collection',
  'any',
  'file',
  'json',
]);

const KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'each',
  'while',
  'do',
  'try',
  'catch',
  'finally',
  'return',
  'throw',
  'break',
  'continue',
  'switch',
  'info',
  'new',
  'and',
  'or',
  'not',
]);

const SIGNALS: RegExp[] = [
  /(^|[^.\w])zoho\.[a-z_]/i,
  /\bfor\s+each\b[^\n{]*\bin\b/i,
  /\binvokeurl\b/i,
  /\bthisapp\s*\./i,
  /(^|[^.\w])input\.[A-Za-z_]/,
  /^\s*(?:void|int|string|boolean|bool|map|list|date|datetime|any|long|double|decimal)\s+[A-Za-z_][\w.]*\s*\([^)]*\)\s*\{/m,
];

/** At least two Deluge-only signals, so ordinary JS is never claimed as Deluge. */
export function isDelugeSource(source: string): boolean {
  const text = stripComments(source);
  let score = 0;
  for (const re of SIGNALS) if (re.test(text)) score++;
  return score >= 2;
}

function normalize(text: string): string {
  return collapse(text.replace(/[;{]\s*$/, ''));
}

/**
 * Zoho role for a statement. Labels stay product-agnostic where the source is
 * ambiguous: a call is tagged by the service it names, not by a guessed app.
 */
function zohoRole(header: string): string {
  const rules: [RegExp, string][] = [
    [/\bzoho\.crm\./i, 'CRM'],
    [/\bzoho\.creator\./i, 'Creator'],
    [/\bzoho\.desk\./i, 'Desk'],
    [/\bzoho\.(?:books|inventory|people|recruit|projects|analytics|flow|writer|sheet|show|mail|cliq|meeting)\./i, 'Zoho app'],
    [/\binvokeurl\b|\binvokeAPI\b/i, 'API'],
    [/\bsendmail\b/i, 'mail'],
    [/^\s*info\b/i, 'log'],
    [/\bzoho\.(?:current(?:date|time)|loginuser(?:id)?|adminuser|appadminuser|ispublicuser)\b/i, 'zoho var'],
    [/\bthisapp\.[A-Za-z_]\w*\s*\(/i, 'app fn'],
    [/\binput\.[A-Za-z_]\w*/i, 'input'],
    [/\b(?:Map|List)\s*\(|\.(?:put|add|get|toList|toString|size|keys|values|contains)\s*\(/i, 'data'],
    [/^\s*[A-Za-z_][\w.]*\s*=\s*\{/i, 'data'],
  ];
  for (const [re, role] of rules) if (re.test(header)) return role;
  return '';
}

/**
 * Tags keep the graph honest about what a statement touches. The body is
 * trimmed first so the role survives the builder's label cap.
 */
function withZohoTag(header: string): string {
  const role = zohoRole(header);
  if (!role) return header;
  const body = header.length > 58 ? header.slice(0, 57) + '…' : header;
  return `${body} · ${role}`;
}

function findClose(m: string, open: number): number {
  let depth = 0;
  for (let i = open; i < m.length; i++) {
    if (m[i] === '{') depth++;
    else if (m[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Returns the inner bounds so callers can read the original text. Conditions
 * must come from the unmasked source: string literals are blanked in `masked`
 * and `item.get("Quantity")` would otherwise read as `item.get( )`.
 */
function readParens(m: string, pos: number): { start: number; end: number; next: number } | null {
  if (m[pos] !== '(') return null;
  let depth = 0;
  for (let i = pos; i < m.length; i++) {
    if (m[i] === '(') depth++;
    else if (m[i] === ')') {
      depth--;
      if (depth === 0) return { start: pos + 1, end: i, next: i + 1 };
    }
  }
  return null;
}

function splitTop(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of raw) {
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') depth++;
    else if (ch === ')' || ch === ']' || ch === '}' || ch === '>') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

/** `date startDate, string owner` -> `['startDate', 'owner']`. */
function parseParams(raw: string): string[] {
  return splitTop(raw)
    .map((part) => {
      const text = collapse(part);
      if (!text) return '';
      const words = text.split(/\s+/);
      const name =
        words.length > 1 && DELUGE_TYPES.has(words[0].toLowerCase()) ? words[words.length - 1] : words[0];
      return name.replace(/[^\w$]/g, '');
    })
    .filter(Boolean);
}

interface RawDelugeFn extends FunctionDef {
  headerStart: number;
}

const FN_RE = new RegExp(
  String.raw`(?:^|[\n;}])\s*` +
    String.raw`(?:(${[...DELUGE_TYPES].join('|')})\s+)?` +
    String.raw`((?:[A-Za-z_]\w*\.)*[A-Za-z_]\w*)\s*\(([^()]*)\)\s*\{`,
  'gim',
);

function collectFunctions(
  masked: string,
  lineOf: (i: number) => number,
): { fns: RawDelugeFn[]; spans: { start: number; end: number }[] } {
  const fns: RawDelugeFn[] = [];
  const seen = new Set<number>();
  FN_RE.lastIndex = 0;
  let mt: RegExpExecArray | null;
  let guard = 0;
  while ((mt = FN_RE.exec(masked)) && guard++ < 2000) {
    const name = mt[2];
    const last = name.split('.').pop() ?? name;
    if (!name || KEYWORDS.has(name.toLowerCase()) || KEYWORDS.has(last.toLowerCase())) continue;
    const open = mt.index + mt[0].lastIndexOf('{');
    if (open < 0 || seen.has(open)) continue;
    const close = findClose(masked, open);
    if (close === -1) continue;
    seen.add(open);
    const headerStart = mt.index + Math.max(0, mt[0].search(/\S/));
    fns.push({
      name,
      params: parseParams(mt[3] ?? ''),
      line: lineOf(headerStart),
      endLine: lineOf(close),
      headerStart,
      bodyStart: open + 1,
      bodyEnd: close,
    });
  }
  fns.sort((a, b) => a.bodyStart - b.bodyStart || b.bodyEnd - a.bodyEnd);
  const kept: RawDelugeFn[] = [];
  for (const f of fns) {
    if (!kept.some((k) => f.bodyStart >= k.bodyStart && f.bodyEnd <= k.bodyEnd)) kept.push(f);
  }
  return { fns: kept, spans: kept.map((f) => ({ start: f.headerStart, end: f.bodyEnd + 1 })) };
}

class DelugeReader {
  constructor(
    private m: string,
    private c: string,
    private exclude: { start: number; end: number }[],
    private lineOf: (i: number) => number,
  ) {}

  private skip(pos: number, end: number): number {
    while (pos < end && /\s/.test(this.m[pos])) pos++;
    return pos;
  }

  private wordAt(pos: number): string {
    const mt = /^[A-Za-z_$][\w$]*/.exec(this.m.slice(pos, pos + 24));
    return mt ? mt[0] : '';
  }

  private atWord(pos: number, word: string): boolean {
    return this.wordAt(pos).toLowerCase() === word;
  }

  private block(open: number, end: number): { body: Stmt[]; pos: number } {
    const close = findClose(this.m, open);
    const bodyEnd = close === -1 ? end : close;
    return { body: this.parseSeq(open + 1, bodyEnd), pos: close === -1 ? end : close + 1 };
  }

  parseSeq(start: number, end: number): Stmt[] {
    const out: Stmt[] = [];
    let pos = start;
    let guard = 0;
    while (pos < end && guard++ < 20000) {
      pos = this.skip(pos, end);
      if (pos >= end) break;
      if (this.m[pos] === ';' || this.m[pos] === '}') {
        pos++;
        continue;
      }
      const ex = this.exclude.find((s) => pos >= s.start && pos < s.end);
      if (ex) {
        pos = ex.end;
        continue;
      }
      const before = pos;
      const r = this.readStatement(pos, end);
      if (r.stmt) out.push(r.stmt);
      pos = r.pos > before ? r.pos : before + 1;
    }
    return out;
  }

  private readStatement(pos: number, end: number): { stmt: Stmt | null; pos: number } {
    const word = this.wordAt(pos).toLowerCase();
    if (word === 'if') return this.readIf(pos, end);
    if (word === 'for') return this.readForEach(pos, end);
    if (word === 'while') return this.readWhile(pos, end);
    if (word === 'try') return this.readTry(pos, end);
    if (word === 'return' || word === 'throw' || word === 'break' || word === 'continue') {
      return this.readJump(pos, end, word);
    }
    return this.readSimple(pos, end);
  }

  private readIf(pos: number, end: number): { stmt: Stmt | null; pos: number } {
    const line = this.lineOf(pos);
    let p = this.skip(pos + 2, end);
    const inner = p < end && this.m[p] === '(' ? readParens(this.m, p) : null;
    const cond = inner ? collapse(this.c.slice(inner.start, inner.end)) : '';
    let cursor = this.skip(inner ? inner.next : p, end);
    let body: Stmt[] = [];
    if (this.m[cursor] === '{') {
      const b = this.block(cursor, end);
      body = b.body;
      cursor = b.pos;
    } else {
      const r = this.readStatement(cursor, end);
      if (r.stmt) body = [r.stmt];
      cursor = r.pos;
    }

    let elseBody: Stmt[] | undefined;
    let p2 = this.skip(cursor, end);
    if (this.atWord(p2, 'else')) {
      p2 = this.skip(p2 + 4, end);
      if (this.atWord(p2, 'if')) {
        const r = this.readIf(p2, end);
        elseBody = r.stmt ? [r.stmt] : [];
        cursor = r.pos;
      } else if (this.m[p2] === '{') {
        const b = this.block(p2, end);
        elseBody = b.body;
        cursor = b.pos;
      } else {
        const r = this.readStatement(p2, end);
        if (r.stmt) elseBody = [r.stmt];
        cursor = r.pos;
      }
    }

    return { stmt: { kind: 'if', header: `if (${cond})`, line, body, elseBody, cond }, pos: cursor };
  }

  private readForEach(pos: number, end: number): { stmt: Stmt | null; pos: number } {
    const line = this.lineOf(pos);
    let p = this.skip(pos + 3, end);
    if (!this.atWord(p, 'each')) return this.readSimple(pos, end);
    p = this.skip(p + 4, end);
    let i = p;
    let depth = 0;
    while (i < end) {
      const ch = this.m[i];
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      else if (depth === 0 && (ch === '{' || ch === ';')) break;
      i++;
    }
    const iter = collapse(this.c.slice(p, i));
    let body: Stmt[] = [];
    let after = i;
    if (this.m[i] === '{') {
      const b = this.block(i, end);
      body = b.body;
      after = b.pos;
    } else if (this.m[i] === ';') after = i + 1;
    return {
      stmt: {
        kind: 'for',
        header: `for each ${iter}`,
        cond: iter,
        loopKind: 'foreach',
        line,
        body,
      },
      pos: after,
    };
  }

  private readWhile(pos: number, end: number): { stmt: Stmt | null; pos: number } {
    const line = this.lineOf(pos);
    const p = this.skip(pos + 5, end);
    const inner = p < end && this.m[p] === '(' ? readParens(this.m, p) : null;
    const cond = inner ? collapse(this.c.slice(inner.start, inner.end)) : '';
    let cursor = this.skip(inner ? inner.next : p, end);
    let body: Stmt[] = [];
    if (this.m[cursor] === '{') {
      const b = this.block(cursor, end);
      body = b.body;
      cursor = b.pos;
    }
    return {
      stmt: { kind: 'while', header: `while (${cond})`, cond, loopKind: 'while', line, body },
      pos: cursor,
    };
  }

  private readTry(pos: number, end: number): { stmt: Stmt | null; pos: number } {
    const line = this.lineOf(pos);
    let p = this.skip(pos + 3, end);
    let body: Stmt[] = [];
    if (this.m[p] === '{') {
      const b = this.block(p, end);
      body = b.body;
      p = b.pos;
    }
    let catchBody: Stmt[] | undefined;
    let p2 = this.skip(p, end);
    if (this.atWord(p2, 'catch')) {
      p2 = this.skip(p2 + 5, end);
      if (this.m[p2] === '(') {
        const inner = readParens(this.m, p2);
        if (inner) p2 = inner.next;
      }
      p2 = this.skip(p2, end);
      if (this.m[p2] === '{') {
        const b = this.block(p2, end);
        catchBody = b.body;
        p = b.pos;
      }
    }
    let finallyBody: Stmt[] | undefined;
    let p3 = this.skip(p, end);
    if (this.atWord(p3, 'finally')) {
      p3 = this.skip(p3 + 7, end);
      if (this.m[p3] === '{') {
        const b = this.block(p3, end);
        finallyBody = b.body;
        p = b.pos;
      }
    }
    return { stmt: { kind: 'try', header: 'try', line, body, catchBody, finallyBody }, pos: p };
  }

  private readJump(pos: number, end: number, word: string): { stmt: Stmt | null; pos: number } {
    const line = this.lineOf(pos);
    let i = pos;
    let depth = 0;
    while (i < end) {
      const ch = this.m[i];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      else if (ch === '}') break;
      else if (ch === ';' && depth === 0) break;
      i++;
    }
    const raw = normalize(this.c.slice(pos, i));
    const payload = raw.slice(word.length).trim();
    return {
      stmt: {
        kind: word as 'return' | 'throw' | 'break' | 'continue',
        header: raw,
        line,
        cond: payload || undefined,
      },
      pos: this.m[i] === ';' ? i + 1 : i,
    };
  }

  private readSimple(pos: number, end: number): { stmt: Stmt | null; pos: number } {
    const line = this.lineOf(pos);
    let i = pos;
    let depth = 0;
    while (i < end) {
      const ch = this.m[i];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      else if (ch === '}') {
        if (depth === 0) break;
        depth = Math.max(0, depth - 1);
      } else if (ch === ';' && depth === 0) break;
      i++;
    }
    const header = withZohoTag(normalize(this.c.slice(pos, i)));
    const after = this.m[i] === ';' ? i + 1 : i;
    if (!header) return { stmt: null, pos: after > pos ? after : pos + 1 };
    return { stmt: { kind: 'simple', header, line }, pos: after };
  }
}

export function parseDeluge(source: string): ParsedScript {
  const src = source.length > MAX_SOURCE ? source.slice(0, MAX_SOURCE) : source;
  const masked = maskSource(src);
  const clean = stripComments(src);

  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (idx: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid] <= idx) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans + 1;
  };

  const { fns, spans } = collectFunctions(masked, lineOf);

  const functions: ParsedFunction[] = fns.map((def) => {
    const nested = spans.filter((s) => s.start >= def.bodyStart && s.start < def.bodyEnd);
    const reader = new DelugeReader(masked, clean, nested, lineOf);
    return { def, body: reader.parseSeq(def.bodyStart, def.bodyEnd) };
  });

  const topLevel = new DelugeReader(masked, clean, spans, lineOf).parseSeq(0, src.length);

  return { language: 'Deluge', lines: lineStarts.length, masked, clean, functions, topLevel };
}
