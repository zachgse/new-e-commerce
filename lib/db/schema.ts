// Drizzle schema for Pasabuy (docs/database/database.md, docs/decisions.md).
// Pure module (no server-only): imported by the client, test helper, scripts.
//
// Id strategy: every primary key is a native Postgres `uuid` (default
// gen_random_uuid()). Better Auth must be configured with
// `advanced.database.generateId: "uuid"` so its own ids are UUIDs too.
// Money: numeric(12,2) (D7), returned by pg/PGlite as strings.
// Timestamps: timestamptz, stored in UTC.
import { sql, type SQL } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgSequence,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type { AuditChanges, ProposalRow, RowResult } from "./types";
import {
  ADMIN_ASSISTANT_ACTION_KINDS,
  ADMIN_ASSISTANT_ACTION_STATUSES,
  ADMIN_AUDIT_ACTIONS,
  ADMIN_AUDIT_ENTITY_TYPES,
  ADMIN_AUDIT_SOURCES,
  CATEGORY_STATUSES,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PRODUCT_STATUSES,
  USER_ROLES,
  USER_STATUSES,
} from "../domain/constants";

const inList = (col: unknown, values: readonly string[]): SQL =>
  sql`${col} in (${sql.join(
    values.map((v) => sql.raw(`'${v}'`)),
    sql.raw(", "),
  )})`;

const money = (name: string) => numeric(name, { precision: 12, scale: 2 });
const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ---------------------------------------------------------------- users
// Also Better Auth's `user` model (D3) incl. anonymous plugin (D11).
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 200 }).notNull().default(""),
    email: varchar("email", { length: 255 }).notNull(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    isAnonymous: boolean("is_anonymous").notNull().default(false),
    firstName: varchar("first_name", { length: 100 }).notNull().default(""),
    lastName: varchar("last_name", { length: 100 }).notNull().default(""),
    phone: varchar("phone", { length: 30 }),
    role: varchar("role", { length: 20 }).notNull().default("customer"),
    status: varchar("status", { length: 20 }).notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("users_email_unique").on(t.email),
    check("users_role_check", inList(t.role, USER_ROLES)),
    check("users_status_check", inList(t.status, USER_STATUSES)),
    check("users_email_lowercase_check", sql`${t.email} = lower(${t.email})`),
  ],
);

// ------------------------------------------------- Better Auth tables
export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [
    uniqueIndex("sessions_token_unique").on(t.token),
    index("sessions_user_id_idx").on(t.userId),
  ],
);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      withTimezone: true,
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      withTimezone: true,
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("accounts_user_id_idx").on(t.userId),
    uniqueIndex("accounts_provider_account_unique").on(
      t.providerId,
      t.accountId,
    ),
  ],
);

export const verifications = pgTable(
  "verifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verifications_identifier_idx").on(t.identifier)],
);

// ----------------------------------------------------------- categories
export const categories = pgTable(
  "categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 100 }).notNull(),
    slug: varchar("slug", { length: 120 }).notNull(),
    description: text("description"),
    status: varchar("status", { length: 20 }).notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("categories_name_lower_unique").on(sql`lower(${t.name})`),
    uniqueIndex("categories_slug_unique").on(t.slug),
    index("categories_status_idx").on(t.status),
    check("categories_name_check", sql`length(trim(${t.name})) > 0`),
    check("categories_status_check", inList(t.status, CATEGORY_STATUSES)),
  ],
);

// ------------------------------------------------------------- products
export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: varchar("slug", { length: 255 }).notNull(),
    image: text("image"),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "restrict" }),
    stock: integer("stock").notNull().default(0),
    amount: money("amount").notNull(),
    status: varchar("status", { length: 20 }).notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("products_slug_unique").on(t.slug),
    index("products_category_id_idx").on(t.categoryId),
    index("products_status_idx").on(t.status),
    index("products_name_lower_idx").on(sql`lower(${t.name})`),
    index("products_created_at_idx").on(t.createdAt),
    check("products_stock_check", sql`${t.stock} >= 0`),
    check("products_amount_check", sql`${t.amount} >= 0`),
    check("products_status_check", inList(t.status, PRODUCT_STATUSES)),
    check("products_name_check", sql`length(trim(${t.name})) > 0`),
  ],
);

// --------------------------------------------------------------- orders
export const orderNumberSeq = pgSequence("order_number_seq", {
  startWith: 1,
  increment: 1,
});

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // e.g. PB-000123 (grows past 6 digits naturally)
    orderNumber: varchar("order_number", { length: 50 })
      .notNull()
      .default(sql`'PB-' || lpad(nextval('order_number_seq')::text, 6, '0')`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    contactEmail: varchar("contact_email", { length: 255 }).notNull(),
    status: varchar("status", { length: 20 }).notNull().default("pending"),
    paymentStatus: varchar("payment_status", { length: 20 })
      .notNull()
      .default("unpaid"),
    paymentMethod: varchar("payment_method", { length: 20 }).notNull(),
    mayaCheckoutId: text("maya_checkout_id"),
    // Hosted payment URL, kept for "Pay now" on legacy unpaid Maya orders (created
    // before 2026-12-10). New Maya orders are created only after payment, so they never use it.
    mayaCheckoutUrl: text("maya_checkout_url"),
    subtotal: money("subtotal").notNull(),
    shippingFee: money("shipping_fee").notNull().default("0"),
    discountAmount: money("discount_amount").notNull().default("0"),
    totalAmount: money("total_amount").notNull(),
    shippingName: varchar("shipping_name", { length: 200 }).notNull(),
    shippingPhone: varchar("shipping_phone", { length: 30 }).notNull(),
    shippingAddress: text("shipping_address").notNull(),
    notes: text("notes"),
    // Shipment tracking, set when the order moves to shipped. Nullable: older
    // shipped orders have none; the service requires it for new transitions.
    courier: varchar("courier", { length: 30 }),
    trackingNumber: varchar("tracking_number", { length: 50 }),
    shippedAt: timestamp("shipped_at", { withTimezone: true }),
    // Inventory idempotency markers (INV-06/07, D6).
    stockDeducted: boolean("stock_deducted").notNull().default(false),
    stockRestoredAt: timestamp("stock_restored_at", { withTimezone: true }),
    // Client-supplied key making duplicate submissions safe; unique per user.
    idempotencyKey: varchar("idempotency_key", { length: 100 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("orders_order_number_unique").on(t.orderNumber),
    uniqueIndex("orders_maya_checkout_id_unique").on(t.mayaCheckoutId),
    uniqueIndex("orders_user_idempotency_unique").on(
      t.userId,
      t.idempotencyKey,
    ),
    index("orders_user_id_idx").on(t.userId),
    index("orders_status_idx").on(t.status),
    index("orders_created_at_idx").on(t.createdAt),
    index("orders_contact_email_idx").on(t.contactEmail),
    check("orders_status_check", inList(t.status, ORDER_STATUSES)),
    check(
      "orders_payment_status_check",
      inList(t.paymentStatus, PAYMENT_STATUSES),
    ),
    check(
      "orders_payment_method_check",
      inList(t.paymentMethod, PAYMENT_METHODS),
    ),
    check(
      "orders_money_nonneg_check",
      sql`${t.subtotal} >= 0 and ${t.shippingFee} >= 0 and ${t.discountAmount} >= 0 and ${t.totalAmount} >= 0`,
    ),
    check(
      "orders_total_check",
      sql`${t.totalAmount} = ${t.subtotal} + ${t.shippingFee} - ${t.discountAmount}`,
    ),
    check(
      "orders_stock_restore_check",
      sql`${t.stockRestoredAt} is null or ${t.stockDeducted}`,
    ),
    check(
      "orders_tracking_check",
      sql`(${t.trackingNumber} is null) = (${t.courier} is null)`,
    ),
  ],
);

// ---------------------------------------------------------- order_items
export const orderItems = pgTable(
  "order_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    productName: varchar("product_name", { length: 255 }).notNull(),
    productImage: text("product_image"),
    unitPrice: money("unit_price").notNull(),
    quantity: integer("quantity").notNull(),
    lineTotal: money("line_total").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("order_items_order_id_idx").on(t.orderId),
    index("order_items_product_id_idx").on(t.productId),
    check("order_items_quantity_check", sql`${t.quantity} > 0`),
    check("order_items_unit_price_check", sql`${t.unitPrice} >= 0`),
    check("order_items_line_total_check", sql`${t.lineTotal} >= 0`),
    check(
      "order_items_line_total_match_check",
      sql`${t.lineTotal} = ${t.unitPrice} * ${t.quantity}`,
    ),
  ],
);

// --------------------------------------------------- order_status_history
export const orderStatusHistory = pgTable(
  "order_status_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    status: varchar("status", { length: 20 }).notNull(),
    note: text("note"),
    changedBy: uuid("changed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
  },
  (t) => [
    index("order_status_history_order_id_idx").on(t.orderId),
    check("order_status_history_status_check", inList(t.status, ORDER_STATUSES)),
  ],
);

// ------------------------------------------- admin_assistant_actions
// Persisted proposals + audit trail for the admin AI assistant (D14).
// Lifecycle: proposed -> executing -> completed; proposed -> cancelled|expired.
// `executing` is the single-use claim (conditional UPDATE on status='proposed').
export const adminAssistantActions = pgTable(
  "admin_assistant_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    kind: varchar("kind", { length: 40 }).notNull(),
    status: varchar("status", { length: 20 }).notNull().default("proposed"),
    requestText: text("request_text").notNull(),
    summary: text("summary").notNull(),
    rows: jsonb("rows").$type<ProposalRow[]>().notNull(),
    results: jsonb("results").$type<RowResult[]>(),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("admin_assistant_actions_admin_created_idx").on(
      t.adminId,
      t.createdAt.desc(),
    ),
    index("admin_assistant_actions_status_idx").on(t.status),
    check(
      "admin_assistant_actions_kind_check",
      inList(t.kind, ADMIN_ASSISTANT_ACTION_KINDS),
    ),
    check(
      "admin_assistant_actions_status_check",
      inList(t.status, ADMIN_ASSISTANT_ACTION_STATUSES),
    ),
    check(
      "admin_assistant_actions_request_text_check",
      sql`char_length(${t.requestText}) <= 1000`,
    ),
    check(
      "admin_assistant_actions_rows_check",
      sql`case when jsonb_typeof(${t.rows}) = 'array' then jsonb_array_length(${t.rows}) between 1 and 50 else false end`,
    ),
    check(
      "admin_assistant_actions_confirmed_check",
      sql`${t.status} not in ('executing', 'completed') or ${t.confirmedAt} is not null`,
    ),
    check(
      "admin_assistant_actions_completed_check",
      sql`(${t.status} = 'completed') = (${t.completedAt} is not null)`,
    ),
  ],
);

// ------------------------------------------------------ admin_audit_logs
// Append-only log of admin write actions (D15, AUDIT-01..06). Append-only is
// enforced in the app (AUDIT-04), not by triggers. entity_id is polymorphic
// (no FK); actor_email and entity_label are snapshots.
export const adminAuditLogs = pgTable(
  "admin_audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    actorEmail: varchar("actor_email", { length: 255 }).notNull(),
    action: varchar("action", { length: 40 }).notNull(),
    entityType: varchar("entity_type", { length: 30 }).notNull(),
    entityId: uuid("entity_id").notNull(),
    entityLabel: varchar("entity_label", { length: 255 }).notNull().default(""),
    changes: jsonb("changes").$type<AuditChanges>(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    source: varchar("source", { length: 20 }).notNull().default("form"),
    proposalId: uuid("proposal_id").references(() => adminAssistantActions.id, {
      onDelete: "restrict",
    }),
    createdAt: createdAt(),
  },
  (t) => [
    index("admin_audit_logs_created_idx").on(t.createdAt.desc()),
    index("admin_audit_logs_actor_created_idx").on(t.actorId, t.createdAt.desc()),
    index("admin_audit_logs_entity_created_idx").on(
      t.entityType,
      t.entityId,
      t.createdAt.desc(),
    ),
    index("admin_audit_logs_action_created_idx").on(t.action, t.createdAt.desc()),
    check("admin_audit_logs_action_check", inList(t.action, ADMIN_AUDIT_ACTIONS)),
    check(
      "admin_audit_logs_entity_type_check",
      inList(t.entityType, ADMIN_AUDIT_ENTITY_TYPES),
    ),
    check("admin_audit_logs_source_check", inList(t.source, ADMIN_AUDIT_SOURCES)),
    check(
      "admin_audit_logs_changes_check",
      sql`${t.changes} is null or jsonb_typeof(${t.changes}) = 'object'`,
    ),
    check(
      "admin_audit_logs_metadata_check",
      sql`${t.metadata} is null or jsonb_typeof(${t.metadata}) = 'object'`,
    ),
    check(
      "admin_audit_logs_proposal_check",
      sql`(${t.source} = 'assistant') = (${t.proposalId} is not null)`,
    ),
  ],
);

// ---------------------------------------------------------------- types
export type AdminAuditLog = typeof adminAuditLogs.$inferSelect;
export type NewAdminAuditLog = typeof adminAuditLogs.$inferInsert;
export type AdminAssistantAction = typeof adminAssistantActions.$inferSelect;
export type NewAdminAssistantAction = typeof adminAssistantActions.$inferInsert;
export type User= typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type Verification = typeof verifications.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type NewCategory = typeof categories.$inferInsert;
export type Product = typeof products.$inferSelect;
export type NewProduct = typeof products.$inferInsert;
export type Order = typeof orders.$inferSelect;
export type NewOrder = typeof orders.$inferInsert;
export type OrderItem = typeof orderItems.$inferSelect;
export type NewOrderItem = typeof orderItems.$inferInsert;
export type OrderStatusHistory = typeof orderStatusHistory.$inferSelect;
export type NewOrderStatusHistory = typeof orderStatusHistory.$inferInsert;
