import { randomBytes } from "node:crypto";
import { createUser, issueToken } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";

// Required by the brief: creates a fresh user with this profile and returns a token
// that works as the MCP bearer token. Each call gets a brand-new, isolated user.
export const POST = route(async (req) => {
  const rl = rateLimit(`evaltoken:${clientIp(req)}`, 120, 60_000);
  if (!rl.ok) return json({ error: { code: "RATE_LIMITED", message: "Too many tokens requested. Slow down." } }, 429);
  const b = await body<any>(req);
  const email = `eval-${randomBytes(8).toString("hex")}@eval.twiggy.local`;
  const user = await createUser(email, randomBytes(24).toString("base64url"), {
    name: "Eval user",
    address: b.address,
    city: b.city ?? "Bengaluru",
    lat: b.lat,
    lng: b.lng,
    diet: b.diet ?? "veg",
    allergens: Array.isArray(b.allergens) ? b.allergens : [],
    budget: b.budget ?? 500,
  }, true);
  const token = await issueToken(user.id);
  return json({ token, user_id: user.id, profile: { diet: user.diet, allergens: user.allergens, city: user.city, budget: user.budget, address: user.address } });
});
