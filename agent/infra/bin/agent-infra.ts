#!/usr/bin/env node
import 'source-map-support/register';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { AgentServiceStack } from '../lib/agent-service-stack';
import { resolveConfig } from '../lib/config';

/**
 * CDK app entrypoint for the Finlux v2 agent service infrastructure.
 *
 * Deploys (design Decision 5, spec `agent-service-strands-fargate`, runtime =
 * AWS Lambda Web Function):
 *   - the function's CloudWatch log group with an explicit retention,
 *   - an execution role carrying ONLY `bedrock:InvokeModel` scoped to the model
 *     (plus basic CloudWatch Logs), and
 *   - a Lambda Web Function running the NestJS HTTP server (Node.js 24, entry
 *     point `dist/main.js`, ApplicationManaged auth) with its managed HTTPS
 *     endpoint.
 *
 * Region is pinned to the project's single Region (default us-east-2); the
 * new-AWS-experience forbids cross-Region resources. Nothing is created until
 * you run `cdk deploy` — review with `cdk synth` / `cdk diff` first.
 *
 * `codePath` points at the agent deployment package (a dir with a built
 * `dist/`, `package.json`, and production-only `node_modules`). Override it with
 * `-c codePath=<abs-or-relative-path>`; it defaults to the agent app root (the
 * parent of `infra/`). For a lean Lambda asset, point it at a production tree
 * built with `pnpm install --prod` (dev dependencies excluded).
 */
const here = __dirname;
const agentRoot = path.resolve(here, '..', '..');

const app = new cdk.App();
const config = resolveConfig(app);

const codePathCtx = app.node.tryGetContext('codePath') as string | undefined;
const codePath = codePathCtx
  ? path.resolve(agentRoot, codePathCtx)
  : agentRoot;

new AgentServiceStack(app, 'FinluxAgentService', {
  env: { account: config.account, region: config.region },
  description:
    'Finlux v2 agent service: Lambda Web Function + IAM (execution role: bedrock:InvokeModel only).',
  config,
  codePath,
  tags: {
    Project: 'finlux',
    Component: 'agent-service',
    ManagedBy: 'cdk',
    Spec: 'agent-service-strands-fargate',
  },
});

app.synth();
