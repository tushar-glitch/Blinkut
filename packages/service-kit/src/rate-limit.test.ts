import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from './rate-limit.js';
import { startTestRedis, type TestRedis } from './testing.js';

describe('RateLimiter', () => {
  let testRedis: TestRedis;

  beforeAll(async () => {
    testRedis = await startTestRedis();
  });

  afterAll(async () => {
    await testRedis.stop();
  });

  it('allows the limit per window per caller, then says how long to wait', async () => {
    const limiter = new RateLimiter({
      redis: testRedis.redis,
      name: randomUUID(),
      limit: 3,
      windowMs: 1000,
    });

    const verdicts = [];
    for (let i = 0; i < 4; i++) verdicts.push(await limiter.check('user-1'));

    expect(verdicts).toEqual([null, null, null, 1]);
    expect(await limiter.check('user-2')).toBeNull();
  });

  it('starts a new window once the old one expires', async () => {
    const limiter = new RateLimiter({
      redis: testRedis.redis,
      name: randomUUID(),
      limit: 1,
      windowMs: 100,
    });
    await limiter.check('u');
    expect(await limiter.check('u')).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await limiter.check('u')).toBeNull();
  });

  it('lets requests through when Redis is unavailable', async () => {
    const gone = await startTestRedis();
    await gone.redis.close();
    const limiter = new RateLimiter({ redis: gone.redis, name: 'x', limit: 0, windowMs: 1000 });
    expect(await limiter.check('u')).toBeNull();
  });
});
