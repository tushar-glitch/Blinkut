import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';

// One registry per process, served at /metrics. Metrics are created on first use and reused, so
// building several apps in one process (as the tests do) never registers a name twice.
export const metricsRegistry = new Registry();
collectDefaultMetrics({ register: metricsRegistry });

function reuse<T>(name: string, create: () => T): T {
  return (metricsRegistry.getSingleMetric(name) as T | undefined) ?? create();
}

export function counter<L extends string>(name: string, help: string, labelNames: L[] = []) {
  return reuse(
    name,
    () => new Counter<L>({ name, help, labelNames, registers: [metricsRegistry] }),
  );
}

export function gauge<L extends string>(name: string, help: string, labelNames: L[] = []) {
  return reuse(name, () => new Gauge<L>({ name, help, labelNames, registers: [metricsRegistry] }));
}

export function histogram<L extends string>(
  name: string,
  help: string,
  labelNames: L[],
  buckets: number[],
) {
  return reuse(
    name,
    () => new Histogram<L>({ name, help, labelNames, buckets, registers: [metricsRegistry] }),
  );
}

// RED: rate and errors come from the count by status, duration from the buckets.
export const httpRequestDuration = histogram(
  'http_server_request_duration_seconds',
  'HTTP requests served, by route and status',
  ['method', 'route', 'status_code'],
  [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
);
