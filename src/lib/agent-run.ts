import { generateText, stepCountIs, type LanguageModel, type ModelMessage } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { User } from "./auth";
import { buildTools, estimateCostUSD, modelId, systemPrompt, trimHistory, type ToolTrace } from "./agent";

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
  const st = llmKeyStatus();
  if (!st.configured) throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is not set");
  if (!st.looks_valid) throw new Error(`GOOGLE_GENERATIVE_AI_API_KEY is malformed: ${st.problem}`);
  return createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY!.trim() })(modelId());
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
  const result = await generateText({
    model: getModel(),
    system: await systemPrompt(user),
    messages,
    tools: buildTools({ user, lastUserText: lastUserText(messages), requestStartedAt: started }, trace),
    stopWhen: stepCountIs(MAX_STEPS),
    temperature: 0.2,
  });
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
