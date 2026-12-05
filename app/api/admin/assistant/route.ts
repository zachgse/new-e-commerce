import { requireAdmin } from "@/lib/auth/session";
import { ForbiddenError, UnauthorizedError } from "@/lib/errors";
import { getEnv } from "@/lib/env";
import { createRateLimiter } from "@/lib/rate-limit";
import { adminAssistantRequestSchema } from "@/features/admin-assistant/protocol";
import { streamAdminAssistantReply } from "@/features/admin-assistant/service";

const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;
const MAX_BODY_BYTES = 64_000;

// Dedicated limiter, keyed by admin user id (not IP).
const adminAssistantLimiter = createRateLimiter();

// Admin reporting assistant (D14, phase 1: read-only). Separate from the
// public /api/assistant. Streams newline-delimited JSON events.
export async function POST(request: Request): Promise<Response> {
  // AI-01: authenticate + authorize on every request. JSON errors, never a redirect.
  let admin: Awaited<ReturnType<typeof requireAdmin>>;
  try {
    admin = await requireAdmin();
  } catch (err) {
    if (err instanceof UnauthorizedError) return Response.json({ error: "Unauthorized" }, { status: 401 });
    if (err instanceof ForbiddenError) return Response.json({ error: "Forbidden" }, { status: 403 });
    console.error("[admin-assistant] auth check failed", err);
    return Response.json({ error: "Something went wrong" }, { status: 500 });
  }

  if (!adminAssistantLimiter.consume(`admin-assistant:${admin.id}`, RATE_LIMIT, RATE_WINDOW_MS)) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": "60" } },
    );
  }

  let apiKey: string | undefined;
  let model: string;
  try {
    const env = getEnv();
    apiKey = env.GEMINI_API_KEY;
    model = env.GEMINI_MODEL;
  } catch (err) {
    console.error("[admin-assistant] env invalid", err);
    return Response.json({ error: "Assistant is not configured" }, { status: 503 });
  }
  if (!apiKey) return Response.json({ error: "Assistant is not configured" }, { status: 503 });

  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return Response.json({ error: "Request too large" }, { status: 400 });
  }
  const raw = await request.text().catch(() => "");
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return Response.json({ error: "Request too large" }, { status: 400 });
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }
  const parsed = adminAssistantRequestSchema.safeParse(json);
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });

  const generator = streamAdminAssistantReply(parsed.data.messages, {
    apiKey,
    model,
    admin,
    path: parsed.data.path,
    signal: request.signal,
  });
  const encoder = new TextEncoder();
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (closed) return;
      try {
        const { value, done } = await generator.next();
        if (closed) return;
        if (done) {
          closed = true;
          controller.close();
        } else controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
      } catch (err) {
        if (closed) return;
        closed = true;
        // A client disconnect is not a failure.
        if (!request.signal.aborted) console.error("[admin-assistant] stream failed", err);
        controller.error(err);
      }
    },
    async cancel() {
      closed = true;
      await generator.return(undefined);
    },
  });

  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
