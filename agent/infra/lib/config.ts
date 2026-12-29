import type { App } from 'aws-cdk-lib';

/**
 * Resolved, validated configuration for the agent-service stack. Values come
 * from CDK context (`-c key=value` or `cdk.context.json`) with a fallback to
 * environment variables, so nothing account-specific is hard-coded in the repo.
 *
 * NONE of these are secrets: the Amplify publishable key is explicitly not
 * secret, and Bedrock credentials come from the execution role (never env). If a
 * real secret is ever needed, reference it by ARN from Secrets Manager / SSM
 * (see `lib/agent-service-stack.ts`), never inline here.
 */
export interface AgentInfraConfig {
  /** AWS account id (from CDK_DEFAULT_ACCOUNT or `-c account=`). */
  readonly account: string;
  /** Single project Region. Must be us-east-2 (new-AWS-experience). */
  readonly region: string;

  // ---- Web Function runtime environment (the agent reads these by name) ----
  /** Fixed base URL of the Amplify backend (Data API + iss/jwks). Layer 3 anchor. */
  readonly amplifyBackendUrl: string;
  /** Amplify publishable key — sent as `apikey` on every Data API call. NOT secret. */
  readonly amplifyBackendPublishableKey: string;
  /** Bedrock inference-profile id, e.g. `us.amazon.nova-2-lite-v1:0`. */
  readonly agentModelId: string;
  /** Max output tokens per Bedrock Converse call (always set — avoids throttling). */
  readonly agentMaxTokens: string;
  /** Prior conversation turns passed to the agent as context. */
  readonly agentContextMaxMessages: string;
  /** Allowed browser origin for CORS (the spec-4 frontend). */
  readonly corsOrigin: string;

  // ---- Web Function sizing / behavior ----
  /**
   * Function timeout in seconds (3–900). Must exceed worst-case turn latency
   * (Bedrock + tool round-trips + a cold start). Default 300.
   */
  readonly timeoutSeconds: number;
  /**
   * Max concurrent requests one execution environment handles (1–128). Kept
   * conservative because each turn makes a multi-second Bedrock call.
   */
  readonly maxConcurrencyPerEnvironment: number;
  /**
   * Optional coarse per-endpoint request-rate cap (req/s). The service accepts
   * 0, 100–1000 by 100, then 2000–10000 by 1000. 0 here means "unset" (leave it
   * to the account quota). It protects Bedrock under bursts; it is per
   * endpoint/Region, NOT per user.
   */
  readonly rateLimit: number;
  /**
   * Optional cap on the number of execution environments (>= 2). 0 here means
   * "unset" (scale limited only by the account vCPU quota).
   */
  readonly maxEnvironments: number;
  /** CloudWatch Logs retention, in days, for the function's log group. */
  readonly logRetentionDays: number;
}

const PLACEHOLDER = 'REPLACE_ME';

/** Reads a value from CDK context first, then process.env, then a default. */
function read(
  app: App,
  key: string,
  envVar: string,
  fallback?: string,
): string | undefined {
  const fromContext = app.node.tryGetContext(key) as string | undefined;
  return fromContext ?? process.env[envVar] ?? fallback;
}

function readNumber(
  app: App,
  key: string,
  envVar: string,
  fallback: number,
): number {
  const raw = read(app, key, envVar);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`Config "${key}" must be a number, got "${raw}".`);
  }
  return n;
}

/**
 * Resolves and validates the stack config. Required values with no safe default
 * fail fast at synth time with a clear message, rather than deploying a broken
 * service. Placeholder values are allowed through synth (so you can review the
 * template) but will make `cdk deploy` produce an obviously-wrong service — they
 * are meant to be replaced before any deploy.
 */
export function resolveConfig(app: App): AgentInfraConfig {
  const account =
    read(app, 'account', 'CDK_DEFAULT_ACCOUNT') ??
    process.env.CDK_DEFAULT_ACCOUNT;
  const region =
    read(app, 'region', 'CDK_DEFAULT_REGION', 'us-east-2') ?? 'us-east-2';

  if (region !== 'us-east-2') {
    // The new-AWS-experience pins every regional resource to the project Region.
    // Change this guard only if your project's selected Region is not us-east-2.
    throw new Error(
      `Region must be us-east-2 (got "${region}"). The agent and Bedrock must ` +
        'live in the project Region; cross-Region is not allowed.',
    );
  }
  if (!account) {
    throw new Error(
      'AWS account id is not set. Run with active credentials (the CDK CLI sets ' +
        'CDK_DEFAULT_ACCOUNT) or pass `-c account=<id>`.',
    );
  }

  return {
    account,
    region,
    amplifyBackendUrl: read(
      app,
      'amplifyBackendUrl',
      'AMPLIFY_BACKEND_URL',
      PLACEHOLDER,
    )!,
    amplifyBackendPublishableKey: read(
      app,
      'amplifyBackendPublishableKey',
      'AMPLIFY_BACKEND_PUBLISHABLE_KEY',
      PLACEHOLDER,
    )!,
    agentModelId: read(
      app,
      'agentModelId',
      'AGENT_MODEL_ID',
      'us.amazon.nova-2-lite-v1:0',
    )!,
    agentMaxTokens: read(app, 'agentMaxTokens', 'AGENT_MAX_TOKENS', '1024')!,
    agentContextMaxMessages: read(
      app,
      'agentContextMaxMessages',
      'AGENT_CONTEXT_MAX_MESSAGES',
      '20',
    )!,
    corsOrigin: read(app, 'corsOrigin', 'CORS_ORIGIN', PLACEHOLDER)!,

    timeoutSeconds: readNumber(app, 'timeoutSeconds', 'AGENT_TIMEOUT_SECONDS', 300),
    maxConcurrencyPerEnvironment: readNumber(
      app,
      'maxConcurrencyPerEnvironment',
      'AGENT_MAX_CONCURRENCY_PER_ENV',
      10,
    ),
    rateLimit: readNumber(app, 'rateLimit', 'AGENT_RATE_LIMIT', 0),
    maxEnvironments: readNumber(app, 'maxEnvironments', 'AGENT_MAX_ENVIRONMENTS', 0),
    logRetentionDays: readNumber(app, 'logRetentionDays', 'AGENT_LOG_RETENTION_DAYS', 30),
  };
}

/** True if any required-but-placeholder value still needs to be filled in. */
export function hasPlaceholders(config: AgentInfraConfig): string[] {
  const missing: string[] = [];
  if (config.amplifyBackendUrl === PLACEHOLDER) missing.push('amplifyBackendUrl');
  if (config.amplifyBackendPublishableKey === PLACEHOLDER)
    missing.push('amplifyBackendPublishableKey');
  if (config.corsOrigin === PLACEHOLDER) missing.push('corsOrigin');
  return missing;
}
