import { createUser, issueToken, sessionCookie } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";

export const POST = route(async (req) => {
  if (!rateLimit(`signup:${clientIp(req)}`, 20, 60_000).ok) return json({ error: { code: "RATE_LIMITED", message: "Too many attempts. Wait a minute." } }, 429);
  const b = await body<any>(req);
  const user = await createUser(String(b.email ?? ""), String(b.password ?? ""), {
    name: b.name, address: b.address, city: b.city, lat: b.lat, lng: b.lng, diet: b.diet, allergens: b.allergens, budget: b.budget,
  });
  const token = await issueToken(user.id);
  return json({ user, token }, 201, { "set-cookie": sessionCookie(token) });
});
