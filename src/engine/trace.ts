import type { Analysis, CFGEdge, CFGNode } from './types';

export interface TraceStep {
  index: number;
  nodeId: string;
  edgeId?: string;
  label: string;
  line: number;
  kind: CFGNode['kind'];
  branch?: string;
  repeat: boolean;
}

export interface TraceResult {
  steps: TraceStep[];
  nodeIds: string[];
  edgeIds: string[];
  terminated: boolean;
  reason: 'exit' | 'looped' | 'dead-end' | 'limit';
}

function outgoing(edges: CFGEdge[], id: string): CFGEdge[] {
  return edges.filter((e) => e.from === id);
}

/**
 * Deterministically walks the CFG. At each decision the caller's choice picks
 * the "yes" or "no" edge, so the rendered path is a real execution path.
 */
export function traceExecution(
  analysis: Analysis,
  fnName: string,
  choices: Record<string, boolean>,
  limit = 90,
): TraceResult {
  const fn = analysis.functions.find((f) => f.name === fnName) ?? analysis.functions[0];
  if (!fn) return { steps: [], nodeIds: [], edgeIds: [], terminated: false, reason: 'dead-end' };

  const steps: TraceStep[] = [];
  const nodeIds: string[] = [];
  const edgeIds: string[] = [];
  const visits = new Map<string, number>();
  let current = fn.entryId;
  let idx = 0;

  while (current && idx < limit) {
    const node = analysis.nodes[current];
    if (!node) break;
    visits.set(current, (visits.get(current) ?? 0) + 1);
    const repeat = (visits.get(current) ?? 0) > 1;
    if ((visits.get(current) ?? 0) > 4) {
      return { steps, nodeIds, edgeIds, terminated: false, reason: 'looped' };
    }
    nodeIds.push(current);
    steps.push({
      index: idx,
      nodeId: current,
      label: node.label || fallbackLabel(node),
      line: node.line,
      kind: node.kind,
      repeat,
    });
    if (node.kind === 'exit') {
      return { steps, nodeIds, edgeIds, terminated: true, reason: 'exit' };
    }
    const outs = outgoing(analysis.edges, current);
    if (!outs.length) {
      return { steps, nodeIds, edgeIds, terminated: true, reason: 'dead-end' };
    }

    let nextEdge: CFGEdge | undefined;
    const yes = outs.find((e) => e.kind === 'true');
    const no = outs.find((e) => e.kind === 'false');
    if (yes || no) {
      const takeYes = choices[current] ?? true;
      nextEdge = takeYes ? yes ?? outs[0] : no ?? outs[0];
      steps[steps.length - 1].branch = takeYes ? 'yes' : 'no';
    } else {
      nextEdge = outs.find((e) => e.kind === 'return') ?? outs[0];
    }
    if (!nextEdge) break;
    edgeIds.push(nextEdge.id);
    current = nextEdge.to;
    idx++;
  }
  return { steps, nodeIds, edgeIds, terminated: false, reason: 'limit' };
}

function fallbackLabel(node: CFGNode): string {
  switch (node.kind) {
    case 'merge':
      return 'merge';
    case 'cond':
      return 'decision';
    case 'loop':
      return 'loop';
    default:
      return node.kind;
  }
}

export function describeStep(step: TraceStep): string {
  const label = step.label;
  if (step.kind === 'cond' && step.branch) return `${label} → ${step.branch}`;
  if (step.kind === 'loop' && step.branch) return `${label} → ${step.branch === 'yes' ? 'loop again' : 'exit loop'}`;
  return label;
}
