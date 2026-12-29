import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import {
  WebFunction,
  WebFunctionAuthType,
  WebFunctionCode,
  WebFunctionRuntime,
} from 'aws-cdk-lib/aws-lambda';
import { type AgentInfraConfig, hasPlaceholders } from './config';
import { bedrockInvokeResources } from './bedrock-arns';

/**
 * Map a day count to a CloudWatch `RetentionDays` enum value. The enum's values
 * ARE the day counts, so an exact match is returned directly; anything else
 * falls back to the nearest supported retention (one month).
 */
function toRetentionDays(days: number): logs.RetentionDays {
  const supported = Object.values(logs.RetentionDays).filter(
    (v): v is number => typeof v === 'number',
  );
  return supported.includes(days)
    ? (days as logs.RetentionDays)
    : logs.RetentionDays.ONE_MONTH;
}

/** Props for the agent-service stack. */
export interface AgentServiceStackProps extends cdk.StackProps {
  readonly config: AgentInfraConfig;
  /**
   * Absolute path to the built agent deployment package (the directory that
   * contains `dist/`, `package.json` and production `node_modules`). CDK stages
   * it to a versioned bucket it manages and the Web Function reads it from S3.
   */
  readonly codePath: string;
}

/**
 * The Finlux v2 agent service as an AWS Lambda **Web Function** (design
 * Decision 5). The NestJS HTTP server runs on Lambda directly — no adapter, no
 * container, no API Gateway. The NestJS bootstrap (`agent/src/main.ts`) starts
 * on import and listens on the host/port Lambda supplies in
 * `AWS_LAMBDA_HTTP_ENDPOINT`.
 *
 * Resources:
 *  - `logs.LogGroup` — the function's log group with an explicit retention
 *    (the platform would otherwise create it never-expiring).
 *  - `iam.Role` execution role — the ONLY runtime IAM: `bedrock:InvokeModel`
 *    scoped to the inference profile + its underlying foundation models (no
 *    `bedrock:*`, no Amplify IAM — the Data API uses apikey + the forwarded JWT)
 *    plus the managed basic CloudWatch Logs permissions.
 *  - `WebFunction` (L2) — Node.js 24 runtime, entry point `dist/main.js`,
 *    `ApplicationManaged` auth (so the `Authorization: Bearer <JWT>` header
 *    reaches the app and our JWT guard validates it), timeout, per-environment
 *    concurrency, runtime env vars, and its managed HTTPS endpoint with an
 *    optional per-endpoint rate limit / max environments.
 *
 * Deliberately NOT created (Lambda makes them unnecessary — lower cost / fewer
 * moving parts): ALB, ACM certificate, API Gateway, ECR repo + access role,
 * VPC/subnets/NAT, `bedrock-runtime` VPC endpoint.
 */
export class AgentServiceStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: AgentServiceStackProps) {
    super(scope, id, props);
    const { config, codePath } = props;

    // Surface unfilled placeholders as a synth-time warning (not an error, so
    // you can still review the template before supplying real values).
    const missing = hasPlaceholders(config);
    if (missing.length > 0) {
      cdk.Annotations.of(this).addWarning(
        `Config still has placeholder values: ${missing.join(', ')}. ` +
          'Supply them (-c key=value or env vars) before `cdk deploy`.',
      );
    }

    // ---- CloudWatch log group (explicit retention) ------------------------
    const logGroup = new logs.LogGroup(this, 'LogGroup', {
      retention: toRetentionDays(config.logRetentionDays),
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // ---- IAM: execution role (runtime) ------------------------------------
    // The running function assumes this. Beyond the managed basic-execution
    // permissions (CloudWatch Logs), its ONLY permission is InvokeModel, scoped
    // to the configured inference profile and the foundation models it routes
    // to (a `us.` cross-region profile needs both — see bedrock-arns.ts).
    const executionRole = new iam.Role(this, 'ExecutionRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description:
        'Finlux agent Web Function execution role - bedrock:InvokeModel only, scoped to the model.',
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName(
          'service-role/AWSLambdaBasicExecutionRole',
        ),
      ],
    });

    // ---- Web Function ------------------------------------------------------
    const fn = new WebFunction(this, 'AgentFunction', {
      webFunctionName: 'finlux-agent',
      runtime: WebFunctionRuntime.NODEJS_24_X,
      // The server starts on import and listens on AWS_LAMBDA_HTTP_ENDPOINT.
      // The deployed asset is a SELF-CONTAINED webpack bundle (its `main.js`
      // plus dynamic chunks and a commonjs `package.json`) — no node_modules.
      // A pnpm node_modules is NOT portable to Lambda (symlinked layout breaks
      // transitive resolution, e.g. @nestjs/common -> uid), so we bundle.
      entryPoint: 'main.js',
      // CDK stages the bundle dir into a managed, versioned, SSE-S3 bucket and
      // grants the Lambda service principal read on the code object. `codePath`
      // must point at the webpack output dir (agent/dist-bundle), built with
      // `pnpm --dir agent build && node agent/run-webpack.cjs`.
      code: WebFunctionCode.fromAssetToManagedBucket(codePath),
      role: executionRole,
      // ApplicationManaged: Lambda does NOT authenticate and forwards the
      // Authorization header to the app, where the JWT guard validates the
      // Cognito bearer token. (IAM_AUTH would strip Authorization and break the
      // HTTP + Bearer <JWT> contract specs 2/4 depend on.)
      defaultEndpointAuth: WebFunctionAuthType.APPLICATION_MANAGED,
      timeout: cdk.Duration.seconds(config.timeoutSeconds),
      maxConcurrencyPerEnvironment: config.maxConcurrencyPerEnvironment,
      logGroup,
      environment: {
        // AWS_REGION is provided by the Lambda runtime — do NOT set it here.
        AMPLIFY_BACKEND_URL: config.amplifyBackendUrl,
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: config.amplifyBackendPublishableKey,
        AGENT_MODEL_ID: config.agentModelId,
        AGENT_MAX_TOKENS: config.agentMaxTokens,
        AGENT_CONTEXT_MAX_MESSAGES: config.agentContextMaxMessages,
        CORS_ORIGIN: config.corsOrigin,
      },
      // Home-Region endpoint with optional coarse caps (0 = leave to account
      // quota). These protect Bedrock under bursts; they are per endpoint/
      // Region, not per user.
      defaultEndpoint: {
        ...(config.rateLimit > 0 ? { rateLimit: config.rateLimit } : {}),
        ...(config.maxEnvironments > 0
          ? { maxEnvironments: config.maxEnvironments }
          : {}),
      },
    });

    // The agent's ONLY runtime IAM need. Scoped to the model/inference-profile
    // ARN(s) — never bedrock:*, never a wildcard resource.
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'InvokeBedrockModel',
        effect: iam.Effect.ALLOW,
        actions: ['bedrock:InvokeModel'],
        resources: bedrockInvokeResources(this, config.agentModelId),
      }),
    );

    // ---- Outputs -----------------------------------------------------------
    new cdk.CfnOutput(this, 'EndpointUrl', {
      value: `https://${fn.endpoint.domainName}`,
      description:
        'Public HTTPS URL of the agent Web Function endpoint (the frontend API base).',
    });
    new cdk.CfnOutput(this, 'WebFunctionName', {
      value: fn.webFunctionName,
      description: 'Lambda Web Function name.',
    });
    new cdk.CfnOutput(this, 'ExecutionRoleArn', {
      value: executionRole.roleArn,
      description: 'Runtime role (bedrock:InvokeModel only).',
    });
  }
}
