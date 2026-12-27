// Flash-sale load test: one hot product at one store, many buyers at once.
//   docker run --rm --network blinkut_default -v "$PWD/loadtest:/loadtest" -w /loadtest \
//     -e BASE_URL=http://caddy grafana/k6:2.4.0 run flash-sale.js
// Knobs (env): BASE_URL, STOCK, USERS, RATE (requests/s), DURATION, STORE, MAX_ERROR_RATE.
// Fails if any unit is oversold or unaccounted for (checked against inventory's own ledger after
// the run), if the error rate reaches MAX_ERROR_RATE (default 1%), or, only when P95_MS is set,
// if p95 reaches it.
import http from 'k6/http';
import { check } from 'k6';
import { Counter, Gauge } from 'k6/metrics';
import exec from 'k6/execution';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080';
const STOCK = Number(__ENV.STOCK || 500);
// Every VU gets its own copy of the users, so keep this to what the run needs.
const USERS = Number(__ENV.USERS || 1000);
const RATE = Number(__ENV.RATE || 1000);
const DURATION = __ENV.DURATION || '30s';
// Latency is reported always but gated only when P95_MS is set: what p95 can be depends on the
// machine and the distance to it, while oversell and errors are judged everywhere.
const P95_MS = __ENV.P95_MS ? Number(__ENV.P95_MS) : null;
// A threshold that always holds still makes k6 report the tagged per-endpoint durations.
const p95Below = (ms) => [ms === null ? 'p(95)>=0' : `p(95)<${ms}`];
const MAX_ERROR_RATE = Number(__ENV.MAX_ERROR_RATE || 0.01);
const PRODUCT = 'hot-1';

const reserved = new Counter('reservations_succeeded');
const soldOut = new Counter('reservations_sold_out');
const shed = new Counter('requests_shed');
const ordersPlaced = new Counter('orders_placed');
const oversold = new Gauge('oversold_units');
const unaccounted = new Gauge('unaccounted_units');

// 409 (sold out) and 429 (shed, retry later) are correct answers under a flash sale, not errors.
http.setResponseCallback(http.expectedStatuses(200, 201, 409, 429));

export const options = {
  scenarios: {
    flash_sale: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.min(RATE, 500),
      maxVUs: 1000,
    },
  },
  thresholds: {
    oversold_units: ['value==0'],
    unaccounted_units: ['value==0'],
    http_req_failed: [`rate<${MAX_ERROR_RATE}`],
    http_req_duration: p95Below(P95_MS),
    'http_req_duration{name:reserve}': p95Below(P95_MS),
    'http_req_duration{name:checkout}': p95Below(P95_MS === null ? null : P95_MS * 2),
  },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  // Init code runs once per VU, so the store id is chosen here and handed to every VU.
  const store = __ENV.STORE || `load-${Date.now()}`;
  const res = http.post(
    `${BASE_URL}/api/eval/setup`,
    JSON.stringify({ store_id: store, product_id: PRODUCT, stock: STOCK, users: USERS }),
    { headers: { 'content-type': 'application/json' }, timeout: '120s' },
  );
  if (res.status !== 200) throw new Error(`setup failed: ${res.status} ${res.body}`);
  return { store, users: res.json('users') };
}

export default function (data) {
  const user = data.users[exec.scenario.iterationInTest % data.users.length];
  const auth = { authorization: `Bearer ${user.token}`, 'content-type': 'application/json' };

  const res = http.post(
    `${BASE_URL}/api/cart/reserve`,
    JSON.stringify({ store_id: data.store, product_id: PRODUCT, qty: 1 }),
    { headers: auth, tags: { name: 'reserve' } },
  );
  check(res, { 'reserve answered': (r) => [201, 409, 429].includes(r.status) });
  if (res.status === 409) soldOut.add(1);
  if (res.status === 429) shed.add(1);
  if (res.status !== 201) return;
  reserved.add(1);

  const order = http.post(
    `${BASE_URL}/api/checkout`,
    JSON.stringify({ reservation_id: res.json('reservation_id') }),
    {
      headers: { ...auth, 'idempotency-key': `${user.id}-${exec.scenario.iterationInTest}` },
      tags: { name: 'checkout' },
    },
  );
  if (check(order, { 'order placed': (r) => r.status === 201 })) ordersPlaced.add(1);
}

// Reservations won can exceed STOCK legitimately: a failed payment puts its unit back on sale.
// Oversell is judged on inventory's ledger instead: sold plus still-reserved units must never
// exceed what was seeded, and available + reserved + sold must equal it exactly.
export function teardown(data) {
  const ledger = http.get(`${BASE_URL}/api/eval/inventory/${data.store}/${PRODUCT}`).json();
  oversold.add(Math.max(0, ledger.sold + ledger.reserved - STOCK));
  unaccounted.add(Math.abs(ledger.available + ledger.reserved + ledger.sold - STOCK));
  console.log(`inventory after the sale: ${JSON.stringify(ledger)}`);
}

export function handleSummary(data) {
  const count = (name) => data.metrics[name]?.values.count ?? 0;
  const won = count('reservations_succeeded');
  const report = {
    stock: STOCK,
    reservations_succeeded: won,
    oversold_units: data.metrics.oversold_units?.values.value ?? null,
    unaccounted_units: data.metrics.unaccounted_units?.values.value ?? null,
    sold_out_answers: count('reservations_sold_out'),
    shed_answers: count('requests_shed'),
    orders_placed: count('orders_placed'),
    requests_per_second: Number(data.metrics.http_reqs.values.rate.toFixed(1)),
    p95_ms: Number(data.metrics.http_req_duration.values['p(95)'].toFixed(1)),
    p99_ms: Number(data.metrics.http_req_duration.values['p(99)'].toFixed(1)),
    reserve_p95_ms: Number(
      data.metrics['http_req_duration{name:reserve}'].values['p(95)'].toFixed(1),
    ),
    checkout_p95_ms: Number(
      data.metrics['http_req_duration{name:checkout}'].values['p(95)'].toFixed(1),
    ),
    error_rate: data.metrics.http_req_failed.values.rate,
  };
  return {
    stdout: `\n${JSON.stringify(report, null, 2)}\n`,
    'results/summary.json': JSON.stringify({ report, metrics: data.metrics }, null, 2),
  };
}
