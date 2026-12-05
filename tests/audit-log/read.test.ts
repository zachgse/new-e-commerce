// Admin audit log reads (D15, AUDIT-04, AUDIT-06): append-only repository,
// URL query parsing, filters, Manila day boundaries, ordering, pagination and
// admin-only access.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { adminAuditLogs, type NewAdminAuditLog } from "@/lib/db/schema";
import { createTestDb } from "@/lib/db/testing";
import type { AppUser } from "@/lib/auth/session";
import * as repoModule from "@/features/audit-log/repository";
import { listAdminAuditLogs, listAuditAdminOptions } from "@/features/audit-log/service";
import { AUDIT_LOG_PAGE_SIZE, auditLogQueryToSearch, parseAuditLogQuery, type AuditLogQuery } from "@/features/audit-log/query";
import { diffChanges, isEmptyChanges, truncateAuditText } from "@/features/audit-log/diff";
import { ForbiddenError, UnauthorizedError } from "@/lib/errors";
import { insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, rejection } from "../helpers/orders";
import { mkAdmin, toAppUser } from "../helpers/assistant";

vi.mock("@/lib/db/client", () => ({ db: undefined }));

let db: TestDb;
let close: () => Promise<void>;
let admin: AppUser;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  await truncateAll(db);
  admin = await mkAdmin(db);
});

const q = (over: Partial<AuditLogQuery> = {}): AuditLogQuery => ({ page: 1, pageSize: AUDIT_LOG_PAGE_SIZE, ...over });
const deps = () => ({ db: asDb(db) });

async function put(over: Partial<NewAdminAuditLog> & { at?: string } = {}) {
  const { at, ...rest } = over;
  const [row] = await db
    .insert(adminAuditLogs)
    .values({
      actorId: admin.id,
      actorEmail: admin.email,
      action: "product.update",
      entityType: "product",
      entityId: randomUUID(),
      entityLabel: "Mug",
      ...(at ? { createdAt: new Date(at) } : {}),
      ...rest,
    })
    .returning();
  return row;
}

describe("repository is append-only (AUDIT-04)", () => {
  it("exports no update or delete function", () => {
    const names = Object.keys(repoModule);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((n) => /update|delete|remove|upsert|truncate|purge|clear/i.test(n))).toEqual([]);
    expect(names.sort()).toEqual(["insertAuditEntry", "listActors", "listEntries"]);
  });

  it("the audit-log feature folder has no other writer to the table", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = "features/audit-log";
    for (const f of readdirSync(dir)) {
      const src = readFileSync(`${dir}/${f}`, "utf8");
      expect(src, f).not.toMatch(/\.(update|delete)\(\s*adminAuditLogs/);
    }
  });
});

describe("parseAuditLogQuery (AUDIT-06)", () => {
  it("defaults on empty input", () => {
    expect(parseAuditLogQuery({})).toEqual({
      adminId: undefined,
      entityType: undefined,
      action: undefined,
      from: undefined,
      to: undefined,
      page: 1,
      pageSize: AUDIT_LOG_PAGE_SIZE,
    });
  });

  it("accepts valid values", () => {
    const id = randomUUID();
    expect(
      parseAuditLogQuery({ admin: id, entityType: "order", action: "order.cancel", from: "2026-03-01", to: "2026-03-31", page: "3" }),
    ).toMatchObject({ adminId: id, entityType: "order", action: "order.cancel", from: "2026-03-01", to: "2026-03-31", page: 3 });
  });

  it("each bad value falls back on its own and never throws", () => {
    const r = parseAuditLogQuery({
      admin: "not-a-uuid",
      entityType: "invoice",
      action: "product.explode",
      from: "2026-13-45",
      to: "yesterday",
      page: "abc",
    });
    expect(r).toMatchObject({ adminId: undefined, entityType: undefined, action: undefined, from: undefined, to: undefined, page: 1 });
  });

  it("a bad value does not discard the good ones", () => {
    expect(parseAuditLogQuery({ entityType: "user", action: "nope", page: "2" })).toMatchObject({
      entityType: "user",
      action: undefined,
      page: 2,
    });
  });

  it.each(["0", "-1", "1.5", "1e3", "", " 2", "999999", "NaN"])("page %j falls back to 1", (p) => {
    expect(parseAuditLogQuery({ page: p }).page).toBe(1);
  });

  it("takes the first of repeated params", () => {
    expect(parseAuditLogQuery({ entityType: ["order", "user"], page: ["2", "3"] })).toMatchObject({ entityType: "order", page: 2 });
  });

  it("round-trips through auditLogQueryToSearch; page 1 is omitted", () => {
    expect(auditLogQueryToSearch(q())).toBe("");
    const s = auditLogQueryToSearch(q({ entityType: "order", from: "2026-03-01", page: 2 }));
    const p = new URLSearchParams(s);
    expect(parseAuditLogQuery(Object.fromEntries(p))).toMatchObject({ entityType: "order", from: "2026-03-01", page: 2 });
    expect(auditLogQueryToSearch(q({ page: 4 }), { page: 1 })).toBe("");
  });
});

describe("diff helpers (AUDIT-03)", () => {
  it("diffChanges keeps only changed fields; undefined equals null", () => {
    expect(diffChanges({ a: [1, 1], b: [1, 2], c: [undefined, null], d: [null, "x"] })).toEqual({
      b: { from: 1, to: 2 },
      d: { from: null, to: "x" },
    });
    expect(isEmptyChanges(diffChanges({ a: ["x", "x"] }))).toBe(true);
  });

  it("an edit past the truncation point is still recorded", () => {
    const base = "x".repeat(600);
    const c = diffChanges({ description: [base, `${base}y`] });
    expect(Object.keys(c)).toEqual(["description"]);
    expect((c.description.to as string).length).toBeLessThanOrEqual(501);
    expect(truncateAuditText("short")).toBe("short");
  });
});

describe("listAdminAuditLogs (AUDIT-06)", () => {
  it("rejects non-admin actors on every read", async () => {
    await put();
    const customer = toAppUser(await insertUser(db));
    const inactive = toAppUser(await insertUser(db, { role: "admin", status: "inactive" }));
    for (const [actor, err] of [
      [null, UnauthorizedError],
      [customer, ForbiddenError],
      [inactive, ForbiddenError],
      [{ id: null, role: "system" }, ForbiddenError],
    ] as const) {
      expect(await rejection(listAdminAuditLogs(actor as never, q(), deps()))).toBeInstanceOf(err);
      expect(await rejection(listAuditAdminOptions(actor as never, deps()))).toBeInstanceOf(err);
    }
  });

  it("returns newest first (ties broken deterministically) with ISO dates", async () => {
    const a = await put({ entityLabel: "old", at: "2026-03-01T00:00:00Z" });
    const b = await put({ entityLabel: "new", at: "2026-03-03T00:00:00Z" });
    const c = await put({ entityLabel: "mid", at: "2026-03-02T00:00:00Z" });
    const page = await listAdminAuditLogs(admin, q(), deps());
    expect(page.items.map((i) => i.entityLabel)).toEqual(["new", "mid", "old"]);
    expect(page.items.map((i) => i.id)).toEqual([b.id, c.id, a.id]);
    expect(page.items[0].createdAt).toBe("2026-03-03T00:00:00.000Z");
    expect(page).toMatchObject({ total: 3, page: 1, pageSize: AUDIT_LOG_PAGE_SIZE, totalPages: 1 });
  });

  it("empty log: zero total, one page", async () => {
    expect(await listAdminAuditLogs(admin, q(), deps())).toMatchObject({ items: [], total: 0, totalPages: 1 });
  });

  it("paginates with stable, non-overlapping pages", async () => {
    for (let i = 0; i < 7; i++) await put({ entityLabel: `e${i}`, at: `2026-03-0${i + 1}T00:00:00Z` });
    const p1 = await listAdminAuditLogs(admin, q({ pageSize: 3 }), deps());
    const p2 = await listAdminAuditLogs(admin, q({ pageSize: 3, page: 2 }), deps());
    const p3 = await listAdminAuditLogs(admin, q({ pageSize: 3, page: 3 }), deps());
    const p4 = await listAdminAuditLogs(admin, q({ pageSize: 3, page: 4 }), deps());
    expect(p1.items.map((i) => i.entityLabel)).toEqual(["e6", "e5", "e4"]);
    expect(p2.items.map((i) => i.entityLabel)).toEqual(["e3", "e2", "e1"]);
    expect(p3.items.map((i) => i.entityLabel)).toEqual(["e0"]);
    expect(p4.items).toEqual([]);
    expect([p1, p2, p3].every((p) => p.total === 7 && p.totalPages === 3)).toBe(true);
  });

  it("filters by admin, entity type and action, and combines them", async () => {
    const other = await mkAdmin(db);
    await put({ at: "2026-03-01T00:00:00Z", action: "product.update", entityType: "product" });
    await put({ at: "2026-03-02T00:00:00Z", action: "order.cancel", entityType: "order" });
    await put({ at: "2026-03-03T00:00:00Z", action: "order.status_change", entityType: "order", actorId: other.id, actorEmail: other.email });
    const labels = async (over: Partial<AuditLogQuery>) =>
      (await listAdminAuditLogs(admin, q(over), deps())).items.map((i) => i.action);
    expect(await labels({ adminId: other.id })).toEqual(["order.status_change"]);
    expect(await labels({ entityType: "order" })).toEqual(["order.status_change", "order.cancel"]);
    expect(await labels({ action: "product.update" })).toEqual(["product.update"]);
    expect(await labels({ entityType: "order", adminId: admin.id })).toEqual(["order.cancel"]);
    expect(await labels({ entityType: "user" })).toEqual([]);
    expect((await listAdminAuditLogs(admin, q({ entityType: "order" }), deps())).total).toBe(2);
  });

  describe("Asia/Manila day boundaries", () => {
    // 2026-03-10 23:30 Manila = 2026-03-10T15:30Z; 2026-03-11 00:30 Manila = 2026-03-10T16:30Z
    it("an entry at 23:30 Manila on X is in to=X and not in from=X+1", async () => {
      await put({ entityLabel: "late", at: "2026-03-10T15:30:00Z" });
      const to = await listAdminAuditLogs(admin, q({ to: "2026-03-10" }), deps());
      const from = await listAdminAuditLogs(admin, q({ from: "2026-03-11" }), deps());
      expect(to.items.map((i) => i.entityLabel)).toEqual(["late"]);
      expect(from.items).toEqual([]);
    });

    it("an entry at 00:30 Manila on X+1 (still X in UTC) is in from=X+1 and not in to=X", async () => {
      await put({ entityLabel: "early", at: "2026-03-10T16:30:00Z" });
      expect((await listAdminAuditLogs(admin, q({ from: "2026-03-11" }), deps())).items).toHaveLength(1);
      expect((await listAdminAuditLogs(admin, q({ to: "2026-03-10" }), deps())).items).toEqual([]);
    });

    it("exact boundaries: 00:00 Manila is included by from, 23:59:59 by to, next midnight is not", async () => {
      await put({ entityLabel: "start", at: "2026-03-09T16:00:00Z" }); // 2026-03-10 00:00 Manila
      await put({ entityLabel: "end", at: "2026-03-10T15:59:59Z" }); // 2026-03-10 23:59:59 Manila
      await put({ entityLabel: "next", at: "2026-03-10T16:00:00Z" }); // 2026-03-11 00:00 Manila
      const day = await listAdminAuditLogs(admin, q({ from: "2026-03-10", to: "2026-03-10" }), deps());
      expect(day.items.map((i) => i.entityLabel).sort()).toEqual(["end", "start"]);
    });

    it("a from/to range spans whole days", async () => {
      await put({ entityLabel: "a", at: "2026-03-01T00:00:00Z" });
      await put({ entityLabel: "b", at: "2026-03-05T00:00:00Z" });
      await put({ entityLabel: "c", at: "2026-03-20T00:00:00Z" });
      const r = await listAdminAuditLogs(admin, q({ from: "2026-03-02", to: "2026-03-10" }), deps());
      expect(r.items.map((i) => i.entityLabel)).toEqual(["b"]);
    });
  });

  it("listAuditAdminOptions lists each acting admin once, by email", async () => {
    const other = await mkAdmin(db);
    await put();
    await put();
    await put({ actorId: other.id, actorEmail: other.email });
    const opts = await listAuditAdminOptions(admin, deps());
    expect(opts.map((o) => o.id).sort()).toEqual([admin.id, other.id].sort());
    expect(opts.map((o) => o.email)).toEqual([...opts.map((o) => o.email)].sort());
  });
});

describe("table constraints (database.md 9.8)", () => {
  it("rejects an unknown action, entity type or source; assistant source needs a proposal id", async () => {
    await expect(put({ action: "product.explode" })).rejects.toThrow();
    await expect(put({ entityType: "invoice" })).rejects.toThrow();
    await expect(put({ source: "robot" })).rejects.toThrow();
    await expect(put({ source: "assistant", proposalId: null })).rejects.toThrow();
    await expect(put({ source: "form", proposalId: randomUUID() })).rejects.toThrow();
  });

  it("rejects an actor without a users row", async () => {
    await expect(put({ actorId: randomUUID() })).rejects.toThrow();
  });
});
