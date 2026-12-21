import { body, toolRoute } from "@/lib/http";

export const POST = toolRoute("cancel_order", async (req, ctx) => ({ ...(await body<any>(req)), order_id: (await ctx.params).id }));
