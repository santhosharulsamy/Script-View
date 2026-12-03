import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyze } from '../src/engine/build';
import { isDelugeSource } from '../src/engine/deluge';
import { SAMPLES } from '../src/engine/samples';
import { traceExecution } from '../src/engine/trace';
import type { Analysis, CFGNode, NodeKind } from '../src/engine/types';

const sample = (id: string): Analysis => {
  const s = SAMPLES.find((x) => x.id === id);
  expect(s, `sample ${id}`).toBeDefined();
  return analyze(s!.code);
};

const workflow = (): Analysis =>
  analyze(readFileSync(new URL('./fixtures/workflow.deluge', import.meta.url), 'utf8'));

const nodes = (a: Analysis): CFGNode[] => a.nodeOrder.map((id) => a.nodes[id]);
const labels = (a: Analysis): string[] => nodes(a).map((n) => n.label);

const tally = (a: Analysis, fn: string): Partial<Record<NodeKind, number>> =>
  nodes(a)
    .filter((n) => n.fn === fn)
    .reduce<Partial<Record<NodeKind, number>>>((acc, n) => ({ ...acc, [n.kind]: (acc[n.kind] ?? 0) + 1 }), {});

const decision = (a: Analysis, label: string): CFGNode => {
  const node = nodes(a).find((n) => n.label === label && ['cond', 'loop', 'case'].includes(n.kind));
  expect(node, `a decision node labelled ${label}`).toBeDefined();
  return node as CFGNode;
};

const targets = (a: Analysis, id: string, kind: 'true' | 'false'): CFGNode[] =>
  a.edges.filter((e) => e.from === id && e.kind === kind).map((e) => a.nodes[e.to]);

describe('Deluge — detection', () => {
  it('recognises a Zoho CRM custom function and its typed parameters', () => {
    const a = sample('zoho-deal-summary');
    expect(a.language).toBe('Deluge');
    expect(a.functions.filter((f) => f.defined).map((f) => f.name)).toEqual(['automation.stamp_deal_summary']);
    const fn = a.functions.find((f) => f.name === 'automation.stamp_deal_summary')!;
    expect(fn.params).toEqual(['dealId', 'stage']);
    expect(a.unsupported).toBeUndefined();
  });

  it('recognises a Creator function with a date parameter', () => {
    const a = sample('zoho-ticket-rollup');
    expect(a.language).toBe('Deluge');
    expect(a.functions.filter((f) => f.defined).map((f) => f.name)).toEqual(['thisapp.RollupTickets']);
    expect(a.functions.find((f) => f.name === 'thisapp.RollupTickets')!.params).toEqual(['runDate']);
  });

  it('accepts a script with only top-level workflow statements', () => {
    const a = workflow();
    expect(a.language).toBe('Deluge');
    expect(a.functions.map((f) => f.name)).toEqual(['top level']);
    expect(a.metrics.decisions).toBe(2);
    expect(a.metrics.loops).toBe(1);
  });

  it('does not claim ordinary JavaScript as Deluge', () => {
    for (const s of SAMPLES.filter((x) => !x.name.endsWith('.deluge'))) {
      expect(isDelugeSource(s.code), s.name).toBe(false);
      expect(analyze(s.code).language, s.name).toBe('JavaScript');
    }
  });
});

describe('Deluge — control flow', () => {
  const a = sample('zoho-deal-summary');

  it('maps for each onto the loop node with an each condition and a back edge', () => {
    const loop = decision(a, 'for each item in items');
    expect(loop.kind).toBe('loop');
    const cond = a.conditions.find((c) => c.operator === 'each');
    expect(cond?.expr).toBe('item in items');
    const back = a.edges.filter((e) => e.kind === 'loop' && e.to === loop.id);
    expect(back).toHaveLength(1);
    expect(a.nodes[back[0].from].line).toBeGreaterThan(loop.line);
  });

  it('gives an if inside the loop two distinct branch targets', () => {
    const guard = decision(a, 'if item.get("Quantity") <= 0');
    const yes = targets(a, guard.id, 'true');
    const no = targets(a, guard.id, 'false');
    expect(yes).toHaveLength(1);
    expect(no).toHaveLength(1);
    expect(yes[0].id).not.toBe(no[0].id);
    expect(yes[0].kind).toBe('continue');
  });

  it('builds try and catch nodes around the update', () => {
    const kinds = tally(a, 'automation.stamp_deal_summary');
    expect(kinds.try).toBe(1);
    expect(kinds.catch).toBe(1);
    expect(kinds.return).toBe(1);
    expect(kinds.continue).toBe(1);
  });

  it('keeps nested for-each loops separate in the Creator rollup', () => {
    const rollup = sample('zoho-ticket-rollup');
    expect(rollup.metrics.loops).toBe(2);
    expect(decision(rollup, 'for each owner in owners').kind).toBe('loop');
    expect(decision(rollup, 'for each ticket in tickets').kind).toBe('loop');
  });

  it('draws the workflow if/else and loop', () => {
    const w = workflow();
    const flag = decision(w, 'if input.Total > 1000');
    expect(targets(w, flag.id, 'true').map((n) => n.label)).toContain('input.Needs_Review = true · input');
    expect(targets(w, flag.id, 'false').map((n) => n.label)).toContain('input.Needs_Review = false · input');
    expect(decision(w, 'for each line in input.Line_Items').kind).toBe('loop');
  });
});

describe('Deluge — Zoho operations and data shapes', () => {
  const a = sample('zoho-deal-summary');
  const all = labels(a);

  it('tags CRM task calls with the service they name', () => {
    expect(all).toContain('deal = zoho.crm.getRecordById("Deals", dealId.toLong()) · CRM');
    expect(all.some((l) => l.startsWith('response = zoho.crm.updateRecord') && l.endsWith('· CRM'))).toBe(true);
  });

  it('tags bracket task blocks as API calls', () => {
    const api = all.find((l) => l.includes('invokeurl'));
    expect(api).toBeDefined();
    expect(api!.endsWith('· API')).toBe(true);
  });

  it('tags map/list work as data', () => {
    expect(all).toContain('summary = Map() · data');
    expect(all).toContain('summary.put("Total", total) · data');
    expect(all).toContain('items = deal.get("Line_Items") · data');
  });

  it('tags logs, workflow input and app function calls', () => {
    expect(all).toContain('info "Deal not found: " + dealId · log');
    expect(labels(workflow())).toContain('info "Flagged for review: " + input.Order_Id · log');
    const rollup = sample('zoho-ticket-rollup');
    expect(labels(rollup)).toContain('tickets = thisapp.Tickets_for_Owner(owner) · app fn');
    expect(labels(rollup)).toContain('report = List() · data');
  });

  it('keeps app function calls on the caller', () => {
    const fn = sample('zoho-ticket-rollup').functions.find((f) => f.name === 'thisapp.RollupTickets')!;
    expect(fn.calls).toContain('thisapp.Tickets_for_Owner');
  });
});

describe('Deluge — trace', () => {
  it('walks the not-found guard out through the exit', () => {
    const a = sample('zoho-deal-summary');
    const result = traceExecution(a, 'automation.stamp_deal_summary', {});
    expect(result.terminated).toBe(true);
    expect(result.reason).toBe('exit');
    expect(result.steps.map((s) => s.label)).toEqual([
      'automation.stamp_deal_summary(dealId, stage)',
      'deal = zoho.crm.getRecordById("Deals", dealId.toLong()) · CRM',
      'if deal == null',
      'info "Deal not found: " + dealId · log',
      'return',
      'end',
    ]);
    expect(result.steps[2].branch).toBe('yes');
  });

  it('exits the workflow loop when the loop guard is declined', () => {
    const w = workflow();
    const loop = decision(w, 'for each line in input.Line_Items');
    const result = traceExecution(w, 'top level', { [loop.id]: false });
    expect(result.reason).toBe('exit');
    expect(result.steps[result.steps.length - 1].label).toBe('end');
  });
});

describe('Deluge — shipped samples', () => {
  it('parses every Deluge sample without an unsupported notice', () => {
    const deluge = SAMPLES.filter((s) => s.name.endsWith('.deluge'));
    expect(deluge.length).toBeGreaterThanOrEqual(2);
    for (const s of deluge) {
      const a = analyze(s.code);
      expect(a.language, s.name).toBe('Deluge');
      expect(a.unsupported, s.name).toBeUndefined();
      expect(a.metrics.nodes, s.name).toBeGreaterThan(0);
    }
  });
});
