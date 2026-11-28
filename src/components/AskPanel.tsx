import { useState } from 'react';
import { SUGGESTIONS, type Answer } from '../engine/query';

interface Props {
  answer: Answer | null;
  onAsk: (q: string) => void;
  onPickBullet: (b: { nodeId?: string; line?: number; fn?: string }) => void;
}

export default function AskPanel({ answer, onAsk, onPickBullet }: Props) {
  const [text, setText] = useState('');

  const submit = (value: string) => {
    const q = value.trim();
    if (!q) return;
    setText('');
    onAsk(q);
  };

  return (
    <div className="ask">
      <form
        className="ask-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <span className="ask-glyph">⌕</span>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Ask anything: “why is subtotal reassigned?”"
          aria-label="Ask about the script"
        />
        <button type="submit" aria-label="Ask">
          →
        </button>
      </form>

      <div className="chips">
        {SUGGESTIONS.map((s) => (
          <button key={s} className="chip" onClick={() => submit(s)}>
            {s}
          </button>
        ))}
      </div>

      {answer ? (
        <div className="answer" key={answer.query}>
          <div className="answer-query">
            <span>you asked</span>
            <p>{answer.query}</p>
          </div>
          <h3>{answer.headline}</h3>
          <p className="answer-detail">{answer.detail}</p>
          {answer.bullets.length > 0 && (
            <ul className="answer-list">
              {answer.bullets.map((b, i) => (
                <li key={i}>
                  <button onClick={() => onPickBullet(b)}>
                    <span className="bullet-dot" />
                    <span className="bullet-text">{b.text}</span>
                    {b.line && <span className="bullet-line">L{b.line}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="answer-view">
            <span className="pulse-dot" />
            showing the {answer.view} view{answer.fn ? ` · ${answer.fn}()` : ''}
          </div>
        </div>
      ) : (
        <div className="ask-empty">
          <div className="orb" />
          <p>
            Ask about a condition, a variable, a loop, a function call — or just “explain this”. The right
            visualization is chosen automatically.
          </p>
        </div>
      )}
    </div>
  );
}
