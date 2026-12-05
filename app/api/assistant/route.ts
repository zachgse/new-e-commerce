import { getEnv } from "@/lib/env";
import { clientIpFrom, createRateLimiter } from "@/lib/rate-limit";
import { assistantRequestSchema } from "@/features/assistant/schemas";
import { streamAssistantReply } from "@/features/assistant/service";

const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;
const MAX_BODY_BYTES = 64_000;

// Dedicated limiter so assistant traffic can't evict other limiters' buckets.
const assistantLimiter = createRateLimiter();

// Public shopping assistant. Read-only (product search only); streams plain text.
export async function POST(request: Request): Promise<Response> {
  const ip = clientIpFrom(request.headers);
  if (!assistantLimiter.consume(`assistant:${ip}`, RATE_LIMIT, RATE_WINDOW_MS)) {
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
    console.error("[assistant] env invalid", err);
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
  const parsed = assistantRequestSchema.safeParse(json);
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });

  const generator = streamAssistantReply(parsed.data.messages, {
    apiKey,
    model,
    signal: request.signal,
  });
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await generator.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(value));
      } catch (err) {
        console.error("[assistant] stream failed", err);
        controller.error(err);
      }
    },
    async cancel() {
      await generator.return(undefined);
    },
  });

  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
