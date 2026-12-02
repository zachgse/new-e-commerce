import { clientIpFrom, createRateLimiter } from "@/lib/rate-limit";
import { searchProducts } from "@/features/products/services/catalog-service";

const MIN_LEN = 2;
const MAX_LEN = 100;
const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;

// Dedicated limiter: isolated from other limits (e.g. order lookup) so flooding
// search can't evict their buckets.
const searchLimiter = createRateLimiter();

// Live search suggestions for the header. Public, read-only; returns UI-safe
// fields only. Reads request data (url, headers), so it runs at request time;
// the DB read itself is cached inside searchProducts.
export async function GET(request: Request): Promise<Response> {
  const ip = clientIpFrom(request.headers);
  if (!searchLimiter.consume(`product-search:${ip}`, RATE_LIMIT, RATE_WINDOW_MS)) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": "60" } },
    );
  }

  const q = (new URL(request.url).searchParams.get("q") ?? "").trim();
  if (q.length < MIN_LEN || q.length > MAX_LEN) return Response.json({ items: [] });

  try {
    const products = await searchProducts(q);
    return Response.json({
      items: products.map((p) => ({
        slug: p.slug,
        name: p.name,
        image: p.image,
        priceCents: p.priceCents,
      })),
    });
  } catch (err) {
    console.error("[product search] failed", err);
    return Response.json({ error: "Search failed" }, { status: 500 });
  }
}
