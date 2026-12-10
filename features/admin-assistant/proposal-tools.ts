import "server-only";
import { Type, type Schema } from "@google/genai";
import { z } from "zod";
import { parseInput } from "@/lib/actions/run-action";
import type { Database } from "@/lib/db/client";
import type { ProposalRow } from "@/lib/db/types";
import {
  PAYMENT_STATUSES,
  PRODUCT_STATUSES,
  CATEGORY_STATUSES,
  ORDER_STATUSES,
  canTransition,
  type AdminAssistantActionKind,
  type OrderStatus,
  type PaymentStatus,
} from "@/lib/domain/constants";
import { fromCents } from "@/lib/domain/money";
import { AppError, ValidationError } from "@/lib/errors";
import { UUID_RE } from "@/lib/utils/uuid";
import type { AppUser } from "@/lib/auth/session";
import { assertAdminActor } from "@/lib/auth/assert-admin";
import { listAdminCategoriesWithCounts } from "@/features/categories/service";
import { categoryInputSchema } from "@/features/categories/schemas";
import type { AdminCategory } from "@/features/categories/types";
import { canTransitionPayment } from "@/features/orders/payment-transitions";
import { MAX_STOCK, productInputSchema } from "@/features/products/admin/schemas";
import { MAX_PROPOSAL_ROWS, type ProposalPayload } from "./protocol";
import {
  findOrdersByNumbers,
  findProductsByRefs,
  insertProposal,
  type OrderRef,
  type ProductRef,
} from "./repository";

// Propose tools (D14 writes, AI-08). A propose tool NEVER changes business
// data: it validates, resolves exact identifiers, loads the current values,
// stores a proposal row and returns only a receipt to the model. The admin's
// Confirm click (confirmProposalAction) is what executes it.
//
// Rows carry two kinds of data: `changes` (what to show and apply: {from, to})
// and `expected` (current values that must still hold at execution, AI-11).
// Display-only companions: `category` (names) beside `categoryId` (ids).

export type ProposalToolContext = {
  admin: AppUser;
  db: Database;
  /** The admin's latest message, stored with the proposal (truncated). */
  requestText: string;
};

export type ProposalToolOutput = {
  /** Sent to the model: a receipt, never a claim of success. */
  model: Record<string, unknown>;
  /** Sent to the client UI. */
  proposal: ProposalPayload;
};

type Draft = { summary: string; rows: ProposalRow[] };

type ProposalTool<A> = {
  name: string;
  kind: AdminAssistantActionKind;
  description: string;
  parameters: Schema;
  args: z.ZodType<A, unknown>;
  build(ctx: ProposalToolContext, args: A): Promise<Draft>;
};

function defineProposalTool<A>(tool: ProposalTool<A>): ProposalTool<A> {
  return tool;
}

// ------------------------------------------------------------ arg helpers

const blank = (v: unknown) => (v === "" || v === null ? undefined : v);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blank, schema.optional());
const text = (max: number) => z.string().trim().min(1).max(max);
const rowList = <T extends z.ZodType>(schema: T) => z.array(schema).min(1).max(MAX_PROPOSAL_ROWS);

const str = (description: string): Schema => ({ type: Type.STRING, description });
const strList = (description: string): Schema => ({
  type: Type.ARRAY,
  items: { type: Type.STRING },
  description: `${description} At most ${MAX_PROPOSAL_ROWS}.`,
});

const SUMMARY_MAX = 300;
const capped = (s: string) => (s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 1)}…` : s);

const NOTE_AMBIGUITY =
  "Use exact identifiers. Resolve names with the find_* tools first and ask the admin when several records match.";

/** Validation errors carry their detail in fieldErrors; surface it to the model. */
export function describeError(err: unknown): string {
  if (err instanceof ValidationError) {
    const details = Object.values(err.fieldErrors).slice(0, 5);
    return details.length ? details.join(" ") : err.message;
  }
  return err instanceof AppError ? err.message : "Tool failed";
}

function fail(message: string): never {
  throw new ValidationError(message);
}

function listIds(ids: string[], max = 10): string {
  const shown = ids.slice(0, max).join(", ");
  return ids.length > max ? `${shown} and ${ids.length - max} more` : shown;
}

function uniqueRefs(refs: string[], what: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of refs) {
    const ref = raw.trim();
    if (!ref) continue;
    const key = ref.toLowerCase();
    if (seen.has(key)) fail(`${what} "${ref}" is listed more than once.`);
    seen.add(key);
    out.push(ref);
  }
  return out;
}

/** Price in pesos (at most 2 decimals) -> "12.30". Exact via integer cents. */
function pesos(value: number): string {
  const cents = Math.round(value * 100);
  if (!Number.isSafeInteger(cents) || Math.abs(value * 100 - cents) > 1e-6) {
    fail("Price must be a number with at most 2 decimals.");
  }
  return fromCents(cents);
}

const rowId = (i: number) => `r${i + 1}`;

// --------------------------------------------------------------- resolvers

async function loadCategories(ctx: ProposalToolContext): Promise<AdminCategory[]> {
  return listAdminCategoriesWithCounts(ctx.admin, { db: ctx.db });
}

function categoryBySlug(all: AdminCategory[], slug: string): AdminCategory {
  const found = all.find((c) => c.slug === slug.trim().toLowerCase());
  if (!found) fail(`Unknown category slug "${slug}". Call list_categories for the valid slugs.`);
  return found;
}

/** Products by exact id or slug, in the order given. Nothing resolves partially. */
async function resolveProducts(ctx: ProposalToolContext, refs: string[]): Promise<ProductRef[]> {
  const list = uniqueRefs(refs, "Product");
  const ids = list.filter((r) => UUID_RE.test(r)).map((r) => r.toLowerCase());
  const slugs = list.filter((r) => !UUID_RE.test(r)).map((r) => r.toLowerCase());
  const found = await findProductsByRefs(ctx.db, ids, slugs);
  const byId = new Map(found.map((p) => [p.id, p]));
  const bySlug = new Map(found.map((p) => [p.slug, p]));
  const out: ProductRef[] = [];
  const missing: string[] = [];
  for (const ref of list) {
    const p = UUID_RE.test(ref) ? byId.get(ref.toLowerCase()) : bySlug.get(ref.toLowerCase());
    if (p) out.push(p);
    else missing.push(ref);
  }
  if (missing.length) {
    fail(`No product matches: ${listIds(missing)}. Use find_products to get exact slugs. Nothing was proposed.`);
  }
  const dupes = out.length - new Set(out.map((p) => p.id)).size;
  if (dupes > 0) fail("The same product is listed more than once.");
  return out;
}

async function resolveOrders(ctx: ProposalToolContext, numbers: string[]): Promise<OrderRef[]> {
  const list = uniqueRefs(numbers, "Order").map((n) => n.toUpperCase());
  const found = await findOrdersByNumbers(ctx.db, list);
  const byNumber = new Map(found.map((o) => [o.orderNumber, o]));
  const missing = list.filter((n) => !byNumber.has(n));
  if (missing.length) {
    fail(`No order matches: ${listIds(missing)}. Use find_orders to get exact order numbers. Nothing was proposed.`);
  }
  return list.map((n) => byNumber.get(n)!);
}

const paidNeedsRefund = (o: OrderRef) => o.paymentStatus === "paid" || o.paymentStatus === "partially_refunded";

// ------------------------------------------------------------------ tools

const createCategoryArgs = z.object({
  name: text(100),
  slug: optional(text(120)),
  description: optional(text(2000)),
});

export const proposeCreateCategory = defineProposalTool<z.infer<typeof createCategoryArgs>>({
  name: "propose_create_category",
  kind: "create_category",
  description:
    "Propose creating a new active category. Nothing is created until the admin confirms. The slug is generated from the name when omitted.",
  parameters: {
    type: Type.OBJECT,
    properties: { name: str("Category name."), slug: str("Optional lowercase-hyphen slug."), description: str("Optional description.") },
    required: ["name"],
  },
  args: createCategoryArgs,
  async build(ctx, a) {
    const input = parseInput(categoryInputSchema, { ...a, status: "active" });
    const all = await loadCategories(ctx);
    if (all.some((c) => c.name.toLowerCase() === input.name.toLowerCase())) {
      fail(`A category named "${input.name}" already exists.`);
    }
    if (input.slug && all.some((c) => c.slug === input.slug)) fail(`The slug "${input.slug}" is already in use.`);
    const changes: ProposalRow["changes"] = {
      name: { from: null, to: input.name },
      slug: { from: null, to: input.slug ?? "(generated from the name)" },
      status: { from: null, to: "active" },
    };
    if (input.description) changes.description = { from: null, to: input.description };
    return {
      summary: capped(`Create category "${input.name}"`),
      rows: [{ rowId: rowId(0), entity: "category", entityId: null, label: input.name, changes, expected: {} }],
    };
  },
});

const updateCategoryArgs = z.object({
  category: text(120),
  name: optional(text(100)),
  slug: optional(text(120)),
  description: optional(text(2000)),
});

export const proposeUpdateCategory = defineProposalTool<z.infer<typeof updateCategoryArgs>>({
  name: "propose_update_category",
  kind: "update_category",
  description: `Propose editing a category's name, slug or description. Identify it by its exact slug. ${NOTE_AMBIGUITY}`,
  parameters: {
    type: Type.OBJECT,
    properties: {
      category: str("Exact current category slug."),
      name: str("New name."),
      slug: str("New slug."),
      description: str("New description."),
    },
    required: ["category"],
  },
  args: updateCategoryArgs,
  async build(ctx, a) {
    const all = await loadCategories(ctx);
    const cur = categoryBySlug(all, a.category);
    const candidate = {
      name: a.name ?? cur.name,
      slug: a.slug ?? cur.slug,
      description: a.description ?? cur.description ?? undefined,
      status: cur.status,
    };
    const input = parseInput(categoryInputSchema, candidate);
    const changes: ProposalRow["changes"] = {};
    if (a.name !== undefined && input.name !== cur.name) changes.name = { from: cur.name, to: input.name };
    if (a.slug !== undefined && input.slug !== cur.slug) changes.slug = { from: cur.slug, to: input.slug };
    if (a.description !== undefined && (input.description ?? null) !== cur.description) {
      changes.description = { from: cur.description, to: input.description ?? null };
    }
    if (Object.keys(changes).length === 0) fail("Nothing to change: the values are already the same.");
    if (changes.name && all.some((c) => c.id !== cur.id && c.name.toLowerCase() === input.name.toLowerCase())) {
      fail(`A category named "${input.name}" already exists.`);
    }
    if (changes.slug && all.some((c) => c.id !== cur.id && c.slug === input.slug)) {
      fail(`The slug "${input.slug}" is already in use.`);
    }
    return {
      summary: capped(`Edit category "${cur.name}": ${Object.keys(changes).join(", ")}`),
      rows: [
        {
          rowId: rowId(0),
          entity: "category",
          entityId: cur.id,
          label: cur.name,
          changes,
          expected: { name: cur.name, status: cur.status },
        },
      ],
    };
  },
});

const setCategoryStatusArgs = z.object({ category: text(120), status: z.enum(CATEGORY_STATUSES) });

export const proposeSetCategoryStatus = defineProposalTool<z.infer<typeof setCategoryStatusArgs>>({
  name: "propose_set_category_status",
  kind: "set_category_status",
  description: `Propose changing a category's status (active, inactive, archived). Archiving fails at confirmation if non-archived products still use it. ${NOTE_AMBIGUITY}`,
  parameters: {
    type: Type.OBJECT,
    properties: {
      category: str("Exact category slug."),
      status: { type: Type.STRING, enum: [...CATEGORY_STATUSES], description: "New status." },
    },
    required: ["category", "status"],
  },
  args: setCategoryStatusArgs,
  async build(ctx, a) {
    const cur = categoryBySlug(await loadCategories(ctx), a.category);
    if (cur.status === a.status) fail(`Category "${cur.name}" is already ${a.status}.`);
    return {
      summary: capped(`Set category "${cur.name}" to ${a.status}`),
      rows: [
        {
          rowId: rowId(0),
          entity: "category",
          entityId: cur.id,
          label: cur.name,
          changes: { status: { from: cur.status, to: a.status } },
          expected: { name: cur.name, status: cur.status },
        },
      ],
    };
  },
});

const createProductArgs = z.object({
  name: text(255),
  price: z.number().min(0).max(9_999_999_999.99),
  stock: z.number().int().min(0).max(MAX_STOCK),
  categorySlug: text(120),
  description: optional(text(5000)),
  slug: optional(text(200)),
});

export const proposeCreateProduct = defineProposalTool<z.infer<typeof createProductArgs>>({
  name: "propose_create_product",
  kind: "create_product",
  description:
    "Propose creating a product. It is always created INACTIVE with no image; the admin must add an image and activate it on the product page. The slug is generated from the name when omitted.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      name: str("Product name."),
      price: { type: Type.NUMBER, description: "Price in PHP, at most 2 decimals." },
      stock: { type: Type.INTEGER, description: "Initial stock, 0 or more." },
      categorySlug: str("Exact slug of an ACTIVE category (see list_categories)."),
      description: str("Optional description."),
      slug: str("Optional slug."),
    },
    required: ["name", "price", "stock", "categorySlug"],
  },
  args: createProductArgs,
  async build(ctx, a) {
    const category = categoryBySlug(await loadCategories(ctx), a.categorySlug);
    if (category.status !== "active") fail(`Category "${category.name}" is not active. Choose an active category.`);
    const raw = {
      name: a.name,
      slug: a.slug ?? "",
      description: a.description ?? "",
      categoryId: category.id,
      stock: String(a.stock),
      amount: pesos(a.price),
      status: "inactive",
    };
    const input = parseInput(productInputSchema, raw);
    if (input.slug) {
      const taken = await findProductsByRefs(ctx.db, [], [input.slug]);
      if (taken.length) fail(`The slug "${input.slug}" is already in use.`);
    }
    const changes: ProposalRow["changes"] = {
      name: { from: null, to: input.name },
      slug: { from: null, to: input.slug ?? "(generated from the name)" },
      amount: { from: null, to: input.amount },
      stock: { from: null, to: input.stock },
      category: { from: null, to: category.name },
      categoryId: { from: null, to: category.id },
      status: { from: null, to: "inactive" },
    };
    if (input.description) changes.description = { from: null, to: input.description };
    return {
      summary: capped(`Create product "${input.name}" (inactive, no image) in ${category.name}`),
      rows: [{ rowId: rowId(0), entity: "product", entityId: null, label: input.name, changes, expected: {} }],
    };
  },
});

const productEdit = z.object({
  product: text(200),
  name: optional(text(255)),
  price: optional(z.number().min(0).max(9_999_999_999.99)),
  stock: optional(z.number().int().min(0).max(MAX_STOCK)),
  stockDelta: optional(z.number().int().min(-MAX_STOCK).max(MAX_STOCK)),
  categorySlug: optional(text(120)),
  description: optional(text(5000)),
});
const updateProductArgs = z.object({ items: rowList(productEdit) });

export const proposeUpdateProduct = defineProposalTool<z.infer<typeof updateProductArgs>>({
  name: "propose_update_product",
  kind: "update_product",
  description: `Propose edits to one or more products: name, price, stock, category, description. Stock is an ABSOLUTE value (or stockDelta, which is converted to an absolute value now; never both). Does not change status or images. ${NOTE_AMBIGUITY}`,
  parameters: {
    type: Type.OBJECT,
    properties: {
      items: {
        type: Type.ARRAY,
        description: `One entry per product, at most ${MAX_PROPOSAL_ROWS}.`,
        items: {
          type: Type.OBJECT,
          properties: {
            product: str("Exact product slug or id."),
            name: str("New name."),
            price: { type: Type.NUMBER, description: "New price in PHP, at most 2 decimals." },
            stock: { type: Type.INTEGER, description: "New absolute stock, 0 or more." },
            stockDelta: { type: Type.INTEGER, description: "Add (positive) or remove (negative) units; instead of stock." },
            categorySlug: str("Exact slug of an active category to move the product to."),
            description: str("New description."),
          },
          required: ["product"],
        },
      },
    },
    required: ["items"],
  },
  args: updateProductArgs,
  async build(ctx, a) {
    const products = await resolveProducts(ctx, a.items.map((i) => i.product));
    const categories = await loadCategories(ctx);
    const rows: ProposalRow[] = [];
    const problems: string[] = [];

    a.items.forEach((item, i) => {
      const cur = products[i];
      try {
        if (item.stock !== undefined && item.stockDelta !== undefined) {
          fail(`${cur.slug}: send either stock or stockDelta, not both.`);
        }
        let newStock: number | undefined = item.stock;
        if (item.stockDelta !== undefined) {
          newStock = cur.stock + item.stockDelta;
          if (newStock < 0) fail(`${cur.slug}: stock is ${cur.stock}, so it cannot go down by ${-item.stockDelta}.`);
          if (newStock > MAX_STOCK) fail(`${cur.slug}: stock is too large.`);
        }
        const newAmount = item.price !== undefined ? pesos(item.price) : undefined;
        const newCategory = item.categorySlug !== undefined ? categoryBySlug(categories, item.categorySlug) : undefined;
        if (newCategory && newCategory.id !== cur.categoryId && newCategory.status !== "active") {
          fail(`${cur.slug}: category "${newCategory.name}" is not active.`);
        }
        // Validate the merged result with the admin form's schema.
        parseInput(productInputSchema, {
          name: item.name ?? cur.name,
          slug: cur.slug,
          description: item.description ?? cur.description ?? "",
          categoryId: newCategory?.id ?? cur.categoryId,
          stock: String(newStock ?? cur.stock),
          amount: newAmount ?? cur.amount,
          status: cur.status,
        });

        const changes: ProposalRow["changes"] = {};
        const expected: ProposalRow["expected"] = { status: cur.status };
        if (item.name !== undefined && item.name !== cur.name) {
          changes.name = { from: cur.name, to: item.name };
        }
        if (newAmount !== undefined && newAmount !== cur.amount) {
          changes.amount = { from: cur.amount, to: newAmount };
          expected.amount = cur.amount;
        }
        if (newStock !== undefined && newStock !== cur.stock) {
          changes.stock = { from: cur.stock, to: newStock };
          expected.stock = cur.stock;
        }
        if (newCategory && newCategory.id !== cur.categoryId) {
          const fromName = categories.find((c) => c.id === cur.categoryId)?.name ?? null;
          changes.category = { from: fromName, to: newCategory.name };
          changes.categoryId = { from: cur.categoryId, to: newCategory.id };
          expected.categoryId = cur.categoryId;
        }
        if (item.description !== undefined && item.description !== (cur.description ?? "")) {
          changes.description = { from: cur.description, to: item.description };
        }
        if (Object.keys(changes).length === 0) fail(`${cur.slug}: nothing to change, the values are already the same.`);
        rows.push({ rowId: rowId(rows.length), entity: "product", entityId: cur.id, label: cur.name, changes, expected });
      } catch (err) {
        problems.push(describeError(err));
      }
    });
    if (problems.length) fail(`${problems.slice(0, 8).join(" ")} Nothing was proposed.`);

    const first = rows[0];
    const summary =
      rows.length === 1
        ? `Edit product "${first.label}": ${Object.keys(first.changes).filter((k) => k !== "categoryId").join(", ")}`
        : `Edit ${rows.length} products: ${listIds(rows.map((r) => r.label), 5)}`;
    return { summary: capped(summary), rows };
  },
});

const setProductStatusArgs = z.object({
  products: rowList(text(200)),
  status: z.enum(PRODUCT_STATUSES),
});

export const proposeSetProductStatus = defineProposalTool<z.infer<typeof setProductStatusArgs>>({
  name: "propose_set_product_status",
  kind: "set_product_status",
  description: `Propose changing the status (active, inactive, archived) of one or more products. ${NOTE_AMBIGUITY}`,
  parameters: {
    type: Type.OBJECT,
    properties: {
      products: strList("Exact product slugs or ids."),
      status: { type: Type.STRING, enum: [...PRODUCT_STATUSES], description: "New status." },
    },
    required: ["products", "status"],
  },
  args: setProductStatusArgs,
  async build(ctx, a) {
    const found = await resolveProducts(ctx, a.products);
    const same = found.filter((p) => p.status === a.status).map((p) => p.slug);
    if (same.length) fail(`Already ${a.status}: ${listIds(same)}. Nothing was proposed.`);
    const rows: ProposalRow[] = found.map((p, i) => ({
      rowId: rowId(i),
      entity: "product",
      entityId: p.id,
      label: p.name,
      changes: { status: { from: p.status, to: a.status } },
      expected: { status: p.status },
    }));
    const summary =
      rows.length === 1
        ? `Set product "${rows[0].label}" to ${a.status}`
        : `Set ${rows.length} products to ${a.status}: ${listIds(rows.map((r) => r.label), 5)}`;
    return { summary: capped(summary), rows };
  },
});

// ------------------------------------------------------------------ orders

const orderNumbers = rowList(text(50));

const setOrderStatusArgs = z.object({
  orders: orderNumbers,
  status: z.enum(ORDER_STATUSES.filter((s) => s !== "cancelled") as [OrderStatus, ...OrderStatus[]]),
});

function orderRows(
  found: OrderRef[],
  changeFor: (o: OrderRef) => ProposalRow["changes"],
  warnPaid = false,
): ProposalRow[] {
  // `label` is the order number only. The customer name and the refund warning travel as
  // structured `meta` (extra jsonb key; see RowMeta) so the card renders them separately
  // and a customer name can never pose as an order number or a warning.
  return found.map(
    (o, i) =>
      ({
        rowId: rowId(i),
        entity: "order",
        entityId: o.id,
        label: o.orderNumber,
        changes: changeFor(o),
        expected: { status: o.status, paymentStatus: o.paymentStatus },
        meta: { customerName: o.shippingName, ...(warnPaid && paidNeedsRefund(o) ? { refundWarning: true } : {}) },
      }) as ProposalRow,
  );
}

export const proposeSetOrderStatus = defineProposalTool<z.infer<typeof setOrderStatusArgs>>({
  name: "propose_set_order_status",
  kind: "set_order_status",
  description: `Propose moving one or more orders to a new status. Allowed moves: pending -> processing, shipped -> delivered. Moving to shipped is NOT possible here because it needs a J&T tracking number; tell the admin to open the order page and use "Mark shipped". To cancel use propose_cancel_orders. ${NOTE_AMBIGUITY}`,
  parameters: {
    type: Type.OBJECT,
    properties: {
      orders: strList("Exact order numbers, e.g. PB-000123."),
      status: {
        type: Type.STRING,
        enum: ORDER_STATUSES.filter((s) => s !== "cancelled" && s !== "shipped"),
        description: "Target status.",
      },
    },
    required: ["orders", "status"],
  },
  args: setOrderStatusArgs,
  async build(ctx, a) {
    if (a.status === "shipped") {
      fail(
        'Orders cannot be marked shipped from the assistant because a J&T tracking number is required. Ask the admin to open the order page (or the orders list) and use "Mark shipped". Nothing was proposed.',
      );
    }
    const found = await resolveOrders(ctx, a.orders);
    const bad = found.filter((o) => o.status === a.status || !canTransition(o.status as OrderStatus, a.status));
    if (bad.length) {
      fail(
        `These orders cannot move to ${a.status}: ${listIds(bad.map((o) => `${o.orderNumber} (is ${o.status})`))}. Nothing was proposed.`,
      );
    }
    const rows = orderRows(found, (o) => ({ status: { from: o.status, to: a.status } }));
    const summary =
      rows.length === 1
        ? `Move order ${found[0].orderNumber} to ${a.status}`
        : `Move ${rows.length} orders to ${a.status}: ${listIds(found.map((o) => o.orderNumber), 5)}`;
    return { summary: capped(summary), rows };
  },
});

const cancelOrdersArgs = z.object({ orders: orderNumbers, reason: optional(text(300)) });

export const proposeCancelOrders = defineProposalTool<z.infer<typeof cancelOrdersArgs>>({
  name: "propose_cancel_orders",
  kind: "cancel_orders",
  description: `Propose cancelling one or more orders (restores stock once). Paid orders are cancelled but NOT refunded; an admin must refund them separately. ${NOTE_AMBIGUITY}`,
  parameters: {
    type: Type.OBJECT,
    properties: {
      orders: strList("Exact order numbers, e.g. PB-000123."),
      reason: str("Optional reason, recorded in the order history."),
    },
    required: ["orders"],
  },
  args: cancelOrdersArgs,
  async build(ctx, a) {
    const found = await resolveOrders(ctx, a.orders);
    const bad = found.filter((o) => !canTransition(o.status as OrderStatus, "cancelled"));
    if (bad.length) {
      fail(
        `These orders cannot be cancelled: ${listIds(bad.map((o) => `${o.orderNumber} (is ${o.status})`))}. Nothing was proposed.`,
      );
    }
    const rows = orderRows(
      found,
      (o) => {
        const changes: ProposalRow["changes"] = { status: { from: o.status, to: "cancelled" } };
        if (a.reason) changes.reason = { from: null, to: a.reason };
        return changes;
      },
      true,
    );
    const summary =
      rows.length === 1
        ? `Cancel order ${found[0].orderNumber}`
        : `Cancel ${rows.length} orders: ${listIds(found.map((o) => o.orderNumber), 5)}`;
    return { summary: capped(summary), rows };
  },
});

const setCodPaymentArgs = z.object({ orders: orderNumbers, paymentStatus: z.enum(PAYMENT_STATUSES) });

export const proposeSetCodPaymentStatus = defineProposalTool<z.infer<typeof setCodPaymentArgs>>({
  name: "propose_set_cod_payment_status",
  kind: "set_cod_payment_status",
  description: `Propose changing the payment status of cash-on-delivery (COD) orders only, e.g. mark as paid. Maya (online payment) orders cannot be changed here. Allowed moves: unpaid -> paid | failed, failed -> paid | unpaid, paid -> refunded | partially_refunded, partially_refunded -> refunded. ${NOTE_AMBIGUITY}`,
  parameters: {
    type: Type.OBJECT,
    properties: {
      orders: strList("Exact order numbers of COD orders."),
      paymentStatus: { type: Type.STRING, enum: [...PAYMENT_STATUSES], description: "Target payment status." },
    },
    required: ["orders", "paymentStatus"],
  },
  args: setCodPaymentArgs,
  async build(ctx, a) {
    const found = await resolveOrders(ctx, a.orders);
    const notCod = found.filter((o) => o.paymentMethod !== "cod");
    if (notCod.length) {
      fail(
        `Only COD orders can be changed here. Maya orders: ${listIds(notCod.map((o) => o.orderNumber))}. Nothing was proposed.`,
      );
    }
    const bad = found.filter(
      (o) => o.paymentStatus === a.paymentStatus || !canTransitionPayment(o.paymentStatus as PaymentStatus, a.paymentStatus),
    );
    if (bad.length) {
      fail(
        `Payment cannot move to ${a.paymentStatus} for: ${listIds(bad.map((o) => `${o.orderNumber} (is ${o.paymentStatus})`))}. Nothing was proposed.`,
      );
    }
    const rows = orderRows(found, (o) => ({ paymentStatus: { from: o.paymentStatus, to: a.paymentStatus } }));
    const summary =
      rows.length === 1
        ? `Set payment of COD order ${found[0].orderNumber} to ${a.paymentStatus}`
        : `Set payment of ${rows.length} COD orders to ${a.paymentStatus}: ${listIds(found.map((o) => o.orderNumber), 5)}`;
    return { summary: capped(summary), rows };
  },
});

// ---------------------------------------------------------------- registry

type AnyProposalTool = ProposalTool<never>;
const asAny = (t: unknown) => t as AnyProposalTool;

export const PROPOSAL_TOOLS: readonly AnyProposalTool[] = [
  asAny(proposeCreateCategory),
  asAny(proposeUpdateCategory),
  asAny(proposeSetCategoryStatus),
  asAny(proposeCreateProduct),
  asAny(proposeUpdateProduct),
  asAny(proposeSetProductStatus),
  asAny(proposeSetOrderStatus),
  asAny(proposeCancelOrders),
  asAny(proposeSetCodPaymentStatus),
];

export const PROPOSAL_FUNCTION_DECLARATIONS = PROPOSAL_TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  parameters: t.parameters,
}));

export const isProposalTool = (name: string) => PROPOSAL_TOOLS.some((t) => t.name === name);

/**
 * Validates the model's arguments, builds a draft, stores it as a `proposed`
 * row and returns the receipt. Expected failures come back as `{ error }`
 * (no proposal is created); unexpected ones are logged.
 */
export async function runProposalTool(
  name: string,
  rawArgs: unknown,
  ctx: ProposalToolContext,
): Promise<{ model: Record<string, unknown>; proposal: ProposalPayload | null }> {
  const tool = PROPOSAL_TOOLS.find((t) => t.name === name) as ProposalTool<unknown> | undefined;
  if (!tool) return { model: { error: "Unknown tool" }, proposal: null };
  const parsed = tool.args.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`)
      .join("; ");
    return { model: { error: `Invalid arguments. ${issues}` }, proposal: null };
  }
  try {
    assertAdminActor(ctx.admin);
    const draft = await tool.build(ctx, parsed.data);
    if (draft.rows.length < 1 || draft.rows.length > MAX_PROPOSAL_ROWS) {
      fail(`A proposal needs between 1 and ${MAX_PROPOSAL_ROWS} rows.`);
    }
    const record = await insertProposal(ctx.db, {
      adminId: ctx.admin.id,
      kind: tool.kind,
      requestText: ctx.requestText.slice(0, 1000),
      summary: draft.summary,
      rows: draft.rows,
    });
    return {
      proposal: {
        id: record.id,
        kind: tool.kind,
        summary: record.summary,
        rows: draft.rows.map(({ expected: _expected, ...row }) => {
          void _expected;
          return row;
        }),
        expiresAt: record.expiresAt.toISOString(),
      },
      model: {
        proposalId: record.id,
        summary: record.summary,
        rowCount: draft.rows.length,
        note: "Awaiting admin confirmation; nothing has changed yet. The admin sees a confirmation card.",
      },
    };
  } catch (err) {
    if (err instanceof AppError) return { model: { error: describeError(err) }, proposal: null };
    console.error(`[admin-assistant] proposal tool ${name} failed`, err);
    return { model: { error: "Tool failed" }, proposal: null };
  }
}
