import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module.js';
import { requireEnv, requirePositiveInt } from './env.js';
import { DataApiExceptionFilter } from './data-api/data-api-exception.filter.js';

/** A parsed `host:port` HTTP bind target. */
interface HttpEndpoint {
  readonly host: string;
  readonly port: number;
}

/**
 * Resolve the host and port the HTTP server must bind to.
 *
 * On a Lambda Web Function the platform supplies `AWS_LAMBDA_HTTP_ENDPOINT` in
 * `host:port` form. Elsewhere both `HOST` and `PORT` are mandatory.
 */
export function resolveHttpEndpoint(config: ConfigService): HttpEndpoint {
  const raw = config.get<string>('AWS_LAMBDA_HTTP_ENDPOINT')?.trim();
  if (raw) {
    const lastColon = raw.lastIndexOf(':');
    const host = raw.slice(0, lastColon);
    const port = Number(raw.slice(lastColon + 1));
    if (lastColon <= 0 || !Number.isInteger(port) || port <= 0) {
      throw new Error('AWS_LAMBDA_HTTP_ENDPOINT must be in host:port form');
    }
    return { host, port };
  }
  return {
    host: requireEnv(config, 'HOST'),
    port: requirePositiveInt(config, 'PORT'),
  };
}

/**
 * Build and configure the Nest application without binding a port.
 *
 * Exported so tests (and any other embedder) can exercise the app, and so the
 * Web Function entry point can start it on import. Mirrors the HTTP surface the
 * e2e tests assemble by hand: global `ValidationPipe`, the Data-API exception
 * filter, and CORS for the configured frontend origin(s).
 */
export async function createApp(): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  // Translate Data-API errors (not-found/invalid/session-expired/unavailable)
  // into safe, non-disclosing HTTP responses.
  app.useGlobalFilters(new DataApiExceptionFilter());
  // CORS: comma-separated allowlist of frontend origins. The app uses bearer
  // tokens (not cookies), so credentials stay disabled.
  const corsOrigin = requireEnv(app.get(ConfigService), 'CORS_ORIGIN')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  app.enableCors({
    origin: corsOrigin,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: false,
  });
  return app;
}

/**
 * Start the HTTP server on the resolved endpoint.
 *
 * Runs both locally (`node dist/main.js`) and on a Lambda Web Function, where
 * the platform imports this module through a generated wrapper rather than
 * executing it as the main entry file — so the server must start on import.
 */
async function startServer(): Promise<void> {
  const app = await createApp();
  const { host, port } = resolveHttpEndpoint(app.get(ConfigService));
  await app.listen(port, host);
}

// Start on import, except under tests (which build the app via
// `Test.createTestingModule` and must not bind a port).
if (process.env.NODE_ENV !== 'test') {
  await startServer();
}
