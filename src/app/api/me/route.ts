import { requireUser, updateProfile } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { listOrders, usualOrder } from "@/lib/commerce";

export const GET = route(async (req) => {
  const user = await requireUser(req);
  return json({ user, recent_orders: await listOrders(user), usual: await usualOrder(user) });
});

export const PUT = route(async (req) => {
  const user = await requireUser(req);
  const b = await body<any>(req);
  const merged = { ...user, ...b }; // partial updates allowed
  // New city without new coordinates: use the new city's centre, never the old city's point.
  if (b.city && b.city !== user.city && (b.lat === undefined || b.lng === undefined)) {
    merged.lat = undefined as never;
    merged.lng = undefined as never;
  }
  return json({ user: await updateProfile(user.id, merged) });
});
