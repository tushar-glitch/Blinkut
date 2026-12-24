import { z } from 'zod';

export const eventMetadataSchema = z.object({
  eventId: z.uuid(),
  eventType: z.string().min(1),
  schemaVersion: z.int().positive(),
  occurredAt: z.iso.datetime(),
  producer: z.string().min(1),
  correlationId: z.string().min(1),
  causationId: z.string().min(1).optional(),
  aggregateId: z.string().min(1),
  // Monotonic per aggregate. Consumers ignore any event at or below the version they already applied,
  // which keeps projections correct under redelivery, replay and out-of-order publishing.
  aggregateVersion: z.int().positive(),
});

export type EventMetadata = z.infer<typeof eventMetadataSchema>;

export function eventEnvelopeSchema<TType extends string, TPayload extends z.ZodType>(
  eventType: TType,
  payload: TPayload,
) {
  return eventMetadataSchema.extend({
    eventType: z.literal(eventType),
    payload,
  });
}

// Poison messages a consumer could never handle are parked here, with headers saying why.
export const deadLetterTopicOf = (topic: string) => `${topic}.dlq`;
