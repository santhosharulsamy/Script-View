import { useEffect, useMemo, useRef } from 'react';

interface Props {
  code: string;
  fileName?: string;
  onChange: (next: string) => void;
  activeLines: Set<number>;
  selectedLine: number | null;
  onSelectLine: (line: number) => void;
  readOnly?: boolean;
}

const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case',
  'default', 'break', 'continue', 'try', 'catch', 'finally', 'throw', 'new', 'class', 'async', 'await',
  'import', 'from', 'export', 'typeof', 'instanceof', 'in', 'of', 'delete', 'void', 'true', 'false',
  'null', 'undefined', 'this', 'super', 'extends', 'implements', 'public', 'private', 'protected',
  'static', 'readonly', 'interface', 'type', 'enum', 'func', 'fn', 'struct', 'package', 'range',
]);

const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|([A-Za-z_$][\w$]*)/g;

function tokenizeLine(line: string, key: number) {
  const out: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  TOKEN_RE.lastIndex = 0;
  let i = 0;
  while ((m = TOKEN_RE.exec(line))) {
    if (m.index > last) out.push(line.slice(last, m.index));
    const [full, comment, str, num, ident] = m;
    if (comment) out.push(<span key={`${key}-c-${i}`} className="tok-comment">{full}</span>);
    else if (str) out.push(<span key={`${key}-s-${i}`} className="tok-string">{full}</span>);
    else if (num) out.push(<span key={`${key}-n-${i}`} className="tok-number">{full}</span>);
    else if (ident) {
      if (KEYWORDS.has(ident)) out.push(<span key={`${key}-k-${i}`} className="tok-keyword">{full}</span>);
      else if (/^[A-Z][A-Za-z0-9_$]*$/.test(ident)) out.push(<span key={`${key}-t-${i}`} className="tok-type">{full}</span>);
      else out.push(<span key={`${key}-i-${i}`} className="tok-ident">{full}</span>);
    }
    last = m.index + full.length;
    i++;
  }
  if (last < line.length) out.push(line.slice(last));
  if (!out.length) out.push(' ');
  return out;
}

export default function CodeEditor({ code, fileName, onChange, activeLines, selectedLine, onSelectLine, readOnly }: Props) {
  const lines = useMemo(() => code.split('\n'), [code]);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!selectedLine || !scrollRef.current) return;
    const el = scrollRef.current.querySelector<HTMLElement>(`.gutter-num:nth-child(${selectedLine})`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [selectedLine]);

  const longest = useMemo(() => lines.reduce((a, l) => Math.max(a, l.length), 40), [lines]);
  const contentWidth = Math.min(1400, Math.max(420, longest * 7.55 + 40));
  const lineHeight = 22;

  return (
    <div className="editor">
      <div className="editor-head">
        <span className="dot dot-red" />
        <span className="dot dot-amber" />
        <span className="dot dot-green" />
        <span className="editor-title">{fileName ? fileName.split('/').pop() : 'script'}</span>
        <span className="editor-meta">{lines.length} lines</span>
      </div>
      <div className="editor-scroll" ref={scrollRef}>
        <div className="editor-inner" style={{ width: contentWidth + 56 }}>
          <div className="editor-gutter" ref={gutterRef}>
            {lines.map((_, i) => {
              const line = i + 1;
              return (
                <button
                  key={line}
                  className={`gutter-num ${activeLines.has(line) ? 'is-active' : ''} ${
                    selectedLine === line ? 'is-selected' : ''
                  }`}
                  style={{ height: lineHeight }}
                  onClick={() => onSelectLine(line)}
                >
                  {line}
                </button>
              );
            })}
          </div>
          <div className="editor-code" style={{ height: lines.length * lineHeight + 24 }}>
            <div className="editor-highlight" aria-hidden>
              {lines.map((line, i) => {
                const n = i + 1;
                return (
                  <div
                    key={n}
                    className={`code-line ${activeLines.has(n) ? 'is-active' : ''} ${
                      selectedLine === n ? 'is-selected' : ''
                    }`}
                    style={{ height: lineHeight }}
                  >
                    {tokenizeLine(line, n)}
                  </div>
                );
              })}
            </div>
            <textarea
              className="editor-input"
              value={code}
              readOnly={readOnly}
              spellCheck={false}
              wrap="off"
              autoCorrect="off"
              autoCapitalize="off"
              onChange={(e) => onChange(e.target.value)}
              style={{ height: lines.length * lineHeight + 24, width: contentWidth }}
              aria-label="Script source"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
