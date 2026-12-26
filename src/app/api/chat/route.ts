import { convertToModelMessages, stepCountIs, streamText, type UIMessage } from "ai";
import { requireUser } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { buildTools, estimateCostUSD, systemPrompt, trimHistory, turnPolicy, type ToolTrace } from "@/lib/agent";
import { getModel, lastUserText, MAX_STEPS, REQUIRE_TOOL_FIRST, TURN_DEADLINE_MS, userTexts } from "@/lib/agent-run";
import { statedBudget } from "@/lib/agent";
import { markPreviewsShown } from "@/lib/commerce";
import { rateLimit } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 120;

// Streaming Genie chat for the web app (G1): text streams as it's written and every
// tool call shows up in the UI as it starts and finishes.
export const POST = route(async (req) => {
  const user = await requireUser(req);
  const rl = rateLimit(`agent:${user.id}`, 30, 5 * 60_000);
  if (!rl.ok) return json({ error: { code: "RATE_LIMITED", message: `Too many messages. Try again in ${rl.retryAfterSec}s.` } }, 429);
  const b = await body<{ messages?: UIMessage[] }>(req);
  if (!Array.isArray(b.messages) || !b.messages.length) return json({ error: { code: "BAD_REQUEST", message: "messages required" } }, 400);
  b.messages = b.messages.filter((m) => m && (m.role === "user" || m.role === "assistant")).slice(-40);

  const started = new Date();
  const trace: ToolTrace[] = [];
  const messages = trimHistory(await convertToModelMessages(b.messages.map(({ id: _id, ...m }) => m)));
  const last = lastUserText(messages);
  const policy = await turnPolicy(user, last, messages.length > 1, started);
  const result = streamText({
    model: getModel(),
    system: (await systemPrompt(user)) + (policy.note ? `\n\nTHIS TURN: ${policy.note}` : ""),
    messages,
    tools: buildTools({ user, lastUserText: last, requestStartedAt: started, statedBudget: statedBudget(userTexts(messages)) }, trace),
    ...(policy.activeTools ? { activeTools: policy.activeTools as never } : {}),
    ...(policy.cartGrounded ? { providerOptions: REQUIRE_TOOL_FIRST as never } : {}),
    stopWhen: stepCountIs(MAX_STEPS),
    temperature: 0.2,
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(TURN_DEADLINE_MS),
    onFinish: async ({ totalUsage }) => {
      await markPreviewsShown(user, started).catch(() => {}); // the summary has been streamed to the user
      console.log(
        JSON.stringify({
          event: "genie_turn",
          user: user.id,
          ms: Date.now() - started.getTime(),
          tools: trace.map((t) => `${t.name}:${t.ok ? "ok" : t.error_code}`),
          usage: totalUsage,
          cost_usd: estimateCostUSD({ inputTokens: totalUsage.inputTokens, outputTokens: totalUsage.outputTokens }),
        }),
      );
    },
  });
  return result.toUIMessageStreamResponse({
    onError: (e) => {
      console.error("[chat]", e);
      return "Genie hit a snag talking to the model. Please try again.";
    },
  });
});
