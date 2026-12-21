import { toolRoute } from "@/lib/http";

const num = (v: string | null) => (v === null || v === "" ? undefined : Number(v));
const bool = (v: string | null) => (v === null ? undefined : v === "true" || v === "1");

// GET /api/restaurants?query=&cuisine=&max_price=&min_rating=&max_eta_minutes=&min_spice=&max_spice=&veg_only=&exclude_allergens=a,b
export const GET = toolRoute("search_restaurants", (req) => {
  const p = new URL(req.url).searchParams;
  return {
    query: p.get("query") ?? undefined,
    cuisine: p.get("cuisine") ?? undefined,
    max_price: num(p.get("max_price")),
    min_rating: num(p.get("min_rating")),
    max_eta_minutes: num(p.get("max_eta_minutes")),
    min_spice: num(p.get("min_spice")),
    max_spice: num(p.get("max_spice")),
    veg_only: bool(p.get("veg_only")),
    include_closed: bool(p.get("include_closed")),
    exclude_allergens: p.get("exclude_allergens")?.split(",").filter(Boolean),
    limit: num(p.get("limit")),
  };
});
