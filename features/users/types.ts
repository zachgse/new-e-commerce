import type { OrderStatus, PaymentStatus, UserRole, UserStatus } from "@/lib/domain/constants";

/**
 * UI-safe user shape. Deliberately has NO password hash, token, session or
 * account fields (architecture.md §8). Dates are ISO strings.
 */
export type AdminUserSummary = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  status: UserStatus;
  isAnonymous: boolean;
  createdAt: string;
};

export type AdminUserOrder = {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  totalCents: number;
  createdAt: string;
};

export type AdminUserDetail = AdminUserSummary & {
  firstName: string;
  lastName: string;
  updatedAt: string;
  orderCount: number;
  recentOrders: AdminUserOrder[];
};

export type AdminUserPage = {
  items: AdminUserSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};
