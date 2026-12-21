import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { eventEnvelopeSchema } from './envelope.js';

const EVENT_ID = '0193f0a2-7c1e-7b3a-9f4d-2a6b8c1d3e5f';

const sampleEventSchema = eventEnvelopeSchema('sample.happened', z.object({ value: z.int() }));

function sampleEvent(overrides: Record<string, unknown> = {}) {
  return {
    eventId: EVENT_ID,
    eventType: 'sample.happened',
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    producer: 'test',
    correlationId: 'corr-1',
    aggregateId: 'agg-1',
    aggregateVersion: 1,
    payload: { value: 42 },
    ...overrides,
  };
}

describe('eventEnvelopeSchema', () => {
  it('accepts a well-formed event without a causation id', () => {
    expect(sampleEventSchema.safeParse(sampleEvent()).success).toBe(true);
  });

  it('accepts a causation id', () => {
    expect(sampleEventSchema.safeParse(sampleEvent({ causationId: 'cause-1' })).success).toBe(true);
  });

  it.each([
    ['a different event type', { eventType: 'sample.other' }],
    ['a non-UUID event id', { eventId: 'not-a-uuid' }],
    ['a zero aggregate version', { aggregateVersion: 0 }],
    ['a fractional schema version', { schemaVersion: 1.5 }],
    ['a non-ISO timestamp', { occurredAt: 'yesterday' }],
    ['an empty correlation id', { correlationId: '' }],
    ['an invalid payload', { payload: { value: 'x' } }],
  ])('rejects %s', (_case, overrides) => {
    expect(sampleEventSchema.safeParse(sampleEvent(overrides)).success).toBe(false);
  });
});
