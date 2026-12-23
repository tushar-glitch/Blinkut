import { createLogger } from '@blinkut/platform';
import { RedisContainer } from '@testcontainers/redis';
import { createRedis, type Redis } from '../cache/redis.js';

export interface TestRedis {
  redis: Redis;
  stop: () => Promise<void>;
}

export async function startTestRedis(): Promise<TestRedis> {
  const container = await new RedisContainer('redis:8.12.2-alpine').start();
  const redis = createRedis(
    container.getConnectionUrl(),
    createLogger('test', { level: 'silent' }),
  );
  await redis.connect();
  return {
    redis,
    stop: async () => {
      if (redis.isOpen) await redis.close();
      await container.stop();
    },
  };
}
