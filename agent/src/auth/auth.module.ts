import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtAuthGuard } from './jwt-auth.guard.js';

/**
 * v2 authentication: a single JWKS-verifying {@link JwtAuthGuard} (offline
 * verification against the Amplify backend, fail-fast + context). No passport,
 * no local user store, no sessions — the stateless agent forwards the JWT and
 * RLS is the authority.
 */
@Module({
  imports: [ConfigModule],
  providers: [JwtAuthGuard],
  exports: [JwtAuthGuard],
})
export class AuthModule {}
