import { timingSafeEqual } from "node:crypto";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db/client";
import { getEnv } from "@/lib/env";
import { AUTO_DELIVER_BATCH_LIMIT } from "@/features/orders/auto-deliver";
import { autoCompleteShippedOrders } from "@/features/orders/services/order-service";

// Scheduled job (D17): marks `shipped` orders delivered 7 days after shipping.
// Authorized with `Authorization: Bearer <CRON_SECRET>` (Vercel Cron sends it).
// With cacheComponents a GET handler is dynamic (never cached or prerendered) unless it opts in.

// Stay under the function duration limit; leftover candidates run next time.
const CRON_TIME_BUDGET_MS = 45_000;

function secretMatches(header: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header ?? "");
  // timingSafeEqual needs equal lengths; the length itself is not secret.
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function GET(request: Request): Promise<Response> {
  const secret = getEnv().CRON_SECRET;
  if (!secret) return Response.json({ error: "Cron is not configured." }, { status: 503 });
  if (!secretMatches(request.headers.get("authorization"), secret)) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }
  try {
    const result = await autoCompleteShippedOrders(db, {
      limit: AUTO_DELIVER_BATCH_LIMIT,
      timeBudgetMs: CRON_TIME_BUDGET_MS,
    });
    if (result.delivered > 0) {
      revalidatePath("/orders");
      revalidatePath("/orders/[id]", "page");
      revalidatePath("/admin/orders");
      revalidatePath("/admin/orders/[id]", "page");
      revalidatePath("/admin");
    }
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[cron] auto-deliver failed", err);
    return Response.json({ error: "Auto-delivery failed." }, { status: 500 });
  }
}
