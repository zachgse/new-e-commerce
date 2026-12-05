# Confirmed Decisions

Resolves `requirements.md` §9 and the `plan.md` vs `docs/` conflicts listed in
`CLAUDE.md`. Confirmed by the project owner on 2026-12-01. Where this file and
`plan.md` disagree, this file wins.

| # | Topic | Decision |
|---|---|---|
| D1 | Application model | Both: customer storefront **and** admin dashboard. |
| D2 | Database | **PostgreSQL** (Docker for local dev) with **Drizzle ORM** + `drizzle-kit` migrations. Tests run against **PGlite** (in-process Postgres) so no server is needed. |
| D3 | Authentication | **Better Auth. Customers: Google + Facebook OAuth only (no customer passwords); sessions in Postgres. Admins: Google OR email+password on the separate `/admin-login` route** (password stored as a Better Auth credential row in `accounts`, created only by the seed script from `SEED_ADMIN_PASSWORD`). There is no sign-up, email verification or password reset; those endpoints are disabled (`disabledPaths`), and a server `hooks.before` on `/sign-in/email` refuses anyone who is not an active, non-anonymous admin with the same 401 `INVALID_EMAIL_OR_PASSWORD` error as a bad password (no role/account enumeration). The seeded `SEED_ADMIN_EMAIL` also links on first Google sign-in by matching email. Account linking trusts **Google only**: Facebook can create a new account but cannot link into an existing account by email (Better Auth's Facebook provider always reports `emailVerified=false`, so trusting it would allow account takeover; the attempt returns to the page with the login dropdown open and `?error=account_not_linked`). `SEED_ADMIN_EMAIL` must therefore be a Google account address. Facebook accounts without an email are rejected. |
| D4 | Payments | **Both cash on delivery (COD) and Stripe Checkout.** Customer picks at checkout. Stripe is optional at runtime: if `STRIPE_SECRET_KEY` is unset, only COD is offered. Orders are only marked `paid` by the verified Stripe webhook or by an admin. |
| D5 | Shipping | Manual. Flat shipping fee from config (`SHIPPING_FLAT_FEE`, default 0). No courier integration. |
| D6 | Stock deduction | **At order submission**, in the same transaction that creates the order and items. Cancellation restores stock exactly once. An unpaid Stripe order whose session expires is cancelled (and restocked) by the webhook. |
| D7 | Money | `DECIMAL(12,2)` columns in the database (as `database.md`). Application code converts to **integer cents** for all arithmetic; never JavaScript floating point. |
| D8 | Order status model | `database.md`: `status` = `pending \| processing \| shipped \| delivered \| cancelled`; separate `payment_status` = `unpaid \| paid \| failed \| refunded \| partially_refunded`. `plan.md`'s `paid/purchased` statuses are rejected. |
| D9 | Categories (revised 2026-12-02) | **`categories` table** managed in the admin dashboard (CRUD like products). Fields: `name` (unique, case-insensitive), `slug` (unique, auto from name if blank), optional `description`, `status` = `active \| inactive \| archived`. `products.category_id` is a **required** FK (`ON DELETE RESTRICT`); a product has exactly one category. Categories are never hard-deleted: archiving is blocked while any non-archived product still uses the category (reassign or archive those products first). Products can only be assigned an `active` category (an edit may keep its current one). Storefront: only `active` categories appear in filters and tiles, and products in a non-active category are hidden like inactive products (extends D12). Filter URLs use the slug (`/products?category=snacks`); a value that is not a known slug falls back to a case-insensitive name match. Migration: dev data only, so the DB is reset and reseeded (no backfill). Replaces the earlier "string field on `products`, no categories table". |
| D10 | Image storage | Local disk (`storage/uploads`, outside `public/`, served by `app/media/[...path]/route.ts` at `/media/products/<uuid>.<ext>`) behind a storage interface. When `S3_BUCKET` is set, an S3-compatible bucket (Supabase Storage in production) is used instead: objects at `products/<uuid>.<ext>` in a public bucket, DB stores the public URL. Required on Vercel (read-only filesystem). Env: `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, optional `S3_PUBLIC_URL` (derived for Supabase endpoints). DB stores only the URL/path. Seed images live in `public/seed/`. |
| D11 | Guest checkout | **Allowed.** A guest gets a Better Auth *anonymous* user record, so every order still has a `user_id` (ORD-03). The order stores a `contact_email`. Guests can view their order by order number + email. When a guest signs in, their anonymous orders move to the new account. |
| D12 | Storefront visibility (2026-12-02) | Customers see only products that are `active` **and** have `stock > 0` (PROD-09 extended). Listings, search, category counts, related/trending products and the home page all use this rule, and the URL of an out-of-stock or inactive product returns 404 to customers. Stock levels and stock badges ("In stock", "Only N left", "Out of stock") are not displayed on the customer side, and the availability filter was removed (old `?availability=` URLs are ignored). Admins still see every product. |
| D13 | Shopping assistant (2026-12-05) | **Google Gemini** via `@google/genai`, model from `GEMINI_MODEL` (default `gemini-flash-latest`). It is a public, **read-only** chat widget on every page (`components/assistant/`), served by `POST /api/assistant` (streams plain text). Its only tool is `search_products`, which calls the storefront catalog service, so it sees only what customers can see (D12) and quotes prices from trusted data. It cannot read or change orders, accounts or payments, and it points customers to `/orders` or `/orders/lookup` instead. Optional at runtime: with `GEMINI_API_KEY` unset the endpoint returns 503 and the widget says the assistant is unavailable. Rate limited per IP (20 requests/min, with its own limiter). Requests are capped at 64 KB, 20 messages and 2,000 characters per user message, and validated with zod. Chat history is kept only in the browser's `sessionStorage`; nothing is stored on the server. |
| D14 | Admin assistant (2026-12-05) | **Gemini (same key and `GEMINI_MODEL` as D13), on a separate endpoint `POST /api/admin/assistant`** that runs `requireAdmin()` on every request. The public `/api/assistant` keeps no admin tools. It is a floating panel on every `/admin/*` page, hidden when `GEMINI_API_KEY` is unset. Each request carries the current admin path (path only, no page data). Limits: 30 requests/min **per admin user id** (own limiter), up to 6 tool rounds and 2,000 output tokens per reply. Chat history is kept in `sessionStorage` only. **Reads:** a fixed set of report and lookup tools (sales by date range, top products, low stock, orders by status / payment method, order lookup). No model-written SQL. Tables and CSV downloads are rendered from the tool results, not retyped by the model. The model receives only minimal customer fields (order number, statuses, payment method, totals, date, customer name), never email, phone or address. Day boundaries use **Asia/Manila** in the assistant **and** in the dashboard KPIs and the daily sales chart. **Writes:** propose then confirm. Write tools only create a proposal, stored on the server (`admin_assistant_actions`, status `proposed`). The admin confirms by proposal id; the server checks the owner and 10-minute expiry and runs it once, through the same services the admin forms use. Allowed: categories (create, edit, change status), products (create **as inactive with no image**; edit price, stock, category, description; change status), orders (change status, admin cancel, payment status of **COD orders only**). Not allowed: user roles or status, Stripe payment status, images. Each row stores the value it expects to find (stock, status); a row whose data changed since the proposal is refused. Stock is always proposed as an absolute old → new value. When a name is ambiguous, the AI asks which record is meant. Batches allow at most 50 rows, rows can be unticked before confirming, and each row runs in its own transaction with per-row results. Every proposal and its outcome is kept in `admin_assistant_actions` (no admin page in v1). Tool data is treated as data in the system prompt, and confirmation is the safeguard against instructions hidden in stored text. Delivered in two phases: reads first, writes second. |
| D15 | Admin audit log (2026-12-05) | Every **successful** admin write is recorded in `admin_audit_logs` (append-only; the app never updates or deletes rows). Covered: products (create, update, status), categories (create, update, status), orders (status, admin cancel, payment status), users (role, status), and admin-assistant proposals (confirm, cancel). Assistant-confirmed rows are logged per row through the same services, tagged `source = assistant` with the proposal id. The entry is written **in the same database transaction** as the change, so a change cannot commit without its entry; writes that were not transactional are wrapped in one. Idempotent no-ops (same status re-requested, update with no field changes) write no entry. Not logged in v1: rejected attempts, sign-in/out, exports, reads. Each entry stores the actor id + email snapshot, action, entity type/id, a human label snapshot (product/category name, order number, user email), a `{ field: { from, to } }` diff of changed fields, optional metadata (note, reason, image replaced), source, and time. Never stored: passwords, tokens, customer phone or address. Viewer: `/admin/audit-log` (admins only), newest first, filters by admin, entity type, action and Manila date range, paginated. The admin assistant has no tool that reads the audit log. |

## Allowed order status transitions

```
pending    -> processing | cancelled
processing -> shipped    | cancelled
shipped    -> delivered
delivered  -> (terminal)
cancelled  -> (terminal)
```

Customers may cancel their own order only while it is `pending`.
Admins may perform any transition above.

## Allowed payment status transitions (admin, manual)

```
unpaid             -> paid | failed
failed             -> paid | unpaid
paid               -> refunded | partially_refunded
partially_refunded -> refunded
refunded           -> (terminal)
```

Setting the same status is a no-op. The Stripe webhook may only move
`unpaid | failed -> paid` (after verifying amount and currency) and
`unpaid -> failed`. An expired Stripe Checkout session cancels a still
`pending` + `unpaid` order and restores its stock once. Implemented in
`features/orders/payment-transitions.ts`.

## Order lifecycle notes

- Guests look up an order at `/orders/lookup` with order number + contact
  email; both must match and failures are generic.
- If a Stripe session cannot be created at checkout, the order is cancelled
  by the system and its stock restored; the customer may retry or choose COD.
- COD orders are marked `paid` manually by an admin.
- Requesting the order's current status again is an idempotent no-op (same
  as payment status). Cancelling a cancelled order is a no-op that never
  restores stock twice.
- A Stripe payment that arrives after the order was cancelled is still
  recorded as `paid` (the money was received) with a history note telling an
  admin to refund it.
- Dashboard revenue = sum of `total_amount` for orders with
  `payment_status = 'paid'` and `status <> 'cancelled'`.
- An unpaid Stripe order can be resumed from `/orders/[id]` ("Pay now") while
  its Checkout session is still open. The cart is cleared only once the order
  is confirmed (COD) or on the success page (Stripe).
- Guest order lookup is rate limited (per IP and per order number).
- Uploaded images are stored outside `public/` and served by a route handler,
  because files added to `public/` after build are not reliably served.

## Deferred (out of scope for this release)

Courier/tracking numbers, real-time push updates, KPI charts beyond simple
counts/sums, banners/categories management, newsletter persistence (the Join
form shows a success toast only), multiple images per product.
