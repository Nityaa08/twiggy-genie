import { toolRoute } from "@/lib/http";

export const GET = toolRoute("get_menu", async (req, ctx) => ({
  restaurant_id: (await ctx.params).id,
  only_safe: new URL(req.url).searchParams.get("only_safe") === "true",
}));
