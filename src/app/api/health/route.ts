import { getCatalog } from "@/lib/catalog";
import { json, route } from "@/lib/http";

export const GET = route(async () => {
  const c = await getCatalog();
  return json({ ok: true, restaurants: c.restaurants.size, dishes: c.dishes.size, llm: Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY) });
});
