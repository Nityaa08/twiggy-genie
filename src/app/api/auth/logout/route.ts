import { revokeToken, SESSION_COOKIE, tokenFromRequest } from "@/lib/auth";
import { json, route } from "@/lib/http";

export const POST = route(async (req) => {
  const t = tokenFromRequest(req);
  if (t) await revokeToken(t);
  return json({ ok: true }, 200, { "set-cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` });
});
