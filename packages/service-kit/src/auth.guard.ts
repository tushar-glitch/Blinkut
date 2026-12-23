import type { IncomingHttpHeaders } from 'node:http';
import { verifyAccessToken } from '@blinkut/platform';
import {
  createParamDecorator,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ProblemException } from './problem.js';

export const ACCESS_TOKEN_SECRET = Symbol('ACCESS_TOKEN_SECRET');

interface AuthenticatedRequest {
  headers: IncomingHttpHeaders;
  userId?: string;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(ACCESS_TOKEN_SECRET) private readonly secret: string) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const [scheme, token] = (request.headers.authorization ?? '').split(' ');
    const userId =
      scheme === 'Bearer' && token ? await verifyAccessToken(this.secret, token) : null;
    if (!userId) {
      throw new ProblemException(401, 'UNAUTHORIZED', 'A valid bearer token is required');
    }
    request.userId = userId;
    return true;
  }
}

export const UserId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | undefined =>
    context.switchToHttp().getRequest<AuthenticatedRequest>().userId,
);
