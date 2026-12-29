import type { ConfigService } from '@nestjs/config';

/** Reads a mandatory environment variable; throws if missing or blank. */
export function requireEnv(config: ConfigService, key: string): string {
  const value = config.get<string>(key)?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

/** Reads a mandatory environment variable that must be a positive integer. */
export function requirePositiveInt(config: ConfigService, key: string): number {
  const value = Number(requireEnv(config, key));
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Environment variable ${key} must be a positive integer`);
  }
  return value;
}
