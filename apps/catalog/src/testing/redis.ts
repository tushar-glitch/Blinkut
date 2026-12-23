import { createLogger } from '@blinkut/platform';
import { testRedisUrl } from '@blinkut/service-kit/testing';
import { createRedis, type Redis } from '../cache/redis.js';

export interface TestRedis {
  redis: Redis;
  stop: () => Promise<void>;
}

export async function startTestRedis(): Promise<TestRedis> {
  const redis = createRedis(testRedisUrl(), createLogger('test', { level: 'silent' }));
  await redis.connect();
  return {
    redis,
    stop: async () => {
      if (redis.isOpen) await redis.close();
    },
  };
}
