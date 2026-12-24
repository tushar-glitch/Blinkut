import {
  Inject,
  Injectable,
  Logger,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { counter } from './metrics.js';
import { ProblemException } from './problem.js';

const limited = counter('rate_limited_total', 'Requests over a rate limit', ['limiter']);
import type { Redis } from './redis.js';

// Counts a caller's requests in a fixed window, atomically, and reports how long the window has left.
const SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return { count, redis.call('PTTL', KEYS[1]) }
`;

export interface RateLimitOptions {
  redis: Redis;
  name: string;
  limit: number;
  windowMs: number;
}

// Shared across instances through Redis. If Redis is unavailable the limiter lets requests
// through: the admission queue and the stock gate still protect the database.
export class RateLimiter {
  private readonly logger = new Logger(RateLimiter.name);

  constructor(private readonly options: RateLimitOptions) {}

  // Seconds to wait if the caller is over its limit, otherwise null.
  async check(caller: string): Promise<number | null> {
    try {
      const [count, ttlMs] = (await this.options.redis.eval(SCRIPT, {
        keys: [`ratelimit:${this.options.name}:${caller}`],
        arguments: [String(this.options.windowMs)],
      })) as [number, number];
      if (count <= this.options.limit) return null;
      limited.labels(this.options.name).inc();
      return Math.max(1, Math.ceil(ttlMs / 1000));
    } catch (error) {
      this.logger.warn(`rate limiter unavailable, allowing request: ${String(error)}`);
      return null;
    }
  }
}

export const RATE_LIMITER = Symbol('RATE_LIMITER');

// Limits per authenticated user, so it must run after AuthGuard.
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(@Inject(RATE_LIMITER) private readonly limiter: RateLimiter) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { userId } = context.switchToHttp().getRequest<{ userId?: string }>();
    const retryAfter = await this.limiter.check(userId ?? 'anonymous');
    if (retryAfter !== null) {
      throw new ProblemException(429, 'OVERLOADED', 'Slow down: too many requests', retryAfter);
    }
    return true;
  }
}
