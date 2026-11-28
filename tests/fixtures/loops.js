// A loop with a continue, a break and a switch inside it.
function scan(items) {
  let total = 0;
  for (const item of items) {
    if (!item) {
      continue;
    }
    if (item.stop) {
      break;
    }
    switch (item.kind) {
      case 'sale':
        total += item.value;
        break;
      default:
        total -= 1;
    }
  }
  return total;
}
