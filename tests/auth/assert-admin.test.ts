// AUTH-05: service-level admin guard.
import { describe, expect, it } from "vitest";
import { assertAdminActor } from "@/lib/auth/assert-admin";
import { ForbiddenError, UnauthorizedError } from "@/lib/errors";

const admin = { id: "u1", role: "admin", status: "active", isAnonymous: false };

describe("assertAdminActor (AUTH-05)", () => {
  it("null / undefined -> Unauthorized", () => {
    expect(() => assertAdminActor(null)).toThrow(UnauthorizedError);
    expect(() => assertAdminActor(undefined)).toThrow(UnauthorizedError);
  });

  it.each([
    ["system actor (id null)", { id: null, role: "system" }],
    ["system actor even if role says admin", { id: null, role: "admin" }],
    ["anonymous admin", { ...admin, isAnonymous: true }],
    ["inactive admin", { ...admin, status: "inactive" }],
    ["customer", { ...admin, role: "customer" }],
    ["unknown role", { ...admin, role: "superuser" }],
  ])("%s -> Forbidden", (_n, actor) => {
    expect(() => assertAdminActor(actor)).toThrow(ForbiddenError);
  });

  it("active admin passes", () => {
    expect(() => assertAdminActor(admin)).not.toThrow();
    expect(() => assertAdminActor({ id: "u1", role: "admin" })).not.toThrow();
  });
});
