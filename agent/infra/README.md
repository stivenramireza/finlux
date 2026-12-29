# Finlux v2 agent — infrastructure (AWS CDK)

Infrastructure-as-code for **task 12** of the `agent-service-strands-fargate`
spec: the v2 agent service as an **AWS Lambda Web Function** (Decision 5). The
NestJS HTTP server runs on Lambda directly — no adapter, no container, no API
Gateway. `agent/src/main.ts` starts the server on import and listens on the
host/port Lambda supplies in `AWS_LAMBDA_HTTP_ENDPOINT`.

> **Nothing here is deployed automatically.** These files are for review. Review
> with `cdk synth` / `cdk diff`, then deploy **only** with explicit go-ahead,
> to a **non-production** environment first. Region is pinned to **us-east-2**.

## What this stack creates

| Resource | Purpose |
|---|---|
| `logs.LogGroup` | the function's log group with an explicit retention (else the platform creates it never-expiring) |
| IAM **execution role** | runtime role — managed basic CloudWatch Logs + **only** `bedrock:InvokeModel`, scoped to the model/inference-profile ARNs |
| `WebFunction` (L2) | Node.js 24, entry point `dist/main.js`, `ApplicationManaged` auth, timeout, per-env concurrency, runtime env vars |
| `WebFunctionEndpoint` | managed HTTPS endpoint (`prod`, home Region), with optional `rateLimit` / `maxEnvironments` |

CDK also stages the built code into a **managed, versioned, SSE-S3 bucket** and
grants the Lambda service principal read on the code object (the Web Function
reads its code from S3 on every sandbox start).

**Deliberately not created** (Lambda makes them unnecessary → lower cost, fewer
moving parts): ALB, ACM certificate, API Gateway, ECR repo + access role,
VPC/subnets/NAT, `bedrock-runtime` VPC endpoint.

## Auth mode (important)

The endpoint is **`ApplicationManaged`**: Lambda does **not** authenticate and
forwards the `Authorization` header to the app, where the JWT guard validates
the Cognito bearer token. CDK emits a warning that the endpoint is public and
the app must authenticate — that is **by design** here. We do **not** use
`IamAuth`, which would strip `Authorization` and break the HTTP + `Bearer <JWT>`
contract specs 2/4 depend on. The endpoint is reachable from the internet; treat
forwarded headers as untrusted (the real client IP is the last `X-Forwarded-For`
value).

## Cost note (read before deploying)

Lambda bills **active CPU + memory while an environment lives**, so idle cost is
effectively **zero** (no always-warm instance). The first request after idle
pays a **cold start** (sandbox + Node + Strands/Bedrock SDK init); the chat
shows a "thinking…" state, so it is acceptable. What drives CPU cost is how many
environments open, not how many turns are served. Bedrock is billed per token on
top. If an instant first response is ever required, add Provisioned Concurrency
(a base cost) — not enabled here.

## Configuration

No account-specific value is hard-coded. Supply config via CDK context
(`-c key=value`) or environment variables. Required values default to
`REPLACE_ME` and raise a synth-time warning until filled. **`AWS_REGION` is
supplied by the Lambda runtime — it is not a configurable env var.**

| Context key | Env var | Default | Notes |
|---|---|---|---|
| `account` | `CDK_DEFAULT_ACCOUNT` | (from CLI) | set automatically by the CDK CLI |
| `region` | `CDK_DEFAULT_REGION` | `us-east-2` | must be us-east-2 |
| `amplifyBackendUrl` | `AMPLIFY_BACKEND_URL` | `REPLACE_ME` | Amplify backend base URL |
| `amplifyBackendPublishableKey` | `AMPLIFY_BACKEND_PUBLISHABLE_KEY` | `REPLACE_ME` | **not secret** (apikey) |
| `agentModelId` | `AGENT_MODEL_ID` | `us.amazon.nova-2-lite-v1:0` | `us.` inference profile |
| `agentMaxTokens` | `AGENT_MAX_TOKENS` | `1024` | always set |
| `agentContextMaxMessages` | `AGENT_CONTEXT_MAX_MESSAGES` | `20` | prior turns as context |
| `corsOrigin` | `CORS_ORIGIN` | `REPLACE_ME` | spec-4 frontend origin |
| `timeoutSeconds` | `AGENT_TIMEOUT_SECONDS` | `300` | function timeout (3–900) |
| `maxConcurrencyPerEnvironment` | `AGENT_MAX_CONCURRENCY_PER_ENV` | `10` | concurrent requests per environment (1–128) |
| `rateLimit` | `AGENT_RATE_LIMIT` | `0` | per-endpoint req/s cap; `0` = account quota. Accepts 0, 100–1000 by 100, 2000–10000 by 1000 |
| `maxEnvironments` | `AGENT_MAX_ENVIRONMENTS` | `0` | cap on environments (≥2); `0` = account quota |
| `logRetentionDays` | `AGENT_LOG_RETENTION_DAYS` | `30` | CloudWatch Logs retention |

Secrets: none required today (Bedrock via the execution role; the publishable
key is not secret). If one is ever needed, reference it by ARN from Secrets
Manager or SSM and grant the execution role read on that ARN — never inline it.

The `rateLimit` / `maxEnvironments` / `maxConcurrencyPerEnvironment` knobs are
**per endpoint/Region, not per user**. A per-user quota (by `sub`), if ever
required, lives in app code.

## Review & deploy workflow

```bash
# 0. Build the agent app so dist/ exists, then a production install so the
#    staged node_modules are runtime-only (from agent/):
pnpm --dir agent build
#    (the CDK asset stages agent/ excluding src, infra, test, dev config)

cd agent/infra
pnpm install

# 1. Review (no AWS changes)
pnpm run typecheck
pnpm run synth \
  -c amplifyBackendUrl=https://<branch>--<app>.backend.amplify.app \
  -c amplifyBackendPublishableKey=<publishable-key> \
  -c corsOrigin=https://<frontend-origin>
pnpm run diff   # against the deployed stack, once it exists

# 2. First-time only, with active credentials:
pnpm run bootstrap aws://<account>/us-east-2

# 3. Deploy (ONLY with go-ahead; non-production first):
pnpm run deploy \
  -c amplifyBackendUrl=... -c amplifyBackendPublishableKey=... -c corsOrigin=...
```

The stack outputs the Web Function endpoint HTTPS URL, the function name, and the
execution role ARN. Point the frontend's API base at the endpoint URL; verify
`GET /health` returns `{ "status": "ok" }` (the health route is `/health`, never
`/ping`, which the platform reserves).

## Empirical verification (task 10, after a non-prod deploy)

- The execution role can `bedrock:InvokeModel` the exact `us.` profile id.
- Lambda egress reaches the Data API (`*.amplify.app`) and
  `bedrock-runtime.us-east-2.amazonaws.com`.
- The NestJS server starts on import and listens on `AWS_LAMBDA_HTTP_ENDPOINT`;
  `GET /health` responds and the `Authorization` header reaches the app
  (confirming `ApplicationManaged`); a representative turn completes within the
  function timeout.
