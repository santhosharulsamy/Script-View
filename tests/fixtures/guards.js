// Guard clauses: two early returns, then a fallthrough return.
export function classify(value, limit) {
  if (value === null) {
    return 'empty';
  }
  if (value > limit) {
    return 'high';
  }
  return 'ok';
}
