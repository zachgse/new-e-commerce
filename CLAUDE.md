@AGENTS.md

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Pasabuy is an e-commerce system built with Next.js 16 (App Router), React 19, TypeScript, and Tailwind 4. Customers use the storefront to browse and search products, filter listings, add items to a cart, check out, and track their orders. Administrators use a protected dashboard to manage products and inventory, users and roles, and orders and their statuses. The server enforces the core rules: prices and totals come from trusted data, order creation and stock deduction happen in one transaction, and stock is never restored twice.

## Commands

```bash
npm run dev          # start dev server at http://localhost:3000 (also rewrites the AGENTS.md block)
npm run build        # production build
npm run start        # serve the production build
npm run lint         # ESLint (flat config: next core-web-vitals + typescript)
npx tsc --noEmit     # type check
```

Tests use `vitest` (config: `vitest.config.mts`, tests in `tests/**/*.test.ts`). Data tests run against in-memory PGlite via `createTestDb()` in `lib/db/testing.ts`; run from the repo root.

```bash
npm test                                          # all tests (vitest run)
npm run test:watch                                # watch mode
npx vitest run tests/domain/money.test.ts         # a single test file
npx vitest run -t "rejects negative stock"        # tests matching a name
npx vitest run tests/db/constraints.test.ts -t "PROD-06"   # file + name
```

Real-Postgres concurrency tests (`tests/integration/concurrency.pg.test.ts`) are skipped unless `TEST_DATABASE_URL` is set. They create and drop a throwaway database on that server (never use the `pasabuy` dev database):

```bash
docker compose exec db createdb -U pasabuy pasabuy_test   # once
TEST_DATABASE_URL=postgres://pasabuy:pasabuy@localhost:5432/pasabuy_test npm test
```

## Architecture

**Current state:** a fresh `create-next-app` scaffold. Only `app/layout.tsx`, `app/page.tsx`, and `app/globals.css` exist so far. Most of the design lives in the docs:

| Doc | Purpose |
|---|---|
| `docs/requirements.md` | Functional rules with IDs (AUTH-, PROD-, USER-, ORD-, INV-, NFR-), out-of-scope list, and **Decisions To Confirm** (§9) |
| `docs/architecture.md` | Layered architecture, data flow, security boundaries |
| `docs/database/database.md` | Data contract: users, products, orders, order_items, status values, indexes, inventory rules |
| `docs/implementation.md` | Build phases, required business logic, testing strategy, definition of done |
| `docs/design/UI.md` | Layout, colors (white / `#7F534B`), page specs, UI states |
| `docs/decisions.md` | **Confirmed decisions**: Postgres + Drizzle, Better Auth (customers: Google + Facebook OAuth only; admins: Google via seeded email, or email + password at `/admin-login` from `SEED_ADMIN_PASSWORD`, stored as a credential row in `accounts`, no sign-up/verification/reset), COD + Stripe, stock deducted at submission, DECIMAL in DB / cents in code, status model, guest checkout, status transitions |
| `plan.md` | Earlier stack proposal (Firebase/Firestore, Stripe Checkout, Zustand, nuqs, shadcn, motion) |

`docs/` is the source of truth. `plan.md` is only a proposal and loses wherever the two conflict. The former conflicts (Firestore vs. relational, status values, money, categories, stock deduction point, guest checkout) are resolved in `docs/decisions.md`. Follow it, and don't reopen those decisions without the user.

**Layering** (`architecture.md`): UI components → server actions / route handlers → services (business rules) → repositories (data access) → infrastructure (DB client, storage, auth, payments). Keep queries and business rules out of components. Server-only modules import `server-only`.

**Rules that span the whole codebase:**
- Every write is authenticated, authorized, and validated on the server. Hiding UI is not access control.
- Prices and totals are computed on the server from trusted product data.
- Order + order_items + stock deduction happen in one transaction. Stock never goes negative, and restoring stock is idempotent.
- Order status and payment status are separate. Order items keep snapshots of name, image, and price. Archive records, don't delete them.

**Next.js 16 specifics** (check `node_modules/next/dist/docs/` before using any API):
- `next.config.ts` enables `cacheComponents` and `partialPrefetching`. Read `01-app/01-getting-started/08-caching.md` and `01-app/02-guides/adopting-partial-prefetching.md` before writing data fetching.
- `middleware.ts` is now `proxy.ts`.
- Typed route helpers such as `LayoutProps<"/">` are global types.
- Tailwind 4 runs through the `@tailwindcss/turbopack` loader (configured in `next.config.ts`), with no `tailwind.config` file. Theme tokens go in `app/globals.css` under `@theme`.
- The path alias `@/*` maps to the repo root (there is no `src/`). Keep the existing `app/` layout and don't restructure to match the doc examples.

## Agent Orchestration

The main Claude session acts as the **Agent Orchestrator**. It breaks work into tasks, assigns them to agents, sequences dependencies, reviews integration, and resolves conflicts. The orchestrator plans and coordinates; implementation goes to the agents in `.claude/agents/`:

| Agent | Owns |
|---|---|
| `database-agent` | Schema, constraints, indexes, migrations/rules, shared data types and status constants, `docs/database/database.md` |
| `coding-agent` | Services, repositories, actions, validation, auth, pages, components, UI states |
| `testing-agent` | Test files and test setup; runs lint, type check, tests, and build |
| `code-reviewer-agent` | Read-only review of changes; edits nothing |

Default flow for a feature: `database-agent` (only if persisted data changes) → `coding-agent` → `testing-agent` → `code-reviewer-agent`. The orchestrator checks each agent's report before starting the next agent.

### 1. No two agents work on the same file at the same time

- Before dispatching, the orchestrator gives each agent an explicit list of the files and folders it may change. Two active agents never share an entry.
- If two tasks touch the same file, or one depends on the other's output (e.g. shared types or schemas), run them **one after the other**, never in parallel.
- Agents run in parallel only when their file sets are completely separate. Read-only agents (`code-reviewer-agent`) may run alongside others, but they must not review files that are still being edited.
- Shared contracts (types, status values, zod schemas, the database schema) have a single owner. Other agents ask the orchestrator for changes instead of editing them.
- An agent that finds it needs a file outside its assigned list stops and reports this to the orchestrator. It does not edit the file.

### 2. Agents wait for instructions before starting

- Agents never start work on their own initiative. They act only on a task the orchestrator dispatches.
- Every dispatch states the goal, the requirement IDs, the files the agent may change, the acceptance criteria, and what to report back.
- An agent does only the assigned task. It does not continue into the next phase, pick up other tasks, or "fix while it's there" outside its scope.
- If the instructions are unclear, or a "Decision To Confirm" (`docs/requirements.md` §9) blocks the task, the agent stops and reports back. It does not guess.
- When the task is done, the agent reports: files changed, assumptions, commands and tests run with their results, and open issues. Then it stops and waits.
- The orchestrator does not start the next agent until it has reviewed the previous agent's report. The orchestrator asks the user before decisions that are theirs to make (stack choices, scope changes, conflicting requirements).
