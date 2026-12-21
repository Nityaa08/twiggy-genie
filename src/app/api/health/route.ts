import { getCatalog } from "@/lib/catalog";
import { json, route } from "@/lib/http";
import { llmKeyStatus, modelChain } from "@/lib/agent-run";

export const GET = route(async () => {
  const c = await getCatalog();
  return json({ ok: true, restaurants: c.restaurants.size, dishes: c.dishes.size, llm: modelChain().length > 0, models: modelChain().map((m) => `${m.provider.split(".")[0]}:${m.modelId}`), groq_key: Boolean(process.env.GROQ_API_KEY?.trim()), llm_key: (({ configured, looks_valid, length, problem }) => ({ configured, looks_valid, length, problem }))(llmKeyStatus()) });
});
