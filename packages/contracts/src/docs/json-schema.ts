import { z } from 'zod';

// JSON Schema 2020-12 for a contract schema, as OpenAPI 3.1 and AsyncAPI 3 embed it. Requests are
// described as accepted (defaults optional), responses and events as produced.
export function jsonSchema(schema: z.ZodType, io: 'input' | 'output' = 'output'): object {
  const result: Record<string, unknown> = { ...z.toJSONSchema(schema, { io }) };
  delete result.$schema;
  return result;
}
