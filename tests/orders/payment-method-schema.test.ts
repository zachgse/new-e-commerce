// COD was removed as a checkout option for new orders (decisions.md D4, 2026-12-10); Maya is the only method.
import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createOrderSchema } from "@/features/orders/schemas";

const base = () => ({
  items: [{ productId: randomUUID(), quantity: 1 }],
  shipping: { name: "Juan Dela Cruz", phone: "0917 123 4567", address: "123 Rizal Street, Manila" },
  contactEmail: "juan@example.com",
  idempotencyKey: randomUUID(),
});

describe("createOrderSchema paymentMethod (ORD-11)", () => {
  it("accepts maya", () => {
    expect(createOrderSchema.safeParse({ ...base(), paymentMethod: "maya" }).success).toBe(true);
  });

  it.each(["cod", "stripe", "", undefined])("rejects %s", (method) => {
    const r = createOrderSchema.safeParse({ ...base(), paymentMethod: method });
    expect(r.success).toBe(false);
  });

  it("explains that Maya is the only method for cod", () => {
    const r = createOrderSchema.safeParse({ ...base(), paymentMethod: "cod" });
    expect(!r.success && r.error.issues.map((i) => i.message)).toContain(
      "Online payment with Maya is the only available payment method.",
    );
  });
});
