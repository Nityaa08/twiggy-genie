import { describe, expect, it } from "vitest";
import { generateText } from "ai";
import { MockLanguageModelV4 } from "ai/test";

// Short limit for the test; production uses 25 s per model call.
process.env.MODEL_CALL_TIMEOUT_MS = "200";
const { withFallback, __resetCooldowns } = await import("@/lib/agent-run");

const answer = (id: string) =>
  new MockLanguageModelV4({
    modelId: id,
    doGenerate: async () => ({
      content: [{ type: "text", text: id }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
      warnings: [],
    }) as any,
  });
// Never answers, like the Gemini call that hung for two minutes in production on 26 Dec.
const hangs = (id: string) =>
  new MockLanguageModelV4({ modelId: id, doGenerate: () => new Promise(() => {}) as any });

describe("a model that hangs", () => {
  it("is abandoned after the per-call limit and the next model answers", async () => {
    __resetCooldowns();
    const t0 = Date.now();
    const r = await generateText({ model: withFallback([hangs("slow"), answer("backup")]), prompt: "hi", maxRetries: 0 });
    expect(r.text).toBe("backup");
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("is skipped on the next request while it cools down", async () => {
    const t0 = Date.now();
    const r = await generateText({ model: withFallback([hangs("slow"), answer("backup")]), prompt: "hi", maxRetries: 0 });
    expect(r.text).toBe("backup");
    expect(Date.now() - t0).toBeLessThan(150);
  });

  it("stops trying models once the turn's deadline has passed", async () => {
    __resetCooldowns();
    await expect(
      generateText({ model: withFallback([hangs("a"), hangs("b"), hangs("c")]), prompt: "hi", maxRetries: 0, abortSignal: AbortSignal.timeout(300) }),
    ).rejects.toThrow();
  });
});
