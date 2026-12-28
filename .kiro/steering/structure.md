# Project Structure — Finlux

## Top-level layout
```
finlux/
├── .kiro/              # Kiro "office": steering, specs, hooks, settings
│   ├── steering/       # Persistent context & rules (this folder)
│   ├── specs/          # Feature specs (requirements → design → tasks)
│   ├── hooks/          # Event-driven automations
│   └── settings/       # Configuration (e.g. mcp.json)
├── agent/              # API + agent services (Node.js / TypeScript, NestJS)
├── app/                # Web client (Node.js / TypeScript, Next.js) + Amplify project root
├── README.md
├── LICENSE
└── .gitignore
```

> **Folder rename (v2).** The two app folders were renamed so the two concerns
> never get mixed: `backend/` → **`agent/`** (the NestJS API / agent service) and
> `frontend/` → **`app/`** (the Next.js web client, which is also the Amplify
> Gen 3 project root — see the Amplify section below). Package names follow:
> `@finlux/agent` and `@finlux/app`.

## Conventions
- **Monorepo**: `agent/` and `app/` are independent apps, each with its own
  `package.json`, dependencies, and build output.
- **Build outputs**: `agent/dist`, `app/build` (both git-ignored).
- **Env files**: `agent/.env`, `app/.env` (git-ignored). Commit `*.env.example`
  instead.

## Where things go
- New agent/backend feature code → under `agent/` following its internal
  structure.
- New web-client feature code → under `app/`.
- Cross-cutting decisions, rules, and context → `.kiro/steering/`.
- A new feature's requirements/design/tasks → `.kiro/specs/<feature-name>/`.

## Naming
- Directories and files: `kebab-case`.
- Spec folders: `kebab-case` describing the feature
  (e.g. `transaction-categorization`). Note: some spec folder names contain the
  words "backend"/"frontend" (e.g. `conversational-agent-backend`,
  `frontend-auth-integration`) — those are historical spec identifiers, **not**
  the app folders, and are not renamed by the folder rename above.
- Database tables: `snake_case` **plural** (e.g. `users`, `transactions`,
  `sessions`, `conversations`, `messages`) — never singular. Columns are
  `snake_case` (the entity maps them with `name:` where the TS property is
  camelCase); enum type names and TypeScript entity/class names are not
  pluralized. Named constraints/indexes embed the plural table name
  (`pk_<table>`, `uq_<table>_<col>`, `fk_<table>_<ref>`, `idx_<table>_<cols>`).
  See the `create-orm-migration` skill for the full migration convention.

## Agent app internal structure (`agent/`)
The NestJS app (API + agent service), scaffolded with the NestJS CLI (ESM,
`"type": "module"`). Tooling: **ESLint** (flat config, `typescript-eslint`) for
linting, **Prettier** for formatting (integrated via `eslint-plugin-prettier` /
`eslint-config-prettier`), and **Vitest** for unit and e2e tests. Scripts:
`lint`, `lint:fix`, `format`, `format:check`.
```
agent/
├── src/
│   ├── main.ts               # App bootstrap
│   ├── app.module.ts         # Root module
│   ├── app.controller.ts
│   ├── app.controller.spec.ts
│   └── app.service.ts
├── test/
│   └── app.e2e-spec.ts       # End-to-end tests
├── nest-cli.json
├── tsconfig.json / tsconfig.build.json
├── vitest.config.ts / vitest.config.e2e.ts
├── .oxlintrc.json / .prettierrc
├── .env.example              # Documents required env keys (copy to .env)
└── package.json              # name: @finlux/agent
```
Feature modules (e.g. accounts, transactions, the AI agent) live under `src/`
as NestJS modules.

## Web-client internal structure (`app/`)
The Next.js web client, scaffolded with `create-next-app` (App Router, `src/`
dir, TypeScript, Tailwind CSS v4, ESLint). **Prettier** is integrated via
`eslint-config-prettier` (plus `prettier-plugin-tailwindcss` to order Tailwind
classes). Scripts: `lint`, `lint:fix`, `format`, `format:check`. Cache
Components and Partial Prefetching are enabled in `next.config.ts`.
```
app/
├── src/
│   └── app/                  # Next.js App Router
│       ├── layout.tsx
│       ├── page.tsx
│       ├── globals.css
│       └── favicon.ico
├── public/                   # Static assets
├── next.config.ts
├── tsconfig.json
├── eslint.config.mjs
├── pnpm-workspace.yaml       # pnpm allowBuilds policy (sharp, unrs-resolver)
├── AGENTS.md                 # create-next-app agent notes
└── package.json              # name: @finlux/app
```
Build output goes to `.next/` (git-ignored). Routes, components, and API calls
to the agent/data backend live under `src/app/`.

## Amplify Gen 3 project root & the v2 data backend (`app/`)
The v2 migration (see the `amplify-*` and `agent-service-strands-fargate` specs)
hosts the web client on **AWS Amplify Gen 3**. In Gen 3 an app and its cloud
backend are **one project**, defined by a single `amplify.jsonc`. For Finlux that
file lives at **`app/amplify.jsonc`**, so **`app/` is the Amplify project
root** — the directory the `aws amplifygen3` CLI reads for `local`, `backend`,
`db`, and `migration` commands. The deployed app's service-side **root dir** must
match this folder (`app`); it is connected to GitHub and deploys on push, so the
root-dir setting and the pushed folder name must stay in sync. Environments:
`preview` + `production`; Region **us-east-2**.

Consequently, the **v2 data backend's schema lives under the Amplify project
root, not in a separate backend app**:
```
app/
├── amplify.jsonc             # the Amplify app + backend definition
└── migrations/               # Amplify Gen 3 SQL migrations (the v2 data schema)
    └── <14-digit-ts>_<desc>.sql   # table + indexes + RLS + policies + grant
```
Notes so this stays discoverable despite the `app/` name:
- These SQL migrations define the **data backend** (managed Postgres + Data API
  consumed with the user's JWT), even though they sit under `app/`. The
  directory is the *Amplify project root*, not just "UI code".
- They are **not** the v1 TypeORM migrations in
  `agent/src/database/migrations/` (the legacy NestJS stack). Do not confuse the
  two: v2 schema → `app/migrations/*.sql`; v1 schema → the TypeORM `*.ts` under
  `agent/`.
- Run every `aws amplifygen3 local|backend|db|migration` command from `app/`.
