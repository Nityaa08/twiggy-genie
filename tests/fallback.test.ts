import { describe, expect, it } from "vitest";
import { generateText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { isTransient, withFallback } from "@/lib/agent-run";

const ok = (text: string) =>
  new MockLanguageModelV4({
    modelId: text,
    doGenerate: async () => ({
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
      warnings: [],
    }) as any,
  });
const busy = () =>
  new MockLanguageModelV4({
    modelId: "busy",
    doGenerate: async () => {
      throw Object.assign(new Error("This model is currently experiencing high demand."), { statusCode: 503 });
    },
  });
const bad = () =>
  new MockLanguageModelV4({
    modelId: "bad",
    doGenerate: async () => {
      throw Object.assign(new Error("Invalid argument: tools[0]"), { statusCode: 400 });
    },
  });

describe("model fallback", () => {
  it("moves to the next model when the first is overloaded", async () => {
    const r = await generateText({ model: withFallback([busy() as any, ok("second") as any]), prompt: "hi", maxRetries: 0 });
    expect(r.text).toBe("second");
  });
  it("doesn't hide real errors (bad request) behind fallbacks", async () => {
    await expect(generateText({ model: withFallback([bad() as any, ok("second") as any]), prompt: "hi", maxRetries: 0 })).rejects.toThrow(/Invalid argument/);
  });
  it("classifies transient errors", () => {
    expect(isTransient({ statusCode: 429 })).toBe(true);
    expect(isTransient({ message: "high demand" })).toBe(true);
    expect(isTransient({ statusCode: 400, message: "bad schema" })).toBe(false);
    expect(isTransient({ statusCode: 400, message: "Tool call validation failed: parameters for tool search_restaurants did not match schema" })).toBe(true);
  });
});
