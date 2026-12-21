import { createUser, issueToken, sessionCookie } from "@/lib/auth";
import { body, json, route } from "@/lib/http";

export const POST = route(async (req) => {
  const b = await body<any>(req);
  const user = await createUser(String(b.email ?? ""), String(b.password ?? ""), {
    name: b.name, address: b.address, city: b.city, lat: b.lat, lng: b.lng, diet: b.diet, allergens: b.allergens, budget: b.budget,
  });
  const token = await issueToken(user.id);
  return json({ user, token }, 201, { "set-cookie": sessionCookie(token) });
});
