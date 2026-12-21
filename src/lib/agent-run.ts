import { generateText, stepCountIs, type LanguageModel, type ModelMessage } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import type { User } from "./auth";
import { buildTools, estimateCostUSD, modelId, statedBudget, systemPrompt, trimHistory, turnPolicy, type ToolTrace } from "./agent";
import { markPreviewsShown } from "./commerce";

export const MAX_STEPS = 10;

let testModel: LanguageModel | null = null;
/** Tests inject a scripted model; production uses Gemini. */
export function __setTestModel(m: LanguageModel | null) {
  testModel = m;
}

/** Checks the key's shape without ever revealing it. */
export function llmKeyStatus(): { configured: boolean; looks_valid: boolean; length: number; problem?: string } {
  const raw = process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? "";
  const k = raw.trim();
  if (!k) return { configured: false, looks_valid: false, length: 0, problem: "not set" };
  if (/[^\x21-\x7e]/.test(k)) return { configured: true, looks_valid: false, length: k.length, problem: "contains spaces, line breaks or non-ASCII characters (paste only the key itself)" };
  if (k.length < 20 || k.length > 100) return { configured: true, looks_valid: false, length: k.length, problem: "unexpected length for a Gemini API key" };
  return { configured: true, looks_valid: true, length: k.length };
}

export function getModel(): LanguageModel {
  if (testModel) return testModel;
  const chain = modelChain();
  if (!chain.length) {
    const st = llmKeyStatus();
    if (!st.configured) throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is not set");
    throw new Error(`GOOGLE_GENERATIVE_AI_API_KEY is malformed: ${st.problem}`);
  }
  return withFallback(chain);
}

/** Every usable model, in order. LLM_ORDER picks which provider goes first (default "gemini,groq"). */
export function modelChain(): LanguageModelV4[] {
  const order = (process.env.LLM_ORDER ?? "gemini,groq").split(",").map((s) => s.trim().toLowerCase());
  const byProvider: Record<string, () => LanguageModelV4[]> = {
    gemini: () => {
      if (!llmKeyStatus().looks_valid) return [];
      const google = createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY!.trim() });
      const ids = [modelId(), ...fallbackModelIds().filter((m) => m !== modelId())];
      return ids.map((id) => google(id) as unknown as LanguageModelV4);
    },
    groq: () => {
      const key = process.env.GROQ_API_KEY?.trim();
      if (!key || /[^\x21-\x7e]/.test(key)) return [];
      const groq = createGroq({ apiKey: key });
      return groqModelIds().map((id) => groq(id) as unknown as LanguageModelV4);
    },
  };
  return order.flatMap((p) => byProvider[p]?.() ?? []);
}

export function groqModelIds() {
  return (process.env.GROQ_MODELS ?? "openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b").split(",").map((s) => s.trim()).filter(Boolean);
}

export function fallbackModelIds() {
  return (process.env.GEMINI_FALLBACK_MODELS ?? "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.6-flash")
    .split(",").map((s) => s.trim()).filter(Boolean);
}

/** Overload, rate-limit and unavailable errors are worth retrying on another model; bad requests aren't. */
export function isTransient(e: unknown): boolean {
  const err = e as { statusCode?: number; message?: string; isRetryable?: boolean };
  const msg = String(err?.message ?? "");
  return err?.statusCode === 429 || err?.statusCode === 503 || err?.statusCode === 500 || err?.statusCode === 404 ||
    /high demand|overloaded|unavailable|rate limit|quota|resource.?exhausted|not found|try again|tool call validation failed|failed_generation|failed to call a function/i.test(msg);
}

/**
 * One model that tries Gemini models in order. If the primary is overloaded (Gemini returns
 * "high demand" under load), the same request goes to the next model instead of failing the user.
 */
// Circuit breaker: a model that just said "overloaded" or "quota exceeded" is skipped for a
// while, so later steps don't pay for the same failure again. Per server instance.
const cooldownUntil = new Map<string, number>();
export function __resetCooldowns() {
  cooldownUntil.clear();
}

export function withFallback(models: LanguageModelV4[]): LanguageModel {
  const [first] = models;
  const tryEach = async <T>(fn: (m: LanguageModelV4) => PromiseLike<T>): Promise<T> => {
    let last: unknown;
    const now = Date.now();
    const ready = models.filter((m) => (cooldownUntil.get(m.modelId) ?? 0) <= now);
    const order = ready.length ? [...ready, ...models.filter((m) => !ready.includes(m))] : models;
    for (const m of order) {
      try {
        return await fn(m);
      } catch (e) {
        last = e;
        if (!isTransient(e)) throw e;
        const quota = /quota|exhausted|billing/i.test(String((e as Error).message));
        cooldownUntil.set(m.modelId, Date.now() + (quota ? 10 * 60_000 : 2 * 60_000));
        console.warn(`[llm] ${m.modelId} failed (${String((e as Error).message).slice(0, 80)}); trying next model`);
      }
    }
    throw last;
  };
  const model: LanguageModelV4 = {
    specificationVersion: "v4",
    provider: first.provider,
    modelId: first.modelId,
    supportedUrls: first.supportedUrls,
    doGenerate: (opts) => tryEach((m) => m.doGenerate(opts)),
    doStream: (opts) => tryEach((m) => m.doStream(opts)),
  };
  return model as unknown as LanguageModel;
}

export function userTexts(messages: ModelMessage[]): string[] {
  return messages
    .filter((m) => m.role === "user")
    .map((m) => (typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join(" ")));
}

export function lastUserText(messages: ModelMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    return m.content.map((p) => (p.type === "text" ? p.text : "")).join(" ");
  }
  return "";
}

/** One non-streaming agent turn. Used by /api/agent (evals, scripts). The UI uses the streaming route. */
export async function runAgentTurn(user: User, history: ModelMessage[]) {
  const started = new Date();
  const trace: ToolTrace[] = [];
  const messages = trimHistory(history);
  const last = lastUserText(messages);
  const policy = await turnPolicy(user, last, messages.length > 1, started);
  const result = await generateText({
    model: getModel(),
    system: (await systemPrompt(user)) + (policy.note ? `\n\nTHIS TURN: ${policy.note}` : ""),
    messages,
    tools: buildTools({ user, lastUserText: last, requestStartedAt: started, statedBudget: statedBudget(userTexts(messages)) }, trace),
    ...(policy.activeTools ? { activeTools: policy.activeTools as never } : {}),
    stopWhen: stepCountIs(MAX_STEPS),
    temperature: 0.2,
    maxRetries: 0, // withFallback moves to the next model instead of retrying an overloaded one
  });
  await markPreviewsShown(user, started); // the reply is going back to the user now
  const usage = { inputTokens: result.totalUsage.inputTokens ?? 0, outputTokens: result.totalUsage.outputTokens ?? 0 };
  return {
    text: result.text,
    messages: [...history, ...result.response.messages],
    tool_calls: trace,
    usage,
    cost_usd: estimateCostUSD(usage),
    latency_ms: Date.now() - started.getTime(),
    model: modelId(),
  };
}
