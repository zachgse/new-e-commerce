import type { AdminAuditAction, AdminAuditEntityType } from "@/lib/domain/constants";
import { toCents, formatMoney } from "@/lib/domain/money";
import type { AuditLogItem } from "./types";

// Display helpers for the audit log viewer. Pure module (client + server).

export const AUDIT_ACTION_LABEL: Record<AdminAuditAction, string> = {
  "product.create": "Created product",
  "product.update": "Edited product",
  "product.status_change": "Changed product status",
  "category.create": "Created category",
  "category.update": "Edited category",
  "category.status_change": "Changed category status",
  "order.status_change": "Changed order status",
  "order.cancel": "Cancelled order",
  "order.payment_status_change": "Changed payment status",
  "user.role_change": "Changed user role",
  "user.status_change": "Changed user status",
  "assistant_proposal.confirm": "Confirmed assistant proposal",
  "assistant_proposal.cancel": "Cancelled assistant proposal",
};

export const AUDIT_ENTITY_LABEL: Record<AdminAuditEntityType, string> = {
  product: "Product",
  category: "Category",
  order: "Order",
  user: "User",
  assistant_proposal: "Assistant proposal",
};

export const AUDIT_FIELD_LABEL: Record<string, string> = {
  name: "Name",
  slug: "Slug",
  description: "Description",
  category: "Category",
  amount: "Price",
  stock: "Stock",
  status: "Status",
  paymentStatus: "Payment status",
  role: "Role",
};

const METADATA_LABEL: Record<string, string> = {
  note: "Note",
  reason: "Reason",
  stockRestored: "Stock restored",
  imageReplaced: "Image replaced",
  imageUploaded: "Image uploaded",
  sessionsRevoked: "Sessions revoked",
  kind: "Type",
  rowCount: "Rows",
  excludedCount: "Excluded rows",
};

/** Where an entity's admin page lives; null when there is none. */
export function auditEntityHref(type: AdminAuditEntityType, id: string): string | null {
  switch (type) {
    case "order":
      return `/admin/orders/${id}`;
    case "user":
      return `/admin/users/${id}`;
    case "product":
      return "/admin/products";
    case "category":
      return "/admin/categories";
    default:
      return null;
  }
}

function humanize(value: string): string {
  const s = value.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** One value of a from/to pair as readable text. */
export function formatAuditValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "(empty)";
  if (field === "amount" && typeof value === "string") {
    try {
      return formatMoney(toCents(value));
    } catch {
      return value;
    }
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if ((field === "status" || field === "paymentStatus" || field === "role") && typeof value === "string") {
    return humanize(value);
  }
  return typeof value === "string" || typeof value === "number" ? String(value) : JSON.stringify(value);
}

export type AuditChangeLine = { label: string; from: string; to: string };

export function auditChangeLines(item: Pick<AuditLogItem, "changes">): AuditChangeLine[] {
  if (!item.changes) return [];
  return Object.entries(item.changes).map(([field, c]) => ({
    label: AUDIT_FIELD_LABEL[field] ?? humanize(field),
    from: formatAuditValue(field, c?.from),
    to: formatAuditValue(field, c?.to),
  }));
}

/** Metadata as "Label: value" strings (note, reason, flags). */
export function auditMetadataLines(item: Pick<AuditLogItem, "metadata">): string[] {
  if (!item.metadata) return [];
  return Object.entries(item.metadata).map(
    ([key, value]) => `${METADATA_LABEL[key] ?? humanize(key)}: ${formatAuditValue(key, value)}`,
  );
}
