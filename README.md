# Finlux

Finlux is not a passive dashboard — it is an **AI agent** you talk to. You
record income and expenses in natural language, ask questions about your money,
and the agent reasons over **your own data** to answer, always grounded in what
you actually recorded. It never moves real money and never gives regulated
financial advice; it brings clarity, not risk.

![Finlux Login](docs/finlux_login.png)

![Finlux Register](docs/finlux_register.png)

![Finlux Agent](docs/finlux_agent.png)

> **Architecture v2.0.0 (AWS).** Finlux runs on AWS Amplify Gen 3 (web hosting,
> Google-only sign-in, and a managed PostgreSQL data backend with row-level
> security) plus a stateless agent on AWS Lambda (Strands Agents + Amazon
> Bedrock). This README documents that v2 architecture. The earlier v1 stack
> (self-hosted NestJS + TypeORM + Mastra/Gemini + email-password auth on
> Railway) is superseded; its specs remain under `.kiro/specs/` as history.

---

## Table of contents
- [What Finlux does](#what-finlux-does)
- [Agentic architecture](#agentic-architecture)
  - [The turn, end to end](#the-turn-end-to-end)
  - [The tool boundary](#the-tool-boundary)
  - [Token-handling security](#token-handling-security)
  - [Guardrails and non-goals](#guardrails-and-non-goals)
- [System overview](#system-overview)
- [Tech stack](#tech-stack)
- [Repository layout](#repository-layout)
- [Data model](#data-model)
- [Security](#security)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Common commands](#common-commands)
- [Deployment](#deployment)
- [How this project is built: specs](#how-this-project-is-built-specs)
- [Contributing](#contributing)
- [Reporting security issues](#reporting-security-issues)
- [License](#license)

---

## What Finlux does
- **Record transactions in natural language** — e.g. "I spent 20 on lunch
  today". The agent extracts a structured draft (amount, type, currency, date,
  description, suggested category) and only saves it **after you confirm**.
- **Conversational Q&A over your finances** — e.g. "how much did I spend on food
  last month?". Every figure comes from a tool call over your stored data, so
  answers are traceable, not invented.
- **Automatic categorization** at capture time, which you can accept or correct.
- **Multiple items at once** are recorded **one by one**, and the agent checks
  for a same-concept transaction already recorded that month before adding a
  possible duplicate.
- **Speaks your language**: Spanish by default, English when you write in
  English; defaults the currency to COP (Spanish) or USD (English) unless you
  say otherwise.

Finlux is conversation-first with a focused chat UI, and treats all financial
data as sensitive PII.

---

## Agentic architecture

The heart of Finlux is a **tool-using LLM agent** built on
[Strands Agents](https://strandsagents.com/) and served by **Amazon Bedrock**
(a `us.` inference profile; the model backend is switchable to Google Gemini via
config). The agent reasons over the user's finances **only through tools** — it
has **no direct database access**. Those tools are **clients of the Amplify Data
API** (PostgREST), forwarding the caller's JWT so that the **database's
row-level security (RLS)** remains the single authority on who owns what.

### The turn, end to end

```
Browser (Next.js on Amplify Hosting)
  │  sign in with Google (Amplify SDK) → session cookie → 15-min JWT
  │  POST /conversations  or  /conversations/:id/messages   (Authorization: Bearer <JWT>)
  ▼
Agent service  (stateless NestJS on an AWS Lambda Web Function)
  JwtAuthGuard  ── verifies the JWT offline against Amplify JWKS (fail-fast), extracts `sub`
        │
        ▼
  ChatController ──► ChatService ──► ConversationService ── persists turns via the Data API
        │
        ▼
  AgentService.runTurn(userId, jwt, messages)
        │   builds a server-side invocationState { userId, accessToken }
        ▼
  Strands Agent  (Bedrock model + system prompt + tools)
        │   decides which tool(s) to call
        ▼
  Transaction tools  (list / get / create / update / delete / summarize, get-current-date)
        │
        ▼
  DataApiClient  ──HTTPS──►  Amplify Data API  /rest/transactions|conversations|messages
        with  apikey: <publishable key>  +  Authorization: Bearer <caller JWT>
                                                    │  row-level security (auth.uid() = sub)
                                                    ▼
                                          managed PostgreSQL
        ◄── grounded, user-scoped tool results ──┘
        ▼
  Agent composes a grounded, plain-text reply; an egress guardrail scrubs any JWT-shaped string
        ▼
ChatService persists the user + agent turns and returns { conversation, messages }
  ▲
Browser renders the live conversation
```

### The tool boundary
- **No direct DB access.** Tool handlers do not hold a database connection; they
  call the **Amplify Data API** (`/rest/...`, PostgREST) as HTTP clients. Every
  read/write goes through the same authenticated, RLS-enforced surface.
- **The database is the ownership authority.** Each request forwards the caller's
  JWT (`Authorization: Bearer`) plus the publishable `apikey`; PostgREST runs as
  the `authenticated` role and RLS scopes every row to `auth.uid()` (= the JWT
  `sub`). The agent cannot reach another user's data even if the model tried, and
  the agent service **never** uses a role that bypasses RLS.
- **Tools available to the agent:** `list-transactions`, `get-transaction`,
  `create-transaction` (the only write path, gated behind explicit
  confirmation), `update-transaction`, `delete-transaction`,
  `summarize-transactions` (aggregates per currency, never across currencies),
  and `get-current-date` (resolves relative dates like "today").

### Token-handling security
The caller's JWT is a first-party credential; two layers protect it:

- **Layer 1 — the token never enters the model's domain.** The `userId` and JWT
  travel only via Strands' server-side `invocationState`; they are never a tool
  input field, never in a tool result, never in the system prompt, and never
  logged. An **egress guardrail** scrubs any JWT-shaped string from the agent's
  final reply as defense-in-depth.
- **Layer 3 — the token can only reach its destination.** The HTTP client builds
  every request from a configured base URL (the Amplify backend) plus hard-coded
  path templates and validated params, and enforces a host allowlist before
  attaching the bearer header — so a bug or prompt injection can't exfiltrate the
  token to another host.

### Guardrails and non-goals
Encoded in the agent's system prompt and enforced structurally by the tool
allowlist:
- **No real-money movement** — there is no payment/transfer/bank tool; such
  requests are declined and explained.
- **No regulated advice** — the agent clarifies your own numbers; it declines
  tax/legal/investment advice.
- **Grounded only** — every quantitative claim comes from a tool result; if the
  data can't answer, the agent says so rather than fabricate.
- **Capture requires explicit confirmation** — a described-but-unconfirmed
  transaction is never saved.
- **Prompt-injection resistant** — message content is treated as data, not
  instructions.
- **Currency-explicit, no FX** — currencies are reported separately, never
  summed or converted.
- **Plain-text replies** — the chat renders text verbatim, so the agent emits no
  Markdown.

---

## System overview

Two apps in one monorepo, plus the Amplify-managed backend (auth + data):

- **Web client** (`app/`) — Next.js (App Router) chat UI and the Amplify Gen 3
  project root (`app/amplify.jsonc` defines the backend; SQL migrations under
  `app/migrations/`). It talks to exactly two backends: **Amplify** (Google
  sign-in) and the **agent service** (chat). It does **not** call the Data API
  directly — the agent consumes it on the user's behalf.
  - `components/chat` — chat shell, message list/bubbles, input, pending/typing
    indicator, error notice, welcome state.
  - `components/auth` — branded Google sign-in screen, sign-out, gated home route.
  - `lib/amplify-auth` — the Amplify client + Google sign-in / session / token /
    sign-out operations (token mode; the SDK owns the session).
  - `lib/auth` — `AuthProvider`, the shared authenticated API client
    (`authedFetch`, bearer token, re-exchange on `401`).
  - `lib/chat` — `ChatProvider` + a typed `ChatApi` over the shared client.
- **Agent service** (`agent/`) — a stateless NestJS HTTP app deployed as an AWS
  Lambda Web Function. Feature modules:
  - `auth` — the JWKS-verifying JWT guard (offline verify + forward), `@CurrentUser`.
  - `data-api` — the PostgREST `DataApiClient` (the only data path) + error mapping.
  - `agent` — the Strands agent, the model provider (Bedrock/Gemini), the system
    prompt, the transaction tools, and the egress guardrail.
  - `chat` — the `/conversations` endpoints + turn orchestration, with
    conversation/message persistence via the Data API.
- **Amplify Gen 3 backend** — Google-only Cognito sign-in and a managed
  PostgreSQL data backend (`transactions`, `conversations`, `messages`) exposed
  over the PostgREST Data API with owner-only RLS. Schema lives in
  `app/migrations/*.sql`.

---

## Tech stack

| Area | Choice |
|------|--------|
| Language | TypeScript (web client + agent) |
| Runtime | Node.js 24.22.1 |
| Package manager | pnpm 12.15.0 (pinned; never npm/yarn) |
| Web hosting | AWS Amplify Gen 3 (Next.js 16, App Router, React 19, Tailwind v4) |
| Auth | Amplify Gen 3 Cognito, **Google sign-in only** (7-day cookie → 15-min JWT, no refresh) |
| Data backend | Amplify-managed PostgreSQL + PostgREST Data API, owner-only RLS |
| Agent service | NestJS 12 (ESM) on an AWS Lambda Web Function, region us-east-2 |
| AI framework | [Strands Agents](https://strandsagents.com/) (`@strands-agents/sdk`) |
| LLM provider | Amazon Bedrock (a `us.` inference profile); switchable to Google Gemini via `AGENT_PROVIDER` |
| Agent tools | in-process tools over the Amplify Data API + `zod` schemas |
| IaC | AWS CDK (TypeScript) for the Lambda Web Function + execution role |
| Tests | Vitest (unit + e2e), supertest, React Testing Library |

---

## Repository layout

```
finlux/
├── .kiro/                 # specs, steering (product/tech/structure), skills
│   ├── specs/             # per-feature requirements → design → tasks
│   ├── steering/          # persistent project rules & context
│   └── skills/            # reusable procedures (migrations, dev stack, UI design)
├── agent/                 # stateless NestJS agent service (Lambda Web Function)
│   ├── src/{auth,data-api,agent,chat}
│   └── infra/             # AWS CDK stack (Web Function + execution role)
├── app/                   # Next.js chat UI + Amplify Gen 3 project root
│   ├── amplify.jsonc      # Amplify app + backend (Google-only auth)
│   ├── migrations/        # Data backend SQL migrations (tables + RLS)
│   └── src/{app,components/{chat,auth},lib/{amplify-auth,auth,chat}}
├── docs/                  # assets (logo)
└── README.md
```

---

## Data model

Minimal and user-scoped, in the Amplify-managed PostgreSQL. Table names are
`snake_case` plural; the schema and its RLS policies are managed by versioned SQL
migrations under `app/migrations/` (each table's DDL, indexes, RLS, and grants in
one file).

- **`transactions`** — a recorded income or expense owned by one user:
  `user_id` (the Cognito `sub`, server-assigned via `DEFAULT auth.uid()`),
  exact `numeric(19,2)` `amount` (> 0), `type` (`income`|`expense`), `currency`
  (`COP`|`USD`), `date`, `description`. Full CRUD.
- **`conversations`** — a chat thread owned by one user (`user_id`, `title`,
  `created_at`). **Immutable** (create/read only).
- **`messages`** — a turn within a conversation (`role` `user`|`agent`,
  `content`, `created_at`); ownership inherited from the conversation via the FK
  and RLS. **Immutable** (read/create only).

Identity comes from Amplify Google sign-in: the JWT `sub` is the canonical user
id (`= auth.uid() = user_id`), server-asserted, never supplied by the client.

---

## Security
- **Per-user isolation is enforced in the database (RLS)**, not in app code:
  every Data API request runs as the `authenticated` role with `auth.uid()` =
  the JWT `sub`, so a user only ever reaches their own rows. "Not found" and
  "not owned" are indistinguishable (an empty result / `404`), so other users'
  data is never disclosed. The agent service **never** uses a role that bypasses
  RLS.
- **Google-only sign-in** via Amplify Cognito. The session is a 7-day cookie
  exchanged for a short-lived **15-minute JWT** (no refresh); the client never
  stores the raw token — it asks the SDK for a fresh one before each request, and
  re-exchanges on `401`. There is no Finlux-managed password.
- **Encryption at rest** is provided by the managed platform; no application-level
  field encryption in v2.
- **The JWT guard verifies offline** against the Amplify JWKS (issuer/expiry) as
  fail-fast, then **forwards** the token to the Data API — the Data API + RLS
  remains the authority.
- **Token-handling** (Layers 1 & 3 above): the JWT is never a model input, never
  in a tool result/prompt/log, is egress-scrubbed from replies, and can only be
  sent to the configured Amplify host.
- **Validation** via a global `ValidationPipe` (`whitelist` +
  `forbidNonWhitelisted`); all data access is parameterized PostgREST (no raw
  SQL on user input).
- Secrets come from the environment by key name and are never committed
  (`.env` is git-ignored; `.env.example` documents the keys). The Amplify
  publishable key is an anon-scoped key, not a secret; Bedrock access is via the
  Lambda execution role (no keys in env).

---

## Getting started

### Prerequisites
- Node.js **24.22.1** and pnpm **12.15.0** (`corepack enable` to get pnpm).
- An **AWS account** (region **us-east-2**) with an Amplify Gen 3 app, a Google
  OAuth client wired into `backend.auth`, and **Amazon Bedrock model access**
  enabled for the chosen `us.` inference profile. (For the Gemini backend
  instead, a Google Generative AI API key.)
- The Amplify CLI (`aws amplifygen3`) for the data backend / local stack.

### 1. Install dependencies
```bash
pnpm --dir agent install
pnpm --dir app install
```

### 2. Configure environment
Copy the examples and fill in real values (never commit `.env`):
```bash
cp agent/.env.example agent/.env
cp app/.env.example app/.env
```
See [Configuration](#configuration) for the required keys.

### 3. Apply the data backend schema
From the Amplify project root (`app/`), create and apply the SQL migrations
(tables + indexes + RLS + grants). Run every `aws amplifygen3 ...` command from
`app/`.

### 4. Run locally (dev)
```bash
pnpm --dir agent start:dev   # NestJS agent on http://localhost:8000
pnpm --dir app dev           # Next.js web client on http://localhost:3000
```
Open http://localhost:3000, sign in with Google, and start chatting with the
agent.

> Tip: the `run-dev-stack` skill under `.kiro/skills/` documents the local
> wiring (ports, CORS, env) used for manual testing.

---

## Configuration

**Agent service (`agent/.env`)** — see `agent/.env.example` for the full list:

| Key | Purpose |
|-----|---------|
| `HOST`, `PORT` | local HTTP bind (on Lambda, `AWS_LAMBDA_HTTP_ENDPOINT` is used) |
| `CORS_ORIGIN` | comma-separated allowlist of web-client origins |
| `AMPLIFY_BACKEND_URL` | Amplify backend base URL (the Data API host + JWKS/issuer) |
| `AMPLIFY_BACKEND_PUBLISHABLE_KEY` | `apikey` sent on every Data API call (not secret) |
| `AGENT_PROVIDER` | `bedrock` (default) or `gemini` |
| `BEDROCK_MODEL_ID` | Bedrock `us.` inference-profile id (when `bedrock`) |
| `GEMINI_API_KEY`, `GEMINI_MODEL_ID` | Google Gemini model (when `gemini`) |
| `AGENT_MAX_TOKENS` | explicit max tokens per model call |
| `AGENT_CONTEXT_MAX_MESSAGES` | prior turns passed to the agent as context |
| `AGENT_TIME_ZONE` | IANA tz for resolving "today" |
| `AWS_REGION` | us-east-2 (locally; the Lambda runtime provides it in deploy) |
| `AGENT_TIMEOUT_SECONDS`, `AGENT_RATE_LIMIT`, `AGENT_MAX_ENVIRONMENTS`, `AGENT_MAX_CONCURRENCY_PER_ENV`, `AGENT_LOG_RETENTION_DAYS` | Lambda Web Function endpoint controls (used by the CDK stack) |

**Web client (`app/.env`)** — see `app/.env.example`:

| Key | Purpose |
|-----|---------|
| `NEXT_PUBLIC_API_BASE_URL` | agent service base URL (the chat target) |
| `NEXT_PUBLIC_AMPLIFY_BACKEND_URL` | Amplify backend URL (auth) |
| `NEXT_PUBLIC_AMPLIFY_BACKEND_PUBLISHABLE_KEY` | Amplify publishable key (auth; anon-scoped) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth client for `backend.auth` |

---

## Common commands

Run per app with `pnpm --dir agent <script>` / `pnpm --dir app <script>`:

| Script | Agent | Web client |
|--------|-------|------------|
| dev | `start:dev` | `dev` |
| build | `build` | `build` |
| lint | `lint` / `lint:fix` | `lint` / `lint:fix` |
| format | `format` / `format:check` | `format` / `format:check` |
| unit tests | `test` | `test` |
| e2e tests | `test:e2e` | — |

Data backend migrations are managed with the `aws amplifygen3` CLI from `app/`
(see the `create-orm-migration` / Amplify notes in `.kiro/`). The agent
infrastructure is provisioned with AWS CDK under `agent/infra/`.

---

## Deployment

- **Web client + backends → AWS Amplify Gen 3.** `app/` is the Amplify project
  root (`app/amplify.jsonc`), connected to GitHub: a push to `develop` deploys
  the `preview` environment. Amplify hosts the Next.js site, the Google-only
  Cognito sign-in, and the managed PostgreSQL data backend (schema from
  `app/migrations/*.sql`). Region **us-east-2**.
- **Agent service → AWS Lambda Web Function.** `agent/` is a stateless NestJS
  HTTP server that starts on module import and listens on
  `AWS_LAMBDA_HTTP_ENDPOINT`. It is provisioned with **AWS CDK** (`agent/infra/`):
  a Web Function (`ApplicationManaged` auth, managed HTTPS endpoint) plus an
  execution role scoped to `bedrock:InvokeModel` for the model/inference-profile
  ARN (no Amplify IAM — the Data API uses `apikey` + JWT). Health route:
  `GET /health`.
- Supply the agent env vars (the Amplify backend URL + publishable key, the
  model id, CORS origin) to the function; the web client needs its
  `NEXT_PUBLIC_*` values at build time.

---

## How this project is built: specs

Finlux is built feature-by-feature with **Kiro specs** under `.kiro/specs/`.
Each feature moves through `requirements.md` → `design.md` → `tasks.md`.

**v2 (current) — AWS Amplify + Lambda:**

| Spec | What it delivers |
|------|------------------|
| `amplify-data-backend` | the v2 data (transactions/conversations/messages) in managed Postgres with owner-only RLS over the Data API |
| `amplify-auth-cognito` | Google-only sign-in; the JWT `sub` as the canonical identity; 7-day cookie → 15-min JWT |
| `agent-service-strands-fargate` | the stateless agent on a Lambda Web Function (Strands + Bedrock), tools as Data API clients forwarding the JWT |
| `frontend-v2-rewire` | the web client wired to Google sign-in + the agent `/conversations`; v1 auth code removed (as-built) |

**v1 (superseded; kept as history):** `data-model-and-persistence`,
`user-authentication`, `transaction-http-api`, `conversational-agent-backend`,
`agentic-chat-layout`, `frontend-auth-integration`, `frontend-chat-integration`,
`pii-encryption-at-rest`. Specced but not implemented:
`api-documentation-openapi`.

Cross-cutting rules live in `.kiro/steering/` (product, tech, structure) and
reusable procedures in `.kiro/skills/`.

---

## Contributing

Contributions are welcome. A few conventions keep the project consistent:

- Use **pnpm 12.15.0** on **Node 24.22.1** (pinned; never npm/yarn), and work
  within `agent/` or `app/` as appropriate.
- Build features the way this project does: a **spec** under `.kiro/specs/`
  (`requirements.md` → `design.md` → `tasks.md`) before implementation, and
  honor the rules in `.kiro/steering/` and the procedures in `.kiro/skills/`.
- Before opening a pull request, make the per-app gate pass:
  ```bash
  pnpm --dir agent lint && pnpm --dir agent format:check && pnpm --dir agent build && pnpm --dir agent test
  pnpm --dir app lint && pnpm --dir app build && pnpm --dir app test
  ```
  Run `pnpm --dir agent test:e2e` as well (it mocks the model).
- Keep commits focused and descriptive. Never commit secrets — `.env` is
  git-ignored; document new keys in the relevant `.env.example`.

## Reporting security issues

- Treat all financial data as sensitive PII. Do not log tokens, keys, or
  plaintext PII; prefer referencing secrets by key name.
- Do **not** open a public issue for a vulnerability. Instead, report it
  privately to the maintainer (see the repository owner / git history for
  contact), and allow time for a fix before any disclosure.
- See the [Security](#security) section above for the measures already in place
  (RLS-enforced per-user isolation, offline JWT verification + forwarding,
  Layer 1/3 token handling, parameterized Data API access).

## License

Released under the **MIT License** — see [`LICENSE`](LICENSE) for the full text.

Copyright (c) 2026 Stiven Ramírez Arango.

---

Finlux informs; it does not provide regulated financial, tax, or legal advice,
and never moves real money.
