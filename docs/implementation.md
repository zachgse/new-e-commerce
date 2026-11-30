# Implementation Plan

## 1. Purpose

This document defines the recommended implementation sequence for the
product, inventory, user, and order management application.

The goal is to build in small, verifiable stages. Follow the existing
project configuration and `CLAUDE.md` instructions before creating or
changing files.

## 2. Implementation Principles

-   Read the existing project structure before making changes.
-   Follow the approved stack and package manager already present in the
    repository.
-   Treat `database.md`, `architecture.md`, and `requirements.md` as the
    source of truth for data and behavior.
-   Keep UI components separate from business logic and data access.
-   Use shared types and validation schemas where appropriate.
-   Validate and authorize all writes on the server.
-   Avoid unnecessary dependencies and abstractions.
-   Do not implement features marked out of scope without approval.
-   Do not silently change database fields, status values, or business
    rules.

## 3. Suggested Project Organization

Use the architecture in `architecture.md` as a guide. Adapt it to the
current repository rather than forcing a restructure.

``` text
src/
├── app/
├── components/
├── features/
│   ├── products/
│   ├── orders/
│   ├── users/
│   └── inventory/
├── lib/
│   ├── auth/
│   ├── database/
│   └── storage/
└── types/
```

Each feature may contain: - `types/` -- feature-specific TypeScript
types. - `schemas/` -- input validation schemas. - `services/` --
business logic and use cases. - `repositories/` -- data access
functions. - `actions/` -- server actions or route handlers, if used. -
`components/` -- feature-specific UI components.

Do not create empty folders or boilerplate files without an
implementation need.

## 4. Implementation Phases

### Phase 0 -- Repository Review

Tasks: 1. Inspect the existing app structure and conventions. 2. Read
`CLAUDE.md` and existing documentation. 3. Confirm framework version,
language, package manager, database provider, ORM/query approach,
authentication, and storage provider. 4. Identify existing reusable
components and dependencies. 5. Report conflicts between the existing
project and these documents before making architectural changes.

Acceptance criteria: - The implementation plan matches the actual
repository. - No existing working configuration is replaced without a
reason.

### Phase 1 -- Data Foundation

Tasks: 1. Implement the schema from `database.md` using the project's
approved database tooling. 2. Add primary keys, foreign keys, unique
constraints, and validation constraints. 3. Add indexes for common
queries. 4. Define shared types for users, products, orders, and order
items. 5. Configure database access through a single, reusable
server-side module. 6. Add seed data only if needed for development.

Acceptance criteria: - The schema matches `database.md`. - Relationships
and constraints are enforced by the database. - No secrets are exposed
to client-side code.

### Phase 2 -- Shared Application Foundation

Tasks: 1. Implement the shared application layout and navigation. 2.
Create reusable buttons, inputs, dialogs, tables, badges, and feedback
components as required. 3. Add server-side validation conventions. 4.
Add consistent loading, empty, success, and error states. 5. Implement
authentication and role checks using the approved provider. 6. Add image
storage integration and validate uploads.

Acceptance criteria: - Shared components are reusable and consistent. -
Protected operations reject unauthenticated or unauthorized requests. -
Image uploads store a reference, not image binary data in the product
record.

### Phase 3 -- Product Management

Tasks: 1. Build the product listing page. 2. Add search, category
filtering, and status filtering. 3. Build product creation and editing
forms. 4. Support image upload and image preview. 5. Add product detail
view if required by the UI. 6. Implement archive/deactivate behavior. 7.
Validate name, category, stock, amount, and status on the server.

Acceptance criteria: - Authorized administrators can create, view,
update, and archive products. - Stock and amount cannot be negative. -
Inactive and archived products cannot be purchased. - Product images are
stored through the configured storage service.

### Phase 4 -- User Management

Tasks: 1. Build user listing and user detail views for administrators.
2. Display relevant profile, role, status, and order information. 3.
Implement permitted user status and role management. 4. Ensure a user
cannot grant themselves administrator privileges. 5. Keep
authentication-provider identity synchronized with the application user
record.

Acceptance criteria: - Only authorized administrators can access user
administration. - Role changes are validated and enforced server-side. -
Sensitive authentication data is never displayed.

### Phase 5 -- Order and Inventory Management

Tasks: 1. Implement order creation using trusted product data. 2. Create
order item snapshots for name, image, unit price, and quantity. 3.
Calculate order totals on the server. 4. Deduct inventory within the
same database transaction as order creation. 5. Build order listing,
filtering, and order detail views. 6. Implement allowed order status
transitions. 7. Implement cancellation and stock restoration with
duplicate-restoration protection. 8. Keep payment status separate from
order status.

Acceptance criteria: - An order cannot be created for inactive products
or insufficient stock. - Prices and totals are calculated on the
server. - Order and order items are created consistently. - Stock cannot
become negative due to concurrent order submissions. - Retrying a
cancellation cannot restore stock more than once.

### Phase 6 -- Testing and Hardening

Tasks: 1. Test validation schemas and business rules. 2. Test repository
and service behavior. 3. Test authorization for customer and
administrator roles. 4. Test product CRUD and image upload restrictions.
5. Test order creation, stock deduction, cancellation, and restoration.
6. Test concurrent or repeated order submissions. 7. Verify responsive
layouts and accessibility basics. 8. Run linting, type checking, and
production build.

Acceptance criteria: - Critical workflows pass. - Invalid and
unauthorized requests are rejected. - No TypeScript, lint, or production
build errors remain. - Error states do not leak secrets or internal
stack traces.

## 5. Required Business Logic

### Product validation

-   Name is required.
-   Category is required.
-   Stock is an integer greater than or equal to zero.
-   Amount is a non-negative decimal.
-   Status must be one of the values in `database.md`.

### Order validation

-   A customer must be authenticated to place an order.
-   Every product must exist and be active.
-   Quantity must be a positive integer.
-   Requested quantity must not exceed available stock.
-   Unit prices and totals must be calculated from trusted database
    records.
-   Shipping and discount amounts must be validated.
-   Order creation and stock deduction must be atomic.

### Cancellation and stock restoration

-   Restore stock only if the order previously deducted it.
-   Track or otherwise guarantee that restoration happens once.
-   Do not restore stock for orders that never deducted it.
-   Enforce the allowed order status transitions on the server.

## 6. Testing Strategy

  -----------------------------------------------------------------------
  Area                                Tests
  ----------------------------------- -----------------------------------
  Validation                          Missing fields, invalid formats,
                                      negative values, invalid statuses

  Products                            Create, read, update, archive,
                                      filtering

  Users                               Role restrictions, status changes,
                                      access control

  Orders                              Valid order, invalid product,
                                      insufficient stock, totals

  Inventory                           Stock deduction, cancellation
                                      restoration, duplicate requests

  Security                            Unauthenticated access, customer
                                      attempting admin actions

  UI                                  Loading, empty, error, success,
                                      responsive behavior

  Build                               Type check, lint, production build
  -----------------------------------------------------------------------

Prioritize tests for authorization, order totals, inventory consistency,
and cancellation behavior.

## 7. Agent Responsibilities

When using multiple coding agents, assign work by module and define file
ownership.

  -----------------------------------------------------------------------
  Agent                               Responsibility
  ----------------------------------- -----------------------------------
  Orchestrator                        Break down tasks, coordinate
                                      dependencies, review integration

  Database Agent                      Schema, constraints, indexes,
                                      migrations, database documentation

  Backend Agent                       Services, repositories, validation,
                                      authorization, order/inventory
                                      rules

  Frontend Agent                      Pages, components, forms,
                                      responsive UI, loading and error
                                      states

  Testing Agent                       Test plans, automated tests,
                                      regression checks
  -----------------------------------------------------------------------

Coordination rules: 1. The Database Agent defines or updates the schema
first when a task changes persisted data. 2. Backend and Frontend Agents
use the agreed types and contracts. 3. Agents must not independently
redefine the same schema or status values. 4. Avoid simultaneous edits
to the same files. 5. The Orchestrator reviews integration and resolves
conflicts. 6. Agents must report changed files, assumptions, tests run,
and unresolved issues.

## 8. Definition of Done

A feature is complete only when: - It meets the relevant requirements in
`requirements.md`. - It follows `architecture.md` and the schema in
`database.md`. - Server-side validation and authorization are
implemented. - Loading, empty, success, and error states are handled
where applicable. - Relevant tests pass. - Type checking, linting, and
production build pass. - Documentation is updated when behavior or data
contracts change.
