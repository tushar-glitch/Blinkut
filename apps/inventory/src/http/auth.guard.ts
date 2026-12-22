import type { IncomingHttpHeaders } from 'node:http';
import { verifyAccessToken } from '@blinkut/platform';
import {
  createParamDecorator,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { INVENTORY_CONFIG, type InventoryConfig } from '../config.js';
import { ProblemException } from './problem.js';

interface AuthenticatedRequest {
  headers: IncomingHttpHeaders;
  userId?: string;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(INVENTORY_CONFIG) private readonly config: Pick<InventoryConfig, 'JWT_SECRET'>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const [scheme, token] = (request.headers.authorization ?? '').split(' ');
    const userId =
      scheme === 'Bearer' && token ? await verifyAccessToken(this.config.JWT_SECRET, token) : null;
    if (!userId)
      throw new ProblemException(401, 'UNAUTHORIZED', 'A valid bearer token is required');
    request.userId = userId;
    return true;
  }
}

export const UserId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | undefined =>
    context.switchToHttp().getRequest<AuthenticatedRequest>().userId,
);
