import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { DataApiExceptionFilter } from './data-api/data-api-exception.filter.js';

/** Default host/port used for local development when the Lambda Web Function
 * runtime does not provide `AWS_LAMBDA_HTTP_ENDPOINT`. */
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8000;

/** A parsed `host:port` HTTP bind target. */
interface HttpEndpoint {
  readonly host: string;
  readonly port: number;
}

/**
 * Resolve the host and port the HTTP server must bind to.
 *
 * On a Lambda Web Function the platform supplies `AWS_LAMBDA_HTTP_ENDPOINT` in
 * `host:port` form and the server MUST listen on exactly that. Locally the var
 * is unset, so we fall back to `PORT` (kept for the documented dev setup) or
 * `127.0.0.1:8000`.
 */
export function resolveHttpEndpoint(): HttpEndpoint {
  const raw = process.env.AWS_LAMBDA_HTTP_ENDPOINT;
  if (raw) {
    const lastColon = raw.lastIndexOf(':');
    const host = lastColon > 0 ? raw.slice(0, lastColon) : raw;
    const port = Number(raw.slice(lastColon + 1));
    if (host && Number.isFinite(port)) {
      return { host, port };
    }
  }
  const envPort = Number(process.env.PORT);
  return {
    host: DEFAULT_HOST,
    port: Number.isFinite(envPort) && envPort > 0 ? envPort : DEFAULT_PORT,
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
  // CORS: allow the configured frontend origin(s) to call the API from the
  // browser. `CORS_ORIGIN` is a comma-separated allowlist; it defaults to the
  // local dev frontend so the documented setup works out of the box. The app
  // uses bearer tokens in the `Authorization` header (not cookies), so
  // credentials stay disabled and no wildcard origin is used.
  const corsOrigin = (process.env.CORS_ORIGIN ?? 'http://localhost:3000')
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
  const { host, port } = resolveHttpEndpoint();
  await app.listen(port, host);
}

// Start on import, except under tests (which build the app via
// `Test.createTestingModule` and must not bind a port).
if (process.env.NODE_ENV !== 'test') {
  await startServer();
}
