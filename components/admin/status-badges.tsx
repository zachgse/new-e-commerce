import { Badge, type BadgeTone } from "@/components/ui/badge";
import type { CategoryStatus, ProductStatus, UserRole, UserStatus } from "@/lib/domain/constants";
import { LOW_STOCK_THRESHOLD } from "@/features/products/admin/types";

const PRODUCT_TONE: Record<ProductStatus, BadgeTone> = {
  active: "success",
  inactive: "warning",
  archived: "neutral",
};

export function ProductStatusBadge({ status }: { status: ProductStatus }) {
  return <Badge tone={PRODUCT_TONE[status]}>{status[0].toUpperCase() + status.slice(1)}</Badge>;
}

export function CategoryStatusBadge({ status }: { status: CategoryStatus }) {
  return <Badge tone={PRODUCT_TONE[status]}>{status[0].toUpperCase() + status.slice(1)}</Badge>;
}

export function StockBadge({ stock }: { stock: number }) {
  if (stock <= 0) return <Badge tone="danger">Out of stock</Badge>;
  if (stock <= LOW_STOCK_THRESHOLD) return <Badge tone="warning">Low stock</Badge>;
  return null;
}

export function RoleBadge({ role }: { role: UserRole }) {
  return <Badge tone={role === "admin" ? "brand" : "neutral"}>{role === "admin" ? "Admin" : "Customer"}</Badge>;
}

export function UserStatusBadge({ status }: { status: UserStatus }) {
  return <Badge tone={status === "active" ? "success" : "danger"}>{status === "active" ? "Active" : "Inactive"}</Badge>;
}

export function GuestBadge() {
  return <Badge tone="info">Guest</Badge>;
}
