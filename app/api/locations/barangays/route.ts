import { getBarangays } from "@/features/locations/service";
import { CITY_CODE_RE } from "@/features/locations/types";

const CACHE = "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";

// Public, read-only: barangays of one city, GET /api/locations/barangays?city=1004210.
export async function GET(request: Request): Promise<Response> {
  const city = new URL(request.url).searchParams.get("city") ?? "";
  if (!CITY_CODE_RE.test(city)) {
    return Response.json({ error: "city must be a 7-digit city code." }, { status: 400 });
  }
  const barangays = await getBarangays(city);
  if (!barangays) return Response.json({ error: "Unknown city." }, { status: 404 });
  return Response.json({ city, barangays }, { headers: { "Cache-Control": CACHE } });
}
