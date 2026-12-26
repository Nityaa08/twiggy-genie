import { describe, expect, it } from "vitest";
import { generateText, tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { z } from "zod";
import { modelChain, REQUIRE_TOOL_FIRST, withFallback } from "@/lib/agent-run";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

describe("cart follow-ups: the first step must call a tool, whichever model answers", () => {
  it("asks the provider for toolChoice required on the first step only", async () => {
    const seen: unknown[] = [];
    const m = new MockLanguageModelV4({
      doGenerate: async (opts: any) => {
        seen.push(opts.toolChoice);
        return (seen.length === 1
          ? { content: [{ type: "tool-call", toolCallId: "1", toolName: "view_cart", input: "{}" }], finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage, warnings: [] }
          : { content: [{ type: "text", text: "1x Kadai Paneer, ₹272" }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] }) as any;
      },
    });
    const r = await generateText({
      model: withFallback([m]),
      prompt: "haan par 2 kar do",
      tools: { view_cart: tool({ inputSchema: z.object({}), execute: async () => ({ total: 272 }) }) },
      stopWhen: () => seen.length >= 2,
      providerOptions: REQUIRE_TOOL_FIRST as never,
      maxRetries: 0,
    });
    expect(seen[0]).toEqual({ type: "required" });
    expect(seen[1]).not.toEqual({ type: "required" });
    expect(r.text).toContain("₹272");
  });

  it("leaves other turns alone", async () => {
    let choice: unknown = "unset";
    const m = new MockLanguageModelV4({
      doGenerate: async (opts: any) => {
        choice = opts.toolChoice;
        return { content: [{ type: "text", text: "hi" }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] } as any;
      },
    });
    await generateText({ model: withFallback([m]), prompt: "hi", tools: { view_cart: tool({ inputSchema: z.object({}), execute: async () => ({}) }) }, maxRetries: 0 });
    expect(choice).not.toEqual({ type: "required" });
  });
});

describe("model order", () => {
  it("tries each provider's main model before any smaller fallback", () => {
    const env = { ...process.env };
    Object.assign(process.env, {
      LLM_ORDER: "groq,gemini", GROQ_API_KEY: "gsk_test_key_123456", GOOGLE_GENERATIVE_AI_API_KEY: "AIzaTestKeyTestKeyTestKeyTestKey123",
      GROQ_MODELS: "openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b", GEMINI_MODEL: "gemini-3.5-flash",
    });
    const ids = modelChain().map((m) => m.modelId);
    process.env = env;
    expect(ids.slice(0, 2)).toEqual(["openai/gpt-oss-120b", "gemini-3.5-flash"]);
    expect(ids.indexOf("qwen/qwen3.8-27b")).toBeGreaterThan(ids.indexOf("gemini-3.5-flash"));
  });
});
