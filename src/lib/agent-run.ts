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
  // Each provider's best model first, then the smaller ones. When Groq rate-limits gpt-oss-120b,
  // the next try is Gemini's main model, not Groq's smallest one (seen live on 26 Dec: a small
  // fallback model answered follow-ups as if the conversation had just started).
  const lists = order.map((p) => byProvider[p]?.() ?? []).filter((l) => l.length);
  return [...lists.map((l) => l[0]), ...lists.flatMap((l) => l.slice(1))];
}

/** Set on a call's providerOptions to make the turn's first step call a tool, whichever model answers. */
export const REQUIRE_TOOL_FIRST = { twiggy: { requireToolFirst: true } } as const;

// The first step of a turn is one whose prompt has no tool results after the latest user message.
function isFirstStep(prompt: { role: string }[]): boolean {
  for (let i = prompt.length - 1; i >= 0; i--) {
    if (prompt[i].role === "tool") return false;
    if (prompt[i].role === "user") return true;
  }
  return true;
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

/** How long one model gets to answer one step before we move on to the next model. */
export const MODEL_CALL_TIMEOUT_MS = Number(process.env.MODEL_CALL_TIMEOUT_MS ?? 25_000);
/** A whole Genie turn stops here, safely under Vercel's 120 s function limit, and returns MODEL_BUSY. */
export const TURN_DEADLINE_MS = 95_000;

class ModelTimeout extends Error {
  constructor(id: string) {
    super(`model ${id} timed out after ${MODEL_CALL_TIMEOUT_MS} ms; try again`);
    this.name = "ModelTimeout";
  }
}

/** Runs one model call with its own time limit, still honouring the caller's abort signal. */
async function withTimeout<T>(
  m: LanguageModelV4,
  outer: AbortSignal | undefined,
  call: (signal: AbortSignal) => PromiseLike<T>,
): Promise<T> {
  if (outer?.aborted) throw outer.reason ?? new Error("aborted");
  const ctrl = new AbortController();
  const onOuter = () => ctrl.abort(outer?.reason);
  outer?.addEventListener("abort", onOuter, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const e = new ModelTimeout(m.modelId);
      ctrl.abort(e);
      reject(e);
    }, MODEL_CALL_TIMEOUT_MS);
  });
  try {
    // For streams this limit covers getting the stream started, not reading all of it.
    return await Promise.race([Promise.resolve(call(ctrl.signal)), timedOut]);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuter);
  }
}

// We ask the provider for toolChoice "required" ourselves, so the SDK doesn't turn a stray text
// answer into a hard error. Providers (Groq, Gemini) honour it, so in practice the model calls a tool.
type CallOpts = Parameters<LanguageModelV4["doGenerate"]>[0];
function forceTool(opts: CallOpts): CallOpts {
  const want = (opts.providerOptions as { twiggy?: { requireToolFirst?: boolean } } | undefined)?.twiggy?.requireToolFirst;
  if (!want || !opts.tools?.length || !isFirstStep(opts.prompt as { role: string }[])) return opts;
  return { ...opts, toolChoice: { type: "required" } };
}

export function withFallback(models: LanguageModelV4[]): LanguageModel {
  const [first] = models;
  const tryEach = async <T>(outer: AbortSignal | undefined, fn: (m: LanguageModelV4, signal: AbortSignal) => PromiseLike<T>): Promise<T> => {
    let last: unknown;
    const now = Date.now();
    const ready = models.filter((m) => (cooldownUntil.get(m.modelId) ?? 0) <= now);
    const order = ready.length ? [...ready, ...models.filter((m) => !ready.includes(m))] : models;
    for (const m of order) {
      if (outer?.aborted) break; // the turn's deadline passed: stop instead of trying more models
      try {
        return await withTimeout(m, outer, (signal) => fn(m, signal));
      } catch (e) {
        last = e;
        if (outer?.aborted) break;
        if (!isTransient(e) && !(e instanceof ModelTimeout)) throw e;
        const quota = /quota|exhausted|billing/i.test(String((e as Error).message));
        cooldownUntil.set(m.modelId, Date.now() + (quota ? 10 * 60_000 : 2 * 60_000));
        console.warn(`[llm] ${m.modelId} failed (${String((e as Error).message).slice(0, 80)}); trying next model`);
      }
    }
    if (outer?.aborted) throw new Error("model unavailable: the turn ran out of time (overloaded); try again");
    throw last;
  };
  const model: LanguageModelV4 = {
    specificationVersion: "v4",
    provider: first.provider,
    modelId: first.modelId,
    supportedUrls: first.supportedUrls,
    doGenerate: (opts) => tryEach(opts.abortSignal, (m, abortSignal) => m.doGenerate({ ...forceTool(opts), abortSignal })),
    doStream: (opts) => tryEach(opts.abortSignal, (m, abortSignal) => m.doStream({ ...forceTool(opts), abortSignal })),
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
    ...(policy.cartGrounded ? { providerOptions: REQUIRE_TOOL_FIRST as never } : {}),
    stopWhen: stepCountIs(MAX_STEPS),
    temperature: 0.2,
    maxRetries: 0, // withFallback moves to the next model instead of retrying an overloaded one
    abortSignal: AbortSignal.timeout(TURN_DEADLINE_MS),
  }).catch((e) => {
    // A turn cut off by its deadline is "busy, try again", not a server error.
    if ((e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError") throw new Error("model overloaded: the turn ran out of time; try again");
    throw e;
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
    // Which ask-vs-act rule the code applied to this turn, for evals and debugging.
    policy: policy.cartGrounded ? "cart_grounded" : policy.activeTools?.length === 0 ? "ask_first" : policy.activeTools ? "place_only" : null,
  };
}
