# Application Architecture

## 1. Purpose

This document describes the high-level architecture for a product,
inventory, and order management application. The system manages
products, customer/admin accounts, orders, and the products contained in
each order.

The architecture is intentionally modular so the application can grow
without tightly coupling the UI, business rules, and database
implementation.

## 2. Architectural Style

Use a **modular, layered application architecture**:

1.  **Presentation layer** -- pages, layouts, reusable UI components,
    and forms.
2.  **Application layer** -- use cases and orchestration for product,
    user, and order workflows.
3.  **Domain layer** -- business rules, validation expectations, status
    transitions, and shared types.
4.  **Data access layer** -- repositories responsible for reading and
    writing persistent data.
5.  **Infrastructure layer** -- database client, file/image storage,
    authentication provider, and external integrations.

Keep database queries and business rules out of presentational
components.

## 3. Recommended Technology Boundaries

The exact database provider and ORM should follow the project's approved
technology decisions. The database schema is documented in `database.md`
and uses relational concepts.

  -----------------------------------------------------------------------
  Concern                             Architectural responsibility
  ----------------------------------- -----------------------------------
  Web application                     Route handling, layouts, rendering,
                                      and user interaction

  UI                                  Reusable components, forms, tables,
                                      dialogs, loading and error states

  Validation                          Shared input schemas and
                                      server-side validation

  Business logic                      Product, inventory, user, and order
                                      rules

  Data access                         Repositories for products, users,
                                      orders, and order items

  Database                            Persistent relational records and
                                      transactional writes

  Image storage                       Store uploaded image files; persist
                                      their URL/path on products

  Authentication                      Verify the current user and protect
                                      restricted operations

  Authorization                       Enforce admin/customer permissions
                                      on the server
  -----------------------------------------------------------------------

Do not introduce a second database, state-management library, or
external service unless a requirement justifies it.

## 4. Main Modules

### 4.1 Products

Responsibilities: - Create, view, update, and archive products. - Store
product name, description, category, image reference, stock, amount, and
status. - Search and filter products. - Validate price and stock
values. - Prevent inactive or archived products from being purchased.

### 4.2 Users

Responsibilities: - Store customer and administrator profile
information. - Associate orders with their customer. - Support
role-based access. - Allow administrators to view and manage users
according to the requirements.

Authentication credentials must be managed by a trusted authentication
provider (Google/Facebook OAuth via Better Auth). Customers have no passwords. Admins may also sign in with a seeded password at /admin-login (credential row in `accounts`; no sign-up/reset; enforced admin-only by a server hook on `/sign-in/email`).

### 4.3 Orders

Responsibilities: - Create orders for authenticated customers. -
Retrieve order details and order history. - Track order and payment
statuses separately. - Preserve recipient and shipping information at
checkout. - Allow authorized administrators to process and update
orders.

### 4.4 Order Items

Responsibilities: - Associate one or more products with an order. -
Store quantity and purchase-time unit price. - Preserve product name and
image snapshots for historical order display. - Calculate each line
total and contribute to the order subtotal.

### 4.5 Inventory

Responsibilities: - Check stock before accepting an order. - Deduct
stock consistently when an order is accepted. - Restore stock on
eligible cancellations only when it was previously deducted. - Prevent
duplicate deductions or restorations when requests are retried.

## 5. High-Level Component Structure

A suggested structure for a Next.js App Router implementation:

``` text
src/
├── app/
│   ├── (dashboard)/
│   │   ├── dashboard/
│   │   ├── products/
│   │   ├── orders/
│   │   └── users/
│   ├── (store)/
│   │   ├── products/
│   │   └── orders/
│   ├── api/                  # Only when an API route is needed
│   ├── layout.tsx
│   └── globals.css
├── components/
│   ├── ui/                   # Generic reusable UI
│   ├── layout/               # Sidebar, header, navigation
│   ├── products/
│   ├── orders/
│   └── users/
├── features/
│   ├── products/
│   │   ├── schemas/
│   │   ├── actions/
│   │   ├── services/
│   │   └── types/
│   ├── orders/
│   ├── users/
│   └── inventory/
├── lib/
│   ├── auth/
│   ├── database/
│   ├── storage/
│   └── utils/
└── types/
```

Adapt this structure to the repository's existing conventions instead of
moving files solely to match this example.

## 6. Data Flow

### 6.1 Read flow

1.  A user opens a page.
2.  The page or server-side use case requests data from the relevant
    service.
3.  The service applies access rules and business constraints.
4.  The repository queries the database.
5.  The result is returned in a UI-safe shape.
6.  The page renders the data.

### 6.2 Write flow

1.  A user submits a form or performs an action.
2.  The server verifies authentication and authorization.
3.  The server validates the input.
4.  The application service executes the relevant business rules.
5.  The repository persists the changes.
6.  The application returns a success or structured error result.
7.  The UI refreshes or updates the affected data and displays feedback.

All trusted writes must be validated and authorized on the server.
Client-side validation is for usability, not security.

## 7. Order Creation Flow

1.  The customer submits the selected products and quantities.
2.  The server verifies the customer identity.
3.  The server loads current product records and verifies that each
    product is active.
4.  The server checks that sufficient stock exists.
5.  The server calculates prices, subtotal, discounts, shipping, and
    total using trusted data.
6.  A single database transaction creates the order and its order items
    and deducts stock according to the inventory policy.
7.  The server returns the created order reference.

**Maya (online) orders are created only after payment** (D4, D6,
2026-12-10). For Maya, steps 2 to 5 run read-only at the Checkout
click, and no database row is written. The server creates a Maya
checkout whose `metadata` carries the cart, shipping details and
totals, HMAC-signed with a key derived from `BETTER_AUTH_SECRET`, and
whose reference number is a fresh UUID that later becomes the order
id. When Maya reports a successful payment (webhook, or the success
page's sync action), `finalizeMayaCheckout`
(`features/orders/services/maya-checkout.ts`) reads the checkout back
from Maya with the secret key. It verifies the signature, the
reference and the paid amount, then runs step 6 in one transaction,
with the order already paid and moved to `processing`. If an item sold
out between the click and the payment, the order is recorded as
`cancelled` with payment `paid`, no stock change, and a note telling an
admin to refund. A failed or abandoned Maya checkout leaves the
database untouched.

The client must never be trusted to provide the final price or stock
availability.

## 8. Security Boundaries

-   Require authentication for customer-specific order operations.
-   Restrict product, user, and order administration to authorized
    administrators.
-   Enforce authorization in server-side actions/services or API
    handlers.
-   Validate every input on the server.
-   Keep database credentials, storage secrets, and authentication
    secrets out of client bundles.
-   Do not expose password hashes, private tokens, or internal security
    data.
-   Use parameterized queries or the selected ORM's safe query APIs.
-   Apply upload restrictions for image type and size.
-   Avoid trusting user-supplied image URLs when the application expects
    managed uploads.
-   Record important administrative changes where an audit trail is
    required.

## 9. Reliability and Consistency

-   Use database transactions for order creation and inventory changes.
-   Make order submission safe against accidental duplicate requests.
-   Make stock restoration idempotent so cancellation retries cannot
    restore inventory twice.
-   Preserve order item snapshots even when product details later
    change.
-   Prefer archiving products and users over deleting records referenced
    by historical orders.
-   Return predictable errors and log unexpected server failures without
    exposing sensitive details.

## 10. Architecture Decisions

  -----------------------------------------------------------------------
  Decision                            Initial approach
  ----------------------------------- -----------------------------------
  Application structure               Modular, layered application

  Product categories                  String field on product initially

  Product images                      External/object storage; database
                                      stores URL or path

  Order contents                      Separate `order_items` records

  Historical pricing                  Snapshot unit price on each order
                                      item

  Shipping information                Snapshot on the order

  User roles                          `admin` and `customer`

  Order/payment status                Separate fields

  Online payment                      Maya Checkout (D4) behind the
                                      `PaymentProvider` interface. Maya
                                      webhooks are unsigned, so payment
                                      state is only trusted after a
                                      server-to-Maya fetch. A Maya
                                      order is created only after
                                      payment, from signed checkout
                                      metadata
                                      (`finalizeMayaCheckout`); legacy
                                      unpaid orders use
                                      `reconcileMayaPayment`. Webhook
                                      and browser redirects only name a
                                      reference

  Inventory changes                   Server-side transactional operation

  Database provider                   Use the provider approved for the
                                      project; keep access behind
                                      repositories
  -----------------------------------------------------------------------

## 11. Out of Scope Until Required

Do not implement these by assumption: - Multiple warehouses or stock
locations. - Product variants such as size or color. - Coupons and
complex promotion rules. - Multiple currencies and tax jurisdictions. -
Multiple payment gateway integrations. - Returns, exchanges, and partial
fulfilment. - Supplier and purchase-order management. - Advanced
analytics or audit-log dashboards.

Add these only when the product requirements explicitly call for them.
