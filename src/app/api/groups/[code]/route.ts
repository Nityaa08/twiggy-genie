import { viewGroup } from "@/lib/groups";
import { json, route } from "@/lib/http";

// Public: anyone with the link can see the menu and who added what. The code is the key.
export const GET = route(async (_req, ctx: { params: Promise<{ code: string }> }) => json({ ok: true, ...(await viewGroup((await ctx.params).code)) }));
