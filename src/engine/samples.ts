export interface Sample {
  id: string;
  name: string;
  label: string;
  blurb: string;
  code: string;
}

export const SAMPLES: Sample[] = [
  {
    id: 'checkout',
    name: 'pricing-engine.js',
    label: 'Checkout pricing',
    blurb: 'Loops, tiered discounts, a switch and an error path.',
    code: `// Pricing engine — applies discounts, tax and shipping rules.
const TAX_RATE = 0.08;

function priceOrder(order, customer) {
  if (!order || !order.items || order.items.length === 0) {
    return { total: 0, reason: 'empty' };
  }

  let subtotal = 0;
  for (const item of order.items) {
    if (item.quantity <= 0) {
      continue;
    }
    const lineTotal = item.price * item.quantity;
    subtotal += lineTotal;
  }

  if (customer.tier === 'gold') {
    subtotal = subtotal * 0.9;
  } else if (customer.tier === 'silver') {
    subtotal = subtotal * 0.95;
  } else if (subtotal > 200) {
    subtotal -= 10;
  }

  let shipping = 12;
  if (subtotal > 100 || customer.tier === 'gold') {
    shipping = 0;
  }

  const tax = subtotal * TAX_RATE;
  const total = Math.round((subtotal + tax + shipping) * 100) / 100;
  return { total, shipping };
}

function checkout(cart, customer) {
  try {
    const priced = priceOrder(cart, customer);
    if (priced.total <= 0) {
      throw new Error('Nothing to charge');
    }
    switch (customer.tier) {
      case 'gold':
        return { total: priced.total, message: 'Priority delivery' };
      case 'silver':
        return { total: priced.total, message: 'Standard delivery' };
      default:
        return { total: priced.total, message: 'Thanks!' };
    }
  } catch (error) {
    console.log('checkout failed');
    return { total: 0, message: 'failed' };
  }
}`,
  },
  {
    id: 'fib',
    name: 'fibonacci.js',
    label: 'Recursive Fibonacci',
    blurb: 'Two recursive functions and an iterative variant.',
    code: `// Recursion, memoisation and a loop that builds a sequence.

function fibonacci(n) {
  if (n < 0) {
    throw new Error('n must be non-negative');
  }
  if (n === 0 || n === 1) {
    return n;
  }
  return fibonacci(n - 1) + fibonacci(n - 2);
}

function memoizedFib(n, cache = {}) {
  if (n in cache) {
    return cache[n];
  }
  let value;
  if (n <= 1) {
    value = n;
  } else {
    value = memoizedFib(n - 1, cache) + memoizedFib(n - 2, cache);
  }
  cache[n] = value;
  return value;
}

function fibSequence(limit) {
  const out = [];
  let a = 0;
  let b = 1;
  while (out.length < limit) {
    out.push(a);
    const next = a + b;
    a = b;
    b = next;
  }
  return out;
}`,
  },
  {
    id: 'auth',
    name: 'authorize.js',
    label: 'Request authorisation',
    blurb: 'Guard clauses, token verification and role branches.',
    code: `// Guard clauses first, then a role switch with nested overrides.
const SESSION_TTL = 30;

function authorize(request, session) {
  if (!request.headers) {
    return { ok: false, code: 400 };
  }
  const token = request.headers.authorization;
  if (!token) {
    return { ok: false, code: 401 };
  }
  if (session && session.expiresAt < Date.now()) {
    return { ok: false, code: 401 };
  }

  let claims;
  try {
    claims = verifyToken(token);
  } catch (error) {
    return { ok: false, code: 401 };
  }

  const role = claims.role || 'viewer';
  switch (role) {
    case 'admin':
      if (request.method === 'DELETE') {
        return { ok: true, scope: 'everything' };
      }
      break;
    case 'viewer':
      if (request.method !== 'GET') {
        return { ok: false, code: 403 };
      }
      break;
    default:
      return { ok: false, code: 403 };
  }
  return { ok: true, scope: role };
}`,
  },
  {
    id: 'zoho-deal-summary',
    name: 'deal-summary.deluge',
    label: 'CRM deal summary',
    blurb: 'Zoho CRM lookup, a for-each over line items and a try/catch around the update.',
    code: `// CRM custom function — summarises a deal's line items.
void automation.stamp_deal_summary(string dealId, string stage)
{
    deal = zoho.crm.getRecordById("Deals", dealId.toLong());
    if (deal == null)
    {
        info "Deal not found: " + dealId;
        return;
    }

    total = 0;
    items = deal.get("Line_Items");
    for each item in items
    {
        if (item.get("Quantity") <= 0)
        {
            continue;
        }
        total = total + (item.get("Price") * item.get("Quantity"));
    }

    summary = Map();
    summary.put("Total", total);
    summary.put("Stage", stage);

    try
    {
        response = zoho.crm.updateRecord("Deals", dealId, summary);
        info "Updated deal " + dealId;
    }
    catch (e)
    {
        info "Update failed: " + e;
        response = invokeurl
        [
            url : "https://hooks.example.com/deal-failed"
            type : POST
            parameters : {"dealId" : dealId}
        ];
    }
}`,
  },
  {
    id: 'zoho-ticket-rollup',
    name: 'ticket-rollup.deluge',
    label: 'Creator ticket rollup',
    blurb: 'Nested for-each loops, app function calls and map/list rows.',
    code: `// Creator scheduled function — roll up open tickets per owner.
void thisapp.RollupTickets(date runDate)
{
    owners = {"amara", "ravi", "mei"};
    report = List();

    for each owner in owners
    {
        tickets = thisapp.Tickets_for_Owner(owner);
        open = 0;
        for each ticket in tickets
        {
            if (ticket.Status == "Open")
            {
                open = open + 1;
            }
        }
        row = Map();
        row.put("Owner", owner);
        row.put("Open", open);
        report.add(row);
    }

    info "Rolled up " + runDate;
    return report;
}`,
  },
];

export const DEFAULT_SAMPLE = SAMPLES[0];
