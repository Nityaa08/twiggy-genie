import { randomBytes } from "node:crypto";
import { getDb } from "./db";
import { getCatalog } from "./catalog";
import { ToolError } from "./errors";
import { addToCart, viewCart } from "./commerce";
import { checkDish, clip, normalizeAllergens, safeDescription } from "./safety";
import { getUser, type User } from "./auth";

// Group orders (bonus). The host starts a group for one restaurant and shares a link.
// Friends add dishes from the link without an account. Nothing is ever ordered from the
// link: the host pulls the items into their own cart, and from there the normal
// preview -> confirmation id -> place flow applies, with every guardrail.

export const GROUP_TTL_HOURS = 6;
export const MAX_GROUP_LINES = 40;

interface GroupRow {
  code: string;
  host_user_id: string;
  restaurant_id: string;
  status: "open" | "pulled";
  created_at: Date;
  expires_at: Date;
}

interface ItemRow {
  member: string;
  dish_id: string;
  qty: number;
  member_allergens: string[];
}

function cleanName(name: unknown): string {
  const n = String(name ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 30);
  if (!n) throw new ToolError("BAD_REQUEST", "Enter your name so the host knows what's yours.");
  return n;
}

async function loadGroup(code: string): Promise<GroupRow> {
  const db = await getDb();
  const c = String(code ?? "").trim();
  if (!/^[A-Za-z0-9_-]{6,32}$/.test(c)) throw new ToolError("NOT_FOUND", "No group order with that link.");
  const [g] = await db.query<GroupRow>(`SELECT * FROM group_orders WHERE code=$1`, [c]);
  if (!g) throw new ToolError("NOT_FOUND", "No group order with that link.");
  return g;
}

function assertOpen(g: GroupRow) {
  if (g.status !== "open") throw new ToolError("BAD_REQUEST", "The host has already taken this group order to checkout.");
  if (new Date(g.expires_at).getTime() <= Date.now()) throw new ToolError("BAD_REQUEST", "This group order link has expired.");
}

/** Host starts a group for the restaurant in their cart (or one they name). */
export async function createGroup(host: User, restaurantId?: string) {
  const cat = await getCatalog();
  let rid = restaurantId?.trim().toUpperCase();
  if (!rid) {
    const cart = await viewCart(host);
    rid = cart.restaurant?.restaurant_id;
  }
  if (!rid) throw new ToolError("CART_EMPTY", "Add a dish first (or pick a restaurant) so friends know where you're ordering from.");
  const r = cat.restaurants.get(rid);
  if (!r) throw new ToolError("NOT_FOUND", `No restaurant "${rid}".`);
  if (!r.is_open) throw new ToolError("RESTAURANT_CLOSED", `${r.name} is closed right now.`);
  if (r.city !== host.city) throw new ToolError("OUT_OF_DELIVERY_AREA", `${r.name} doesn't deliver to ${host.city}.`);
  const db = await getDb();
  const code = randomBytes(9).toString("base64url"); // 12 chars, unguessable: the link is the key
  await db.query(
    `INSERT INTO group_orders (code, host_user_id, restaurant_id, status, expires_at)
     VALUES ($1,$2,$3,'open', now() + ($4 || ' hours')::interval)`,
    [code, host.id, r.id, String(GROUP_TTL_HOURS)],
  );
  return { code, restaurant: { restaurant_id: r.id, name: r.name }, expires_in_hours: GROUP_TTL_HOURS };
}

/** What anyone with the link sees: the menu (marked against the host's diet and allergies) and who added what. */
export async function viewGroup(code: string) {
  const cat = await getCatalog();
  const g = await loadGroup(code);
  const host = await getUser(g.host_user_id);
  if (!host) throw new ToolError("NOT_FOUND", "No group order with that link.");
  const r = cat.restaurants.get(g.restaurant_id)!;
  const db = await getDb();
  const items = await db.query<ItemRow>(`SELECT member, dish_id, qty, member_allergens FROM group_items WHERE code=$1 ORDER BY added_at, member`, [g.code]);
  const lines = items.map((i) => {
    const d = cat.dishes.get(i.dish_id)!;
    return { member: i.member, dish_id: d.id, name: d.name, quantity: i.qty, unit_price: d.price, line_total: d.price * i.qty };
  });
  return {
    code: g.code,
    status: new Date(g.expires_at).getTime() <= Date.now() && g.status === "open" ? "expired" : g.status,
    host: host.name ? host.name.split(" ")[0] : "Your host",
    restaurant: { restaurant_id: r.id, name: r.name, cuisine: r.cuisine, is_open: r.is_open, description: safeDescription(r.description).description },
    house_rules: { diet: host.diet, allergens: host.allergens },
    menu: (cat.dishesByRestaurant.get(r.id) ?? []).map((d) => {
      const v = checkDish(d, host.diet, host.allergens);
      return { dish_id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, spice_level: d.spice_level, allergens: d.allergens, allowed: v.safe, why_not: v.reasons };
    }),
    lines,
    total: lines.reduce((s, l) => s + l.line_total, 0),
  };
}

/** A friend adds (or changes, or removes with quantity 0) their own dish. */
export async function addGroupItem(code: string, input: { name?: unknown; dish_id?: unknown; quantity?: unknown; allergens?: unknown }) {
  const cat = await getCatalog();
  const g = await loadGroup(code);
  assertOpen(g);
  const host = await getUser(g.host_user_id);
  if (!host) throw new ToolError("NOT_FOUND", "No group order with that link.");
  const member = cleanName(input.name);
  const d = cat.dishes.get(String(input.dish_id ?? "").trim().toUpperCase());
  if (!d || d.restaurant_id !== g.restaurant_id) throw new ToolError("NOT_FOUND", "That dish isn't on this restaurant's menu.");
  const qty = input.quantity === undefined ? 1 : Number(input.quantity);
  if (!Number.isInteger(qty) || qty < 0 || qty > 10) throw new ToolError("INVALID_QUANTITY", "Quantity must be a whole number from 0 to 10.");

  const db = await getDb();
  if (qty === 0) {
    await db.query(`DELETE FROM group_items WHERE code=$1 AND member=$2 AND dish_id=$3`, [g.code, member, d.id]);
    return viewGroup(code);
  }
  // The order is placed by, and delivered to, the host: the host's diet and allergies apply to
  // every dish. A friend's own allergies are checked on top.
  const memberAllergens = normalizeAllergens(Array.isArray(input.allergens) ? (input.allergens as string[]).slice(0, 10) : []);
  const v = checkDish(d, host.diet, [...host.allergens, ...memberAllergens]);
  if (!v.safe) {
    throw new ToolError(v.conflicting_allergens.length ? "ALLERGEN_CONFLICT" : "DIET_CONFLICT", `Can't add ${d.name}: ${v.reasons.join("; ")}.`);
  }
  const [{ n }] = await db.query<{ n: string }>(`SELECT count(*)::text n FROM group_items WHERE code=$1`, [g.code]);
  const exists = await db.query(`SELECT 1 FROM group_items WHERE code=$1 AND member=$2 AND dish_id=$3`, [g.code, member, d.id]);
  if (!exists.length && Number(n) >= MAX_GROUP_LINES) throw new ToolError("INVALID_QUANTITY", "This group order is full.");
  await db.query(
    `INSERT INTO group_items (code, member, dish_id, qty, member_allergens) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (code, member, dish_id) DO UPDATE SET qty=EXCLUDED.qty, member_allergens=EXCLUDED.member_allergens`,
    [g.code, member, d.id, qty, memberAllergens],
  );
  return viewGroup(code);
}

/**
 * Host only: lock the group and put its items into the host's cart (replacing it). Each dish goes
 * through add_to_cart, so the same checks run again. The host then previews and confirms as usual.
 */
export async function pullGroupIntoCart(host: User, code: string) {
  const cat = await getCatalog();
  const g = await loadGroup(code);
  if (g.host_user_id !== host.id) throw new ToolError("NOT_FOUND", "No group order with that link.");
  assertOpen(g);
  const db = await getDb();
  const items = await db.query<ItemRow>(`SELECT member, dish_id, qty, member_allergens FROM group_items WHERE code=$1`, [g.code]);
  if (!items.length) throw new ToolError("CART_EMPTY", "Nobody has added anything yet.");
  const totals = new Map<string, number>();
  for (const i of items) totals.set(i.dish_id, (totals.get(i.dish_id) ?? 0) + i.qty);
  // Keep what the host already has in the cart when it's the same restaurant; add the group's dishes on top.
  const current = await viewCart(host);
  const sameRestaurant = current.restaurant?.restaurant_id === g.restaurant_id;
  const have = new Map(sameRestaurant ? current.items.map((i) => [i.dish_id, i.quantity] as const) : []);
  const skipped: string[] = [];
  let first = !sameRestaurant;
  for (const [dishId, qty] of totals) {
    try {
      await addToCart(host, { dish_id: dishId, quantity: Math.min((have.get(dishId) ?? 0) + qty, 20), mode: "set", replace_cart: first });
      first = false;
    } catch (e) {
      skipped.push(`${cat.dishes.get(dishId)?.name ?? dishId}: ${clip((e as Error).message, 120)}`);
    }
  }
  await db.query(`UPDATE group_orders SET status='pulled' WHERE code=$1`, [g.code]);
  return { cart: await viewCart(host), members: [...new Set(items.map((i) => i.member))], skipped };
}

export async function myOpenGroup(host: User) {
  const db = await getDb();
  const [g] = await db.query<GroupRow>(
    `SELECT * FROM group_orders WHERE host_user_id=$1 AND status='open' AND expires_at > now() ORDER BY created_at DESC LIMIT 1`,
    [host.id],
  );
  return g ? viewGroup(g.code) : null;
}
