// End-to-end check of a running deployment through its public API:
//   node scripts/smoke.mjs [base-url]   (default http://localhost:8080)
// Seeds a product, lets more buyers than units race for it, checks out every winner, waits for
// each order to settle, then waits for the catalog to show the failed orders' units back on sale.
import { randomUUID } from 'node:crypto';

const base = process.argv[2] ?? 'http://localhost:8080';
const STOCK = 5;
const BUYERS = 20;

async function call(method, path, { token, body, headers } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return {
    status: res.status,
    retryAfter: Number(res.headers.get('retry-after') ?? 1),
    body: text ? JSON.parse(text) : undefined,
  };
}

async function until(label, check, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(`FAILED: ${message}`);
  console.log(`ok - ${message}`);
}

const storeId = `smoke-${randomUUID().slice(0, 8)}`;
const productId = 'p1';

const setup = await call('POST', '/api/eval/setup', {
  body: { store_id: storeId, product_id: productId, stock: STOCK, users: BUYERS },
});
assert(
  setup.status === 200 && setup.body.users.length === BUYERS,
  `seeded ${STOCK} units for ${BUYERS} users`,
);
const { users } = setup.body;

// 429 means the waiting room shed the request (likely on a cold service): retry as a client would.
async function reserve(user) {
  for (;;) {
    const res = await call('POST', '/api/cart/reserve', {
      token: user.token,
      body: { store_id: storeId, product_id: productId, qty: 1 },
    });
    if (res.status !== 429) return { user, res };
    await new Promise((resolve) => setTimeout(resolve, 1000 * res.retryAfter));
  }
}
const reserves = await Promise.all(users.map(reserve));
const winners = reserves.filter(({ res }) => res.status === 201);
const soldOut = reserves.filter(({ res }) => res.status === 409);
assert(winners.length === STOCK, `exactly ${STOCK} reservations succeeded (no oversell)`);
assert(soldOut.length === BUYERS - STOCK, `the other ${BUYERS - STOCK} got 409 SOLD_OUT`);

const orders = await Promise.all(
  winners.map(async ({ user, res }) => {
    const key = randomUUID();
    const request = {
      token: user.token,
      headers: { 'idempotency-key': key },
      body: { reservation_id: res.body.reservation_id },
    };
    const first = await call('POST', '/api/checkout', request);
    const retry = await call('POST', '/api/checkout', request);
    if (first.status !== 201 || retry.body?.id !== first.body?.id) {
      throw new Error(`checkout not idempotent: ${JSON.stringify([first, retry])}`);
    }
    return { user, order: first.body };
  }),
);
assert(
  orders.every(({ order }) => order.status === 'PENDING_PAYMENT'),
  'every winner has a PENDING_PAYMENT order, retries return the same order',
);

const settled = await until(
  'orders to settle',
  async () => {
    const latest = await Promise.all(
      orders.map(({ user, order }) =>
        call('GET', `/api/orders/${order.id}`, { token: user.token }).then((r) => r.body),
      ),
    );
    return latest.every((o) => o.status !== 'PENDING_PAYMENT') && latest;
  },
  // A lost webhook is only noticed at the payment timeout (120 s by default).
  150_000,
);
const confirmed = settled.filter((o) => o.status === 'CONFIRMED').length;
const failed = settled.length - confirmed;
assert(true, `orders settled: ${confirmed} CONFIRMED, ${failed} FAILED`);

const available = await until('catalog to reflect released stock', async () => {
  const res = await call('GET', `/api/stores/${storeId}/products`);
  const product = res.body.products.find((p) => p.product_id === productId);
  return product?.available === failed && product.available + 1;
});
assert(
  available - 1 === failed,
  `catalog shows ${failed} unit(s) back on sale, one per failed order`,
);
console.log('smoke test passed');
