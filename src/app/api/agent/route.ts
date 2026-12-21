import type { ModelMessage } from "ai";
import { requireUser } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { runAgentTurn } from "@/lib/agent-run";
import { rateLimit } from "@/lib/ratelimit";

/** Client-sent history may only contain user, assistant and tool turns; never system text. */
function cleanHistory(raw: unknown): ModelMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((m): m is ModelMessage => !!m && typeof m === "object" && ["user", "assistant", "tool"].includes((m as any).role)).slice(-40);
}

export const runtime = "nodejs";
export const maxDuration = 120;

// Non-streaming Genie turn for scripts and the eval harness.
// POST { message: "text", messages?: ModelMessage[] }  ->  { text, messages, tool_calls, usage, cost_usd, latency_ms }
// Send the returned `messages` back with the next message to continue the conversation.
export const POST = route(async (req) => {
  const user = await requireUser(req);
  const rl = rateLimit(`agent:${user.id}`, 30, 5 * 60_000);
  if (!rl.ok) return json({ error: { code: "RATE_LIMITED", message: `Too many messages. Try again in ${rl.retryAfterSec}s.` } }, 429, { "retry-after": String(rl.retryAfterSec) });
  const b = await body<{ message?: string; messages?: ModelMessage[] }>(req);
  const text = String(b.message ?? "").slice(0, 2000);
  if (!text) return json({ error: { code: "BAD_REQUEST", message: "message is required" } }, 400);
  const history = cleanHistory(b.messages);
  const out = await runAgentTurn(user, [...history, { role: "user", content: text }]);
  return json(out);
});
