@AGENTS.md

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Pasabuy is an e-commerce system built with Next.js 16 (App Router), React 19, TypeScript, and Tailwind 4. Customers use the storefront to browse and search products, filter listings, add items to a cart, check out, and track their orders. Administrators use a protected dashboard to manage products and inventory, users and roles, and orders and their statuses. The server enforces the core rules: prices and totals come from trusted data, order creation and stock deduction happen in one transaction, Maya orders are only created after a verified payment, and stock is never restored twice.

## Commands

```bash
npm run dev          # start dev server at http://localhost:3000 (also rewrites the AGENTS.md block)
npm run build        # production build
npm run start        # serve the production build
npm run lint         # ESLint (flat config: next core-web-vitals + typescript)
npm run typecheck    # tsc --noEmit

npm run db:up        # start local Postgres (docker compose)
npm run db:generate  # drizzle-kit: generate a migration from lib/db/schema.ts into drizzle/
npm run db:migrate   # apply migrations (scripts/migrate.ts)
npm run db:seed      # seed admin + categories + sample products (scripts/seed.ts)
npm run db:seed:admin  # seed only the admin account (production setup)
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

**Current state:** the storefront (catalog, search, cart, checkout, order tracking, guest order lookup), the admin dashboard (KPIs, products, categories, orders, users), auth, Maya payments (COD removed for new orders), image storage, and a Gemini-backed shopping assistant are all implemented. Start from the code map below, then read only the files your task touches.

### Code map

| Path | What lives there |
|---|---|
| `app/` | Routes only, kept thin: storefront (`page.tsx`, `products/`, `checkout/`, `orders/` incl. `orders/lookup`), `(auth)/` (`admin-login`, `signup`), `admin/` (dashboard, `products`, `categories`, `orders`, `users`) |
| `app/api/` | Route handlers: `auth/[...all]` (Better Auth), `maya/webhook` (unsigned: only names a reference, state is re-fetched from Maya), `cron/auto-deliver` (daily, `CRON_SECRET` bearer auth, scheduled in `vercel.json`), `products/search`, `locations` + `locations/barangays` (public read-only PSGC data for checkout, D19), `assistant` (streaming, rate-limited) |
| `app/media/[...path]` | Serves locally stored uploads |
| `features/<domain>/` | Business logic per domain: `products` (storefront `services/catalog-service` + `repositories/`; `admin/` subfolder for admin CRUD), `categories`, `orders`, `users`, `payments`, `assistant`. Usual files: `actions.ts` (server actions) → `service.ts` (rules) → `repository.ts` (Drizzle queries), plus `schemas.ts` (zod) and `types.ts` |
| `features/orders/services/order-service.ts` | The core transaction: `createOrder`, `cancelOrder`, `updateOrderStatus`, `updatePaymentStatus`, `confirmOrderReceived` / `confirmGuestOrderReceived` (customer shipped → delivered, D17), `autoCompleteShippedOrders` (cron: shipped 7+ days → delivered), `reconcileMayaPayment` (legacy unpaid Maya orders created before 2026-12-10: paid, or cancelled when failed/expired), and `markOrderPaidByMaya`. `order-queries.ts` holds reads; `order-reports.ts` feeds the dashboard |
| `features/orders/services/maya-checkout.ts` | Maya pay-first flow: `prepareMayaCheckout` (Checkout click: read-only stock/price check, creates a Maya checkout carrying HMAC-signed cart metadata, **writes no DB rows**) and `finalizeMayaCheckout` (the single trusted way a Maya order is created: reads the checkout back from Maya, verifies signature, reference and amount, then creates order + items + stock deduction in one transaction; sold out → cancelled + paid with a refund note; delegates to `reconcileMayaPayment` for an existing order) |
| `features/locations/` | PSGC address data for the checkout dropdowns (D19): bundled JSON in `data/` (built by `scripts/build-psgc.ts`, no runtime API), `service.ts` (`server-only`: `getAreas`, `getBarangays(cityCode)`, `resolveBarangay(code)`), `format.ts` (pure composer shared by the review step and `placeOrderAction`), `types.ts`. `placeOrderAction` takes a barangay code + specific address and composes the stored `shipping_address` on the server |
| `features/payments/` | `getPaymentProvider()` returns the Maya provider (`maya-provider.ts`, plain fetch), or `null` unless `MAYA_PUBLIC_KEY` and `MAYA_SECRET_KEY` are set (otherwise online checkout is unavailable). `maya-state.ts` maps Maya payments to paid/open/failed/expired. The webhook and the return-path `syncMayaPaymentAction` call `finalizeMayaCheckout`; "Pay now" (legacy orders only) calls `reconcileMayaPayment` |
| `features/products/cache.ts` | Cache tags (`productsTag`, `productTag(slug)`, `categoriesTag`). Admin writes call `updateTag` with them |
| `components/` | UI by area (`admin/`, `auth/`, `cart/`, `checkout/`, `home/`, `layout/`, `orders/`, `products/`, `assistant/`) and shared primitives in `components/ui/` |
| `lib/db/` | `schema.ts` (Drizzle tables: users, sessions, accounts, verifications, categories, products, orders, orderItems, orderStatusHistory), `client.ts`, `testing.ts` (PGlite test DB) |
| `lib/auth/` | `server.ts` (Better Auth config), `client.ts`, `session.ts` (`requireUser` / `requireRegisteredUser` / `requireAdmin` and the `…Page` variants for pages), `assert-admin.ts` (service-level actor check) |
| `lib/actions/` | `runAction()` wraps every server action: turns `AppError`/`ValidationError` (from `lib/errors.ts`) into an `ActionResult` and logs unexpected errors server-side. `parseInput()` validates with zod |
| `lib/domain/` | `constants.ts` (status values and shared enums), `money.ts` (`toCents` / `fromCents` / `formatMoney`: DECIMAL strings in the DB, integer cents in code) |
| `lib/cart/` | Client cart in localStorage (`useSyncExternalStore`). Its prices are for display only; the server recalculates totals |
| `lib/storage/` | `getStorage()`: S3-compatible bucket (Supabase) when `S3_BUCKET` is set, otherwise local disk. Vercel requires S3 |
| `lib/env.ts` | Zod-validated env (`getEnv()`). Add new env vars here and in `.env.example` |
| `lib/rate-limit.ts` | In-memory rate limiter. Create a separate limiter per endpoint |
| `proxy.ts` | Optimistic `/admin` redirect when there's no session cookie. It isn't authorization: real checks happen in layouts, actions, and services |
| `drizzle/` | Generated SQL migrations. Never hand-edit; change `lib/db/schema.ts` and run `db:generate` |
| `tests/` | Mirrors `features/` and `lib/` by domain. Shared fixtures are in `tests/helpers/`; `tests/stubs/server-only.ts` stubs the `server-only` import |

**Typical request path:** component → server action in `features/x/actions.ts` (wrapped in `runAction`, calls `requireAdmin()` or similar first) → service (enforces the rules; zod validation happens in the service, or in the action for orders) → repository → `lib/db`.

### Docs

The design rationale lives in the docs:

| Doc | Purpose |
|---|---|
| `docs/requirements.md` | Functional rules with IDs (AUTH-, PROD-, USER-, ORD-, INV-, NFR-), out-of-scope list, and **Decisions To Confirm** (§9) |
| `docs/architecture.md` | Layered architecture, data flow, security boundaries |
| `docs/database/database.md` | Data contract: users, products, orders, order_items, status values, indexes, inventory rules |
| `docs/implementation.md` | Build phases, required business logic, testing strategy, definition of done |
| `docs/design/UI.md` | Layout, colors (white / `#7F534B`), page specs, UI states |
| `docs/decisions.md` | **Confirmed decisions**: Postgres + Drizzle, Better Auth (customers: Google + Facebook OAuth only; admins: Google via seeded email, or email + password at `/admin-login` from `SEED_ADMIN_PASSWORD`, stored as a credential row in `accounts`, no sign-up/verification/reset), Maya only for new orders (legacy COD orders remain), stock deducted after verified payment, DECIMAL in DB / cents in code, status model, guest checkout, status transitions |
| `plan.md` | Earlier stack proposal (Firebase/Firestore, Stripe Checkout, Zustand, nuqs, shadcn, motion) |

`docs/` is the source of truth. `plan.md` is only a proposal and loses wherever the two conflict. The former conflicts (Firestore vs. relational, status values, money, categories, stock deduction point, guest checkout) are resolved in `docs/decisions.md`. Follow it, and don't reopen those decisions without the user.

**Layering** (`architecture.md`): UI components → server actions / route handlers → services (business rules) → repositories (data access) → infrastructure (DB client, storage, auth, payments). Keep queries and business rules out of components. Server-only modules import `server-only`.

**Rules that span the whole codebase:**
- Every write is authenticated, authorized, and validated on the server. Hiding UI is not access control.
- Prices and totals are computed on the server from trusted product data.
- Order + order_items + stock deduction happen in one transaction. Stock never goes negative, and restoring stock is idempotent.
- A Maya checkout writes nothing to the database until Maya confirms payment. Never create orders or reserve stock at the Maya Checkout click.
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
