import { AuthError, requireUser, type User } from "./auth";
import { ToolError } from "./errors";
import { runTool, type ToolName } from "./tools";

export function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
}

/** Wraps a route handler: turns auth/validation errors into clean JSON responses. */
export function route<C = unknown>(fn: (req: Request, ctx: C) => Promise<Response>) {
  return async (req: Request, ctx: C) => {
    try {
      return await fn(req, ctx);
    } catch (e) {
      if (e instanceof AuthError) return json({ error: { code: e.status === 401 ? "UNAUTHORIZED" : "BAD_REQUEST", message: e.message } }, e.status);
      if (e instanceof ToolError) return json({ error: { code: e.code, message: e.message } }, e.code === "NOT_FOUND" ? 404 : 400);
      if (e instanceof SyntaxError) return json({ error: { code: "BAD_REQUEST", message: "Body must be valid JSON." } }, 400);
      const msg = (e as Error)?.message ?? "";
      if (/high demand|overloaded|RetryError|rate limit|quota|no longer available|exhausted/i.test(msg) || (e as { name?: string })?.name === "AI_RetryError") {
        console.error("[route] model unavailable:", msg.slice(0, 200));
        return json({ error: { code: "MODEL_BUSY", message: "The AI model is busy right now. Please try again in a moment." } }, 503, { "retry-after": "5" });
      }
      if (msg.includes("GOOGLE_GENERATIVE_AI_API_KEY")) {
        console.error("[route]", msg);
        return json({ error: { code: "LLM_NOT_CONFIGURED", message: "Genie's AI model isn't configured correctly on this server." } }, 503);
      }
      if (/Unknown diet|Twiggy delivers in/.test(msg)) return json({ error: { code: "BAD_REQUEST", message: msg } }, 400);
      console.error("[route]", e);
      return json({ error: { code: "INTERNAL", message: "Internal error" } }, 500);
    }
  };
}

export async function body<T = Record<string, unknown>>(req: Request): Promise<T> {
  const text = await req.text();
  if (text.length > 20_000) throw new AuthError("Body too large.", 400);
  return (text ? JSON.parse(text) : {}) as T;
}

/** REST endpoints reuse the tool registry, so REST, MCP and Genie share every rule. */
export function toolRoute(name: ToolName, args: (req: Request, ctx: any, user: User) => Promise<unknown> | unknown) {
  return route(async (req, ctx) => {
    const user = await requireUser(req);
    const r = await runTool(name, user, await args(req, ctx, user));
    if (r.ok) return json(r);
    const status = r.error.code === "NOT_FOUND" ? 404 : r.error.code === "INTERNAL" ? 500 : r.error.code === "BAD_REQUEST" ? 400 : 409;
    return json(r, status);
  });
}
