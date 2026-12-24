import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAsyncApi } from './asyncapi.js';
import { buildOpenApi } from './openapi.js';

const committed = (name: string): unknown =>
  JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../../docs', name), 'utf8'));

describe('published API documents', () => {
  it('match the contract schemas (run `pnpm --filter @blinkut/contracts generate:docs` after changing them)', () => {
    expect(committed('openapi.json')).toEqual(JSON.parse(JSON.stringify(buildOpenApi())));
    expect(committed('asyncapi.json')).toEqual(JSON.parse(JSON.stringify(buildAsyncApi())));
  });

  it('documents every public route of the brief', () => {
    expect(Object.keys(buildOpenApi().paths)).toEqual(
      expect.arrayContaining([
        '/api/stores/{storeId}/products',
        '/api/cart/reserve',
        '/api/checkout',
        '/api/payments/webhook',
        '/api/orders/{id}',
        '/api/eval/setup',
      ]),
    );
  });
});
