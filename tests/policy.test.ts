import { describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import dishes from "../data/dishes.json";
import { makeUser } from "./helpers";
import { isVague, turnPolicy } from "@/lib/agent";
import { __setTestModel, runAgentTurn } from "@/lib/agent-run";
import { runTool } from "@/lib/tools";
import { markPreviewsShown } from "@/lib/commerce";

const r001 = dishes.find((d) => d.restaurant_id === "R001" && !d.allergens.length && d.veg_type === "veg")!;

describe("ask vs act (decided in code)", () => {
  it.each(["something nice", "make it two", "surprise me", "hi", "yes"])("'%s' is vague", async (t) => {
    expect(await isVague(t)).toBe(true);
  });
  it.each([
    "get me a light jain lunch", "chinese food, I am allergic to soy", "a dessert under 150", "chicken biryani for two",
    "I want prawn curry", "order something spicy under 300", "where is my order?", "egg fried rice please", "kuch teekha", "10 paneer biryanis",
  ])("'%s' is actionable", async (t) => {
    expect(await isVague(t)).toBe(false);
  });

  it("vague first message -> no tools offered to the model", async () => {
    const u = await makeUser();
    let toolsSeen: unknown[] | undefined;
    __setTestModel(new MockLanguageModelV4({
      doGenerate: async (opts: any) => {
        toolsSeen = opts.tools;
        return { content: [{ type: "text", text: "Biryani, dosa or something light?" }], finishReason: { unified: "stop", raw: "stop" },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }, warnings: [] } as any;
      },
    }));
    await runAgentTurn(u, [{ role: "user", content: "something nice" }]);
    expect(toolsSeen ?? []).toHaveLength(0);
    __setTestModel(null);
  });

  it("'yes' to a live preview -> only place_order and view_cart allowed", async () => {
    const u = await makeUser({ diet: "veg" });
    await runTool("add_to_cart", u, { dish_id: r001.id });
    const p: any = await runTool("preview_order", u, {});
    await markPreviewsShown(u, new Date(0));
    await new Promise((r) => setTimeout(r, 5));
    const pol = await turnPolicy(u, "yes", true, new Date());
    expect(pol.activeTools).toEqual(["place_order", "view_cart"]);
    expect(pol.note).toContain(p.confirmation_id);
  });

  it("'yes' after the cart changed -> no shortcut", async () => {
    const u = await makeUser({ diet: "veg" });
    await runTool("add_to_cart", u, { dish_id: r001.id });
    await runTool("preview_order", u, {});
    await markPreviewsShown(u, new Date(0));
    await runTool("add_to_cart", u, { dish_id: r001.id }); // now 2: cart differs from the preview
    await new Promise((r) => setTimeout(r, 5));
    expect((await turnPolicy(u, "yes", true, new Date())).activeTools).toBeUndefined();
  });
});
