import { useCallback, useEffect, useRef, useState } from 'react';
import type { FlowLayout } from '../engine/layout';
import type { CFGEdge, CFGNode } from '../engine/types';

const KIND_ICON: Record<string, string> = {
  entry: '▶',
  exit: '■',
  cond: '◇',
  loop: '↻',
  case: '⊞',
  return: '⏎',
  throw: '⚠',
  break: '⤫',
  continue: '↦',
  assign: '=',
  call: 'ƒ',
  stmt: '·',
  merge: '·',
  try: '⚠',
  catch: '⊘',
  finally: '⌁',
};

const MARKER_COLORS: Record<string, string> = {
  normal: '#64748b',
  true: '#34d399',
  false: '#fbbf24',
  loop: '#a78bfa',
  break: '#fb7185',
  continue: '#a78bfa',
  return: '#38bdf8',
};

interface Props {
  nodes: CFGNode[];
  edges: CFGEdge[];
  layout: FlowLayout;
  focus: Set<string>;
  activeEdges: Set<string>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  label?: string;
}

export default function FlowGraph({ nodes, edges, layout, focus, activeEdges, selectedId, onSelect }: Props) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState({ x: -20, y: 0, w: layout.width, h: layout.height });
  const drag = useRef<{ x: number; y: number; startX: number; startY: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fit the widest row, but never zoom out past the point where cards stop
  // being readable — a tall graph is panned, not shrunk into illegibility.
  const fitWidth = useCallback(() => {
    const cw = size.w || 640;
    const ch = size.h || 520;
    // Reserve an equal gutter on both sides so the zoom controls in the right
    // corner never land on a card on wide screens.
    const usable = Math.max(240, cw - 96);
    const scale = Math.max(0.7, Math.min(1.15, usable / Math.max(1, layout.width)));
    const w = cw / scale;
    const h = ch / scale;
    return { x: (layout.width - w) / 2, y: -8, w, h };
  }, [size.w, size.h, layout.width]);

  useEffect(() => {
    if (size.w) setView(fitWidth());
  }, [layout.width, layout.height, size.w, size.h, fitWidth]);

  const zoom = (factor: number) => {
    setView((v) => {
      const w = Math.max(220, Math.min(layout.width * 2.5, v.w * factor));
      const h = (v.h * w) / v.w;
      return { x: v.x + (v.w - w) / 2, y: v.y + (v.h - h) / 2, w, h };
    });
  };

  const fit = () => setView(fitWidth());

  const focusNode = (id: string) => {
    const p = layout.pos[id];
    if (!p) return;
    const cw = size.w || 640;
    const ch = size.h || 520;
    const w = cw / 1.05;
    const h = ch / 1.05;
    setView({ x: p.x + p.w / 2 - w / 2, y: p.y + p.h / 2 - h / 2, w, h });
  };

  const onWheel = (e: React.WheelEvent) => {
    if (!svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const mx = (e.clientX - rect.left) / rect.width;
    const my = (e.clientY - rect.top) / rect.height;
    const factor = e.deltaY > 0 ? 1.08 : 0.925;
    setView((v) => {
      const w = Math.max(220, Math.min(layout.width * 2.5, v.w * factor));
      const h = (v.h * w) / v.w;
      return { x: v.x + (v.w - w) * mx, y: v.y + (v.h - h) * my, w, h };
    });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as Element;
    if (target.closest('[data-node]')) return;
    drag.current = { x: e.clientX, y: e.clientY, startX: view.x, startY: view.y };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const dx = ((e.clientX - drag.current.x) / rect.width) * view.w;
    const dy = ((e.clientY - drag.current.y) / rect.height) * view.h;
    setView((v) => ({ ...v, x: drag.current!.startX - dx, y: drag.current!.startY - dy }));
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  const hasFocus = focus.size > 0;
  const visible = nodes.filter((n) => layout.pos[n.id]);
  const edgeList = edges.filter((e) => layout.pos[e.from] && layout.pos[e.to]);

  return (
    <div className="flow-wrap" ref={wrapRef}>
      <svg
        ref={svgRef}
        className="flow-svg"
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
      >
        <defs>
          <linearGradient id="flowbg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgba(255,255,255,0.035)" />
            <stop offset="100%" stopColor="rgba(255,255,255,0.0)" />
          </linearGradient>
          <filter id="nodeGlow" x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="7" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          {Object.entries(MARKER_COLORS).map(([kind, color]) => (
            <marker
              key={kind}
              id={`arrow-${kind}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M0,1 L9,5 L0,9 z" fill={color} />
            </marker>
          ))}
        </defs>

        <g className="flow-edges">
          {edgeList.map((e) => {
            const routed = layout.routed.find((r) => r.edge.id === e.id);
            if (!routed) return null;
            const active = activeEdges.has(e.id);
            const dim =
              (hasFocus && !(focus.has(e.from) || focus.has(e.to))) && !active;
            return (
              <g key={e.id} className={`edge-group ${dim ? 'edge-dim' : ''}`}>
                <path
                  className={`edge edge-${e.kind} ${active ? 'edge-active' : ''} ${e.back ? 'edge-back' : ''}`}
                  d={routed.d}
                  markerEnd={`url(#arrow-${e.kind})`}
                />
                {e.label && (e.label === 'yes' || e.label === 'no' || e.label === 'throws' || e.label === 'no match') && (
                  <g>
                    <rect
                      x={routed.lx - (e.label === 'no match' ? 26 : 15)}
                      y={routed.ly - 9}
                      width={e.label === 'no match' ? 52 : 30}
                      height={18}
                      rx={9}
                      className={`edge-chip chip-${e.label.split(' ')[0]}`}
                    />
                    <text x={routed.lx} y={routed.ly + 4} className="edge-chip-text">
                      {e.label}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </g>

        <g className="flow-nodes">
          {visible.map((n) => {
            const p = layout.pos[n.id];
            const active = focus.has(n.id);
            const dim = hasFocus && !active;
            const isMerge = n.kind === 'merge';
            const unreachable = Boolean(n.meta?.unreachable);
            if (isMerge) {
              return (
                <g key={n.id} className={`merge-dot ${dim ? 'edge-dim' : ''}`}>
                  <circle cx={p.x + p.w / 2} cy={p.y + p.h / 2} r={5} />
                </g>
              );
            }
            return (
              <foreignObject
                key={n.id}
                data-node={n.id}
                x={p.x}
                y={p.y}
                width={p.w}
                height={p.h}
                className={`flow-node-wrap ${dim ? 'node-dim' : ''}`}
              >
                <div
                  className={`flow-node kind-${n.kind} ${selectedId === n.id ? 'is-selected' : ''} ${
                    active ? 'is-active' : ''
                  } ${unreachable ? 'is-unreachable' : ''}`}
                  onClick={() => onSelect(n.id)}
                  onDoubleClick={() => focusNode(n.id)}
                  title={`${n.label} (line ${n.line}) — double-click to zoom here`}
                >
                  <div className="node-main">
                    <span className="node-icon">{KIND_ICON[n.kind] ?? '·'}</span>
                    <span className="node-label">{n.label}</span>
                  </div>
                  <div className="node-foot">
                    <span className="node-kind">{n.kind}</span>
                    <span className="node-line">L{n.line}</span>
                    {unreachable && <span className="node-flag">unreachable</span>}
                  </div>
                </div>
              </foreignObject>
            );
          })}
        </g>
      </svg>

      <div className="flow-controls">
        <button onClick={() => zoom(0.85)} title="Zoom in" aria-label="Zoom in">
          +
        </button>
        <button onClick={() => zoom(1.18)} title="Zoom out" aria-label="Zoom out">
          −
        </button>
        <button onClick={fit} title="Fit width" aria-label="Fit width" className="fit">
          fit
        </button>
        <button
          onClick={() => setView({ x: -20, y: -8, w: layout.width, h: layout.height })}
          title="Fit whole graph"
          aria-label="Fit whole graph"
          className="fit"
        >
          all
        </button>
      </div>
    </div>
  );
}
