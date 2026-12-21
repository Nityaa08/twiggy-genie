import { issueToken, sessionCookie, verifyPassword } from "@/lib/auth";
import { body, json, route } from "@/lib/http";

export const POST = route(async (req) => {
  const b = await body<any>(req);
  const user = await verifyPassword(String(b.email ?? ""), String(b.password ?? ""));
  const token = await issueToken(user.id);
  return json({ user, token }, 200, { "set-cookie": sessionCookie(token) });
});
