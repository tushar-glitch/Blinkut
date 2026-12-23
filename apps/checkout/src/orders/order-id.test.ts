import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { orderIdFor } from './order-id.js';

describe('orderIdFor', () => {
  it('names the same order for the same user and key, and a valid UUID', () => {
    const id = orderIdFor('user-1', 'key-1');
    expect(orderIdFor('user-1', 'key-1')).toBe(id);
    expect(z.uuid().safeParse(id).success).toBe(true);
    expect(id[14]).toBe('8');
  });

  it('differs across users and keys', () => {
    const ids = new Set([
      orderIdFor('user-1', 'key-1'),
      orderIdFor('user-2', 'key-1'),
      orderIdFor('user-1', 'key-2'),
      orderIdFor('user-1key', '-1'),
    ]);
    expect(ids.size).toBe(4);
  });
});
