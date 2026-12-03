import { describe, expect, it } from 'vitest';
import { analyze } from '../src/engine/build';
import { SAMPLES } from '../src/engine/samples';

const reads = (code: string): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const v of analyze(code).variables) counts[`${v.fn}.${v.name}`] = v.reads;
  return counts;
};

describe('reads — code only', () => {
  it('does not count a name that only appears inside a string', () => {
    const counts = reads(`function pick(user, mode) {
  const label = "user";
  const other = 'user and user';
  return label + other;
}`);
    expect(counts['pick.label']).toBe(1);
    expect(counts['pick.other']).toBe(1);
    // `user` is only text in the strings, and `mode` is a parameter nobody uses.
    expect(counts['pick.user']).toBe(0);
    expect(counts['pick.mode']).toBe(0);
  });

  it('still counts a read inside a ${…} template interpolation', () => {
    const counts = reads(`function greet(name) {
  const note = \`hello \${name}\`;
  return note;
}`);
    expect(counts['greet.name']).toBe(1);
    expect(counts['greet.note']).toBe(1);
  });

  it('ignores an escaped quote when scanning the string', () => {
    const counts = reads(`function tag(a) {
  const s = "a \\" a";
  return s;
}`);
    expect(counts['tag.a']).toBe(0);
    expect(counts['tag.s']).toBe(1);
  });

  it('does not let a parameter declaration cancel its own read', () => {
    const counts = reads('function id(n) { const copy = n; return copy; }');
    expect(counts['id.n']).toBe(1);
    expect(counts['id.copy']).toBe(1);
  });

  it('counts a read of a name that starts with $', () => {
    const counts = reads('function f($el) { return $el; }');
    expect(counts['f.$el']).toBe(1);
  });
});

describe('unused parameters', () => {
  const unused = (code: string) =>
    analyze(code).issues.filter((i) => /never reads/.test(i.title));

  it('does not report a parameter whose name starts with $ as unused', () => {
    const issues = unused(`function two($x, other) {
  const a = $x;
  const b = a + other;
  return b;
}`);
    expect(issues).toEqual([]);
  });

  it('still reports a parameter that the body never reads', () => {
    const issues = unused(`function two($x, other, spare) {
  const a = $x;
  const b = a + other;
  return b;
}`);
    expect(issues.map((i) => i.title)).toEqual(['two() never reads spare']);
  });
});

describe('reads — shipped samples', () => {
  const of = (id: string) => {
    const s = SAMPLES.find((x) => x.id === id);
    expect(s, `sample ${id}`).toBeDefined();
    return new Map(analyze(s!.code).variables.map((v) => [v.name, v.reads]));
  };

  it('keeps the checkout read counts', () => {
    const v = of('checkout');
    expect(v.get('order')).toBe(4);
    expect(v.get('subtotal')).toBe(6);
    expect(v.get('total')).toBe(2);
  });

  it('keeps the Deluge read counts, including a value that is never read', () => {
    const v = of('zoho-deal-summary');
    expect(v.get('dealId')).toBe(5);
    expect(v.get('deal')).toBe(2);
    expect(v.get('response')).toBe(0);
  });
});
