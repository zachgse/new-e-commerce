import "server-only";
import { Type, type Schema } from "@google/genai";
import { z } from "zod";
import type { AppUser } from "@/lib/auth/session";
import { db as defaultDb, type Database } from "@/lib/db/client";
import {
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PRODUCT_STATUSES,
} from "@/lib/domain/constants";
import { AppError, ValidationError } from "@/lib/errors";
import { formatPHP } from "@/lib/utils/format";
import { listAdminCategoriesWithCounts } from "@/features/categories/service";
import type { AdminCategory } from "@/features/categories/types";
import { lookupOrdersAdmin } from "@/features/orders/services/order-queries";
import {
  getLowStockProducts,
  getOrdersBreakdown,
  getSalesSummary,
  getTopProducts,
  type LowStockProduct,
  type OrdersBreakdown,
  type SalesSummary,
  type TopProductRow,
} from "@/features/orders/services/order-reports";
import type { AdminOrderRowDto, Paginated } from "@/features/orders/types";
import { LOW_STOCK_THRESHOLD, type AdminProductPage } from "@/features/products/admin/types";
import { listAdminProducts } from "@/features/products/admin/service";
import { formatManilaDateTime } from "./dates";
import type { AssistantTable, ProposalPayload, TableColumn } from "./protocol";
import { PROPOSAL_FUNCTION_DECLARATIONS, isProposalTool, runProposalTool } from "./proposal-tools";

// Fixed tool set. The read tools below (AI-04) never write; the propose tools
// (proposal-tools.ts, AI-08) only store a proposal that the admin must confirm.
// Every read tool:
//   args     zod schema; the model's arguments are untrusted input
//   run      calls a service/report function that does assertAdminActor
//   toTable  the full result for the admin's UI (tables + CSV, AI-05)
//   toModel  the ONLY thing sent back to Gemini. Explicit projection that
//            never includes customer email, phone or address (AI-06)
// No tool accepts SQL or a free-form query language.

export type ToolContext = {
  admin: AppUser;
  db?: Database;
  /** The admin's latest message; stored with any proposal a propose tool creates. */
  requestText?: string;
};
type TableBody = Omit<AssistantTable, "id">;

type Tool<A, R> = {
  name: string;
  description: string;
  parameters: Schema;
  args: z.ZodType<A, unknown>;
  run(ctx: Required<Pick<ToolContext, "admin" | "db">>, args: A): Promise<R>;
  toTable(result: R, args: A): TableBody;
  toModel(result: R, args: A): Record<string, unknown>;
};

function defineTool<A, R>(tool: Tool<A, R>): Tool<A, R> {
  return tool;
}

// ------------------------------------------------------------- arg helpers

/** The model often sends "" or null for an omitted optional argument. */
const blank = (v: unknown) => (v === "" || v === null ? undefined : v);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blank, schema.optional());
const day = z.iso.date("Use a YYYY-MM-DD date.");
const text = (max: number) => z.string().trim().min(1).max(max);
const limitArg = (max: number, dflt: number) =>
  z.preprocess(blank, z.number().int().min(1).max(max).default(dflt));

const rangeArgs = z.object({ from: day, to: day });

const MODEL_NOTE = "The full table is shown to the admin in the interface; summarise rather than list it.";

const dayParam = (description: string): Schema => ({ type: Type.STRING, description });
const rangeParams = {
  from: dayParam("Start day, inclusive, YYYY-MM-DD in Asia/Manila time."),
  to: dayParam("End day, inclusive, YYYY-MM-DD in Asia/Manila time. At most 92 days after from."),
};

const money = (key: string, label: string): TableColumn => ({ key, label, type: "money" });
const num = (key: string, label: string): TableColumn => ({ key, label, type: "number" });
const str = (key: string, label: string): TableColumn => ({ key, label, type: "text" });

// ------------------------------------------------------------------- tools

export const salesSummaryTool = defineTool<z.infer<typeof rangeArgs>, SalesSummary>({
  name: "sales_summary",
  description:
    "Sales for a date range (Asia/Manila days): revenue of paid, non-cancelled orders, order count, average order value and a daily breakdown.",
  parameters: { type: Type.OBJECT, properties: rangeParams, required: ["from", "to"] },
  args: rangeArgs,
  run: ({ admin, db }, a) => getSalesSummary(db, admin, a),
  toTable: (r) => ({
    title: `Daily sales, ${r.from} to ${r.to}`,
    columns: [str("date", "Day"), num("orders", "Orders"), money("revenue", "Revenue")],
    rows: r.daily.map((d) => ({ date: d.date, orders: d.orders, revenue: d.revenueCents })),
  }),
  toModel: (r) => ({
    from: r.from,
    to: r.to,
    timeZone: "Asia/Manila",
    orders: r.orders,
    revenue: formatPHP(r.revenueCents),
    averageOrder: formatPHP(r.averageOrderCents),
    daily: r.daily.map((d) => ({ date: d.date, orders: d.orders, revenue: formatPHP(d.revenueCents) })),
    note: MODEL_NOTE,
  }),
});

const topProductsArgs = z.object({
  from: day,
  to: day,
  limit: limitArg(20, 10),
  sortBy: optional(z.enum(["revenue", "quantity"])),
});

export const topProductsTool = defineTool<z.infer<typeof topProductsArgs>, TopProductRow[]>({
  name: "top_products",
  description:
    "Best-selling products in a date range (Asia/Manila days), from paid, non-cancelled orders. Returns units sold and revenue per product. Product revenue is the sum of line totals (unit price x quantity) and excludes shipping, so it will not add up to sales_summary revenue, which is order totals including shipping.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      ...rangeParams,
      limit: { type: Type.INTEGER, description: "How many products, 1-20. Default 10." },
      sortBy: { type: Type.STRING, enum: ["revenue", "quantity"], description: "Ranking. Default revenue." },
    },
    required: ["from", "to"],
  },
  args: topProductsArgs,
  run: ({ admin, db }, a) => getTopProducts(db, admin, a, a.limit, a.sortBy ?? "revenue"),
  toTable: (rows, a) => ({
    title: `Top products by ${a.sortBy ?? "revenue"}, ${a.from} to ${a.to}`,
    columns: [num("rank", "#"), str("name", "Product"), num("quantity", "Units sold"), money("revenue", "Revenue")],
    rows: rows.map((r, i) => ({ rank: i + 1, name: r.name, quantity: r.quantity, revenue: r.revenueCents })),
  }),
  toModel: (rows, a) => ({
    from: a.from,
    to: a.to,
    rankedBy: a.sortBy ?? "revenue",
    products: rows.map((r, i) => ({
      rank: i + 1,
      name: r.name,
      unitsSold: r.quantity,
      revenue: formatPHP(r.revenueCents),
    })),
    note: MODEL_NOTE,
  }),
});

const lowStockArgs = z.object({
  limit: limitArg(50, 20),
  threshold: z.preprocess(blank, z.number().int().min(0).max(1000).default(LOW_STOCK_THRESHOLD)),
});

export const lowStockTool = defineTool<z.infer<typeof lowStockArgs>, LowStockProduct[]>({
  name: "low_stock",
  description:
    "Active products whose stock is at or below a threshold (default 5), lowest stock first. Includes sold-out products.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      limit: { type: Type.INTEGER, description: "How many products, 1-50. Default 20." },
      threshold: { type: Type.INTEGER, description: "Include products with stock <= this. Default 5." },
    },
  },
  args: lowStockArgs,
  run: ({ admin, db }, a) => getLowStockProducts(db, admin, a.limit, a.threshold),
  toTable: (rows, a) => ({
    title: `Low stock (${a.threshold} or fewer)`,
    columns: [str("name", "Product"), num("stock", "Stock")],
    rows: rows.map((r) => ({ name: r.name, stock: r.stock })),
  }),
  toModel: (rows, a) => ({
    threshold: a.threshold,
    count: rows.length,
    products: rows.map((r) => ({ name: r.name, stock: r.stock })),
    note: MODEL_NOTE,
  }),
});

export const ordersBreakdownTool = defineTool<z.infer<typeof rangeArgs>, OrdersBreakdown>({
  name: "orders_breakdown",
  description:
    "Order counts and totals (all orders in the range, any status) grouped by order status and by payment method + payment status. Asia/Manila days.",
  parameters: { type: Type.OBJECT, properties: rangeParams, required: ["from", "to"] },
  args: rangeArgs,
  run: ({ admin, db }, a) => getOrdersBreakdown(db, admin, a),
  toTable: (r) => ({
    title: `Orders by status and payment, ${r.from} to ${r.to}`,
    columns: [
      str("group", "Group"),
      str("method", "Payment method"),
      str("label", "Status"),
      num("orders", "Orders"),
      money("total", "Total"),
    ],
    rows: [
      ...r.byStatus.map((s) => ({
        group: "Order status",
        method: null,
        label: s.status,
        orders: s.orders,
        total: s.totalCents,
      })),
      ...r.byPayment.map((p) => ({
        group: "Payment",
        method: p.paymentMethod,
        label: p.paymentStatus,
        orders: p.orders,
        total: p.totalCents,
      })),
    ],
  }),
  toModel: (r) => ({
    from: r.from,
    to: r.to,
    totalOrders: r.totalOrders,
    totalAmount: formatPHP(r.totalCents),
    byOrderStatus: r.byStatus.map((s) => ({ status: s.status, orders: s.orders, total: formatPHP(s.totalCents) })),
    byPayment: r.byPayment.map((p) => ({
      paymentMethod: p.paymentMethod,
      paymentStatus: p.paymentStatus,
      orders: p.orders,
      total: formatPHP(p.totalCents),
    })),
    note: MODEL_NOTE,
  }),
});

const findOrdersArgs = z
  .object({
    orderNumber: optional(text(50)),
    query: optional(text(100)),
    status: optional(z.enum(ORDER_STATUSES)),
    paymentStatus: optional(z.enum(PAYMENT_STATUSES)),
    paymentMethod: optional(z.enum(PAYMENT_METHODS)),
    from: optional(day),
    to: optional(day),
    limit: limitArg(50, 20),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: "from must not be after to", path: ["from"] });

type FoundOrders = Pick<Paginated<AdminOrderRowDto>, "items" | "total">;

export const findOrdersTool = defineTool<z.infer<typeof findOrdersArgs>, FoundOrders>({
  name: "find_orders",
  description:
    "Look up orders, newest first. Filter by exact order number, a customer name / order number / email search text, order status, payment status, payment method, and created-date range (Asia/Manila days). Returns up to 50 orders and the total number matched.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      orderNumber: { type: Type.STRING, description: "Exact order number, e.g. PB-000123." },
      query: { type: Type.STRING, description: "Search text matched against customer name, order number or email." },
      status: { type: Type.STRING, enum: [...ORDER_STATUSES], description: "Order status." },
      paymentStatus: { type: Type.STRING, enum: [...PAYMENT_STATUSES], description: "Payment status." },
      paymentMethod: { type: Type.STRING, enum: [...PAYMENT_METHODS], description: "Payment method." },
      from: dayParam("Created on or after this day, YYYY-MM-DD (Asia/Manila)."),
      to: dayParam("Created on or before this day, YYYY-MM-DD (Asia/Manila)."),
      limit: { type: Type.INTEGER, description: "How many orders, 1-50. Default 20." },
    },
  },
  args: findOrdersArgs,
  run: ({ admin, db }, a) =>
    lookupOrdersAdmin(
      db,
      admin,
      {
        orderNumber: a.orderNumber,
        q: a.query,
        status: a.status,
        paymentStatus: a.paymentStatus,
        paymentMethod: a.paymentMethod,
        from: a.from,
        to: a.to,
      },
      a.limit,
    ),
  // The admin's own table may show the contact email; the model never gets it.
  toTable: (r) => ({
    title: `Orders (${r.items.length} of ${r.total})`,
    columns: [
      str("orderNumber", "Order"),
      str("createdAt", "Created (Manila)"),
      str("customer", "Customer"),
      str("email", "Email"),
      str("status", "Status"),
      str("paymentStatus", "Payment status"),
      str("paymentMethod", "Payment method"),
      num("items", "Items"),
      money("total", "Total"),
    ],
    rows: r.items.map((o) => ({
      orderNumber: o.orderNumber,
      createdAt: formatManilaDateTime(o.createdAt),
      customer: o.shippingName,
      email: o.contactEmail,
      status: o.status,
      paymentStatus: o.paymentStatus,
      paymentMethod: o.paymentMethod,
      items: o.itemCount,
      total: o.totalCents,
    })),
  }),
  toModel: (r) => ({
    matched: r.total,
    shown: r.items.length,
    orders: r.items.map((o) => ({
      orderNumber: o.orderNumber,
      createdAt: formatManilaDateTime(o.createdAt),
      customerName: o.shippingName,
      status: o.status,
      paymentStatus: o.paymentStatus,
      paymentMethod: o.paymentMethod,
      total: formatPHP(o.totalCents),
    })),
    note: MODEL_NOTE,
  }),
});

const findProductsArgs = z.object({
  query: optional(text(100)),
  status: optional(z.enum(PRODUCT_STATUSES)),
  categorySlug: optional(text(120)),
  limit: limitArg(50, 20),
});

export const findProductsTool = defineTool<z.infer<typeof findProductsArgs>, AdminProductPage>({
  name: "find_products",
  description:
    "Search the product catalog as an admin (includes inactive and archived products and their stock). Filter by name/slug text, status and category slug. Returns up to 50 products and the total matched.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: { type: Type.STRING, description: "Text matched against product name or slug." },
      status: { type: Type.STRING, enum: [...PRODUCT_STATUSES], description: "Product status." },
      categorySlug: { type: Type.STRING, description: "Category slug (see list_categories)." },
      limit: { type: Type.INTEGER, description: "How many products, 1-50. Default 20." },
    },
  },
  args: findProductsArgs,
  async run({ admin, db }, a) {
    let category: string | undefined;
    if (a.categorySlug) {
      const found = (await listAdminCategoriesWithCounts(admin, { db })).find((c) => c.slug === a.categorySlug);
      if (!found) throw new ValidationError("Unknown category slug. Call list_categories for the valid slugs.");
      category = found.id;
    }
    return listAdminProducts(
      admin,
      {
        q: a.query,
        category,
        status: a.status,
        sort: "updated",
        page: 1,
        pageSize: a.limit,
      },
      { db },
    );
  },
  toTable: (r) => ({
    title: `Products (${r.items.length} of ${r.total})`,
    columns: [
      str("name", "Product"),
      str("slug", "Slug"),
      str("category", "Category"),
      str("status", "Status"),
      money("price", "Price"),
      num("stock", "Stock"),
    ],
    rows: r.items.map((p) => ({
      name: p.name,
      slug: p.slug,
      category: p.category,
      status: p.status,
      price: p.priceCents,
      stock: p.stock,
    })),
  }),
  toModel: (r) => ({
    matched: r.total,
    shown: r.items.length,
    products: r.items.map((p) => ({
      name: p.name,
      slug: p.slug,
      category: p.category,
      status: p.status,
      price: formatPHP(p.priceCents),
      stock: p.stock,
    })),
    note: MODEL_NOTE,
  }),
});

const noArgs = z.object({}).passthrough();

export const listCategoriesTool = defineTool<z.infer<typeof noArgs>, AdminCategory[]>({
  name: "list_categories",
  description: "List every category (all statuses) with its slug and number of non-archived products.",
  parameters: { type: Type.OBJECT, properties: {} },
  args: noArgs,
  run: ({ admin, db }) => listAdminCategoriesWithCounts(admin, { db }),
  toTable: (rows) => ({
    title: "Categories",
    columns: [str("name", "Category"), str("slug", "Slug"), str("status", "Status"), num("products", "Products")],
    rows: rows.map((c) => ({ name: c.name, slug: c.slug, status: c.status, products: c.productCount })),
  }),
  toModel: (rows) => ({
    categories: rows.map((c) => ({ name: c.name, slug: c.slug, status: c.status, products: c.productCount })),
    note: MODEL_NOTE,
  }),
});

// ---------------------------------------------------------------- registry

// Erased view of a tool for the registry (arguments are validated inside execute).
type AnyTool = Tool<never, never>;
const asAny = (t: unknown) => t as AnyTool;

export const ADMIN_TOOLS: readonly AnyTool[] = [
  asAny(salesSummaryTool),
  asAny(topProductsTool),
  asAny(lowStockTool),
  asAny(ordersBreakdownTool),
  asAny(findOrdersTool),
  asAny(findProductsTool),
  asAny(listCategoriesTool),
];

/** Gemini declarations of the read tools only. */
export const ADMIN_FUNCTION_DECLARATIONS = ADMIN_TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  parameters: t.parameters,
}));

/** Everything offered to Gemini: the read tools, then the propose tools (D14 phase 2). */
export const ALL_FUNCTION_DECLARATIONS = [...ADMIN_FUNCTION_DECLARATIONS, ...PROPOSAL_FUNCTION_DECLARATIONS];

export type ToolOutput = {
  /** Sent to the client UI (full rows, may include contact email). */
  table: TableBody | null;
  /** Sent to the model (explicit projection, no email / phone / address). */
  model: Record<string, unknown>;
  /** Set by propose tools: a stored proposal for the admin's confirm card. */
  proposal?: ProposalPayload | null;
};

function describeIssues(err: z.ZodError): string {
  return err.issues
    .slice(0, 5)
    .map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`)
    .join("; ");
}

/**
 * Validates the model's arguments and runs one tool. Expected failures
 * (bad arguments, AppError) come back as `{ error }` for the model to react
 * to; unexpected ones are logged and reported generically.
 */
export async function executeTool(
  name: string,
  rawArgs: unknown,
  ctx: ToolContext,
): Promise<ToolOutput> {
  if (isProposalTool(name)) {
    const out = await runProposalTool(name, rawArgs, {
      admin: ctx.admin,
      db: ctx.db ?? defaultDb,
      requestText: ctx.requestText ?? "",
    });
    return { table: null, model: out.model, proposal: out.proposal };
  }
  const tool = ADMIN_TOOLS.find((t) => t.name === name) as Tool<unknown, unknown> | undefined;
  if (!tool) return { table: null, model: { error: "Unknown tool" } };
  const parsed = tool.args.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return { table: null, model: { error: `Invalid arguments. ${describeIssues(parsed.error)}` } };
  }
  try {
    const result = await tool.run({ admin: ctx.admin, db: ctx.db ?? defaultDb }, parsed.data);
    return {
      table: tool.toTable(result, parsed.data),
      model: tool.toModel(result, parsed.data),
    };
  } catch (err) {
    if (err instanceof AppError) return { table: null, model: { error: err.message } };
    console.error(`[admin-assistant] tool ${name} failed`, err);
    return { table: null, model: { error: "Tool failed" } };
  }
}
