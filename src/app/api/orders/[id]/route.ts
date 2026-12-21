import { toolRoute } from "@/lib/http";

export const GET = toolRoute("track_order", async (_req, ctx) => ({ order_id: (await ctx.params).id }));
