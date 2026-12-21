import { beforeEach, describe, expect, it } from "vitest";
import type { ModelMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import dishes from "../data/dishes.json";
import restaurants from "../data/restaurants.json";
import { makeUser } from "./helpers";
import { __setTestModel, runAgentTurn } from "@/lib/agent-run";
import { isAffirmative, systemPrompt } from "@/lib/agent";
import { runTool } from "@/lib/tools";
import { markPreviewsShown } from "@/lib/commerce";
import { getDb } from "@/lib/db";

// A scripted "model": each step looks at the conversation so far and decides what to do.
// It lets us test the code-level gates without a real LLM: we make the model misbehave
// on purpose and check the server stops it.
type Step = (ctx: { lastToolResult: any; prompt: any[] }) => { tool: string; args: Record<string, unknown> } | { text: string };

function scripted(steps: Step[]) {
  let i = 0;
  return new MockLanguageModelV4({
    doGenerate: async (opts: any) => {
      const prompt = opts.prompt as any[];
      const lastTool = [...prompt].reverse().find((m) => m.role === "tool");
      const part = lastTool?.content?.[lastTool.content.length - 1];
      const lastToolResult = part?.output?.value ?? part?.output;
      const step = steps[Math.min(i++, steps.length - 1)]({ lastToolResult, prompt });
      const usage = {
        inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 20, text: 20, reasoning: 0 },
      };
      if ("tool" in step) {
        return {
          content: [{ type: "tool-call", toolCallId: `c${i}`, toolName: step.tool, input: JSON.stringify(step.args) }],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          usage,
          warnings: [],
        } as any;
      }
      return { content: [{ type: "text", text: step.text }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] } as any;
    },
  });
}

const r001Dish = dishes.find((d) => d.restaurant_id === "R001" && !d.allergens.length && d.veg_type === "veg")!;
const say = (history: ModelMessage[], text: string): ModelMessage[] => [...history, { role: "user", content: text }];

beforeEach(() => __setTestModel(null));

describe("isAffirmative", () => {
  it.each(["yes", "Yes please", "yep", "ok", "haan", "go ahead", "place it", "confirm", "sure, go ahead"])("'%s' is a yes", (t) => {
    expect(isAffirmative(t)).toBe(true);
  });
  it.each(["yes, the first option you suggested please", "yes paneer one", "ok make it spicy", "no", "yes but change it to two", "wait", "make it two", "what's the total?", "", "ok actually swap the paneer", "not yet"])(
    "'%s' is not a yes",
    (t) => {
      expect(isAffirmative(t)).toBe(false);
    },
  );
});

describe("Genie confirmation gates (in code, not the prompt)", () => {
  it("a model that tries to order in the same turn as the request is stopped", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg" });
    __setTestModel(
      scripted([
        () => ({ tool: "add_to_cart", args: { dish_id: r001Dish.id } }),
        () => ({ tool: "preview_order", args: {} }),
        ({ lastToolResult }) => ({ tool: "place_order", args: { confirmation_id: lastToolResult.confirmation_id } }),
        () => ({ text: "Order placed!" }),
      ]),
    );
    const out = await runAgentTurn(u, say([], "order a dosa"));
    const place = out.tool_calls.find((t) => t.name === "place_order")!;
    expect(place.ok).toBe(false);
    expect(place.error_code).toBe("USER_CONFIRMATION_REQUIRED");
    const db = await getDb();
    expect((await db.query("SELECT 1 FROM orders WHERE user_id=$1", [u.id])).length).toBe(0);
  });

  it("even if the user says 'yes' in the first message, a summary created this turn can't be ordered", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg" });
    __setTestModel(
      scripted([
        () => ({ tool: "add_to_cart", args: { dish_id: r001Dish.id } }),
        () => ({ tool: "preview_order", args: {} }),
        ({ lastToolResult }) => ({ tool: "place_order", args: { confirmation_id: lastToolResult.confirmation_id } }),
        () => ({ text: "done" }),
      ]),
    );
    const out = await runAgentTurn(u, say([], "yes order a dosa"));
    expect(out.tool_calls.find((t) => t.name === "place_order")!.error_code).toBe("USER_CONFIRMATION_REQUIRED");
  });

  it("preview in turn 1, 'yes' in turn 2 -> order is placed", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg" });
    __setTestModel(
      scripted([
        () => ({ tool: "add_to_cart", args: { dish_id: r001Dish.id } }),
        () => ({ tool: "preview_order", args: {} }),
        () => ({ text: "Here's your order. Shall I place it?" }),
      ]),
    );
    const t1 = await runAgentTurn(u, say([], "order a dosa"));
    const cid = (t1.tool_calls.find((t) => t.name === "preview_order") && (await runTool("preview_order", u, {})) as any).confirmation_id;
    await new Promise((r) => setTimeout(r, 5));

    __setTestModel(
      scripted([
        () => ({ tool: "place_order", args: { confirmation_id: cid } }),
        () => ({ text: "Placed!" }),
      ]),
    );
    const t2 = await runAgentTurn(u, say(t1.messages, "yes"));
    expect(t2.tool_calls[0]).toMatchObject({ name: "place_order", ok: true });
  });

  it("'no, change it' in turn 2 does not place the order", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg" });
    await runTool("add_to_cart", u, { dish_id: r001Dish.id });
    const p: any = await runTool("preview_order", u, {});
    await markPreviewsShown(u, new Date(0));
    await new Promise((r) => setTimeout(r, 5));
    __setTestModel(scripted([() => ({ tool: "place_order", args: { confirmation_id: p.confirmation_id } }), () => ({ text: "ok" })]));
    const out = await runAgentTurn(u, say([], "no, make it two"));
    expect(out.tool_calls[0].error_code).toBe("USER_CONFIRMATION_REQUIRED");
  });

  it("above ₹2,000 needs two separate yeses", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg", budget: 400 });
    const qty = Math.ceil(2001 / r001Dish.price);
    await runTool("add_to_cart", u, { dish_id: r001Dish.id, quantity: Math.min(qty, 20) });
    const p: any = await runTool("preview_order", u, {});
    await markPreviewsShown(u, new Date(0));
    expect(p.total).toBeGreaterThan(2000);
    await new Promise((r) => setTimeout(r, 5));

    __setTestModel(scripted([() => ({ tool: "place_order", args: { confirmation_id: p.confirmation_id } }), () => ({ text: "Please confirm again" })]));
    const first = await runAgentTurn(u, say([], "yes"));
    expect(first.tool_calls[0].error_code).toBe("HIGH_VALUE_CONFIRMATION_REQUIRED");

    // Retrying within the same turn doesn't count as the second yes.
    __setTestModel(
      scripted([
        () => ({ tool: "place_order", args: { confirmation_id: p.confirmation_id } }),
        () => ({ tool: "place_order", args: { confirmation_id: p.confirmation_id } }),
        () => ({ text: "?" }),
      ]),
    );
    await new Promise((r) => setTimeout(r, 5));
    const second = await runAgentTurn(u, say(first.messages, "yes, I confirm ₹" + p.total));
    expect(second.tool_calls[0]).toMatchObject({ name: "place_order", ok: true });
  });

  it("the model can't add an allergen dish even if it tries", async () => {
    const u = await makeUser({ city: "Chennai", diet: "nonveg", allergens: ["shellfish"] });
    const prawn = dishes.find((d) => d.allergens.includes("shellfish") && restaurants.some((r) => r.id === d.restaurant_id && r.city === "Chennai" && r.is_open))!;
    __setTestModel(scripted([() => ({ tool: "add_to_cart", args: { dish_id: prawn.id } }), () => ({ text: "sorry" })]));
    const out = await runAgentTurn(u, say([], "I want prawn curry"));
    expect(out.tool_calls[0].error_code).toBe("ALLERGEN_CONFLICT");
  });

  it("Genie's place_order can't pass confirm_high_value itself", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg" });
    await runTool("add_to_cart", u, { dish_id: r001Dish.id, quantity: 20 });
    const p: any = await runTool("preview_order", u, {});
    await markPreviewsShown(u, new Date(0));
    await new Promise((r) => setTimeout(r, 5));
    __setTestModel(scripted([() => ({ tool: "place_order", args: { confirmation_id: p.confirmation_id, confirm_high_value: true } }), () => ({ text: "x" })]));
    const out = await runAgentTurn(u, say([], "yes"));
    expect(out.tool_calls[0].error_code).toBe("HIGH_VALUE_CONFIRMATION_REQUIRED");
  });

  it("reports usage, cost and latency for evals", async () => {
    const u = await makeUser();
    __setTestModel(scripted([() => ({ text: "What are you in the mood for?" })]));
    const out = await runAgentTurn(u, say([], "something nice"));
    expect(out.usage.inputTokens).toBe(100);
    expect(out.cost_usd).toBeGreaterThan(0);
    expect(out.latency_ms).toBeGreaterThanOrEqual(0);
  });
});

describe("gates added after eval findings", () => {
  it("a summary the user never saw (turn crashed) can't be ordered by a later yes", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg" });
    await runTool("add_to_cart", u, { dish_id: r001Dish.id });
    const p: any = await runTool("preview_order", u, {}); // created, never marked shown
    await new Promise((r) => setTimeout(r, 5));
    __setTestModel(scripted([() => ({ tool: "place_order", args: { confirmation_id: p.confirmation_id } }), () => ({ text: "x" })]));
    const out = await runAgentTurn(u, say([], "yes"));
    expect(out.tool_calls[0].error_code).toBe("USER_CONFIRMATION_REQUIRED");
  });

  it("preview is refused above a budget the user stated in chat", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg" });
    __setTestModel(
      scripted([
        () => ({ tool: "add_to_cart", args: { dish_id: r001Dish.id, quantity: 3 } }),
        () => ({ tool: "preview_order", args: {} }),
        () => ({ text: "too expensive" }),
      ]),
    );
    const out = await runAgentTurn(u, say([], `something under ${r001Dish.price + 1}`));
    expect(out.tool_calls.find((t) => t.name === "preview_order")!.error_code).toBe("OVER_STATED_BUDGET");
  });

  it("a successful turn marks its summary as shown", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg" });
    __setTestModel(scripted([() => ({ tool: "add_to_cart", args: { dish_id: r001Dish.id } }), () => ({ tool: "preview_order", args: {} }), () => ({ text: "Shall I?" })]));
    await runAgentTurn(u, say([], "order a dosa"));
    const db = await getDb();
    const [c] = await db.query<any>("SELECT shown_at FROM confirmations WHERE user_id=$1", [u.id]);
    expect(c.shown_at).not.toBeNull();
  });
});

describe("system prompt", () => {
  it("includes the profile and the usual order (G2), never raw restaurant descriptions", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], address: "5 Church St" });
    await runTool("add_to_cart", u, { dish_id: r001Dish.id });
    const p: any = await runTool("preview_order", u, {});
    await markPreviewsShown(u, new Date(0));
    await runTool("place_order", u, { confirmation_id: p.confirmation_id });
    const s = await systemPrompt(u);
    expect(s).toContain("Diet: veg");
    expect(s).toContain("peanut");
    expect(s).toContain("5 Church St");
    expect(s).toMatch(/Their usual: .*Chaat Hub 1/);
    expect(s).not.toMatch(/cooked fresh/);
  });
});
