import { issueToken, sessionCookie, verifyPassword } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";

export const POST = route(async (req) => {
  if (!rateLimit(`login:${clientIp(req)}`, 20, 60_000).ok) return json({ error: { code: "RATE_LIMITED", message: "Too many attempts. Wait a minute." } }, 429);
  const b = await body<any>(req);
  const user = await verifyPassword(String(b.email ?? ""), String(b.password ?? ""));
  const token = await issueToken(user.id);
  return json({ user, token }, 200, { "set-cookie": sessionCookie(token) });
});
