# Database Design

## 1. Overview

This document defines the database structure for a product and order
management application. It covers products, users, orders, and order
items.

The design uses a **relational database model**. It is database-agnostic
and can be adapted to PostgreSQL, MySQL, or another relational database.

### Core entities

-   **Users** -- customer and administrator accounts.
-   **Products** -- items available for purchase and inventory tracking.
-   **Orders** -- customer purchases and their overall status.
-   **Order Items** -- individual products included in each order.

## 2. Entity Relationships

-   A user can create many orders.
-   An order belongs to one user.
-   An order contains one or more order items.
-   Each order item references one product.
-   A product can appear in many order items.
-   Products belong to a category. The category can initially be stored
    as a string on the product; a separate `categories` table can be
    introduced if category management becomes necessary.

``` text
USERS
  1 ──────── many ORDERS
                  1
                  │
                  many
              ORDER_ITEMS
                  many
                  │
                  1
               PRODUCTS
```

## 3. Tables

### 3.1 `users`

Stores customer and administrator account information. Authentication
credentials should be handled by the application's authentication
provider where possible. Do not store plaintext passwords.

  Column         Type              Required Description
  -------------- --------------- ---------- ------------------------
  `id`           UUID / BIGINT          Yes Primary key
  `first_name`   VARCHAR(100)           Yes User's first name
  `last_name`    VARCHAR(100)           Yes User's last name
  `email`        VARCHAR(255)           Yes Unique email address
  `phone`        VARCHAR(30)             No Contact number
  `role`         VARCHAR(20)            Yes `admin` or `customer`
  `status`       VARCHAR(20)            Yes `active` or `inactive`
  `created_at`   TIMESTAMP              Yes Account creation date
  `updated_at`   TIMESTAMP              Yes Last update date

**Constraints** - `id` is the primary key. - `email` must be unique. -
`role` must be `admin` or `customer`. - `status` must be `active` or
`inactive`.

**Notes** - Store a normalized/lowercase email to avoid duplicate
accounts caused by casing. - If using Firebase Authentication or another
auth provider, store its user ID as the user record ID or in a unique
`auth_provider_id` column. - Do not expose sensitive account information
in customer-facing API responses.

### 3.2 `products`

Stores product details, pricing, and inventory information.

  Column          Type              Required Description
  --------------- --------------- ---------- -------------------------------------
  `id`            UUID / BIGINT          Yes Primary key
  `image`         TEXT                    No Product image URL or storage path
  `name`          VARCHAR(255)           Yes Product name
  `description`   TEXT                    No Product description
  `category_id`   UUID                   Yes FK to `categories.id` (`ON DELETE RESTRICT`)
  `stock`         INTEGER                Yes Available inventory quantity
  `amount`        DECIMAL(12,2)          Yes Unit price
  `status`        VARCHAR(20)            Yes `active`, `inactive`, or `archived`
  `created_at`    TIMESTAMP              Yes Product creation date
  `updated_at`    TIMESTAMP              Yes Last update date

**Constraints** - `id` is the primary key. - `stock` must be greater
than or equal to `0`. - `amount` must be greater than or equal to `0`. -
`status` must be `active`, `inactive`, or `archived`.

**Field decisions** - `image` stores a URL or storage path, not the
actual image binary. Upload image files to a storage service and save
the resulting path here. - `amount` represents the product's current
unit price. Use a decimal/money type rather than floating point. -
`stock` represents the current available quantity. - `active` products
can be displayed and purchased; `inactive` products are hidden from
purchasing but retained; `archived` products are no longer offered but
remain in historical records.

### 3.3 `orders`

Stores the overall purchase transaction. An order belongs to a user and
contains one or more order items.

  ----------------------------------------------------------------------------
  Column               Type                          Required Description
  -------------------- ---------------- --------------------- ----------------
  `id`                 UUID / BIGINT                      Yes Primary key

  `order_number`       VARCHAR(50)                        Yes Human-readable
                                                              unique order
                                                              reference

  `user_id`            UUID / BIGINT                      Yes Foreign key
                                                              referencing
                                                              `users.id`

  `status`             VARCHAR(20)                        Yes Current order
                                                              status

  `payment_status`     VARCHAR(20)                        Yes Current payment
                                                              status

  `subtotal`           DECIMAL(12,2)                      Yes Total before
                                                              shipping,
                                                              discounts, and
                                                              other
                                                              adjustments

  `shipping_fee`       DECIMAL(12,2)                      Yes Shipping charge;
                                                              use `0` when not
                                                              applicable

  `discount_amount`    DECIMAL(12,2)                      Yes Discount
                                                              applied; use `0`
                                                              when not
                                                              applicable

  `total_amount`       DECIMAL(12,2)                      Yes Final amount
                                                              payable

  `shipping_name`      VARCHAR(200)                       Yes Recipient name
                                                              saved at
                                                              checkout

  `shipping_phone`     VARCHAR(30)                        Yes Recipient
                                                              contact number

  `shipping_address`   TEXT                               Yes Delivery address
                                                              saved at
                                                              checkout

  `notes`              TEXT                                No Customer or
                                                              administrator
                                                              order notes

  `created_at`         TIMESTAMP                          Yes Order placement
                                                              date

  `updated_at`         TIMESTAMP                          Yes Last update date
  ----------------------------------------------------------------------------

**Constraints** - `id` is the primary key. - `order_number` must be
unique. - `user_id` references `users.id`. - Monetary values must be
greater than or equal to `0`. - `total_amount` should equal
`subtotal + shipping_fee - discount_amount`, plus any explicitly modeled
taxes or fees.

**Order status values** - `pending` -- order has been placed and is
awaiting processing. - `processing` -- order is being prepared. -
`shipped` -- order has been dispatched. - `delivered` -- order has been
delivered. - `cancelled` -- order has been cancelled.

**Payment status values** - `unpaid` -- payment has not been received. -
`paid` -- payment has been confirmed. - `failed` -- payment attempt
failed. - `refunded` -- payment has been refunded. -
`partially_refunded` -- only part of the payment was refunded.

Keep order status and payment status separate. An order can be
`cancelled` while its payment status is `refunded`, for example.

**Why store shipping details on the order?**

Shipping details are copied into the order when checkout is completed.
This preserves the original delivery information even if the user later
changes their profile or address.

### 3.4 `order_items`

Stores the products and quantities included in each order. This table is
necessary because one order can contain multiple products.

  ----------------------------------------------------------------------------------
  Column            Type                          Required Description
  ----------------- ---------------- --------------------- -------------------------
  `id`              UUID / BIGINT                      Yes Primary key

  `order_id`        UUID / BIGINT                      Yes Foreign key referencing
                                                           `orders.id`

  `product_id`      UUID / BIGINT                      Yes Foreign key referencing
                                                           `products.id`

  `product_name`    VARCHAR(255)                       Yes Product name snapshot at
                                                           purchase time

  `product_image`   TEXT                                No Product image URL/path
                                                           snapshot

  `unit_price`      DECIMAL(12,2)                      Yes Product price at purchase
                                                           time

  `quantity`        INTEGER                            Yes Quantity purchased

  `line_total`      DECIMAL(12,2)                      Yes `unit_price * quantity`

  `created_at`      TIMESTAMP                          Yes Record creation date
  ----------------------------------------------------------------------------------

**Constraints** - `id` is the primary key. - `order_id` references
`orders.id`. - `product_id` references `products.id`. - `quantity` must
be greater than `0`. - `unit_price` and `line_total` must be greater
than or equal to `0`.

**Important** - Save the product name, image, and unit price as
snapshots when the order is placed. Do not rely only on the current
product record: product details and prices may change later. - If a
product is deleted, preserve the order item history. Prefer
soft-deleting or archiving products, or configure the product foreign
key to prevent deletion while referenced.

## 4. Inventory and Order Processing Rules

1.  Only `active` products with sufficient stock can be added to a new
    order.
2.  Validate stock on the server when an order is submitted. Never trust
    the quantity or price sent by the client.
3.  Use a database transaction when creating an order, creating its
    order items, and updating stock.
4.  Reduce stock at the point the order is accepted/confirmed according
    to the application's checkout policy. Avoid reducing stock multiple
    times if an order is retried.
5.  When an order is cancelled, restore stock only if stock was
    previously deducted. Prevent duplicate restoration.
6.  Do not permanently delete orders or order items. Preserve
    transaction history.
7.  Recalculate totals on the server using stored product prices and
    validated quantities.

## 5. Recommended Indexes

Create indexes for common lookups:

  -----------------------------------------------------------------------
  Table                   Index                   Purpose
  ----------------------- ----------------------- -----------------------
  `users`                 Unique index on `email` Find users and prevent
                                                  duplicate accounts

  `products`              Index on `category_id`  Filter products by
                                                  category

  `categories`            Unique on `lower(name)`, Case-insensitive unique
                          unique on `slug`,       name; slug lookups;
                          index on `status`       filter by status

  `products`              Index on `status`       Filter active/inactive
                                                  products

  `products`              Index on `name`         Search products by name
                                                  (use full-text search
                                                  if needed)

  `orders`                Unique index on         Find an order by its
                          `order_number`          reference

  `orders`                Index on `user_id`      Retrieve a user's
                                                  orders

  `orders`                Index on `status`       Filter orders by status

  `orders`                Index on `created_at`   Sort orders by date

  `order_items`           Index on `order_id`     Retrieve items in an
                                                  order

  `order_items`           Index on `product_id`   Find orders containing
                                                  a product
  -----------------------------------------------------------------------

## 6. Data Validation Summary

  Field                   Validation
  ----------------------- ------------------------------------------
  User email              Required, valid format, unique
  User role               `admin` or `customer`
  User status             `active` or `inactive`
  Product name            Required, non-empty
  Product category        Required, must reference an existing category
  Category name           Required, non-empty, unique (case-insensitive)
  Category slug           Required, unique
  Category status         `active`, `inactive`, or `archived`
  Product stock           Integer, `>= 0`
  Product amount          Decimal, `>= 0`
  Product status          `active`, `inactive`, or `archived`
  Order status            One of the defined order status values
  Payment status          One of the defined payment status values
  Order item quantity     Integer, `> 0`
  Order item unit price   Decimal, `>= 0`

## 7. Implementation Notes

-   Use UUIDs or auto-incrementing IDs consistently across related
    tables.
-   Use UTC timestamps in storage and convert them to the user's local
    timezone in the UI.
-   Use database constraints as well as application-level validation.
-   Use server-side authorization for administrative actions. Hiding
    admin controls in the frontend is not sufficient.
-   Store images in object storage (for example, Firebase Storage, S3,
    or equivalent) and persist only the URL or storage path.
-   Categories live in the `categories` table (section 9.6).
-   Consider adding `payments`, `order_status_history`, or `addresses`
    tables only when the application requires payment transaction
    records, audit trails, or multiple saved customer addresses.

## 8. Scope Decisions

This initial schema intentionally keeps the system straightforward:

-   One user can place many orders.
-   Each order can contain multiple products through `order_items`.
-   Each order item preserves the product details and price at the time
    of purchase.
-   Users have a role so the application can distinguish administrators
    from customers.
-   Product categories are rows in `categories`; each product references one via `category_id` (decisions.md D9).
-   Payment details are represented by `payment_status`; actual gateway
    transactions should be stored separately if online payments are
    integrated.

## 9. Implemented Schema (Phase 1, authoritative)

Implemented with PostgreSQL + Drizzle (decisions.md D2). Source:
`lib/db/schema.ts`; migrations in `drizzle/`; shared enums in
`lib/domain/constants.ts` (schema CHECKs are generated from these arrays).
Where this section differs from sections 3-8, **this section wins**.

### 9.1 Conventions

-   **IDs:** every primary key is a native `uuid` (`gen_random_uuid()`).
    Better Auth runs with `advanced.database.generateId: "uuid"`.
-   **Money (D7):** `numeric(12,2)`; the driver returns strings. Application
    arithmetic uses integer cents (`lib/domain/money.ts`: `toCents`,
    `fromCents`, `formatMoney`).
-   **Timestamps:** `timestamptz` (UTC), `created_at`/`updated_at` default
    `now()`.
-   **Tables/columns:** plural snake_case tables, snake_case columns.
-   **Deletes:** `orders`, `order_items`, `order_status_history` and the
    product/user FKs from `orders` use `ON DELETE RESTRICT`; nothing in the app
    hard-deletes orders. Archive products (`status = 'archived'`).

### 9.2 Differences from sections 3-8

| Table | Change | Why |
|---|---|---|
| `users` | Added `name`, `email_verified`, `image`, `is_anonymous` (Better Auth `user` model + anonymous plugin). `first_name`/`last_name` are `NOT NULL DEFAULT ''` so anonymous guests can exist. CHECK `email = lower(email)`. | D3, D11 |
| `sessions`, `accounts`, `verifications` | New Better Auth tables (exact fields of better-auth 1.7.29). Customer sign-in is OAuth-only (Google, Facebook): `accounts` rows hold the OAuth provider links (`provider_id` google/facebook, `account_id`, tokens). `accounts.password` is used only for admin credential rows (`provider_id = 'credential'`, see 9.2.1); customers have no password. Admin bootstrapping: `scripts/seed.ts` inserts a plain `users` row (role admin) for `SEED_ADMIN_EMAIL` and, when `SEED_ADMIN_PASSWORD` is set, upserts the admin credential account row (9.2.1); the Google account links on that user's first Google sign-in because the email matches (trusted-provider account linking). No schema change. Sessions/accounts cascade on user delete. | D3 |
| `products` | Added `slug` (unique) for `/products/[slug]`; non-empty CHECK on `name`; index on `lower(name)` and `created_at`. The `category` varchar was replaced by required FK `category_id` -> `categories.id` (`ON DELETE RESTRICT`, index `products_category_id_idx`); the old `products_category_idx` and `products_category_check` were removed (migration `0001_add_categories`). | PROD-, UI, D9 |
| `categories` | New table, see 9.6. | D9 |
| `orders` | Added `contact_email` (guest lookup), `payment_method` (`cod`\|`maya`), `maya_checkout_id` (nullable, unique), `maya_checkout_url` (nullable; hosted payment URL kept for "Pay now" because Maya has no get-checkout API; migration `0004_switch_to_maya` renamed `maya_checkout_id` and converted `stripe` rows to `maya`), `stock_deducted` (bool), `stock_restored_at` (nullable timestamptz), `idempotency_key` (nullable, unique per `user_id`). | D4, D6, D11, INV-06/07 |
| `order_status_history` | New: `id, order_id, status, note, changed_by (nullable FK users, SET NULL), created_at`; index on `order_id`. Needed for the order status timeline. | UI.md |
| `admin_assistant_actions` | New: persisted proposals and audit trail for the admin AI assistant, see 9.7. Migration `0002_far_bedlam`. | D14, AI-08/09/11/13/15 |
| `admin_audit_logs` | New: append-only log of admin write actions, see 9.8. Migration `0003_many_storm`. | D15, AUDIT-01..06 |

### 9.2.1 Admin password login

Customers stay OAuth-only. Admins may additionally sign in with email and
password on a separate admin route (no sign-up, email verification, or reset).
No new table: the password is a Better Auth credential row in `accounts` with
`provider_id = 'credential'`, `account_id = <users.id>`, and `password` set to
a hash from Better Auth's scrypt hasher (`hashPassword` in
`better-auth/crypto`). Only admin users get such a row. `scripts/seed.ts`
upserts it from the optional `SEED_ADMIN_PASSWORD` (min 8 chars; skipped when
unset) and never logs the password. Plaintext passwords are never stored.

### 9.3 `orders` specifics

-   `order_number` default is `'PB-' || lpad(nextval('order_number_seq')::text, 6, '0')`
    (e.g. `PB-000123`), unique. Sequence gaps are normal (rolled-back
    transactions consume numbers).
-   `status` default `pending`; `payment_status` default `unpaid`;
    `shipping_fee`/`discount_amount` default `0`.
-   **Stock idempotency:** a service sets `stock_deducted = true` in the
    same transaction that creates the order and decrements stock. To restore,
    it must `UPDATE orders SET stock_restored_at = now() WHERE id = $1 AND
    stock_deducted AND stock_restored_at IS NULL` and only restore stock when
    one row was updated.
-   **Shipment tracking:** nullable `courier` (`varchar(30)`, value from
    `COURIERS` in `lib/domain/constants.ts`, currently `jnt_express`),
    `tracking_number` (`varchar(50)`) and `shipped_at` (`timestamptz`);
    migration `0005_order_shipment_tracking`. `courier` and `tracking_number`
    are both null or both set. Tracking info is set when an order moves to
    `shipped`; the service requires it for new shipped transitions. Older
    shipped orders may lack it.
-   **Duplicate submissions:** unique `(user_id, idempotency_key)`; catch the
    unique violation and return the existing order.

### 9.4 Constraints list

-   `users`: unique email; role in (`admin`,`customer`); status in
    (`active`,`inactive`); email lowercase.
-   `products`: unique slug; `stock >= 0`; `amount >= 0`; status in
    (`active`,`inactive`,`archived`); non-empty name; `category_id` NOT NULL FK to
    `categories(id)` `ON DELETE RESTRICT`.
-   `categories`: unique `lower(name)`; unique `slug`; non-empty name;
    status in (`active`,`inactive`,`archived`).
-   `orders`: unique `order_number`, unique `maya_checkout_id`, unique
    `(user_id, idempotency_key)`; status/payment_status/payment_method in the
    constants sets; all money `>= 0`;
    `total_amount = subtotal + shipping_fee - discount_amount`;
    `stock_restored_at IS NULL OR stock_deducted`;
    `(tracking_number IS NULL) = (courier IS NULL)` (`orders_tracking_check`).
-   `order_items`: `quantity > 0`; `unit_price >= 0`; `line_total >= 0`;
    `line_total = unit_price * quantity`.
-   `order_status_history`: status in the order status set.

Order status transitions are not enforced by the DB; services use
`canTransition` from `lib/domain/constants.ts`.

### 9.5 Indexes

`users(email)` unique; `categories(lower(name))` unique, `(slug)` unique, `(status)`;
`products(slug)` unique, `(category_id)`, `(status)`,
`(lower(name))`, `(created_at)`; `orders(order_number)` unique,
`(maya_checkout_id)` unique, `(user_id, idempotency_key)` unique,
`(user_id)`, `(status)`, `(created_at)`, `(contact_email)`;
`order_items(order_id)`, `(product_id)`; `order_status_history(order_id)`;
`sessions(token)` unique, `(user_id)`; `accounts(user_id)`,
`(provider_id, account_id)` unique; `verifications(identifier)`.

### 9.6 `categories`

Admin-managed product categories (D9).

| Column | Type | Required | Notes |
|---|---|---|---|
| `id` | UUID | Yes | Primary key, `gen_random_uuid()` |
| `name` | VARCHAR(100) | Yes | CHECK `length(trim(name)) > 0`; unique on `lower(name)` (`categories_name_lower_unique`) |
| `slug` | VARCHAR(120) | Yes | Unique (`categories_slug_unique`); used in filter URLs |
| `description` | TEXT | No | |
| `status` | VARCHAR(20) | Yes | Default `active`; CHECK in `active`, `inactive`, `archived` (`CATEGORY_STATUSES` in `lib/domain/constants.ts`); index `categories_status_idx` |
| `created_at` / `updated_at` | TIMESTAMPTZ | Yes | UTC |

-   `products.category_id` is NOT NULL and references `categories.id` with
    `ON DELETE RESTRICT`, so a category in use can never be removed.
-   Categories are never hard-deleted; archive them (`status = 'archived'`).
-   Archiving is blocked while any non-archived product uses the category
    (reassign or archive those products first). This is enforced in the
    service layer, not by the database.
-   Assigning only `active` categories to products, and hiding products of
    non-active categories on the storefront, are service/query rules.
-   Migration `0001_add_categories` drops `products.category` without a
    backfill (dev data only). Apply it on a fresh or reseeded database.

### 9.7 `admin_assistant_actions`

Persisted proposals and audit trail for the admin AI assistant (D14). The
assistant never writes directly: it stores a proposal, the admin confirms it,
and the server executes it through the existing services.

| Column | Type | Required | Notes |
|---|---|---|---|
| `id` | UUID | Yes | Primary key, `gen_random_uuid()` |
| `admin_id` | UUID | Yes | FK `users.id` `ON DELETE RESTRICT` (requesting admin; users are archived, never deleted) |
| `kind` | VARCHAR(40) | Yes | CHECK in `ADMIN_ASSISTANT_ACTION_KINDS` (`create_category`, `update_category`, `set_category_status`, `create_product`, `update_product`, `set_product_status`, `set_order_status`, `cancel_orders`, `set_cod_payment_status`) |
| `status` | VARCHAR(20) | Yes | Default `proposed`; CHECK in `ADMIN_ASSISTANT_ACTION_STATUSES` (`proposed`, `executing`, `completed`, `cancelled`, `expired`) |
| `request_text` | TEXT | Yes | Admin message behind the proposal; the app truncates to 1,000 chars; CHECK `char_length <= 1000` |
| `summary` | TEXT | Yes | Short human description |
| `rows` | JSONB | Yes | Array of `ProposalRow` (`lib/db/types.ts`); CHECK array with 1 to 50 elements (AI-13) |
| `results` | JSONB | No | Array of `RowResult` (`lib/db/types.ts`) after execution |
| `created_at` | TIMESTAMPTZ | Yes | UTC, default `now()` |
| `expires_at` | TIMESTAMPTZ | Yes | App sets `created_at + 10 min` |
| `confirmed_at` | TIMESTAMPTZ | No | CHECK: not null when status is `executing` or `completed` |
| `completed_at` | TIMESTAMPTZ | No | CHECK: not null if and only if status is `completed` |

Indexes: `(admin_id, created_at DESC)` (`admin_assistant_actions_admin_created_idx`),
`(status)` (`admin_assistant_actions_status_idx`).

Status lifecycle: `proposed -> executing -> completed`; `proposed -> cancelled`;
`proposed -> expired`. There is no transition out of `completed`, `cancelled`,
or `expired`. The DB does not enforce the transitions; the service does.

Single-use rule: confirmation claims the proposal with one conditional update
and proceeds only if exactly one row was updated:

```sql
UPDATE admin_assistant_actions
SET status = 'executing', confirmed_at = now()
WHERE id = $1 AND admin_id = $2 AND status = 'proposed' AND expires_at > now();
```

A second confirm, a different admin, or an expired proposal updates zero rows.
`expired` is set lazily (or by a sweep) for `proposed` rows past `expires_at`.
Rows are never deleted; they are the audit log.

### 9.8 `admin_audit_logs`

Append-only record of admin write actions (D15). Append-only is enforced in
the application (AUDIT-04): the app only inserts, never updates or deletes.
There are no triggers.

| Column | Type | Required | Notes |
|---|---|---|---|
| `id` | UUID | Yes | Primary key, `gen_random_uuid()` |
| `actor_id` | UUID | Yes | FK `users.id` `ON DELETE RESTRICT` |
| `actor_email` | VARCHAR(255) | Yes | Snapshot of the actor's email |
| `action` | VARCHAR(40) | Yes | CHECK in `ADMIN_AUDIT_ACTIONS` (`product.create`, `product.update`, `product.status_change`, `category.create`, `category.update`, `category.status_change`, `order.status_change`, `order.cancel`, `order.payment_status_change`, `user.role_change`, `user.status_change`, `assistant_proposal.confirm`, `assistant_proposal.cancel`) |
| `entity_type` | VARCHAR(30) | Yes | CHECK in `ADMIN_AUDIT_ENTITY_TYPES` (`product`, `category`, `order`, `user`, `assistant_proposal`) |
| `entity_id` | UUID | Yes | Polymorphic, no FK (the audited row may be archived or removed) |
| `entity_label` | VARCHAR(255) | Yes | Default `''`; snapshot of a readable name (product name, order number, email) |
| `changes` | JSONB | No | `AuditChanges` (`lib/db/types.ts`): `{ field: { from, to } }`; CHECK null or a JSON object |
| `metadata` | JSONB | No | Free-form `Record<string, unknown>`; CHECK null or a JSON object |
| `source` | VARCHAR(20) | Yes | Default `form`; CHECK in `ADMIN_AUDIT_SOURCES` (`form`, `assistant`) |
| `proposal_id` | UUID | No | FK `admin_assistant_actions.id` `ON DELETE RESTRICT`; CHECK `(source = 'assistant') = (proposal_id is not null)` |
| `created_at` | TIMESTAMPTZ | Yes | UTC, default `now()` |

Indexes: `(created_at DESC)` (`admin_audit_logs_created_idx`),
`(actor_id, created_at DESC)` (`admin_audit_logs_actor_created_idx`),
`(entity_type, entity_id, created_at DESC)` (`admin_audit_logs_entity_created_idx`),
`(action, created_at DESC)` (`admin_audit_logs_action_created_idx`).
