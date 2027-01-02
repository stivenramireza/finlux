# Tasks — Agent service (v2)

Implementation plan. **spec 3** of the v2 migration. A **stateless NestJS Lambda
Web Function** running Strands Agents + Amazon Bedrock, whose MCP tools are
clients of the v2 Data API (spec 1) reached **on the user's behalf** (JWT from
spec 2). Continues the v1 agent's product behavior under the v2 architecture.
Region us-east-2; `production` not touched.

Authored by the Tech Lead against `design.md` (which folds the Solution
Architect's architecture). This spec is **100% backend**: implementation by the
**Backend Engineer**, with the Lambda deployment by the **DevOps
Engineer**. The **Frontend Engineer does nothing here** — spec 4
(`frontend-v2-rewire`) wires the chat UI to these endpoints.

> **Deployment change (v2.2):** the runtime was changed to **AWS Lambda**
> (deployed as a Node.js HTTP **Web Function**) — product-owner decision; the
> stateless, bursty, per-turn workload wants **zero idle cost** and per-request
> scaling. Supersedes v2.0 **ECS Fargate + ALB** and v2.1 **AWS App Runner**;
> validated by the Solution Architect. A Web Function runs the Node HTTP server
> directly (no event handler, no adapter, no container required): the NestJS app
> is essentially unchanged **except** its bootstrap — it must **start on module
> import and listen on `AWS_LAMBDA_HTTP_ENDPOINT`** instead of the long-running
> `node dist/main.js` — a small change to task 11, plus the DevOps deploy in
> task 12. The spec was renamed from `agent-service-strands-fargate` to
> **`agent-service-strands`** — the runtime is **not** Fargate (it is a Lambda
> Web Function); the historical `-fargate` suffix was dropped.

> `.kiro/specs/**` checkboxes are marked by the Tech Lead/PM (engineers are
> read-only on specs). The agent service lives under `agent/` (the NestJS app).
> Prefer `pnpm --dir agent` scripts. Never commit secrets or log tokens. The
> Amplify **site** build failing (spec 4) does NOT block this spec — the agent is
> a separate Lambda function.

## Backend Engineer

- [x] 1. Add/pin v2 agent dependencies + config keys
  - Add **Strands Agents** (`@strands-agents/sdk`, + `@strands-agents/harness`
    if the harness is used) and `jose` (JWKS verifier), pinned to exact versions.
    Keep `zod`. `@aws-sdk/client-bedrock-runtime` is a transitive dep of the
    Strands SDK (it reaches Bedrock internally) — a direct dependency on it is
    **not** required and no hand-rolled Converse loop ships (Decision 4).
  - Document in `agent/.env.example`: `AMPLIFY_BACKEND_URL`,
    `AMPLIFY_BACKEND_PUBLISHABLE_KEY`, `AGENT_MODEL_ID` (a Bedrock `us.`
    inference-profile id), `AGENT_CONTEXT_MAX_MESSAGES` (default 20),
    `AWS_REGION=us-east-2`, `CORS_ORIGIN`. Read via `ConfigService` by key name.
  - _Status: **done.** `@strands-agents/sdk` **1.30.0** pinned (the harness was
    not needed — the SDK's `Agent` + `BedrockModel` are used directly, so it was
    not added). The direct `@aws-sdk/client-bedrock-runtime` dep was **removed**
    (now only transitive via Strands). The dead v1 deps `@mastra/core`,
    `@mastra/mcp`, `@ai-sdk/google` were also removed (no longer imported).
    `.env.example` complete; `jose`/`zod` kept._
  - _Requirements: 8.1 · Design: Decisions 4, 5, Configuration_

- [x] 2. Rewrite `TransactionApiClient` as a PostgREST Data API client
  - Point the client at `<AMPLIFY_BACKEND_URL>/rest/...`, sending `apikey` +
    `Authorization: Bearer <JWT>` on every call. Implement the mapping in
    Design Decision 3 (list/get/create/update/delete/summarize), PostgREST syntax
    (`type=eq.`, `date=gte./lte.`, `order=`, `Prefer: return=representation`).
    **Preserve Layer 1** (token via RequestContext, never logged/returned) and
    **Layer 3** (fixed base URL = the Amplify backend + one-origin host allowlist,
    routes from templates + validated params). Map statuses →
    `TransactionApiError` (`[]`/0 rows ⇒ not-found; `409` ⇒ invalid-field;
    `401`/`5xx`/transport ⇒ service-unavailable). Never send `user_id` on create
    (server sets `auth.uid()`).
  - `amount` is a JSON **number** now: normalize to a 2-decimal decimal string on
    read and reuse the BigInt `decimal.ts` for `summarize` (no float, per currency).
  - _Status: done — `data-api/data-api.client.ts` (+ `isAllowedOrigin` Layer 3,
    status mapping, `decimal.ts`), with `data-api.client.spec.ts`._
  - _Requirements: 2.1, 2.2, 2.5, 3.3, 5.5 · Design: Decision 3_

- [x] 3. Make the MCP tools v2-ready (keep interfaces; relax `sub`)
  - Keep the tool set and `requestContextSchema`, but **relax
    `userId: z.string().uuid()` → `.min(1)`** (`sub` is not a uuid). Transaction
    `:id` stays uuid. Ensure each tool reads `{ userId, token }` from the
    server-side context (never an input field), and nothing leaks the token.
  - _Status: done — `agent/tools/*` + `tool.types.ts` (`ToolContext` server-side,
    not a model input). **Note for task 7:** these tools must be exposed to the
    model **through Strands** (`FunctionTool`/`tool()`), reading `{ userId, token }`
    from Strands' `invocationState` instead of the removed hand-rolled driver._
  - _Requirements: 1.3, 5.4 · Design: Decisions 2, 3_

- [x] 4. Conversation/message persistence via the Data API
  - Replace the v1 TypeORM `ConversationService` with a **Data API client**:
    create conversation (`POST /rest/conversations`, no `user_id`), ownership
    check + list (`GET /rest/conversations?...`), read last-N messages
    (`GET /rest/messages?conversation_id=eq.<id>&order=created_at.desc&limit=N`,
    reversed), create a turn (`POST /rest/messages`). Order by `created_at`
    (`conversations` is immutable — no `updated_at`, no `touch`). Not-owned ≡ 404
    (RLS returns `[]`).
  - _Status: done — `chat/conversation.service.ts` (Data API, not TypeORM)._
  - _Requirements: 1.4, 2.2 · Design: Decisions 1, 6_

- [x] 5. JWT auth guard (offline verify + forward)
  - A custom `AuthGuard`: verify the JWT offline against
    `<AMPLIFY_BACKEND_URL>/auth/jwks` (cache by `kid`), check `iss`, `aud`, `exp`;
    extract `sub` → `userId`. This is **fail-fast + context**, not the authority
    (the Data API + RLS is). Reject `401` without a valid token; never trust a
    client `userId`. Map a Data-API `401` mid-turn to a retriable "session
    expired" (not `502`).
  - _Status: done — `auth/jwt-auth.guard.ts` (`jose`/JWKS, `iss`+`exp`, optional
    `aud` via `AGENT_JWT_AUDIENCE`), `@AccessToken()`/`@CurrentUser()`. Unit spec
    is part of task 9._
  - _Requirements: 1.1, 1.3, 7.4 · Design: Decision 2_

- [x] 6. Port the system prompt + egress guardrail
  - Reuse `system-prompt.ts` (scope, no money movement, no regulated advice,
    grounding, capture-with-confirmation, one-by-one + same-month duplicate
    check, categorization + neutral default, Spanish/English, currency default by
    language, plain text) and `egress-guardrail.ts` (scrub JWT-shaped strings).
  - _Status: done — `agent/prompts/system-prompt.ts` (+ spec) and
    `agent/egress-guardrail.ts` (+ spec). Wire the prompt into the Strands
    `Agent` and keep the egress scrub at the single egress point (task 7)._
  - _Requirements: 2.3, 2.4, 3.1–3.8, 4.1–4.3, 5.1, 5.2, 5.4, 6.1–6.3 · Design:
    Guardrails_

- [x] 7. Strands + Bedrock agent (MANDATORY — no direct-Converse agent)
  - Build the agent on **Strands Agents**: a Strands `Agent` with
    `BedrockModel` (`@strands-agents/sdk/models/bedrock`) configured from
    `AGENT_MODEL_ID` (a `us.` inference profile) and **`maxTokens` always set`**;
    the ported `FINLUX_SYSTEM_PROMPT`; built-in/vended tools disabled (only the
    Finlux data tools). Expose the task-3 transaction operations as Strands
    tools (`FunctionTool`/`tool()`) whose **input schema carries only business
    params**. Pass the server-side `{ userId, token }` via Strands'
    **`invocationState`** and read it inside each tool handler (Layer 1 by
    construction — never a model input, never logged). Keep the tool handlers
    thin wrappers over `TransactionApiClient`. Apply the egress guardrail to the
    final text. Fail fast with a clear error if model/credentials are missing.
  - **Remove** the hand-rolled direct-Converse driver (`agent/bedrock-agent.ts`)
    and rewire `AgentService` to drive Strands; `AGENT_RUNNER` port + the fake
    runner for tests stay as-is.
  - _Status: **done.** `agent/src/agent/strands-agent.ts` builds the Strands
    `Agent` + `BedrockModel`, wraps each tool as a `FunctionTool` (business-only
    input schema), and threads `{ userId, token }` through `invocationState`
    (read by the handler, never a model input/result/log). `bedrock-agent.ts`
    was deleted; `AgentService` (the `AGENT_RUNNER`) now drives Strands with the
    unchanged `runTurn` signature, applying `scrubJwtLike` at the egress point.
    Verified: Strands API confirmed against the SDK `.d.ts` (no `builtinTools`
    option — "least surface" = registering only the Finlux tools; a test-only
    `model?` seam injects a scripted fake). No deviation to the Layer-1 design._
  - _Requirements: 1.2, 2.1, 7.2 · Design: Decision 4_

- [x] 8. Chat controller + turn orchestration (v1 invariant)
  - `POST /conversations`, `POST /conversations/:id/messages` (`ParseUUIDPipe`),
    `GET /conversations`, `GET /conversations/:id/messages`, class-level
    `AuthGuard`. Per turn (Decision 6): own/create the conversation, read last-N
    context, run the agent, and **persist user + agent turns only after a
    successful generation**; a model/Data-API failure persists nothing and maps
    to `502`/"unavailable" with no internals. Validate + bound the message
    (reject malformed/oversized with `400`).
  - _Status: done — `chat/chat.controller.ts` + `chat/chat.service.ts` +
    DTOs. Unchanged by the Strands port (it depends on the `AGENT_RUNNER` port)._
  - _Requirements: 1.1, 1.2, 1.4, 7.1, 7.2, 7.3 · Design: Decisions 1, 6_

- [x] 9. Unit + integration tests
  - Unit (model + Data API client mocked): tools map to the right PostgREST calls
    with `apikey` + Bearer, no `userId` input, Layer 1 (token never in a
    result/log), Layer 3 (refuse non-allowlisted origin); capture flow
    (describe-only ⇒ 0 create, confirm ⇒ 1, decline ⇒ 0); money-movement declined;
    `summarize` per currency, no float; egress guardrail scrubs a JWT-shaped
    string. **For the Strands agent (task 7):** a tool invoked by the agent reads
    `{ userId, token }` from `invocationState` (never a model input); with a
    faked/stubbed `BedrockModel` (no live Bedrock call) the capture/decline/
    money-movement behaviors hold.
  - Integration (model mocked, real Data API in `preview`): `401` without a valid
    JWT; per-user isolation via the Data API (A can't reach B); capture→confirm
    creates a transaction readable via the Data API; context caps at N. Gates:
    `pnpm --dir agent lint`, `format:check`, `build`, `test`.
  - _Status: mostly done. The Strands agent is covered by
    `agent/src/agent/strands-agent.spec.ts` (6 tests): a scripted fake `Model`
    runs the REAL Strands tool loop with no live Bedrock — describe-only ⇒ 0
    create, confirm ⇒ exactly 1 `create` (no `user_id` in body, token
    forwarded), decline ⇒ 0, money-movement ⇒ declined with 0 tool calls, and
    the Layer-1 assertion (a tool reads `{ userId, token }` from
    `invocationState`; neither appears in the result/tool-call args). Plus the
    existing tool/decimal/system-prompt/egress-guardrail/data-api specs and 10
    e2e. **Still missing (optional polish):** a JWT-guard 401 unit spec and
    `chat`/`conversation` service unit specs — the e2e covers these paths at
    integration level. Gate green: lint/format/build/**75 unit** + **10 e2e**._
  - _**Test drift — found and FIXED (2027):** the unit suite had drifted out of
    sync with a later `ModelProvider`/`env` refactor; `pnpm --dir agent test` was
    failing 20 unit tests across `agent/src/agent/strands-agent.spec.ts`,
    `agent/src/auth/jwt-auth.guard.spec.ts`, and
    `agent/src/chat/chat.service.spec.ts`. Resolved by updating those specs to
    the current contract (the strands-agent spec now injects a fake
    `ModelProvider` whose `createModel()` returns a scripted `Model`; the guard
    spec uses a fixed `AMPLIFY_BACKEND_URL`; the chat-service spec provides
    `AGENT_CONTEXT_MAX_MESSAGES`). Tests only — no production change, no real bug.
    Current gate: **lint/format:check/build green, 99 unit + 10 e2e pass.**_
  - _Requirements: 1.1, 1.3, 2.2, 3.2, 5.1 · Design: Testing strategy_

- [ ] 10. Backend empirical verification (preview)
- [~] 10. Backend empirical verification (preview)
  - Confirm: JWT `aud`/`iss`/`kid` of a real preview token + `jwks_uri` resolves;
    PostgREST syntax (filters/order/limit/representation, `POST` without
    `user_id` sets the owner, `PATCH`/`DELETE` of another user's row ⇒ `[]`/0
    rows, `conversations` immutable); Bedrock model access in us-east-2 + the
    exact `us.` profile id; Strands passes server-side context to tools without
    exposing it (else fall back to plan B). Record outcomes.
  - _Status: **mostly verified against the live deploy (us-east-2).** ✅ `jwks_uri`
    resolves (HTTP 200); ✅ the Nest server starts in the Web Function and
    `GET /health` → `{"status":"ok"}`; ✅ `ApplicationManaged` auth confirmed — a
    request with no/invalid bearer → `401` (the guard runs, the `Authorization`
    header reaches the app); ✅ Data API host reachable from the internet; ✅
    Bedrock `us.amazon.nova-2-lite-v1:0` invocable with the execution-role scope
    (hit the Free-Tier daily token quota — access OK, not a permission error).
    **Pending (manual, needs a real Cognito JWT):** one full conversational turn
    end-to-end (capture→confirm) — to be validated from the frontend/preview.
    Note: the default model was changed from the end-of-life
    `claude-sonnet-4-20250514` to `us.amazon.nova-2-lite-v1:0`._
  - _Requirements: 1.1, 2.2, 7.4 · Design: Verification_

## DevOps Engineer

- [x] 11. Adapt the NestJS bootstrap for the Lambda Web Function
  - A Web Function runs the Node HTTP server directly (no event handler, no
    adapter): the platform imports the module through a wrapper, so the
    **Nest/Express server must start on module import** and **listen on the
    host/port in `AWS_LAMBDA_HTTP_ENDPOINT`** (not the long-running
    `node dist/main.js`, not a Lambda handler). Keep the server framework-plain
    so it also runs with `node` locally. Declare **every** dependency (incl. the
    AWS SDK) in `package.json`. Health route **`GET /health`** (NOT `/ping` —
    reserved by the platform); it does **not** call Bedrock/Data API. **Node.js
    runtime only.** No container image / Dockerfile is required for the default
    Web Function packaging (code artifact).
  - _Status (DevOps + a small Backend-Engineer touch to `main.ts`): **done.**
    `agent/src/main.ts` now exports `createApp()` and `resolveHttpEndpoint()`,
    starts the server **on import** (guarded by `NODE_ENV !== 'test'`), and
    listens on `AWS_LAMBDA_HTTP_ENDPOINT` (falling back to `PORT`/127.0.0.1:8000
    locally). The obsolete App Runner/Fargate `Dockerfile` + `.dockerignore`
    were removed. `GET /health` is in `app.controller.ts`. Gate green: agent
    `lint`/`format:check`/`build`, 69 unit + 10 e2e tests pass (e2e needs the v2
    env vars present)._
  - _Requirements: 8.1 · Design: Decision 5_

- [~] 12. AWS Lambda Web Function endpoint + execution role (us-east-2) — via CDK
  - Provision with **AWS CDK** (TypeScript) — the project's IaC (**not SAM**).
    Create the **Web Function** (Node.js HTTP server): **prefer an L2 construct
    if one exists in `aws-cdk-lib`; otherwise use the L1 `AWS::Lambda::WebFunction`
    (`CfnResource`) escape hatch.** ⚠️ **Confirm the construct/L2 availability and
    its exact props against the current CDK docs at implementation** — this
    resource is new and its CDK surface changes fast; do not hard-code from
    memory. Props: runtime `nodejs24.x`, entry point `dist/index.js`,
    **`AuthType: ApplicationManaged`**, auto-deploy latest revision, `Timeout`
    (≤900 s), env vars, execution-role ARN, log-group binding. Managed **HTTPS
    endpoint** (managed TLS — **no ALB, no ACM cert of ours, no API Gateway**;
    29 s cap avoided).
  - **Code artifact (versioned S3):** build `dist/`, package `dist/` +
    `package.json` + production `node_modules`, and deliver from a **versioned S3
    bucket** (CDK `s3-assets` asset or an explicit versioned bucket + object
    version). Grant the Lambda service principal read with
    **`bucket.grantRead(...)`** (CDK, not a hand-written bucket policy).
  - **Auth mode = `ApplicationManaged`** (Lambda forwards the `Authorization`
    header; the function's JWT guard authenticates). **Not `IamAuth`** — it would
    strip `Authorization` and break the HTTP + `Bearer <JWT>` contract. The
    endpoint is public regardless of mode; treat `X-Forwarded-*` as untrusted
    (real client IP = last `X-Forwarded-For`).
  - **Execution role (`iam.Role`, `assumedBy` `lambda.amazonaws.com`):** managed
    **`AWSLambdaBasicExecutionRole`** + an inline policy with **only
    `bedrock:InvokeModel`** (+ `…WithResponseStream` if streaming is added)
    **scoped to the model/inference-profile ARN** — **not** `Resource: '*'` (the
    reference example uses `*` and itself flags that production should scope to
    the model/inference-profile ARN). No Amplify IAM — the Data API uses
    `apikey` + JWT. Prefer `grant*()` for any inter-resource IAM.
  - **Log groups:** declare both **`/aws/lambda/web/<fn>`** and its **`.local`**
    companion as `logs.LogGroup` with an explicit **retention** (else the
    platform creates them *never-expire*).
  - **Env vars:** `AMPLIFY_BACKEND_URL`, `AMPLIFY_BACKEND_PUBLISHABLE_KEY` (not
    secret), `AGENT_MODEL_ID`, `AGENT_MAX_TOKENS`, `AGENT_CONTEXT_MAX_MESSAGES`,
    `CORS_ORIGIN`. **Do not set `AWS_REGION`** (reserved — runtime provides it).
    A later real secret → by ARN from Secrets Manager/SSM, execution role granted
    read. Size **memory** for Node + Strands/Bedrock SDK.
  - **Endpoint controls:** set **`rateLimit`** (req/s per Region; excess ⇒ `429`;
    multiples of 100 up to 1,000, then 1,000) as the coarse global throttle that
    protects Bedrock (plus `maxTokens`), **`maxEnvironments`**, and
    **`maxConcurrencyPerEnvironment`** (1–128). If the CDK construct does not
    expose these, set them on the endpoint post-deploy
    (`aws lambda-web update-web-function-endpoint`); `rateLimit`/`maxEnvironments`
    change hot, `maxConcurrencyPerEnvironment` needs a new revision. (Per
    endpoint/Region, **not** per user.)
  - **Public egress** (no VPC attachment): Bedrock over the public regional
    endpoint (TLS + SigV4 via the execution role); Data API over HTTPS. Single
    Region us-east-2 (no cross-Region, no Lambda@Edge).
  - **Timeout** > worst-case turn latency (ceiling 900 s / 15 min). Cold start on
    first request after idle is acceptable (chat shows "thinking…"); Provisioned
    Concurrency only if instant first response is required. **Load-test with the
    real dependencies**, then tune the three controls. Deploy with `cdk synth
    --strict` → `cdk diff` → `cdk deploy` (never `--hotswap`/`--express` on a real
    env); for production roll out with **revisions + per-revision weights
    (canary)**.
  - Flag the cost profile (active-CPU billing; near-zero idle; cost driven by how
    many environments open). **Get the user's go-ahead before creating billable
    infra / any production deploy.**
  - _Status (DevOps): **CDK stack authored and synthesizing; not deployed.**
    `agent/infra/` now provisions a Lambda **Web Function** via the verified L2
    construct in `aws-cdk-lib` 2.279.0 (`WebFunction` + `WebFunctionCode.
    fromAssetToManagedBucket` + `WebFunctionAuthType.APPLICATION_MANAGED` +
    `WebFunctionRuntime.NODEJS_24_X`, entry point `dist/main.js`), a log group
    with retention, and an execution role scoped to the model/inference-profile
    ARNs (reusing `bedrock-arns.ts`). The App Runner resources (ECR + access
    role + `CfnService` + autoscaling) were replaced. `pnpm --dir agent/infra
    typecheck` and `cdk synth` pass; the synthesized template shows
    `AWS::Lambda::WebFunction/Revision/Endpoint` with `AuthType:
    ApplicationManaged`, `nodejs24.x`, `AWS_LAMBDA_NODEJS_ENTRYPOINT=dist/main.js`,
    and the scoped Bedrock policy. **Still not deployed — awaits the user's
    go-ahead + active AWS credentials + confirmed project Region = us-east-2 +
    Bedrock model access.** Review with `cdk synth`/`cdk diff`; deploy only to a
    non-production environment first. `production` is out of scope. (Endpoint
    `rateLimit`/`maxEnvironments`/`maxConcurrencyPerEnvironment` are wired through
    config; confirm the exact accepted values against your Region at deploy.)_
  - _Requirements: 8.1 · Design: Decision 5_

## Notes
- **Trust boundary:** the Data API + RLS, reached by **forwarding the JWT**. The
  guard's offline verification is fail-fast/context only. Never `service_role`.
- **Layer 1 / Layer 3** preserved from v1: token only via server-side
  RequestContext (never a model input/result/log, egress-scrubbed); fixed base
  URL + host allowlist.
- **Deltas from v1 to watch:** data goes to the **Data API (PostgREST)** not the
  NestJS `/transactions`; `apikey` is mandatory; `amount` is a **number**
  (normalize for `decimal.ts`); `sub` is **not** a uuid (relax the schema);
  conversation persistence is Data-API, not TypeORM; `conversations` is immutable
  (no `updated_at`/touch).
- **Strands is mandatory** → the agent runs on `@strands-agents/*`; the tool
  bodies stay thin over the `TransactionApiClient` so a Strands API change
  touches only a thin binding. The direct Bedrock Converse path is **not** a
  sanctioned production fallback.
- **Scope guard:** no sign-in (spec 2), no data schema (spec 1), no frontend
  (spec 4); no streaming/voice; no FX; no real-money movement or regulated
  advice; `production` untouched.

## Status
- Requirements: PM-owned (drafted, business level).
- Design: complete (Tech Lead), folding the Solution Architect's architecture;
  **revised v2.2 for AWS Lambda (Web Function)**, then **v2.3 making Strands
  Agents mandatory** (removing the direct Bedrock Converse agent as a sanctioned
  production path).
- Tasks: Backend Engineer (1–10) + DevOps Engineer (11–12, Lambda Web Function).
  **Backend 1–8 done** — the agent now runs on **Strands Agents**
  (`@strands-agents/sdk` 1.30.0; `Agent` + `BedrockModel` + `FunctionTool`,
  Layer 1 via `invocationState`); the hand-rolled direct Bedrock Converse driver
  (`agent/bedrock-agent.ts`) was removed and the dead v1 Mastra/ai-sdk deps
  dropped. **Task 9 mostly done** (Strands agent spec + tool/prompt/guardrail/
  data-api specs + 10 e2e; only optional JWT-guard and chat/conversation unit
  specs remain — covered at integration by e2e). Gate green: lint/format/build/
  **75 unit** + **10 e2e**. **Task 10 (empirical preview) pending live infra.**
  DevOps: **task 11 done** (Web Function start-on-import bootstrap on
  `AWS_LAMBDA_HTTP_ENDPOINT`); **task 12 (CDK stack) authored and synthesizing,
  not deployed** — awaits the user's go-ahead + AWS credentials + Region
  (us-east-2) + Bedrock access. Frontend does nothing here (spec 4 wires the UI).
  `production` untouched.

Depends on: `amplify-auth-cognito` (spec 2, implemented) and
`amplify-data-backend` (spec 1, implemented). Consumed by `frontend-v2-rewire`
(spec 4).
