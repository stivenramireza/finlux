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
import { type AgentInfraConfig } from './config';
import { bedrockInvokeResources } from './bedrock-arns';

/**
 * Validate a day count against the CloudWatch `RetentionDays` enum (whose values
 * ARE the day counts). An unsupported value fails instead of being replaced.
 */
function toRetentionDays(days: number): logs.RetentionDays {
  if (!Object.values(logs.RetentionDays).includes(days)) {
    throw new Error(`Unsupported log retention: ${days} days.`);
  }
  return days as logs.RetentionDays;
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
 *  - `iam.Role` execution role — the ONLY runtime IAM: Bedrock invoke (when
 *    Bedrock is the provider) scoped to the inference profile + its underlying
 *    foundation models (no `bedrock:*`, no Amplify IAM — the Data API uses apikey + the forwarded JWT)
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

    // ---- CloudWatch log group (explicit retention) ------------------------
    const logGroup = new logs.LogGroup(this, 'LogGroup', {
      retention: toRetentionDays(config.logRetentionDays),
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // ---- IAM: execution role (runtime) ------------------------------------
    const executionRole = new iam.Role(this, 'ExecutionRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description: 'Finlux agent Web Function execution role.',
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName(
          'service-role/AWSLambdaBasicExecutionRole',
        ),
      ],
    });

    // ---- Provider-specific environment ------------------------------------
    const providerEnvironment: Record<string, string> =
      config.agentProvider === 'bedrock'
        ? {
            AWS_REGION: config.region,
            BEDROCK_MODEL_ID: config.bedrockModelId!,
          }
        : {
            GEMINI_MODEL_ID: config.geminiModelId!,
            // CloudFormation dynamic reference: the key is not in the template.
            GEMINI_API_KEY: config.geminiApiKey!
          };

    // ---- Web Function ------------------------------------------------------
    const fn = new WebFunction(this, 'AgentFunction', {
      webFunctionName: 'finlux-agent',
      runtime: WebFunctionRuntime.NODEJS_24_X,
      entryPoint: 'main.js',
      code: WebFunctionCode.fromAssetToManagedBucket(codePath),
      role: executionRole,
      defaultEndpointAuth: WebFunctionAuthType.APPLICATION_MANAGED,
      timeout: cdk.Duration.seconds(config.timeoutSeconds),
      maxConcurrencyPerEnvironment: config.maxConcurrencyPerEnvironment,
      logGroup,
      environment: {
        AMPLIFY_BACKEND_URL: config.amplifyBackendUrl,
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: config.amplifyBackendPublishableKey,
        AGENT_PROVIDER: config.agentProvider,
        AGENT_TIME_ZONE: config.agentTimeZone,
        AGENT_MAX_TOKENS: config.agentMaxTokens,
        AGENT_CONTEXT_MAX_MESSAGES: config.agentContextMaxMessages,
        CORS_ORIGIN: config.corsOrigin,
        ...providerEnvironment,
      },
      defaultEndpoint: {
        ...(config.rateLimit > 0 ? { rateLimit: config.rateLimit } : {}),
        ...(config.maxEnvironments > 0
          ? { maxEnvironments: config.maxEnvironments }
          : {}),
      },
    });

    // Bedrock only. Strands streams by default, so it needs the streaming action too.
    if (config.agentProvider === 'bedrock') {
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          sid: 'InvokeBedrockModel',
          effect: iam.Effect.ALLOW,
          actions: [
            'bedrock:InvokeModel',
            'bedrock:InvokeModelWithResponseStream',
          ],
          resources: bedrockInvokeResources(this, config.bedrockModelId!),
        }),
      );
    }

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
      description: 'Runtime execution role.',
    });
  }
}
