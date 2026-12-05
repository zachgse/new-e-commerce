// Fixtures for the admin audit log tests (D15, AUDIT-01..06).
import { asc, sql } from "drizzle-orm";
import { adminAuditLogs } from "@/lib/db/schema";
import type { TestDb } from "./db";

/** Every audit row, oldest first (insert order breaks ties). */
export const auditRows = (db: TestDb) =>
  db.select().from(adminAuditLogs).orderBy(asc(adminAuditLogs.createdAt), asc(adminAuditLogs.id));

export const auditActions = async (db: TestDb) => (await auditRows(db)).map((r) => r.action);

/** Make every insert into admin_audit_logs fail, to prove the business write rolls back with it (AUDIT-02). */
export async function breakAuditInserts(db: TestDb) {
  await db.execute(sql`
    create or replace function audit_test_boom() returns trigger as $$
    begin raise exception 'audit insert failed (test)'; end;
    $$ language plpgsql`);
  await db.execute(sql`
    create trigger audit_test_boom_trg before insert on admin_audit_logs
    for each row execute function audit_test_boom()`);
}

export async function repairAuditInserts(db: TestDb) {
  await db.execute(sql`drop trigger if exists audit_test_boom_trg on admin_audit_logs`);
}
