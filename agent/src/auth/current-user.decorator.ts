import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type {
  AuthenticatedRequest,
  AuthenticatedUser,
} from './authenticated-user.js';

/**
 * Extracts the authenticated principal (resolved by {@link JwtAuthGuard}) from
 * the request. With no argument it returns the whole {@link AuthenticatedUser};
 * passing a key (e.g. `@CurrentUser('userId')`) returns just that field.
 *
 * Only meaningful on routes protected by `JwtAuthGuard`.
 */
export const CurrentUser = createParamDecorator(
  (
    data: keyof AuthenticatedUser | undefined,
    ctx: ExecutionContext,
  ): AuthenticatedUser | string | undefined => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user as AuthenticatedUser;
    return data ? user[data] : user;
  },
);
