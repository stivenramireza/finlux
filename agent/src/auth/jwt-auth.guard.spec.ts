import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Mock `jose` so the guard is unit-testable without a live JWKS endpoint or
 * network. `createRemoteJWKSet` returns an opaque key getter; `jwtVerify`
 * resolves/rejects per the scripted value set by each test.
 */
const jwtVerifyMock = vi.fn();
vi.mock('jose', () => ({
  createRemoteJWKSet: vi.fn(() => () => Promise.resolve({})),
  jwtVerify: (...args: unknown[]): unknown => jwtVerifyMock(...args),
}));

// Import AFTER vi.mock so the guard binds to the mocked `jose`.
const { JwtAuthGuard } = await import('./jwt-auth.guard.js');

// A fixed backend URL so the guard (and issuer/JWKS derivation) is testable
// without any ambient environment variable.
const BASE_URL = 'https://backend.example.amplify.app';

function configService(
  overrides: Record<string, string | undefined> = {},
): ConfigService {
  const values: Record<string, string | undefined> = {
    AMPLIFY_BACKEND_URL: BASE_URL,
    ...overrides,
  };
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

/** Minimal ExecutionContext wrapping a request with the given Authorization. */
function ctxWithAuth(authorization?: string | string[]): {
  ctx: ExecutionContext;
  request: Record<string, unknown>;
} {
  const request: Record<string, unknown> = {
    headers: authorization === undefined ? {} : { authorization },
  };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { ctx, request };
}

describe('JwtAuthGuard', () => {
  beforeEach(() => {
    jwtVerifyMock.mockReset();
  });

  it('throws at construction if AMPLIFY_BACKEND_URL is missing', () => {
    expect(
      () => new JwtAuthGuard(configService({ AMPLIFY_BACKEND_URL: undefined })),
    ).toThrow(/AMPLIFY_BACKEND_URL/);
  });

  it('rejects a request with no Authorization header (401)', async () => {
    const guard = new JwtAuthGuard(configService());
    const { ctx } = ctxWithAuth(undefined);
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(jwtVerifyMock).not.toHaveBeenCalled();
  });

  it('rejects a non-Bearer scheme (401) without verifying', async () => {
    const guard = new JwtAuthGuard(configService());
    const { ctx } = ctxWithAuth('Basic abc123');
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(jwtVerifyMock).not.toHaveBeenCalled();
  });

  it('rejects when verification fails (bad signature/issuer/expiry → 401)', async () => {
    jwtVerifyMock.mockRejectedValue(new Error('signature verification failed'));
    const guard = new JwtAuthGuard(configService());
    const { ctx } = ctxWithAuth('Bearer bad.token.here');
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a verified token with no usable sub (401)', async () => {
    jwtVerifyMock.mockResolvedValue({ payload: { sub: '' } });
    const guard = new JwtAuthGuard(configService());
    const { ctx } = ctxWithAuth('Bearer x.y.z');
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('accepts a valid token: sets request.user (sub → userId) + request.accessToken', async () => {
    jwtVerifyMock.mockResolvedValue({
      payload: { sub: 'sub-canonical-123', email: 'u@example.com' },
    });
    const guard = new JwtAuthGuard(configService());
    const { ctx, request } = ctxWithAuth('Bearer the.jwt.token');

    await expect(guard.canActivate(ctx)).resolves.toBe(true);

    expect(request.user).toEqual({
      userId: 'sub-canonical-123',
      email: 'u@example.com',
    });
    // The raw token is stashed for forwarding to the Data API (never altered).
    expect(request.accessToken).toBe('the.jwt.token');
  });

  it('verifies with the issuer derived from AMPLIFY_BACKEND_URL (trailing slash stripped)', async () => {
    jwtVerifyMock.mockResolvedValue({ payload: { sub: 's' } });
    const guard = new JwtAuthGuard(
      configService({ AMPLIFY_BACKEND_URL: `${BASE_URL}/` }),
    );
    const { ctx } = ctxWithAuth('Bearer a.b.c');
    await guard.canActivate(ctx);

    const options = jwtVerifyMock.mock.calls[0][2] as { issuer: string };
    expect(options.issuer).toBe(BASE_URL); // no trailing slash
  });

  it('passes the configured audience to jwtVerify when AGENT_JWT_AUDIENCE is set', async () => {
    jwtVerifyMock.mockResolvedValue({ payload: { sub: 's' } });
    const guard = new JwtAuthGuard(
      configService({ AGENT_JWT_AUDIENCE: 'finlux-agent' }),
    );
    const { ctx } = ctxWithAuth('Bearer a.b.c');
    await guard.canActivate(ctx);

    const options = jwtVerifyMock.mock.calls[0][2] as { audience?: string };
    expect(options.audience).toBe('finlux-agent');
  });
});
