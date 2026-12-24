import { requireUser } from "@/lib/auth";
import { pullGroupIntoCart } from "@/lib/groups";
import { json, route } from "@/lib/http";

// Host only: lock the group and put everyone's dishes into the host's cart for the usual preview and confirm.
export const POST = route(async (req, ctx: { params: Promise<{ code: string }> }) => {
  const user = await requireUser(req);
  return json({ ok: true, ...(await pullGroupIntoCart(user, (await ctx.params).code)) });
});
