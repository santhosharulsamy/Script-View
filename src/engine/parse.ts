/**
 * A forgiving, language-tolerant structural parser.
 *
 * It does not try to be a real compiler. It finds function spans, then walks
 * braces to recover nested statements (if / else / loops / switch / try...).
 * That is enough to build an accurate control-flow graph for typical
 * JavaScript / TypeScript / Java / Go / Rust / C-like code.
 */

export type StmtKind =
  | 'if'
  | 'while'
  | 'for'
  | 'do'
  | 'switch'
  | 'try'
  | 'return'
  | 'throw'
  | 'break'
  | 'continue'
  | 'simple';

export interface CaseClause {
  label: string;
  line: number;
  body: Stmt[];
}

export interface Stmt {
  kind: StmtKind;
  header: string;
  line: number;
  body?: Stmt[];
  elseBody?: Stmt[];
  cases?: CaseClause[];
  catchBody?: Stmt[];
  finallyBody?: Stmt[];
  cond?: string;
  loopKind?: 'while' | 'for' | 'do' | 'foreach';
}

export interface Span {
  start: number;
  end: number;
}

export interface FunctionDef {
  name: string;
  params: string[];
  line: number;
  endLine: number;
  headerStart: number;
  bodyStart: number;
  bodyEnd: number;
}

export interface ParsedFunction {
  def: FunctionDef;
  body: Stmt[];
}

export interface ParsedScript {
  language: string;
  lines: number;
  masked: string;
  clean: string;
  functions: ParsedFunction[];
  topLevel: Stmt[];
  unsupported?: string;
}

const CONTROL = new Set([
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'default',
  'try',
  'catch',
  'finally',
  'return',
  'throw',
  'break',
  'continue',
  'function',
  'const',
  'let',
  'var',
  'new',
  'typeof',
  'await',
  'async',
  'delete',
  'void',
  'in',
  'of',
  'instanceof',
  'super',
  'this',
  'class',
  'constructor',
  'match',
  'with',
  'elif',
  'def',
  'lambda',
]);

const MAX_SOURCE = 400_000;

export function stripComments(src: string): string {
  const out = src.split('');
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') {
        out[i] = ' ';
        i++;
      }
      continue;
    }
    if (c === '/' && d === '*') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] !== '\n') out[i] = ' ';
        i++;
      }
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      i++;
      while (i < src.length) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    i++;
  }
  return out.join('');
}

export function maskSource(src: string): string {
  const out = src.split('');
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') {
        out[i] = ' ';
        i++;
      }
      continue;
    }
    if (c === '/' && d === '*') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] !== '\n') out[i] = ' ';
        i++;
      }
      if (i < src.length) {
        out[i] = ' ';
        out[i + 1] = ' ';
      }
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      out[i] = ' ';
      i++;
      while (i < src.length) {
        if (src[i] === '\\') {
          out[i] = ' ';
          if (i + 1 < src.length) out[i + 1] = ' ';
          i += 2;
          continue;
        }
        if (src[i] === q) {
          out[i] = ' ';
          i++;
          break;
        }
        if (src[i] !== '\n') out[i] = ' ';
        i++;
      }
      continue;
    }
    i++;
  }
  return out.join('');
}

export function detectLanguage(src: string): { name: string; supported: boolean } {
  const t = stripComments(src);
  if (/^\s*(def\s+\w+\s*\(|class\s+\w+.*:\s*$)/m.test(t) && !/[{}]/.test(t)) {
    return { name: 'Python', supported: false };
  }
  if (/\bfunc\s+(\([^)]*\)\s*)?\w+\s*\(/.test(t)) return { name: 'Go', supported: true };
  if (/\bfn\s+\w+\s*[(<]/.test(t)) return { name: 'Rust', supported: true };
  if (/\b(int|void|String|boolean|double|float|long)\s+\w+\s*\(/.test(t) && /\bclass\b/.test(t)) {
    return { name: 'Java / C#', supported: true };
  }
  if (/\binterface\s+\w+/.test(t) || /:\s*(string|number|boolean)\b/.test(t) || /\bas\s+\w+/.test(t)) {
    return { name: 'TypeScript', supported: true };
  }
  if (/\binclude\s*</.test(t) || /#include/.test(t)) return { name: 'C / C++', supported: true };
  if (/#include|#define/.test(t)) return { name: 'C', supported: true };
  return { name: 'JavaScript', supported: true };
}

function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function labelize(s: string): string {
  return collapse(s.replace(/[;{]\s*$/, '')).replace(/\s*\{\s*$/, '');
}

function findClose(m: string, open: number): number {
  let depth = 0;
  for (let i = open; i < m.length; i++) {
    const ch = m[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitParams(raw: string): string[] {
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
  return parts
    .map((p) =>
      collapse(
        p
          .replace(/^\s*(readonly|public|private|protected|final|in|out|ref)\s+/, '')
          .split(/[:=]/)[0]
          .replace(/^\u2026*$/, '')
          .replace(/\.\.\./g, '')
          .trim(),
      ),
    )
    .filter((p) => p && !p.startsWith('.') && p.length < 40);
}

function extractParens(text: string): string | undefined {
  const start = text.indexOf('(');
  if (start === -1) return undefined;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') {
      depth--;
      if (depth === 0) return collapse(text.slice(start + 1, i));
    }
  }
  return undefined;
}

/** Text after the first balanced (...) group. */
function tailAfterParens(text: string): string {
  const start = text.indexOf('(');
  if (start === -1) return '';
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') {
      depth--;
      if (depth === 0) return collapse(text.slice(i + 1));
    }
  }
  return '';
}

function isExpressionBrace(header: string): boolean {
  const h = header.trimEnd();
  return (
    /=$/.test(h) ||
    /[,(:]$/.test(h) ||
    /=>$/.test(h) ||
    /^\s*(return|yield)\b/.test(h) ||
    /^\s*new\b/.test(h)
  );
}

class Parser {
  constructor(
    private m: string,
    private c: string,
    private exclude: Span[],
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

  private startsWithWord(pos: number, word: string): boolean {
    return this.wordAt(pos) === word;
  }

  private matchBrace(open: number): number {
    return findClose(this.m, open);
  }

  readBlock(i: number, end: number): { body: Stmt[]; pos: number } {
    const close = this.matchBrace(i);
    const bodyEnd = close === -1 ? end : close;
    const body = this.parseSeq(i + 1, bodyEnd);
    return { body, pos: close === -1 ? end : close + 1 };
  }

  parseSeq(start: number, end: number): Stmt[] {
    const out: Stmt[] = [];
    let pos = start;
    let guard = 0;
    while (pos < end && guard++ < 20000) {
      pos = this.skip(pos, end);
      if (pos >= end) break;
      if (this.m[pos] === ';') {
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

  readStatement(pos: number, end: number): { stmt: Stmt | null; pos: number } {
    const start = pos;
    let depth = 0;
    let term: ';' | '{' | '}' | 'eof' = 'eof';
    let hEnd = end;
    let i = pos;
    while (i < end) {
      const ch = this.m[i];
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      else if (depth === 0 && (ch === ';' || ch === '{' || ch === '}')) {
        hEnd = i;
        term = ch;
        break;
      }
      i++;
    }
    if (i >= end) {
      hEnd = end;
      term = 'eof';
      i = end;
    }

    let header = this.c.slice(start, hEnd);

    if (term === '{' && isExpressionBrace(header)) {
      const close = this.matchBrace(i);
      let j = close === -1 ? end : close + 1;
      let d2 = 0;
      while (j < end) {
        const ch = this.m[j];
        if (ch === '(' || ch === '[') d2++;
        else if (ch === ')' || ch === ']') d2 = Math.max(0, d2 - 1);
        else if (d2 === 0 && (ch === ';' || ch === '}')) break;
        j++;
      }
      header = this.c.slice(start, j);
      i = j;
      term = this.m[j] === ';' ? ';' : this.m[j] === '}' ? '}' : 'eof';
    }

    const norm = collapse(header);
    const line = this.lineOf(start);
    const word = (norm.match(/^([A-Za-z_$][\w$]*)/) || [])[1]?.toLowerCase() ?? '';
    let next = term === ';' ? i + 1 : term === '}' ? i + 1 : end;

    if (!norm) return { stmt: null, pos: next };

    if (word === 'if') {
      const cond = extractParens(norm.slice(2)) ?? norm;
      let body: Stmt[] = [];
      let after = next;
      if (term === '{') {
        const b = this.readBlock(i, end);
        body = b.body;
        after = b.pos;
      } else {
        const tail = tailAfterParens(norm.slice(2));
        if (tail) body = [this.simple(tail, line)];
        else if (term === ';' && next < end) {
          const r = this.readStatement(next, end);
          if (r.stmt) {
            body = [r.stmt];
            after = r.pos;
          }
        }
      }
      let elseBody: Stmt[] | undefined;
      let p = this.skip(after, end);
      if (this.startsWithWord(p, 'else')) {
        p = this.skip(p + 4, end);
        if (this.m[p] === '{') {
          const b = this.readBlock(p, end);
          elseBody = b.body;
          after = b.pos;
        } else {
          const r = this.readStatement(p, end);
          if (r.stmt) {
            elseBody = [r.stmt];
            after = r.pos;
          }
        }
      }
      return {
        stmt: { kind: 'if', header: labelize(norm), line, body, elseBody, cond },
        pos: after,
      };
    }

    if (word === 'while' || word === 'for') {
      const cond = extractParens(norm.slice(word.length)) ?? 'true';
      let body: Stmt[] = [];
      let after = next;
      if (term === '{') {
        const b = this.readBlock(i, end);
        body = b.body;
        after = b.pos;
      } else if (term === ';') {
        const tail = tailAfterParens(norm.slice(word.length));
        if (tail) body = [this.simple(tail, line)];
      }
      const isForEach = word === 'for' && /\b(of|in|range)\b/.test(cond);
      const kind: StmtKind = word === 'while' ? 'while' : 'for';
      return {
        stmt: {
          kind,
          header: labelize(norm),
          line,
          body,
          cond,
          loopKind: isForEach ? 'foreach' : word === 'for' ? 'for' : 'while',
        },
        pos: after,
      };
    }

    if (word === 'do') {
      let body: Stmt[] = [];
      let after = next;
      let cond = 'true';
      if (term === '{') {
        const b = this.readBlock(i, end);
        body = b.body;
        after = b.pos;
      }
      const p = this.skip(after, end);
      if (this.startsWithWord(p, 'while')) {
        let j = p;
        let d = 0;
        while (j < end) {
          const ch = this.m[j];
          if (ch === '(') d++;
          else if (ch === ')') {
            d--;
            if (d === 0) {
              j++;
              break;
            }
          }
          j++;
        }
        const headerText = this.c.slice(p, j);
        cond = extractParens(headerText) ?? 'true';
        after = j;
        if (this.m[j] === ';') after++;
      }
      return {
        stmt: { kind: 'do', header: 'do', line, body, cond, loopKind: 'do' },
        pos: after,
      };
    }

    if (word === 'switch') {
      const cond = extractParens(norm.slice(6)) ?? norm;
      let cases: CaseClause[] = [];
      let after = next;
      if (term === '{') {
        const close = this.matchBrace(i);
        const bodyEnd = close === -1 ? end : close;
        cases = this.parseCases(i + 1, bodyEnd);
        after = close === -1 ? end : close + 1;
      }
      return { stmt: { kind: 'switch', header: labelize(norm), line, cases, cond }, pos: after };
    }

    if (word === 'try' && term === '{') {
      const b = this.readBlock(i, end);
      let after = b.pos;
      let catchBody: Stmt[] | undefined;
      let finallyBody: Stmt[] | undefined;
      let p = this.skip(after, end);
      if (this.startsWithWord(p, 'catch')) {
        p = this.skip(p + 5, end);
        if (this.m[p] === '(') {
          let d = 0;
          while (p < end) {
            if (this.m[p] === '(') d++;
            else if (this.m[p] === ')') {
              d--;
              if (d === 0) {
                p++;
                break;
              }
            }
            p++;
          }
        }
        p = this.skip(p, end);
        if (this.m[p] === '{') {
          const cb = this.readBlock(p, end);
          catchBody = cb.body;
          after = cb.pos;
        }
      }
      p = this.skip(after, end);
      if (this.startsWithWord(p, 'finally')) {
        p = this.skip(p + 7, end);
        if (this.m[p] === '{') {
          const fb = this.readBlock(p, end);
          finallyBody = fb.body;
          after = fb.pos;
        }
      }
      return { stmt: { kind: 'try', header: 'try', line, body: b.body, catchBody, finallyBody }, pos: after };
    }

    if (word === 'return' || word === 'throw' || word === 'break' || word === 'continue') {
      return {
        stmt: {
          kind: word as StmtKind,
          header: labelize(norm),
          line,
          cond: norm.slice(word.length).trim() || undefined,
        },
        pos: next,
      };
    }

    return { stmt: this.simple(norm, line), pos: next };
  }

  simple(text: string, line: number): Stmt {
    return { kind: 'simple', header: labelize(text), line };
  }

  private parseCases(start: number, end: number): CaseClause[] {
    const clauses: CaseClause[] = [];
    let current: CaseClause | null = null;
    let bodyStart = start;
    let depth = 0;
    let i = start;
    while (i < end) {
      const ch = this.m[i];
      if (ch === '{' || ch === '(' || ch === '[') depth++;
      else if (ch === '}' || ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      if (depth === 0 && (ch === 'c' || ch === 'd')) {
        const w = this.wordAt(i);
        const boundary = (() => {
          let p = i - 1;
          while (p >= start && /\s/.test(this.m[p])) p--;
          return p < start || '{;}:\n'.includes(this.m[p]);
        })();
        if ((w === 'case' || w === 'default') && boundary) {
          let j = i;
          let d2 = 0;
          while (j < end) {
            const c2 = this.m[j];
            if (c2 === '(' || c2 === '[' || c2 === '{') d2++;
            else if (c2 === ')' || c2 === ']' || c2 === '}') {
              if (d2 === 0) break;
              d2--;
            } else if (d2 === 0 && c2 === ':') break;
            j++;
          }
          if (j < end && this.m[j] === ':') {
            if (current) {
              current.body = this.parseSeq(bodyStart, i);
              clauses.push(current);
            }
            current = { label: collapse(this.c.slice(i, j)), line: this.lineOf(i), body: [] };
            bodyStart = j + 1;
            i = j + 1;
            depth = 0;
            continue;
          }
        }
      }
      i++;
    }
    if (current) {
      current.body = this.parseSeq(bodyStart, end);
      clauses.push(current);
    }
    return clauses;
  }
}

interface RawFn extends FunctionDef {
  headerEnd: number;
}

function collectFunctions(masked: string): RawFn[] {
  const patterns: RegExp[] = [
    /\b(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^()]*)\)\s*(?::[^{;]*)?\{/g,
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\s*[A-Za-z_$\s]*)?\(([^()]*)\)\s*(?::[^=;{]*)?=>\s*\{/g,
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\s*\(([^()]*)\)\s*(?::[^{;]*)?\{/g,
    /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(([^()]*)\)[^{;\n]*\{/g,
    /\bfn\s+([A-Za-z_]\w*)\s*\(([^()]*)\)[^{;\n]*\{/g,
    /^\s*(?:(?:public|private|protected|static|async|final|synchronized)\s+)*([A-Za-z_$][\w$]*)\s*\(([^()]*)\)\s*(?::\s*[^{;]+)?\{/gm,
  ];

  const found: RawFn[] = [];
  const seen = new Set<number>();

  for (const re of patterns) {
    re.lastIndex = 0;
    let mt: RegExpExecArray | null;
    let guard = 0;
    while ((mt = re.exec(masked)) && guard++ < 2000) {
      const name = mt[1];
      if (!name || CONTROL.has(name.toLowerCase())) continue;
      const braceIdx = masked.indexOf('{', mt.index + mt[0].length - 1);
      if (braceIdx === -1) continue;
      const braceOffset = mt[0].lastIndexOf('{');
      if (braceOffset === -1) continue;
      const open = mt.index + braceOffset;
      if (open !== braceIdx && Math.abs(open - braceIdx) > 2) {
        // header and brace disagree; trust the match
      }
      const close = findClose(masked, open);
      if (close === -1) continue;
      if (seen.has(open)) continue;
      seen.add(open);
      const lineStarts = new Array<number>();
      for (let i = 0; i < masked.length; i++) if (masked[i] === '\n') lineStarts.push(i);
      const lineAt = (idx: number) => {
        let lo = 0;
        let hi = lineStarts.length - 1;
        let ans = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (lineStarts[mid] < idx) {
            ans = mid + 1;
            lo = mid + 1;
          } else hi = mid - 1;
        }
        return ans + 1;
      };
      found.push({
        name,
        params: splitParams(mt[2] ?? ''),
        line: lineAt(mt.index),
        endLine: lineAt(close),
        headerStart: mt.index,
        headerEnd: open,
        bodyStart: open + 1,
        bodyEnd: close,
      });
    }
  }

  found.sort((a, b) => a.bodyStart - b.bodyStart || b.bodyEnd - a.bodyEnd);
  const kept: RawFn[] = [];
  for (const f of found) {
    const dup = kept.find(
      (k) =>
        (k.name === f.name && Math.abs(k.bodyStart - f.bodyStart) < 3) ||
        (f.bodyStart >= k.bodyStart && f.bodyEnd <= k.bodyEnd && k.name === f.name),
    );
    if (!dup) kept.push(f);
  }
  return kept;
}

export function parseScript(source: string): ParsedScript {
  const src = source.length > MAX_SOURCE ? source.slice(0, MAX_SOURCE) : source;
  const masked = maskSource(src);
  const clean = stripComments(src);
  const lang = detectLanguage(src);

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

  const rawFns = collectFunctions(masked);
  const allSpans: Span[] = rawFns.map((f) => ({ start: f.headerStart, end: f.bodyEnd + 1 }));

  const functions: ParsedFunction[] = rawFns.map((def) => {
    const nested = allSpans.filter((s) => s.start >= def.bodyStart && s.start < def.bodyEnd);
    const parser = new Parser(masked, clean, nested, lineOf);
    const body = parser.parseSeq(def.bodyStart, def.bodyEnd);
    return { def, body };
  });

  const topParser = new Parser(masked, clean, allSpans, lineOf);
  const topLevel = topParser.parseSeq(0, src.length);

  return {
    language: lang.name,
    lines: lineStarts.length,
    masked,
    clean,
    functions,
    topLevel,
    unsupported: lang.supported
      ? undefined
      : 'This build analyzes brace-delimited languages (JavaScript, TypeScript, Go, Java, C#, C/C++). Python uses indentation — paste a braced script for now.',
  };
}

export { collapse };
