import type { App } from 'aws-cdk-lib';

/**
 * Resolved, validated configuration for the agent-service stack. Values come
 * from CDK context (`-c key=value` or `cdk.context.json`) or environment
 * variables. There are no default values: a missing one fails at synth time.
 *
 * The Gemini API key is never read here: only the NAME of the Secrets Manager
 * secret that holds it.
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
  /** LLM backend the agent uses. */
  readonly agentProvider: 'bedrock' | 'gemini';
  /** Max output tokens per model call. */
  readonly agentMaxTokens: string;
  /** IANA time zone the agent tools use, e.g. `America/Bogota`. */
  readonly agentTimeZone: string;
  /** Prior conversation turns passed to the agent as context. */
  readonly agentContextMaxMessages: string;
  /** Allowed browser origin(s) for CORS, comma-separated. */
  readonly corsOrigin: string;
  /** Bedrock inference-profile id. Only set when the provider is bedrock. */
  readonly bedrockModelId?: string;
  /** Gemini model id. Only set when the provider is gemini. */
  readonly geminiModelId?: string;
  /** Secrets Manager secret (plain text) with the Gemini API key. */
  readonly geminiApiKey?: string;

  // ---- Web Function sizing / behavior ----
  /**
   * Function timeout in seconds (3–900). Must exceed worst-case turn latency
   * (model + tool round-trips + a cold start).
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

/** Reads a mandatory value from CDK context first, then process.env. */
function read(app: App, key: string, envVar: string): string {
  const raw = app.node.tryGetContext(key) ?? process.env[envVar];
  const value = raw === undefined ? '' : String(raw).trim();
  if (!value) {
    throw new Error(`Missing config: set ${envVar} or pass -c ${key}=<value>.`);
  }
  return value;
}

function readNumber(app: App, key: string, envVar: string): number {
  const raw = read(app, key, envVar);
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`Config "${key}" must be a number, got "${raw}".`);
  }
  return n;
}

/** Only the variables of the active provider are required. */
function readProvider(app: App, region: string) {
  const agentProvider = read(app, 'agentProvider', 'AGENT_PROVIDER');
  if (agentProvider === 'bedrock') {
    if (read(app, 'bedrockRegion', 'AWS_REGION') !== region) {
      throw new Error(`AWS_REGION must match the stack Region (${region}).`);
    }
    return {
      agentProvider: 'bedrock' as const,
      bedrockModelId: read(app, 'bedrockModelId', 'BEDROCK_MODEL_ID'),
    };
  }
  if (agentProvider === 'gemini') {
    return {
      agentProvider: 'gemini' as const,
      geminiModelId: read(app, 'geminiModelId', 'GEMINI_MODEL_ID'),
      geminiApiKey: read(app, 'geminiApiKey', 'GEMINI_API_KEY'),
    };
  }
  throw new Error(`Unknown AGENT_PROVIDER: ${agentProvider}`);
}

/** Resolves and validates the stack config, failing fast at synth time. */
export function resolveConfig(app: App): AgentInfraConfig {
  const account = read(app, 'account', 'CDK_DEFAULT_ACCOUNT');
  const region = read(app, 'region', 'CDK_DEFAULT_REGION');

  if (region !== 'us-east-2') {
    // The new-AWS-experience pins every regional resource to the project Region.
    // Change this guard only if your project's selected Region is not us-east-2.
    throw new Error(`Region must be us-east-2 (got "${region}").`);
  }

  return {
    account,
    region,
    ...readProvider(app, region),
    amplifyBackendUrl: read(app, 'amplifyBackendUrl', 'AMPLIFY_BACKEND_URL'),
    amplifyBackendPublishableKey: read(
      app,
      'amplifyBackendPublishableKey',
      'AMPLIFY_BACKEND_PUBLISHABLE_KEY',
    ),
    agentMaxTokens: read(app, 'agentMaxTokens', 'AGENT_MAX_TOKENS'),
    agentTimeZone: read(app, 'agentTimeZone', 'AGENT_TIME_ZONE'),
    agentContextMaxMessages: read(
      app,
      'agentContextMaxMessages',
      'AGENT_CONTEXT_MAX_MESSAGES',
    ),
    corsOrigin: read(app, 'corsOrigin', 'CORS_ORIGIN'),
    timeoutSeconds: readNumber(app, 'timeoutSeconds', 'AGENT_TIMEOUT_SECONDS'),
    maxConcurrencyPerEnvironment: readNumber(
      app,
      'maxConcurrencyPerEnvironment',
      'AGENT_MAX_CONCURRENCY_PER_ENV',
    ),
    rateLimit: readNumber(app, 'rateLimit', 'AGENT_RATE_LIMIT'),
    maxEnvironments: readNumber(app, 'maxEnvironments', 'AGENT_MAX_ENVIRONMENTS'),
    logRetentionDays: readNumber(app, 'logRetentionDays', 'AGENT_LOG_RETENTION_DAYS'),
  };
}
