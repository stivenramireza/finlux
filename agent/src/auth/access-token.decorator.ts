import {
  createParamDecorator,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import type { AuthenticatedRequest } from './authenticated-user.js';

/**
 * Returns the raw bearer JWT stashed by {@link JwtAuthGuard} on the request, so
 * the agent can FORWARD the caller's own token to the v2 Data API
 * (`Authorization: Bearer`) — where RLS is the sole ownership authority.
 *
 * Only meaningful on routes protected by `JwtAuthGuard` (the guard has already
 * verified the token and set `request.accessToken`).
 */
export const AccessToken = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = request.accessToken;
    if (!token) {
      // Should not happen behind JwtAuthGuard, but never proceed without it.
      throw new UnauthorizedException();
    }
    return token;
  },
);
