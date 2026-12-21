import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export const CORRELATION_ID_HEADER = 'x-correlation-id';

export interface CorrelationContext {
  correlationId: string;
  causationId?: string;
}

const storage = new AsyncLocalStorage<CorrelationContext>();
const SAFE_CORRELATION_ID = /^[\w.-]{1,128}$/;

export function runWithCorrelation<T>(context: CorrelationContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function currentCorrelation(): CorrelationContext | undefined {
  return storage.getStore();
}

// The header comes from untrusted clients and ends up in every log line, so anything
// that is not a short, plain token is replaced rather than propagated.
export function correlationIdFrom(headerValue: unknown): string {
  return typeof headerValue === 'string' && SAFE_CORRELATION_ID.test(headerValue)
    ? headerValue
    : randomUUID();
}
