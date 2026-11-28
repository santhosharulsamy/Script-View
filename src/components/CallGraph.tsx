import { useMemo } from 'react';
import { layoutCalls } from '../engine/layout';
import type { Analysis } from '../engine/types';

interface Props {
  analysis: Analysis;
  activeFn?: string;
  onSelectFunction: (name: string) => void;
}

export default function CallGraph({ analysis, activeFn, onSelectFunction }: Props) {
  const layout = useMemo(() => layoutCalls(analysis), [analysis]);
  const nodeMap = useMemo(() => new Map(layout.nodes.map((n) => [n.id, n])), [layout]);

  return (
    <div className="callgraph">
      <div className="callgraph-stage">
        <div className="callgraph-legend">
          <span><i className="lg lg-fn" /> function</span>
          <span><i className="lg lg-ext" /> external</span>
          <span><i className="lg lg-rec" /> recursive cycle</span>
        </div>
        <svg viewBox={`0 0 ${layout.width} ${layout.height}`} className="callgraph-svg">
          <defs>
            <marker id="callarrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,1 L9,5 L0,9 z" fill="#4b5f80" />
            </marker>
            <marker id="callarrow-rec" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,1 L9,5 L0,9 z" fill="#fb7185" />
            </marker>
            <radialGradient id="fnglow">
              <stop offset="0%" stopColor="rgba(110,231,255,0.28)" />
              <stop offset="100%" stopColor="rgba(110,231,255,0)" />
            </radialGradient>
          </defs>

          {layout.edges.map((e, i) => {
            const a = nodeMap.get(e.from);
            const b = nodeMap.get(e.to);
            if (!a || !b) return null;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len = Math.hypot(dx, dy) || 1;
            const ux = dx / len;
            const uy = dy / len;
            const r1 = a.external ? 24 : 38;
            const r2 = b.external ? 24 : 38;
            const sx = a.x + ux * r1;
            const sy = a.y + uy * r1;
            const ex = b.x - ux * r2;
            const ey = b.y - uy * r2;
            const bend = (i % 2 === 0 ? 1 : -1) * Math.min(60, 20 + len * 0.08);
            const mx = (sx + ex) / 2 - uy * bend;
            const my = (sy + ey) / 2 + ux * bend;
            const isActive = activeFn && (e.from === activeFn || e.to === activeFn);
            return (
              <path
                key={`${e.from}-${e.to}`}
                d={`M${sx},${sy} Q${mx},${my} ${ex},${ey}`}
                className={`call-edge ${e.recursive ? 'is-recursive' : ''} ${isActive ? 'is-active' : ''}`}
                markerEnd={e.recursive ? 'url(#callarrow-rec)' : 'url(#callarrow)'}
              />
            );
          })}

          {layout.nodes.map((n) => {
            const isActive = activeFn === n.name;
            const heat = Math.min(1, (n.complexity - 1) / 9);
            const label = n.name.length > 13 ? n.name.slice(0, 12) + '…' : n.name;
            const pillW = Math.max(58, Math.min(132, label.length * 6.9 + 22));
            return (
              <g
                key={n.id}
                className={`call-node ${n.external ? 'is-external' : ''} ${isActive ? 'is-active' : ''}`}
                transform={`translate(${n.x},${n.y})`}
                onClick={() => !n.external && onSelectFunction(n.name)}
              >
                <g className="call-node-inner">
                  {isActive && !n.external && <circle r={62} fill="url(#fnglow)" />}
                  {n.external ? (
                    <>
                      <rect x={-pillW / 2} y={-15} width={pillW} height={30} rx={15} className="call-node-ring" />
                      <text className="call-node-name" textAnchor="middle" dy={4}>
                        {label}
                      </text>
                    </>
                  ) : (
                    <>
                      <circle r={40} className="call-node-ring" />
                      <circle
                        r={36}
                        className="call-node-fill"
                        style={{ fill: `hsla(${190 - heat * 130}, 85%, 62%, ${0.13 + heat * 0.22})` }}
                      />
                      <text className="call-node-name" textAnchor="middle" dy={-3}>
                        {label}
                      </text>
                      <text className="call-node-sub" textAnchor="middle" dy={13}>
                        {n.complexity > 1 ? `c${n.complexity}` : 'fn'}
                      </text>
                    </>
                  )}
                </g>
              </g>
            );
          })}
        </svg>
        <p className="callgraph-hint">Click a function to make it the active scope. Node brightness tracks complexity.</p>
      </div>
    </div>
  );
}
