import { getAreas } from "@/features/locations/service";

// Public, read-only PSGC areas (regions, provinces / independent cities, cities) for the
// checkout address dropdowns. Bundled static data; the URL is not versioned, so the cache
// is long but not immutable.
export function GET(): Response {
  return Response.json(getAreas(), {
    headers: { "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800" },
  });
}
