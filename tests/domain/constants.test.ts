import { describe, expect, it } from "vitest";
import {
  CUSTOMER_CANCELLABLE_STATUSES,
  ORDER_STATUSES,
  ORDER_STATUS_TRANSITIONS,
  canTransition,
  type OrderStatus,
} from "@/lib/domain/constants";

// docs/decisions.md "Allowed order status transitions"
const EXPECTED: Record<OrderStatus, OrderStatus[]> = {
  pending: ["processing", "cancelled"],
  processing: ["shipped", "cancelled"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
};

describe("order status transitions (ORD-07, decisions.md)", () => {
  it("table exactly matches decisions.md", () => {
    expect(ORDER_STATUS_TRANSITIONS).toEqual(EXPECTED);
  });

  it("has an entry for every status", () => {
    expect(Object.keys(ORDER_STATUS_TRANSITIONS).sort()).toEqual(
      [...ORDER_STATUSES].sort(),
    );
  });

  it("canTransition is true exactly for allowed pairs", () => {
    for (const from of ORDER_STATUSES) {
      for (const to of ORDER_STATUSES) {
        expect(canTransition(from, to), `${from}->${to}`).toBe(
          EXPECTED[from].includes(to),
        );
      }
    }
  });

  it("rejects self transitions, skips and backwards moves", () => {
    expect(canTransition("pending", "pending")).toBe(false);
    expect(canTransition("shipped", "processing")).toBe(false);
    expect(canTransition("delivered", "shipped")).toBe(false);
    expect(canTransition("pending", "shipped")).toBe(false);
    expect(canTransition("pending", "delivered")).toBe(false);
    expect(canTransition("shipped", "cancelled")).toBe(false);
  });

  it("delivered and cancelled are terminal", () => {
    for (const to of ORDER_STATUSES) {
      expect(canTransition("delivered", to)).toBe(false);
      expect(canTransition("cancelled", to)).toBe(false);
    }
  });

  it("customers may cancel only pending orders", () => {
    expect([...CUSTOMER_CANCELLABLE_STATUSES]).toEqual(["pending"]);
  });
});
