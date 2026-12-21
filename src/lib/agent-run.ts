import { generateText, stepCountIs, type LanguageModel, type ModelMessage } from "ai";
import { google } from "@ai-sdk/google";
import type { User } from "./auth";
import { buildTools, estimateCostUSD, modelId, systemPrompt, trimHistory, type ToolTrace } from "./agent";

export const MAX_STEPS = 10;

let testModel: LanguageModel | null = null;
/** Tests inject a scripted model; production uses Gemini. */
export function __setTestModel(m: LanguageModel | null) {
  testModel = m;
}

export function getModel(): LanguageModel {
  if (testModel) return testModel;
  if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is not set");
  return google(modelId());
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
