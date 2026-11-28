export type NodeKind =
  | 'entry'
  | 'exit'
  | 'cond'
  | 'loop'
  | 'case'
  | 'return'
  | 'throw'
  | 'break'
  | 'continue'
  | 'assign'
  | 'call'
  | 'stmt'
  | 'merge'
  | 'try'
  | 'catch'
  | 'finally';

export type EdgeKind = 'normal' | 'true' | 'false' | 'loop' | 'break' | 'continue' | 'return';

export interface CFGNode {
  id: string;
  kind: NodeKind;
  label: string;
  detail?: string;
  line: number;
  fn: string;
  order: number;
  /** nested body entry node ids */
  meta?: Record<string, string | number | boolean>;
}

export interface CFGEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  kind: EdgeKind;
  back?: boolean;
}

export interface FunctionInfo {
  id: string;
  name: string;
  params: string[];
  line: number;
  endLine: number;
  entryId: string;
  exitId: string;
  nodeIds: string[];
  complexity: number;
  maxNesting: number;
  calls: string[];
  defined: boolean;
  order: number;
}

export interface ConditionInfo {
  id: string;
  nodeId: string;
  fn: string;
  line: number;
  expr: string;
  operator: string;
  operands: string[];
  truthyNode?: string;
  falsyNode?: string;
}

export interface VariableInfo {
  name: string;
  fn: string;
  line: number;
  assignments: { line: number; expr: string }[];
  reads: number;
  isParam: boolean;
}

export interface CallInfo {
  fn: string;
  callee: string;
  line: number;
}

export interface Issue {
  severity: 'high' | 'medium' | 'low';
  title: string;
  detail: string;
  fn?: string;
  line?: number;
  nodeId?: string;
}

export interface NarrativeStep {
  depth: number;
  text: string;
  line?: number;
  nodeId?: string;
}

export interface Metrics {
  lines: number;
  functions: number;
  nodes: number;
  decisions: number;
  loops: number;
  returns: number;
  maxNesting: number;
  complexity: number;
  unreachable: number;
  health: number;
}

export interface Analysis {
  language: string;
  source: string;
  functions: FunctionInfo[];
  nodes: Record<string, CFGNode>;
  nodeOrder: string[];
  edges: CFGEdge[];
  conditions: ConditionInfo[];
  variables: VariableInfo[];
  calls: CallInfo[];
  issues: Issue[];
  metrics: Metrics;
  narrative: { fn: string; steps: NarrativeStep[] }[];
  recursion: string[][];
  unsupported?: string;
}
