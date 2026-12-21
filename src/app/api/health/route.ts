import { getCatalog } from "@/lib/catalog";
import { json, route } from "@/lib/http";
import { llmKeyStatus } from "@/lib/agent-run";

export const GET = route(async () => {
  const c = await getCatalog();
  return json({ ok: true, restaurants: c.restaurants.size, dishes: c.dishes.size, llm: llmKeyStatus().looks_valid, llm_key: (({ configured, looks_valid, length, problem }) => ({ configured, looks_valid, length, problem }))(llmKeyStatus()) });
});
