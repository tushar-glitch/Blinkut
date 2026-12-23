import { timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { INTERNAL_TOKEN_HEADER } from '@blinkut/contracts';
import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { ProblemException } from './problem.js';

export const INTERNAL_API_TOKEN = Symbol('INTERNAL_API_TOKEN');

// Guards the service-to-service API with a shared secret.
@Injectable()
export class InternalTokenGuard implements CanActivate {
  private readonly expected: Buffer;

  constructor(@Inject(INTERNAL_API_TOKEN) token: string) {
    this.expected = Buffer.from(token);
  }

  canActivate(context: ExecutionContext): boolean {
    const { headers } = context.switchToHttp().getRequest<{ headers: IncomingHttpHeaders }>();
    const presented = Buffer.from(String(headers[INTERNAL_TOKEN_HEADER] ?? ''));
    if (presented.length !== this.expected.length || !timingSafeEqual(presented, this.expected)) {
      throw new ProblemException(401, 'UNAUTHORIZED', 'A valid internal token is required');
    }
    return true;
  }
}
