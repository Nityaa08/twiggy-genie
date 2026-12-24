import { addGroupItem } from "@/lib/groups";
import { body, json, route } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";

// Public: a friend adds, changes or removes (quantity 0) their own dish. Nothing is ordered here.
export const POST = route(async (req, ctx: { params: Promise<{ code: string }> }) => {
  if (!rateLimit(`group-add:${clientIp(req)}`, 60, 60_000).ok) return json({ error: { code: "RATE_LIMITED", message: "Too many changes. Wait a minute." } }, 429);
  const b = await body<{ name?: string; dish_id?: string; quantity?: number; allergens?: string[] }>(req);
  return json({ ok: true, ...(await addGroupItem((await ctx.params).code, b)) });
});
