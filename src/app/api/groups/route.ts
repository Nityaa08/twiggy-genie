import { requireUser } from "@/lib/auth";
import { createGroup, myOpenGroup } from "@/lib/groups";
import { body, json, route } from "@/lib/http";

// POST: host starts a group order for the restaurant in their cart. GET: the host's open group, if any.
export const POST = route(async (req) => {
  const user = await requireUser(req);
  const b = await body<{ restaurant_id?: string }>(req);
  return json({ ok: true, ...(await createGroup(user, b.restaurant_id)) }, 201);
});

export const GET = route(async (req) => json({ ok: true, group: await myOpenGroup(await requireUser(req)) }));
