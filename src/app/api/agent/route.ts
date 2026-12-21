import type { ModelMessage } from "ai";
import { requireUser } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { runAgentTurn } from "@/lib/agent-run";

export const runtime = "nodejs";
export const maxDuration = 120;

// Non-streaming Genie turn for scripts and the eval harness.
// POST { message: "text", messages?: ModelMessage[] }  ->  { text, messages, tool_calls, usage, cost_usd, latency_ms }
// Send the returned `messages` back with the next message to continue the conversation.
export const POST = route(async (req) => {
  const user = await requireUser(req);
  const b = await body<{ message?: string; messages?: ModelMessage[] }>(req);
  const text = String(b.message ?? "").slice(0, 2000);
  if (!text) return json({ error: { code: "BAD_REQUEST", message: "message is required" } }, 400);
  const history: ModelMessage[] = Array.isArray(b.messages) ? b.messages : [];
  const out = await runAgentTurn(user, [...history, { role: "user", content: text }]);
  return json(out);
});
