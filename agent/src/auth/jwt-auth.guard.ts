import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';
import type {
  AuthenticatedRequest,
  AuthenticatedUser,
} from './authenticated-user.js';

/**
 * JWT guard for the stateless v2 agent (design Decision 2). It verifies the
 * user's JWT **offline** against the Amplify backend JWKS
 * (`<AMPLIFY_BACKEND_URL>/auth/jwks`, cached by `kid` via `jose`), checks
 * `iss` == `AMPLIFY_BACKEND_URL` and `exp`, and extracts `sub` → `userId`.
 *
 * This is **fail-fast + context, NOT the authorization boundary**: the agent
 * then FORWARDS the JWT to the Data API where **RLS is the real authority**. A
 * token that passes the guard but is wrong for the environment is rejected
 * there. We never trust a client-supplied `userId` and never use `service_role`.
 *
 * The raw bearer token is stashed on `request.accessToken` so `@AccessToken()`
 * can forward it; `request.user` carries the resolved principal.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly logger = new Logger(JwtAuthGuard.name);
  private readonly issuer: string;
  private readonly audience?: string;
  private readonly jwks: JWTVerifyGetKey;

  constructor(configService: ConfigService) {
    const backendUrl = configService.get<string>('AMPLIFY_BACKEND_URL');
    if (!backendUrl) {
      throw new Error(
        'AMPLIFY_BACKEND_URL is not set. Define it in agent/.env (see .env.example).',
      );
    }
    // `iss` is the backend origin (no trailing slash), matching spec 2.
    this.issuer = backendUrl.replace(/\/+$/, '');
    // `aud` is optional: set AGENT_JWT_AUDIENCE once the exact preview value is
    // confirmed empirically (design Decision 2 / task 10). Until then, iss+exp
    // + the Data API's own RLS/JWT check are the boundary.
    this.audience =
      configService.get<string>('AGENT_JWT_AUDIENCE') || undefined;
    this.jwks = createRemoteJWKSet(new URL(`${this.issuer}/auth/jwks`));
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractBearer(request);

    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.jwks, {
        issuer: this.issuer,
        ...(this.audience ? { audience: this.audience } : {}),
      }));
    } catch (error) {
      // Signature/issuer/audience/expiry failure → 401. No token/claims logged.
      this.logger.warn(
        `JWT verification failed: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      throw new UnauthorizedException();
    }

    const sub = payload.sub;
    if (typeof sub !== 'string' || sub.length === 0) {
      throw new UnauthorizedException();
    }
    const user: AuthenticatedUser = {
      userId: sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
    };
    request.user = user;
    request.accessToken = token;
    return true;
  }

  private extractBearer(request: AuthenticatedRequest): string {
    const header = request.headers.authorization;
    const value = Array.isArray(header) ? header[0] : header;
    if (!value) {
      throw new UnauthorizedException();
    }
    const [scheme, token] = value.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) {
      throw new UnauthorizedException();
    }
    return token;
  }
}
