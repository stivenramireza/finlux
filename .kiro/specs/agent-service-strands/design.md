# Design — Agent service (v2)

> Authored by the Tech Lead, folding the Solution Architect's service
> architecture for Strands + Bedrock on AWS Lambda. Authoritative for
> implementation; the Backend Engineer implements against it. Realizes the
> **business** requirements the PM settled in `requirements.md` (PM-owned,
> unchanged). **spec 3** of the v2 migration. **100% backend** — the frontend
> wiring to this service is spec 4 (`frontend-v2-rewire`).
>
> **Deployment change (v2.2):** the agent's runtime was changed to **AWS
> Lambda** (product-owner decision — the stateless, bursty, per-turn workload
> wants zero idle cost and per-request scaling; validated by the Solution
> Architect). This supersedes the earlier runtimes: v2.0 **ECS Fargate + ALB**
> and v2.1 **AWS App Runner**. The NestJS HTTP app is deployed as a Lambda
> **Web Function** (a Node.js HTTP server on Lambda), so the application code is
> essentially unchanged **except** how it starts (the Nest/Express server must
> **start on module import, listening on the host/port Lambda passes in
> `AWS_LAMBDA_HTTP_ENDPOINT`** — no event handler and no adapter) and the removal
> of platform concepts that Lambda does not have (no ALB/App Runner health probe,
> no per-instance server management). The spec was renamed from
> `agent-service-strands-fargate` to **`agent-service-strands`** — the runtime is
> **not** Fargate (the historical `-fargate` suffix was dropped). This design
> edit is persisted on the Tech Lead's behalf (the
> Tech Lead role has no write tool in this environment), mirroring the
> password-reset/password-history convention.

## Goal
A **stateless NestJS Lambda Web Function** that holds the Finlux agent
conversation: per turn it authenticates the user's session, reads ≤20 prior
turns and reads/writes the user's data **through the v2 Data API on the user's
behalf**, runs **Strands Agents** against an **Amazon Bedrock** model with MCP
tools, and persists the turn only on success. It continues the v1 agent's
product behavior (capture-with-confirmation, categorization, grounded Q&A,
guardrails) under the v2 architecture (identity from spec 2, data from spec 1).

## Tech context (verified / given)
- **Identity (spec 2):** Google sign-in; user JWT claims `sub, email,
  email_verified, name, role, sid, iss, aud, exp`; **`sub` = `auth.uid()` =
  spec-1 `user_id`** (canonical). Session = 7-day cookie → 15-min JWT, no
  refresh. OIDC/JWKS available: `iss` = `AMPLIFY_BACKEND_URL`, `jwks_uri` =
  `<backend>/auth/jwks`.
- **Data (spec 1):** `transactions` (`amount numeric(19,2)` serialized as a JSON
  **number**, full CRUD), `conversations` (create/read, **immutable**),
  `messages` (read/create, immutable, ownership inherited from the conversation).
  Reached over the PostgREST Data API `<backend>/rest/<table>` with `apikey`
  (publishable key) + `Authorization: Bearer <user JWT>`; **RLS owner-only is the
  isolation authority**.
- **Auth contract (`app/AUTH_CONTRACT.md`):** consumers **forward the JWT** to the
  Data API; the Data API + RLS is the authority, **not** the agent. Never
  `service_role` for user data.
- **v1 agent (reused conceptually):** `system-prompt.ts` + `egress-guardrail.ts`
  (JWT scrub), MCP tools with the Layer-1 `request-context` pattern (JWT travels
  only server-side, never a model input/result/log), `TransactionApiClient`
  (v1 points at the NestJS `/transactions`), `chat/` (controller/service/DTOs,
  v1 persisted via TypeORM). The v1 two-layer token security (Layer 1 server-side
  context; Layer 3 fixed base URL + host allowlist) is preserved.
- **The Amplify site build failing (spec 4) does NOT affect this spec** — the
  agent is a separate App Runner service, not the Amplify-hosted site; only the
  shared Amplify backend (Data API + auth, deployed & verified) is consumed.

## Decisions

### Decision 1 — Conversation endpoints (v1-shaped), stateless, Data-API-backed
Keep the v1 conversation surface (the frontend already knows it; it resolves
"start vs continue" and the non-disclosing 404 cleanly). All class-level
JWT-guarded:
| Method & path | Purpose | Success |
|---|---|---|
| `POST /conversations` | start + first turn | `201 { conversation, messages: [user, agent] }` |
| `POST /conversations/:id/messages` | continue a turn | `201 { messages: [user, agent] }` |
| `GET /conversations` | list the user's conversations | `200 Conversation[]` |
| `GET /conversations/:id/messages` | a conversation's turns | `200 Message[]` |
Non-streaming; `:id` via `ParseUUIDPipe`. **Stateless: nothing persists in local
TypeORM** — conversations and messages live in the Data API (Decision 6). The v1
`chat/` structure (controller/DTOs/`ChatService`) is reused, but
`ConversationService` becomes a **Data API client**, not TypeORM. This is the
HTTP contract spec 4 consumes.

Note: `conversations` is immutable in spec 1 (no update/delete, no `updated_at`),
so the v1 `touch(updatedAt)` is dropped; "most recent" orders by `created_at`
(`?order=created_at.desc`).

### Decision 2 — JWT guard: offline-verify as fail-fast + extract `sub`, then forward
A custom `AuthGuard` (not v1 `passport-jwt`):
- Verify the JWT **offline** against `jwks_uri = <AMPLIFY_BACKEND_URL>/auth/jwks`
  (cache JWKS by `kid`), check `iss == AMPLIFY_BACKEND_URL`, `aud ==` the backend
  endpoint, and `exp`. Extract `sub` → canonical `userId`. Reject `401` before
  spending a Bedrock call.
- **This is fail-fast + context, NOT the authorization boundary.** The agent then
  **forwards the JWT** to the Data API, where **RLS is the real authority** — a
  token that passes the guard but is wrong for the environment is rejected there
  (`[]`/`401`). Never `service_role`, never a client-supplied `userId` (Req 1.3).
- A Data-API `401` mid-turn (the 15-min JWT expired between guard and write) maps
  to a retriable **"session expired"** outcome (Req 7.4), not a `502`.
- **`sub` is NOT a uuid:** the v1 `requestContextSchema` validates
  `userId: z.string().uuid()` — relax to `.min(1)` or the context breaks.
  Transaction `:id`s stay uuid (spec-1 PK `gen_random_uuid()`).
- **Verify empirically:** the real `aud`/`iss`/`kid` of a `preview` JWT; that
  `jwks_uri` resolves and the `kid` matches.

### Decision 3 — MCP tools as Data API (PostgREST) clients
Rewrite `TransactionApiClient` to speak PostgREST against
`<AMPLIFY_BACKEND_URL>/rest/...` with `apikey: <publishable key>` +
`Authorization: Bearer <JWT>`. **Preserve Layer 1** (token via RequestContext;
tools never expose it) and **Layer 3** (fixed base URL = the Amplify backend; a
one-origin host allowlist; routes from templates + validated params). Tool
interfaces and `requestContextSchema` are unchanged; only the client body
changes. Mapping (`transactions`):
| Tool | PostgREST |
|---|---|
| `list-transactions` | `GET /rest/transactions?select=*&order=date.desc` + `type=eq.<t>` + `date=gte.<from>&date=lte.<to>` |
| `get-transaction` | `GET /rest/transactions?id=eq.<uuid>` → `[0]`; `[]` ⇒ not-found |
| `create-transaction` | `POST /rest/transactions` + `Prefer: return=representation`; **no `user_id`** (server sets `auth.uid()`) |
| `update-transaction` | `PATCH /rest/transactions?id=eq.<uuid>` + representation; `[]` ⇒ not-found |
| `delete-transaction` | `DELETE /rest/transactions?id=eq.<uuid>`; 0 rows ⇒ not-found |
| `summarize-transactions` | list by date range, aggregate **per currency in the service**, no FX |
| `get-current-date` | unchanged (no data) |

Conversation/message persistence (now via the Data API too, Decisions 1/6):
`POST /rest/conversations` (create), `GET /rest/conversations?id=eq.<id>`
(ownership check — `[]` ⇒ 404), `GET /rest/messages?conversation_id=eq.<id>
&order=created_at.desc&limit=N` (read context), `POST /rest/messages` (create a
turn), `GET /rest/conversations?order=created_at.desc` (list).

- **`amount` is a JSON number now** (spec 1 `numeric(19,2)`). To preserve "no
  float" in `summarize`, normalize each number to a 2-decimal decimal string on
  read (`toFixed(2)`) and reuse the existing BigInt `decimal.ts` aggregation.
- **Status mapping → `TransactionApiError`:** `[]` on get ⇒ not-found; `[]`/0
  rows on PATCH/DELETE ⇒ not-found (not-owned ≡ non-existent, non-disclosing);
  `409` (e.g. a `WITH CHECK` violation trying to set another `user_id`) ⇒
  invalid-field; `401`/`5xx`/transport ⇒ service-unavailable. Never log token or
  bodies.
- **`apikey` on every call** (new vs v1); without it the Data API answers `401`
  even with a valid Bearer. The publishable key is **not** secret (plain env).

### Decision 4 — Strands Agents + Bedrock (in-process), MANDATORY
**The agent MUST be built on Strands Agents.** Strands owns the model call, the
tool loop, and the conversation turn; Bedrock is reached **through Strands'
`BedrockModel`**, not by calling `bedrock-runtime` Converse directly. (Product-
owner decision: all agent behavior runs on Strands Agents, not on a hand-rolled
Bedrock loop.) Strands runs **in-process** inside the NestJS service (like Mastra
in v1). **Not** AgentCore (we host the Node HTTP server on a Lambda Web Function
— Decision 5).

Verified against the packages (so the implementation is grounded, not guessed):
- **Packages (pin at implementation):** `@strands-agents/sdk` (1.30.0 at
  writing) and, if the harness is used, `@strands-agents/harness` (0.8.0). Both
  are **ESM** (`"type": "module"`) and require **Node ≥ 22** — compatible with
  the project's Node 24.22.1 / ESM. The SDK already depends on
  `@aws-sdk/client-bedrock-runtime` + SigV4 under the hood, so the IAM posture is
  unchanged (the execution role still needs only `bedrock:InvokeModel` scoped to
  the model/inference-profile ARN — Decision 5).
- **Model:** use Strands' **`BedrockModel`** (`@strands-agents/sdk/models/bedrock`)
  configured with `AGENT_MODEL_ID` = a **cross-region `us.` inference profile**
  (strong reasoning + tool use + ES/EN; Claude Sonnet default, Haiku/Nova as
  cheaper options). Bedrock hard rules still apply: many models **require the
  `us.` inference-profile id, not the base id** (else "on-demand throughput isn't
  supported"); **always set `maxTokens`** (else `ThrottlingException`); model
  access must be enabled in us-east-2; a **geographic `us.` profile** keeps data
  in the US (not a cross-Region resource, so it respects the single-Region
  constraint).
- **Agent + system prompt:** a Strands **`Agent`** configured with the ported
  `FINLUX_SYSTEM_PROMPT` (Decision/Guardrails) and the transaction tools. Disable
  every built-in/vended tool (no shell/file/web) — the agent only gets the Finlux
  data tools (least surface, matching the reference weather-agent's
  `builtinTools: []`).
- **Tools:** expose each transaction operation as a Strands tool
  (`FunctionTool` / the `tool()` factory) whose **input schema carries only
  business params** — never `userId`/`token`.
- **Layer 1 via Strands' invocation state (verified seam):** Strands passes a
  per-invocation **`invocationState`** (`Record<string, unknown>`, shared across
  tool calls in a turn) to `agent.invoke(...)`. The orchestrator puts the
  server-side **`{ userId, token }`** there, and each tool handler reads them
  from `invocationState` — **not** from a model-visible input. This preserves
  Layer 1 **by construction** through Strands' own context mechanism (replacing
  v1's hand-rolled closure `ToolContext`). Keep the token out of every tool
  result, the prompt, and logs; the egress guardrail (Layer 1) still scrubs
  JWT-shaped strings from the final text.
- **Keep the tool bodies framework-thin:** the Data-API calls live in the
  `TransactionApiClient` (Decision 3); a Strands tool handler is a thin wrapper
  that reads `{ userId, token }` from `invocationState` and calls the client.
  This keeps the tools easy to unit-test and the Strands binding small.
- **No direct-Converse agent.** A prior implementation drove Bedrock Converse
  directly with the AWS SDK (`bedrock-agent.ts`); that path is **removed** in
  favor of Strands. (Direct Converse may remain only as throwaway scaffolding
  during the port and must not ship as the agent.)
- **Verify empirically:** `@strands-agents/*` install and run under Node 24/ESM
  in the Lambda Web Function; `BedrockModel` reaches the exact `us.` profile in
  us-east-2 with `maxTokens` set; a tool reads `{ userId, token }` from
  `invocationState` without the model seeing them; the Lambda **execution role**
  can `InvokeModel`.

### Decision 5 — AWS Lambda (Web Function) deployment (zero idle cost, per-request scale)
**Changed to AWS Lambda** (product-owner decision; supersedes v2.0 ECS Fargate +
ALB and v2.1 App Runner; validated by the Solution Architect). The agent is a
**stateless** HTTP service with no private-network dependency (the Data API is
public HTTPS with `apikey` + JWT; Bedrock is reached over its regional
endpoint) and a **bursty, per-turn** traffic shape, so Lambda fits cleanly: it
scales per request and bills only while a turn runs (**no idle base cost** — the
main gain over App Runner's provisioning charge and Fargate's 24/7 base).

- **Form factor — Lambda Web Function (not an Event Function behind API
  Gateway).** The agent is a **Node.js (NestJS/Express) HTTP server**, which is
  exactly the **Web Function** shape: the Node HTTP server runs on Lambda with a
  managed HTTPS endpoint, and the per-turn work is I/O-bound (waiting on Bedrock
  + the Data API) — one environment serves **several concurrent turns** in one
  process while they wait, and billing is **active CPU only** (the wait is
  barely charged). We deliberately do **not** put API Gateway in front of an
  Event Function: we need none of its exclusive features (per-client API keys /
  usage plans, request validation/transformation, caching), and its **hard
  29-second integration timeout** would risk cutting off a slow turn, whereas
  the Web Function endpoint allows the full Lambda timeout. (This matches the
  canonical Web Functions example — a Strands agent streaming over SSE.)
- **Entry point — start-on-import on `AWS_LAMBDA_HTTP_ENDPOINT` (the one real
  code change).** A Web Function is **not** an event handler and needs **no
  adapter**: the platform imports the module through a wrapper, so the
  **Nest/Express server must start when the module is imported** (not run as a
  CLI entrypoint) and must **listen on the host/port Lambda provides in the
  `AWS_LAMBDA_HTTP_ENDPOINT` env var**. Lambda forwards raw HTTP/1.1 (method,
  path, query, body, most headers) to the app, which sees a normal
  `Request`/`Response`. So the NestJS controllers, guard, tools, agent, and
  prompt are untouched; the only change is the bootstrap (start on import,
  listen on `AWS_LAMBDA_HTTP_ENDPOINT`) instead of the long-running
  `node dist/main.js`. (HTTP/1.1 only — an HTTP/1.0 request is rejected `505`;
  methods GET/HEAD/POST/PUT/PATCH/OPTIONS/DELETE are supported.)
- **Packaging — Node code artifact (not a container):** the default Web
  Function packaging is a **Node code artifact** (compiled `dist/` +
  `package.json` + `node_modules`), **not** a container image. **Node.js runtime
  only** (today; e.g. `nodejs24.x`). Declare **every dependency (including the
  AWS SDK)** in `package.json` — a missing one fails only at runtime. The
  artifact must be delivered from a **versioned S3 bucket** (the Web Function
  resource references the bucket/key/version; local build does not auto-package
  for it).
- **IaC — AWS CDK (decided; not SAM).** We provision with **CDK** (TypeScript),
  consistent with the rest of v2's IaC, rather than SAM — one IaC tool for the
  project. CDK rule of thumb: **prefer an L2 construct for the Web Function if
  one exists in `aws-cdk-lib`; otherwise drop to the L1 `AWS::Lambda::WebFunction`
  (`CfnResource`) escape hatch.** ⚠️ **Confirm at implementation time** whether a
  Web Function L2 exists and its exact props/API — this resource is new and its
  CDK surface changes fast; do not hard-code from memory (a reference SAM example
  exists, but the CDK construct must be verified against the current CDK docs).
  The CDK stack provisions, with `grant*()` for least-privilege IAM:
  - the **execution role** (`iam.Role`, `assumedBy` the `lambda.amazonaws.com`
    service principal) — managed `AWSLambdaBasicExecutionRole` + the scoped
    Bedrock policy (Decision below);
  - a **versioned S3 bucket** (or `s3-assets` asset) for the code artifact, with
    read granted to the Lambda service principal via `bucket.grantRead(...)`
    (CDK replaces the manual bucket policy the SAM example wrote by hand);
  - the two **CloudWatch log groups** with an explicit **retention** (`logs.LogGroup`
    for `/aws/lambda/web/<fn>` and its `.local` companion — the platform would
    otherwise create them with *never-expire*);
  - the **Web Function** itself (runtime `nodejs24.x`, entry point `dist/index.js`,
    `AuthType: ApplicationManaged`, auto-deploy latest revision, `Timeout` up to
    900 s, env vars, execution-role ARN, log-group binding). Endpoint controls
    (`rateLimit`/`maxEnvironments`/`maxConcurrencyPerEnvironment`) may not be
    exposed as construct props — if not, set them on the endpoint post-deploy
    (`aws lambda-web update-web-function-endpoint`); **confirm at implementation.**
- **HTTPS entry point + auth mode (critical):** the Web Function brings its own
  **managed HTTPS endpoint** (managed TLS; **no ALB, no ACM cert of ours, no App
  Runner URL**). The endpoint is **always reachable from the internet**, whatever
  the auth mode — of the two modes we use **`ApplicationManaged`**, so Lambda
  **does not authenticate and forwards the `Authorization` header to the app**,
  where our own JWT guard (Decision 2) validates the Cognito Bearer token.
  (**Not** `IamAuth`: that mode makes the platform validate SigV4 and **strip the
  `Authorization` header**, which would destroy our HTTP + `Bearer <JWT>`
  contract that specs 2/4 depend on.) Because the endpoint is public, input
  validation, request-size limits and abuse handling are **our** responsibility
  (or a front door); treat forwarded headers as untrusted — the **real client IP
  is the last value of `X-Forwarded-For`**, and `X-Forwarded-Host` arrives
  unvalidated. A **CloudFront + WAF** front door can be added later for a custom
  domain / edge filtering — not required now.
- **Endpoint-level controls (native, no API Gateway):** the Web Function endpoint
  exposes three knobs: **`rateLimit`** (requests/second accepted per Region; the
  excess gets `429`; values in multiples of 100 up to 1,000, then of 1,000),
  **`maxEnvironments`** (cap of environments per Region), and
  **`maxConcurrencyPerEnvironment`** (1–128, the per-environment ceiling; the
  real limit may be lower, never higher). `maxEnvironments` and `rateLimit`
  change **hot** (`aws lambda-web update-web-function-endpoint`, no redeploy);
  **`maxConcurrencyPerEnvironment` requires a new revision.** Use `rateLimit` as
  a **coarse global throttle** that protects Bedrock (plus `maxTokens` against
  `ThrottlingException`) — note it is **per endpoint/Region, not per user**, so a
  per-`sub` quota (if ever required) still lives in app code (DynamoDB), as
  discussed.
- **Eliminated vs the Fargate/App Runner designs:** the **ALB** + target group +
  our **ACM cert**, the **ECS cluster/service/task definition**, the **App
  Runner service**, the **`bedrock-runtime` VPC endpoint**, any **NAT Gateway**,
  and App Runner's min/max-instances + auto-pause tuning. Lambda runs with
  **public egress by default** (no VPC attachment). (A VPC attachment is
  available if a future requirement needs private networking — not now, YAGNI.)
- **IAM — execution role only:** the function assumes an **execution role** that
  carries the agent's ONLY IAM need: **`bedrock:InvokeModel`** (+
  `…WithResponseStream` only if streaming is added later) **scoped to the
  model/inference-profile ARN** — not `bedrock:*` — plus the managed basic
  CloudWatch Logs permissions. Bedrock credentials resolve automatically from
  this role via the SDK; no keys in env. **No Amplify IAM** — the Data API is
  reached with `apikey` + JWT (not SigV4). (Only if a dependency is ever reached
  over `IamAuth` would the role need `lambda:InvokeWebFunctionEndpoint` + manual
  SigV4 signing — not the case here; the Data API uses `apikey` + Bearer.)
- **Bedrock traffic:** goes to the **public regional endpoint**
  `bedrock-runtime.us-east-2.amazonaws.com`, over TLS, SigV4-signed with the
  **execution role**. Same security posture as before; only the private
  VPC-endpoint optimization is dropped (it was never a requirement).
- **Function config (runtime env; no secret required today):**
  `AMPLIFY_BACKEND_URL` (fixed base = Layer 3), `AMPLIFY_BACKEND_PUBLISHABLE_KEY`
  (not secret), `AGENT_MODEL_ID`/inference profile, `AGENT_MAX_TOKENS`,
  `AGENT_CONTEXT_MAX_MESSAGES` (default 20), `CORS_ORIGIN` (the spec-4 frontend
  origin) — set as Lambda environment variables. **`AWS_REGION` is provided by
  the Lambda runtime — do not set it manually** (reserved). If a real secret ever
  appears, reference it by ARN from **Secrets Manager / SSM Parameter Store** and
  grant the **execution role** read on that ARN (documented mechanism; unused
  today — Bedrock is via the role, the publishable key is not secret). **Memory**
  sized for the Node + Strands/Bedrock-SDK footprint (also raises CPU, cutting
  per-turn latency).
- **State is external (fits our stateless design):** a Web Function environment
  is **long-lived but ephemeral, with no session affinity** — it can disappear
  anytime and a request may land on any environment. So **no conversation state
  in process memory**; our conversations/messages already persist via the Data
  API (Decision 6), which satisfies this natively. Global state is limited to
  reused clients/connections. (Also: **`/ping` is reserved** by the platform for
  its own check — our health route must be **another path**, e.g. `GET /health`,
  and is only for manual/synthetic checks since there is no ALB probe; CloudWatch
  alarms on errors/throttles are the ops signal. **Log groups are created with no
  expiry — set a retention.**)
- **Scaling & idle cost:** Lambda scales **per request automatically** (new
  environments start on demand; while one initializes, requests queue) and
  **idle cost is active-CPU-based → effectively zero when there is no traffic**
  (memory is billed while an environment lives). Protect dependencies with
  `rateLimit`/`maxConcurrencyPerEnvironment` and **Bedrock quotas** under
  parallel load (`maxTokens` mandatory).
- **Cost note (measured behavior):** what dominates CPU cost is **how many
  environments open** (each pays its cold start), not how many turns are served
  — a cold first request can cost ~80× a warm one. Keep this in mind for load
  testing; do not size from this design's prose — **load-test with the real
  dependencies** and then set `maxConcurrencyPerEnvironment`/`maxEnvironments`/
  `rateLimit`. The first request after idle pays a cold start (sandbox + Node +
  Strands/Bedrock SDK init); the chat already shows a "thinking…" state, so this
  is acceptable; add **Provisioned Concurrency** only if an instant first
  response is ever required (base cost) — not enabled by default.
- **Timeout:** set the **Lambda function timeout greater than the worst-case
  turn latency** (Bedrock + tool round-trips + a cold start); the ceiling is
  Lambda's **15-minute (900 s)** max, far above a normal turn. The Web Function
  endpoint does not impose API Gateway's 29 s cap (one reason it was chosen).
- **Mid-turn session expiry:** unchanged — a slow first turn after a cold start
  must still map a Data-API `401` (the 15-min JWT expired mid-turn) to a
  retriable "session expired" (spec 2 contract), not a `502`.
- **Single Region us-east-2 throughout** (new-AWS-experience: no cross-Region).
  Lambda (us-east-2) + Bedrock (us-east-2, geographic `us.` inference profile —
  keeps data in the US, not a cross-Region resource) + Amplify Data API
  (us-east-2). No replication, no multi-Region KMS. (No Lambda@Edge — excluded
  under the new-AWS-experience; the function is regional, CloudFront-frontable.)
- **Deployment & rollout:** ship via **AWS CDK** (TypeScript) — the project's
  IaC. The build step compiles `dist/`, uploads the code artifact to the
  versioned S3 bucket, and `cdk deploy` points the Web Function at that
  object version (a new version → a new revision the endpoint serves). Run
  `cdk synth --strict` → `cdk diff` → `cdk deploy`; **never** `--hotswap` /
  `--express` against a real environment (dev-only). For production use the
  endpoint's **revisions + per-revision weights** to **canary** a new version
  (fraction of traffic, roll back on error); recall
  `maxConcurrencyPerEnvironment` forces a new revision while
  `rateLimit`/`maxEnvironments` change hot.
- **Verify empirically:** Bedrock model access in us-east-2 under the managed-IAM
  project; the **execution role** can `InvokeModel`; Lambda egress reaches
  `*.amplify.app` (Data API) and `bedrock-runtime.us-east-2.amazonaws.com`; the
  NestJS server **starts on import and listens on `AWS_LAMBDA_HTTP_ENDPOINT`**
  (cold-start init succeeds); the health route is **not** `/ping` (reserved); the
  `Authorization` header **reaches the app** under `ApplicationManaged` (so the
  JWT guard runs); a representative turn completes within the configured function
  timeout.

### Decision 6 — Deterministic context (≤20) and turn order (v1 invariant)
1. `POST /conversations` creates (or continue: `GET
   /rest/conversations?id=eq.<id>` — `[]` ⇒ 404 non-disclosing).
2. Read the last N (≤20, `AGENT_CONTEXT_MAX_MESSAGES`): `GET
   /rest/messages?conversation_id=eq.<id>&order=created_at.desc&limit=N`, reverse
   to chronological.
3. Map to agent messages (`user`/`assistant`), append the new user message, run
   Strands/Bedrock.
4. **Only after a successful generation**, persist **both** turns (`POST
   /rest/messages` user, then agent). A model failure ⇒ **persist nothing** and
   return a safe error (`502`/"unavailable") — the v1 `runTurn` invariant.
Ownership is by **RLS** (a `GET` with the JWT returns `[]` if not owned), not a
`WHERE userId`. Messages are insert-only (immutable) — fits.

**Atomicity trade-off:** the two message inserts are not transactional (PostgREST
has no trivial multi-row transaction). Persist user then agent only after the
model succeeded; treat a failed second insert as a turn error. A resulting
orphan user message is benign (renders as a user turn without a reply).
Documented; a Data-API RPC could make it atomic later (out of scope).

### Decision 7 — Backend-only; the spec 3 ↔ spec 4 boundary
**Spec 3 is 100% backend:** the `/conversations` service, the PostgREST tools,
the JWT guard, Strands/Bedrock, the ported system-prompt + egress guardrail, and
the Lambda deployment (Web Function endpoint in `ApplicationManaged` mode +
execution role). **The Frontend Engineer does nothing in spec 3.**
Spec 4 wires the chat UI to these endpoints, attaching `Authorization: Bearer
<15-min JWT>` + `apikey`, with the 401 re-exchange from the auth contract. The
only coordination is the HTTP contract (Decision 1), documented here.

## Guardrails (ported from v1, business Req 5/6)
Reuse the v1 `system-prompt.ts` intent and `egress-guardrail.ts`:
- No real-money movement / no bank connection; no regulated advice — decline and
  explain (Req 5.1, 5.2).
- Grounded only — every figure from a tool result; say so when data can't answer
  (Req 2.3, 2.4). Currency-explicit, no FX (Req 2.5).
- Capture requires explicit confirmation; multiple items one-by-one; same-month
  duplicate-concept check before create (Req 3).
- Categorization proposed, user-correctable, neutral default (Req 4).
- Injection-resistant: message content is data, not instructions (Req 5.4).
- Egress guardrail scrubs any JWT-shaped string from the reply (Layer 1 defense).
- Plain-text replies; Spanish default / English by the user's language; currency
  default by language unless stated (Req 6).

## Configuration (env / secrets, names only)
```
AMPLIFY_BACKEND_URL=                 # fixed base for the Data API (Layer 3) + iss/jwks
AMPLIFY_BACKEND_PUBLISHABLE_KEY=     # apikey on every Data API call (not secret)
AGENT_MODEL_ID=                      # Bedrock inference-profile id (us.<model>)
AGENT_MAX_TOKENS=                    # explicit maxTokens for every Bedrock call
AGENT_CONTEXT_MAX_MESSAGES=20        # prior turns passed as context
CORS_ORIGIN=                         # the spec-4 frontend origin
```
Bedrock access is via the Lambda **execution role** (no key in env). **Do not
set `AWS_REGION`** as a function env var — the Lambda runtime provides it
(reserved). Endpoint-level controls (`rateLimit`, `maxEnvironments`,
`maxConcurrencyPerEnvironment`) are set on the Web Function endpoint/revision,
not as app env vars. Auth mode = **`ApplicationManaged`** (so the `Authorization`
Bearer reaches the app). Health route is **not** `/ping` (reserved) — use
`GET /health`.

## Testing strategy
- **Unit (model mocked, Data API client mocked):** tools map to the right
  PostgREST calls and send `apikey` + Bearer (never a `userId` input); Layer 1 —
  token never in a tool result/log; Layer 3 — client refuses a non-allowlisted
  origin; capture flow — describe-only ⇒ zero create, explicit confirm ⇒ one
  create, decline ⇒ none; money-movement ⇒ declined, no tool call; `summarize`
  per-currency, no float; egress guardrail scrubs a JWT-shaped string.
- **Integration (model mocked, real Data API in `preview`):** `401` without a
  valid JWT; per-user isolation via the Data API (user A cannot reach user B);
  capture→confirm creates a transaction readable via the Data API; context read
  caps at N.
- **Gates:** `pnpm --dir agent lint`, `format:check`, `build`, `test`.

## Verification — empirical (in `preview`, us-east-2)
1. JWT `aud`/`iss`/`kid` of a real preview token; `jwks_uri` resolves.
2. PostgREST syntax: `type=eq.`, `date=gte./lte.`, `order=`, `limit=`,
   `Prefer: return=representation`; `POST` without `user_id` sets the owner;
   `PATCH`/`DELETE` of another user's row ⇒ `[]`/0 rows; `conversations` rejects
   update/delete (immutable).
3. Bedrock model access in us-east-2 + exact `us.` inference-profile id; the
   Lambda **execution role** can `InvokeModel`.
4. **Strands** (`@strands-agents/sdk` / `@strands-agents/harness`) installs and
   runs under Node 24/ESM in the Web Function; its `BedrockModel` reaches the
   `us.` profile; a tool reads `{ userId, token }` from `invocationState`
   without the model seeing them.
5. Lambda egress reaches the Data API (`*.amplify.app`) and
   `bedrock-runtime.us-east-2.amazonaws.com`; the NestJS server **starts on
   import and listens on `AWS_LAMBDA_HTTP_ENDPOINT`** (cold-start init succeeds)
   and the health route (`GET /health`, **not** `/ping`) responds.
6. Auth mode **`ApplicationManaged`**: the `Authorization: Bearer <JWT>` header
   **reaches the app** (is not stripped) so the JWT guard runs; the real client
   IP is read from the **last `X-Forwarded-For` value**.
7. Endpoint controls behave: `rateLimit` returns `429` on excess (per
   endpoint/Region); `maxConcurrencyPerEnvironment` change forces a new revision
   while `rateLimit`/`maxEnvironments` change hot.

## Risks (flagged)
**Strands maturity (now a committed dependency, not optional):** `@strands-agents/*`
is young and evolving; pin exact versions, keep the Data-API logic in the
`TransactionApiClient` so a Strands API change touches only a thin binding, and
confirm the `Agent`/`BedrockModel`/`invocationState` API at implementation (the
direct-Converse path is **not** a sanctioned production fallback anymore — it may
only serve as throwaway porting scaffold). Model availability/`us.` profile in
us-east-2; `maxTokens` must be set (`ThrottlingException`); `sub` is not uuid
(relax the schema); `amount` is a number now (normalize for `decimal.ts`);
`apikey` mandatory; non-atomic message inserts (benign orphan); **Lambda cold
start on the first request after idle** (Node + Strands/Bedrock init — acceptable
with the "thinking…" state, or add Provisioned Concurrency at a base cost; cost
is driven by how many environments
open, not by turns served); the **start-on-import bootstrap change** for the
NestJS app (start on module import + listen on `AWS_LAMBDA_HTTP_ENDPOINT`; no
adapter — the one code deviation); **`ApplicationManaged` auth is mandatory**
(else the platform strips `Authorization` and the JWT never reaches the guard);
**`/ping` is reserved** (health route must differ); **function timeout** must
exceed worst-case turn latency (ceiling 15 min / 900 s); **Node.js-only runtime**
today; **log groups have no default retention** (set one); endpoint `rateLimit`
is **per Region, not per user** (per-`sub` quota stays in app code).

## Out of scope (restated)
Sign-in/identity (spec 2); the data schema/isolation (spec 1); the chat UI
(spec 4); streaming/voice; proactive insights/dashboards; FX; real-money movement
or bank connections; regulated advice.

## Status
- Requirements (business): settled (PM).
- Design: **complete (Tech Lead)**, folding the Solution Architect's architecture.
  **Revised (v2.2): deployment changed to AWS Lambda (Web Function)**
  (product-owner decision; Solution Architect validated; persisted on the Tech
  Lead's behalf). Supersedes v2.0 ECS Fargate + ALB and v2.1 App Runner.
  Decision 5, the Goal/header, Risks, Verification, and the DevOps tasks reflect
  Lambda.
  **Revised (v2.3): the agent MUST run on Strands Agents** (product-owner
  decision). Decision 4 now makes `@strands-agents/sdk` (+ harness) mandatory
  and removes the direct-Bedrock-Converse agent as a sanctioned production path;
  Layer 1 is preserved via Strands' `invocationState`. This re-opens backend
  tasks 1 and 7 (and the related tests in 9) — see `tasks.md`.
- Tasks (`tasks.md`): Backend Engineer (1–10) + DevOps Engineer (11–12, Lambda),
  with empirical `preview` checks. **Tasks 2–6 and 8 implemented; tasks 1 and 7
  re-opened for the Strands port** (the prior build used direct Bedrock Converse);
  task 9 tests to follow the port.

Depends on: `amplify-auth-cognito` (spec 2, implemented — session/identity) and
`amplify-data-backend` (spec 1, implemented — the user's data). Consumed by
`frontend-v2-rewire` (spec 4). Continues the v1 `conversational-agent-backend`
product behavior.
