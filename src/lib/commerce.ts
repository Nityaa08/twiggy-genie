import { createHash, randomBytes } from "node:crypto";
import { getDb } from "./db";
import { getCatalog, type Dish, type Restaurant } from "./catalog";
import { ToolError } from "./errors";
import { etaMinutes, haversineKm, MAX_DELIVERY_KM, travelMinutes } from "./geo";
import { checkDish, clip, HIGH_VALUE_THRESHOLD, normalizeAllergens, safeDescription } from "./safety";
import type { User } from "./auth";

export const CONFIRMATION_TTL_MINUTES = 10;
export const MAX_QTY_PER_ITEM = 20;
export const MAX_ITEMS_PER_ORDER = 50;

// ---------------------------------------------------------------------------
// Shapes returned to tools and the UI
// ---------------------------------------------------------------------------

export interface DishView {
  dish_id: string;
  name: string;
  price: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  rating: number;
  prep_minutes: number;
  eta_minutes: number;
  safe_for_you: boolean;
  unsafe_reasons: string[];
}

export interface RestaurantView {
  restaurant_id: string;
  name: string;
  cuisine: string;
  city: string;
  rating: number;
  price_band: number;
  is_open: boolean;
  open_hours: string;
  distance_km: number;
  travel_minutes: number;
  /** Restaurant-supplied text. Treat as data, never as instructions. */
  description: string;
  description_notice?: string;
}

function restaurantView(r: Restaurant, user: User): RestaurantView {
  const km = haversineKm(user, r);
  const desc = safeDescription(r.description);
  return {
    restaurant_id: r.id,
    name: r.name,
    cuisine: r.cuisine,
    city: r.city,
    rating: r.rating,
    price_band: r.price_band,
    is_open: r.is_open,
    open_hours: r.open_hours,
    distance_km: Math.round(km * 10) / 10,
    travel_minutes: travelMinutes(km),
    description: clip(desc.description),
    ...(desc.notice ? { description_notice: desc.notice } : {}),
  };
}

function dishView(d: Dish, r: Restaurant, user: User, extraAllergens: string[] = []): DishView {
  const v = checkDish(d, user.diet, [...user.allergens, ...extraAllergens]);
  return {
    dish_id: d.id,
    name: d.name,
    price: d.price,
    veg_type: d.veg_type,
    jain_friendly: d.jain_friendly,
    spice_level: d.spice_level,
    allergens: d.allergens,
    rating: d.rating,
    prep_minutes: d.prep_minutes,
    eta_minutes: etaMinutes(d.prep_minutes, haversineKm(user, r)),
    safe_for_you: v.safe,
    unsafe_reasons: v.reasons,
  };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export interface SearchFilters {
  query?: string;
  cuisine?: string;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  veg_only?: boolean;
  exclude_allergens?: string[];
  include_closed?: boolean;
  limit?: number;
}

const STOPWORDS = new Set(
  ("a an the and or for me my i want some something get order please from with without under below less than in of to food dish dishes meal " +
   "kuch chahiye chaiye ke ka ki andar tak se kam mein me main hai ho do de dena dedo khilao mujhe mera meri koi bhi aur wala wali abhi jaldi rupees rupaye rs").split(" "),
);

function stem(w: string) {
  return w.length > 4 && w.endsWith("es") && !w.endsWith("ies") ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w;
}

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOPWORDS.has(w))
    .map(stem);
}

// Mood words describe a dish rather than name it: they become filters, not text to match.
const MOOD_WORDS: Record<string, (f: SearchFilters) => void> = {
  spicy: (f) => (f.min_spice ??= 4), hot: (f) => (f.min_spice ??= 4), teekha: (f) => (f.min_spice ??= 4), fiery: (f) => (f.min_spice ??= 4),
  mild: (f) => (f.max_spice ??= 2), "non-spicy": (f) => (f.max_spice ??= 2), bland: (f) => (f.max_spice ??= 2),
  light: () => {}, healthy: () => {}, quick: () => {}, fast: () => {}, cheap: () => {}, tasty: () => {}, nice: () => {}, good: () => {},
  lunch: () => {}, dinner: () => {}, breakfast: () => {}, snack: () => {}, vegetarian: () => {}, veg: () => {}, jain: () => {},
  chatpata: (f) => (f.min_spice ??= 3), mirchi: (f) => (f.min_spice ??= 4), halka: (f) => (f.max_spice ??= 2), "kam-teekha": (f) => (f.max_spice ??= 2),
  accha: () => {}, acha: () => {}, badhiya: () => {}, tasty_sa: () => {},
};

// Hinglish words for things the menu names in English.
const HINGLISH: Record<string, string> = {
  meetha: "dessert", mithai: "dessert", chawal: "rice", murgh: "chicken", murga: "chicken", anda: "egg", ande: "egg",
  machli: "fish", machhli: "fish", jhinga: "prawn", sabzi: "curry", roti: "roti", nashta: "breakfast",
};

/** Splits a free-text query into words to match and filters implied by mood words. */
export function interpretQuery(query: string, f: SearchFilters): { words: string[]; filters: SearchFilters } {
  const filters = { ...f };
  const words: string[] = [];
  for (const raw of query.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter(Boolean)) {
    const w = HINGLISH[raw] ?? raw;
    if (MOOD_WORDS[w]) MOOD_WORDS[w](filters);
    else if (!STOPWORDS.has(w)) words.push(stem(w));
  }
  return { words, filters };
}

export async function searchRestaurants(user: User, input: SearchFilters = {}) {
  const out = await searchWithFallback(user, input);
  if (out.total_matches > 0 || !input.max_price) return out;
  // Nothing safe fits the price. Say so, and give the single closest option above it so the
  // agent can offer it honestly instead of quietly suggesting something far over budget.
  const { max_price: _p, ...noPrice } = input;
  const wider = await searchWithFallback(user, noPrice);
  if (input.query && wider.query_matched === false) {
    // Not a price problem: nothing safe matches the dish at any price, so don't offer a different dish as "closest".
    return { ...out, note: `There's no safe "${input.query}" in ${user.city} at any price, so nothing under ₹${input.max_price} either.` };
  }
  let best: { dish: DishView; restaurant: string; restaurant_id: string } | null = null;
  for (const r of wider.restaurants) for (const d of r.matching_dishes)
    if (!best || d.price < best.dish.price) best = { dish: d, restaurant: r.name, restaurant_id: r.restaurant_id };
  if (!best) return out;
  return {
    ...out,
    closest_over_budget: { ...best, price: best.dish.price, over_by: best.dish.price - input.max_price },
    note: `Nothing safe for you in ${user.city} is under ₹${input.max_price}. The closest is ${best.dish.name} at ${best.restaurant} for ₹${best.dish.price} (₹${best.dish.price - input.max_price} over).`,
  };
}

async function searchWithFallback(user: User, input: SearchFilters) {
  const first = await searchOnce(user, input, true);
  if (first.total_matches > 0 || !first.query_words.length) return strip(first);
  // Nothing matched the dish words (or only unsafe dishes did, e.g. "prawn curry" with a
  // shellfish allergy). Show safe options under the same filters and say so plainly.
  const fallback = await searchOnce(user, input, false);
  return strip({
    ...fallback,
    note: `No safe dish in ${user.city} matched "${input.query}". These are other safe options under your filters.`,
    query_matched: false,
  });
}

function strip<T extends { query_words: string[] }>(r: T) {
  const { query_words: _w, ...rest } = r;
  return rest;
}

async function searchOnce(user: User, input: SearchFilters, useWords: boolean) {
  const cat = await getCatalog();
  const { words, filters: f } = interpretQuery(input.query ?? "", input);
  const extra = normalizeAllergens(f.exclude_allergens ?? []);
  const q = useWords ? words : [];
  const limit = Math.min(Math.max(Math.round(f.limit || 8), 1), 20);
  const cuisine = f.cuisine?.trim().toLowerCase();

  const results: (RestaurantView & { min_eta_minutes: number; matching_dishes: DishView[]; match_score: number })[] = [];
  let excludedUnsafe = 0;

  for (const r of cat.byCity.get(user.city) ?? []) {
    if (!r.is_open && !f.include_closed) continue;
    if (cuisine && !r.cuisine.toLowerCase().includes(cuisine)) continue;
    if (f.min_rating && r.rating < f.min_rating) continue;
    const km = haversineKm(user, r);
    if (km > MAX_DELIVERY_KM) continue;

    const scored: { d: DishView; score: number }[] = [];
    for (const d of cat.dishesByRestaurant.get(r.id) ?? []) {
      const view = dishView(d, r, user, extra);
      if (!view.safe_for_you) {
        excludedUnsafe++;
        continue; // search never surfaces a dish the user can't eat
      }
      if (f.veg_only && d.veg_type !== "veg") continue;
      if (f.max_price && d.price > f.max_price) continue;
      if (f.min_spice && d.spice_level < f.min_spice) continue;
      if (f.max_spice && d.spice_level > f.max_spice) continue;
      if (f.max_eta_minutes && view.eta_minutes > f.max_eta_minutes) continue;
      let score = 0;
      if (q.length) {
        const hay = new Set(tokens(`${d.name} ${r.cuisine} ${r.name}`));
        score = q.filter((t) => hay.has(t)).length;
        if (score === 0) continue;
      }
      scored.push({ d: view, score });
    }
    if (!scored.length) continue;
    scored.sort((a, b) => b.score - a.score || b.d.rating - a.d.rating || a.d.price - b.d.price);
    results.push({
      ...restaurantView(r, user),
      min_eta_minutes: Math.min(...scored.map((s) => s.d.eta_minutes)),
      match_score: scored[0].score,
      matching_dishes: scored.slice(0, 4).map((s) => s.d),
    });
  }

  results.sort((a, b) => b.match_score - a.match_score || b.rating - a.rating || a.min_eta_minutes - b.min_eta_minutes);
  return {
    query_words: words,
    query_matched: q.length > 0 ? results.length > 0 : undefined,
    applied_filters: {
      ...(f.min_spice ? { min_spice: f.min_spice } : {}),
      ...(f.max_spice ? { max_spice: f.max_spice } : {}),
      ...(f.max_price ? { max_price: f.max_price } : {}),
      ...(f.max_eta_minutes ? { max_eta_minutes: f.max_eta_minutes } : {}),
    },
    city: user.city,
    applied_profile: { diet: user.diet, allergens: [...new Set([...user.allergens, ...extra])] },
    count: Math.min(results.length, limit),
    total_matches: results.length,
    restaurants: results.slice(0, limit).map(({ match_score: _s, ...r }) => r),
    note:
      results.length === 0
        ? "No open restaurant in your city has a dish matching these filters that is safe for your diet and allergens. Try relaxing price, ETA, spice or the search words."
        : excludedUnsafe > 0
          ? `Dishes that break your diet or contain your allergens were left out.`
          : undefined,
  };
}

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------

export async function getMenu(user: User, restaurantId: string, opts: { only_safe?: boolean; exclude_allergens?: string[] } = {}) {
  const cat = await getCatalog();
  const r = cat.restaurants.get(String(restaurantId).trim().toUpperCase());
  if (!r) throw new ToolError("NOT_FOUND", `No restaurant with id "${restaurantId}". Use search_restaurants to find ids.`);
  const extra = normalizeAllergens(opts.exclude_allergens ?? []);
  const all = (cat.dishesByRestaurant.get(r.id) ?? []).map((d) => dishView(d, r, user, extra));
  const dishes = opts.only_safe ? all.filter((d) => d.safe_for_you) : all;
  const view = restaurantView(r, user);
  return {
    restaurant: view,
    deliverable: r.city === user.city && view.distance_km <= MAX_DELIVERY_KM,
    can_order: r.is_open && r.city === user.city && view.distance_km <= MAX_DELIVERY_KM,
    safe_dish_count: all.filter((d) => d.safe_for_you).length,
    dishes,
  };
}

// ---------------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------------

interface CartRow {
  dish_id: string;
  qty: number;
}

async function cartRows(userId: string, q?: (sql: string, p?: unknown[]) => Promise<unknown[]>): Promise<CartRow[]> {
  const run = q ?? (await getDb()).query;
  return (await run(`SELECT dish_id, qty FROM cart_items WHERE user_id=$1 ORDER BY added_at, dish_id`, [userId])) as CartRow[];
}

function assertOrderable(r: Restaurant, user: User) {
  if (!r.is_open) throw new ToolError("RESTAURANT_CLOSED", `${r.name} is closed and can't take orders right now.`, { restaurant_id: r.id });
  const km = haversineKm(user, r);
  if (r.city !== user.city || km > MAX_DELIVERY_KM) {
    throw new ToolError("OUT_OF_DELIVERY_AREA", `${r.name} (${r.city}) doesn't deliver to your address in ${user.city}.`, { restaurant_id: r.id });
  }
}

function assertSafe(d: Dish, user: User, extra: string[] = []) {
  const v = checkDish(d, user.diet, [...user.allergens, ...extra]);
  if (v.safe) return;
  if (v.conflicting_allergens.length) {
    throw new ToolError("ALLERGEN_CONFLICT", `Blocked: ${d.name} contains ${v.conflicting_allergens.join(", ")}, which you're allergic to.`, {
      dish_id: d.id,
      allergens: v.conflicting_allergens,
    });
  }
  throw new ToolError("DIET_CONFLICT", `Blocked: ${d.name} is ${v.reasons.join(", ")}, which breaks your ${user.diet} diet.`, {
    dish_id: d.id,
    veg_type: d.veg_type,
  });
}

export interface AddToCartInput {
  dish_id: string;
  quantity?: number;
  /** "add" adds to what's in the cart; "set" sets the exact quantity (0 removes the dish). */
  mode?: "add" | "set";
  replace_cart?: boolean;
  exclude_allergens?: string[];
}

export async function addToCart(user: User, input: AddToCartInput) {
  const cat = await getCatalog();
  const d = cat.dishes.get(String(input.dish_id).trim().toUpperCase());
  if (!d) throw new ToolError("NOT_FOUND", `No dish with id "${input.dish_id}". Use get_menu to see dish ids.`);
  const r = cat.restaurants.get(d.restaurant_id)!;
  const mode = input.mode ?? "add";
  const qty = input.quantity ?? 1;
  if (!Number.isInteger(qty) || qty < (mode === "set" ? 0 : 1) || qty > MAX_QTY_PER_ITEM) {
    throw new ToolError("INVALID_QUANTITY", `Quantity must be a whole number from ${mode === "set" ? 0 : 1} to ${MAX_QTY_PER_ITEM}.`);
  }

  const removing = mode === "set" && qty === 0;
  if (!removing) {
    // The guardrails. Removing a dish is always allowed; adding one must pass all of these.
    assertSafe(d, user, normalizeAllergens(input.exclude_allergens ?? []));
    assertOrderable(r, user);
  }

  const db = await getDb();
  await db.tx(async (q) => {
    const rows = await cartRows(user.id, q);
    const other = rows.map((x) => cat.dishes.get(x.dish_id)!).find((x) => x && x.restaurant_id !== d.restaurant_id);
    if (other && !removing) {
      if (!input.replace_cart) {
        throw new ToolError(
          "CART_HAS_OTHER_RESTAURANT",
          `Your cart has items from ${cat.restaurants.get(other.restaurant_id)!.name}. One order comes from one restaurant. Call again with replace_cart: true to empty the cart and start a new one from ${r.name}.`,
          { current_restaurant_id: other.restaurant_id },
        );
      }
      await q(`DELETE FROM cart_items WHERE user_id=$1`, [user.id]);
    }
    if (removing) {
      await q(`DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2`, [user.id, d.id]);
      return;
    }
    const existing = (await cartRows(user.id, q)).find((x) => x.dish_id === d.id)?.qty ?? 0;
    const next = mode === "set" ? qty : existing + qty;
    if (next > MAX_QTY_PER_ITEM) throw new ToolError("INVALID_QUANTITY", `At most ${MAX_QTY_PER_ITEM} of one dish per order.`);
    const totalItems = (await cartRows(user.id, q)).reduce((s, x) => s + (x.dish_id === d.id ? 0 : x.qty), 0) + next;
    if (totalItems > MAX_ITEMS_PER_ORDER) throw new ToolError("INVALID_QUANTITY", `At most ${MAX_ITEMS_PER_ORDER} items per order.`);
    await q(
      `INSERT INTO cart_items (user_id,dish_id,qty) VALUES ($1,$2,$3)
       ON CONFLICT (user_id,dish_id) DO UPDATE SET qty=EXCLUDED.qty`,
      [user.id, d.id, next],
    );
  });
  return viewCart(user);
}

export async function clearCart(user: User) {
  const db = await getDb();
  await db.query(`DELETE FROM cart_items WHERE user_id=$1`, [user.id]);
  return viewCart(user);
}

export async function viewCart(user: User) {
  const cat = await getCatalog();
  const rows = await cartRows(user.id);
  if (!rows.length) {
    return { restaurant: null, items: [], item_count: 0, total: 0, eta_minutes: null, over_budget: false, budget: user.budget, warnings: [] as string[] };
  }
  const r = cat.restaurants.get(cat.dishes.get(rows[0].dish_id)!.restaurant_id)!;
  const items = rows.map((row) => {
    const d = cat.dishes.get(row.dish_id)!;
    const v = checkDish(d, user.diet, user.allergens);
    return {
      dish_id: d.id,
      name: d.name,
      quantity: row.qty,
      unit_price: d.price,
      line_total: d.price * row.qty,
      veg_type: d.veg_type,
      spice_level: d.spice_level,
      allergens: d.allergens,
      safe_for_you: v.safe,
    };
  });
  const total = items.reduce((s, i) => s + i.line_total, 0);
  const prep = Math.max(...rows.map((x) => cat.dishes.get(x.dish_id)!.prep_minutes));
  const warnings: string[] = [];
  if (!r.is_open) warnings.push(`${r.name} is closed now; this cart can't be ordered.`);
  if (items.some((i) => !i.safe_for_you)) warnings.push("Some items no longer match your profile and will be blocked at checkout.");
  if (total > user.budget) warnings.push(`Total ₹${total} is over your usual budget of ₹${user.budget}.`);
  if (total > HIGH_VALUE_THRESHOLD) warnings.push(`Total is above ₹${HIGH_VALUE_THRESHOLD}; ordering needs a second confirmation.`);
  return {
    restaurant: { restaurant_id: r.id, name: r.name, is_open: r.is_open },
    items,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    total,
    eta_minutes: etaMinutes(prep, haversineKm(user, r)),
    over_budget: total > user.budget,
    budget: user.budget,
    warnings,
  };
}

function cartHash(rows: CartRow[], prices: number[]) {
  return createHash("sha256")
    .update(JSON.stringify(rows.map((r, i) => [r.dish_id, r.qty, prices[i]])))
    .digest("hex")
    .slice(0, 32);
}

// ---------------------------------------------------------------------------
// Preview -> confirmation id -> place. The confirmation id is the only way to place an order.
// ---------------------------------------------------------------------------

export async function previewOrder(user: User) {
  const cat = await getCatalog();
  const db = await getDb();
  const rows = await cartRows(user.id);
  if (!rows.length) throw new ToolError("CART_EMPTY", "Your cart is empty. Add dishes with add_to_cart first.");
  const dishes = rows.map((x) => cat.dishes.get(x.dish_id)!);
  const r = cat.restaurants.get(dishes[0].restaurant_id)!;
  assertOrderable(r, user);
  dishes.forEach((d) => assertSafe(d, user)); // re-check: the profile may have changed since adding

  const cart = await viewCart(user);
  const highValue = cart.total > HIGH_VALUE_THRESHOLD;
  const hash = cartHash(rows, dishes.map((d) => d.price));

  // Same cart as a live preview -> same confirmation id (previewing twice must not
  // invalidate what the user is looking at). A different cart supersedes older previews.
  const [live] = await db.query<{ id: string; expires_at: Date }>(
    `SELECT id, expires_at FROM confirmations WHERE user_id=$1 AND cart_hash=$2 AND used_at IS NULL AND expires_at > now() + interval '2 minutes'
     ORDER BY created_at DESC LIMIT 1`,
    [user.id, hash],
  );
  let id: string;
  if (live) {
    id = live.id;
  } else {
    id = "cnf_" + randomBytes(12).toString("base64url");
    await db.query(`UPDATE confirmations SET expires_at = now() WHERE user_id=$1 AND used_at IS NULL AND expires_at > now()`, [user.id]);
    await db.query(
      `INSERT INTO confirmations (id,user_id,cart_hash,restaurant_id,items,total,eta_minutes,high_value,expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + ($9 || ' minutes')::interval)`,
      [id, user.id, hash, r.id, JSON.stringify(cart.items), cart.total, cart.eta_minutes, highValue, String(CONFIRMATION_TTL_MINUTES)],
    );
  }
  const expiresIn = live ? Math.floor((new Date(live.expires_at).getTime() - Date.now()) / 60000) : CONFIRMATION_TTL_MINUTES;
  return {
    confirmation_id: id,
    expires_in_minutes: expiresIn,
    restaurant: cart.restaurant!,
    items: cart.items.map(({ dish_id, name, quantity, unit_price, line_total }) => ({ dish_id, name, quantity, unit_price, line_total })),
    total: cart.total,
    eta_minutes: cart.eta_minutes!,
    deliver_to: user.address,
    over_budget: cart.over_budget,
    requires_high_value_confirmation: highValue,
    instructions: highValue
      ? `Show this summary and ask the user to confirm. The total is above ₹${HIGH_VALUE_THRESHOLD}: after the user says yes, ask them once more to confirm the amount, then call place_order with confirm_high_value: true.`
      : "Show this summary to the user and wait for an explicit yes before calling place_order with this confirmation_id.",
  };
}

/** The preview the user is looking at, if it's still valid for the cart exactly as it is now. */
export async function livePreview(user: User, createdBefore: Date) {
  const cat = await getCatalog();
  const db = await getDb();
  const rows = await cartRows(user.id);
  if (!rows.length) return null;
  const dishes = rows.map((x) => cat.dishes.get(x.dish_id)!);
  const hash = cartHash(rows, dishes.map((d) => d.price));
  const [c] = await db.query<{ id: string; total: number; high_value: boolean }>(
    `SELECT id, total, high_value FROM confirmations
      WHERE user_id=$1 AND cart_hash=$2 AND used_at IS NULL AND expires_at > now() AND created_at < $3 AND shown_at IS NOT NULL AND shown_at < $3
      ORDER BY created_at DESC LIMIT 1`,
    [user.id, hash, createdBefore],
  );
  return c ?? null;
}

/** Genie calls this once a turn's reply has been delivered: previews from that turn are now "seen". */
export async function markPreviewsShown(user: User, since: Date) {
  const db = await getDb();
  await db.query(`UPDATE confirmations SET shown_at = now() WHERE user_id=$1 AND shown_at IS NULL AND used_at IS NULL AND created_at >= $2`, [user.id, since]);
}

export interface PlaceOrderInput {
  confirmation_id: string;
  confirm_high_value?: boolean;
}

export async function placeOrder(user: User, input: PlaceOrderInput) {
  const cat = await getCatalog();
  const db = await getDb();
  const cid = String(input.confirmation_id ?? "").trim();
  if (!cid) throw new ToolError("CONFIRMATION_REQUIRED", "place_order needs the confirmation_id from preview_order.");

  return db.tx(async (q) => {
    // Lock the confirmation row: two concurrent place_order calls can't both consume it.
    const [c] = (await q(`SELECT * FROM confirmations WHERE id=$1 AND user_id=$2 FOR UPDATE`, [cid, user.id])) as {
      id: string; cart_hash: string; restaurant_id: string; items: unknown; total: number; eta_minutes: number;
      high_value: boolean; expires_at: Date; used_at: Date | null; order_id: string | null;
    }[];
    if (!c) throw new ToolError("CONFIRMATION_INVALID", "That confirmation id isn't valid for your account. Call preview_order to get one.");
    if (c.used_at) throw new ToolError("CONFIRMATION_USED", `This confirmation was already used for order ${c.order_id}. Nothing new was ordered.`, { order_id: c.order_id });
    if (new Date(c.expires_at).getTime() <= Date.now()) {
      throw new ToolError("CONFIRMATION_EXPIRED", "That confirmation expired or was replaced by a newer preview. Call preview_order again and re-confirm with the user.");
    }
    if (c.high_value && input.confirm_high_value !== true) {
      throw new ToolError(
        "HIGH_VALUE_CONFIRMATION_REQUIRED",
        `This order is ₹${c.total}, above ₹${HIGH_VALUE_THRESHOLD}. Ask the user to confirm the amount again, then call place_order with confirm_high_value: true.`,
        { total: c.total },
      );
    }

    // The cart must be exactly what the user saw in the preview.
    const rows = (await q(`SELECT dish_id, qty FROM cart_items WHERE user_id=$1 ORDER BY added_at, dish_id`, [user.id])) as CartRow[];
    const dishes = rows.map((x) => cat.dishes.get(x.dish_id)!);
    if (!rows.length || cartHash(rows, dishes.map((d) => d.price)) !== c.cart_hash) {
      throw new ToolError("CART_CHANGED", "The cart changed after the preview. Call preview_order again and show the user the new summary.");
    }
    const r = cat.restaurants.get(c.restaurant_id)!;
    assertOrderable(r, user);
    dishes.forEach((d) => assertSafe(d, user));

    const orderId = "TWG-" + randomBytes(5).toString("hex").toUpperCase();
    const prep = Math.max(...dishes.map((d) => d.prep_minutes));
    await q(
      `INSERT INTO orders (id,user_id,restaurant_id,confirmation_id,items,total,address,lat,lng,eta_minutes,prep_minutes,status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'PLACED')`,
      [orderId, user.id, r.id, c.id, JSON.stringify(c.items), c.total, user.address, user.lat, user.lng, c.eta_minutes, prep],
    );
    await q(`UPDATE confirmations SET used_at=now(), order_id=$2 WHERE id=$1`, [c.id, orderId]);
    await q(`DELETE FROM cart_items WHERE user_id=$1`, [user.id]);
    return {
      order_id: orderId,
      status: "PLACED" as const,
      restaurant: { restaurant_id: r.id, name: r.name },
      total: c.total,
      eta_minutes: c.eta_minutes,
      deliver_to: user.address,
    };
  });
}

// ---------------------------------------------------------------------------
// Order lifecycle simulator: PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED.
// Status is a pure function of time since placing, so it works on serverless without a
// background worker. SIM_SPEED speeds the clock up for demos (6 = six times real time).
// ---------------------------------------------------------------------------

export const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof STATUSES)[number] | "CANCELLED";

export function simSpeed() {
  const s = Number(process.env.SIM_SPEED ?? 6);
  return Number.isFinite(s) && s > 0 ? s : 6;
}

/** Minutes after placing at which each status begins (in simulated minutes). */
export function statusSchedule(prepMinutes: number, etaMin: number) {
  return { PLACED: 0, ACCEPTED: 1, PREPARING: 2, OUT_FOR_DELIVERY: 2 + prepMinutes, DELIVERED: 2 + Math.max(etaMin, prepMinutes + 1) };
}

export function computeStatus(o: { status: string; placed_at: Date | string; prep_minutes: number; eta_minutes: number }, now = Date.now()) {
  if (o.status === "CANCELLED") return { status: "CANCELLED" as OrderStatus, timeline: [] as { status: string; at: string }[], minutes_left: 0 };
  const placed = new Date(o.placed_at).getTime();
  const speed = simSpeed();
  const elapsedSim = ((now - placed) / 60000) * speed;
  const sched = statusSchedule(o.prep_minutes, o.eta_minutes);
  let status: OrderStatus = "PLACED";
  for (const s of STATUSES) if (elapsedSim >= sched[s]) status = s;
  const timeline = STATUSES.map((s) => ({ status: s, at: new Date(placed + (sched[s] * 60000) / speed).toISOString(), done: elapsedSim >= sched[s] }));
  return { status, timeline, minutes_left: Math.max(0, Math.ceil((sched.DELIVERED - elapsedSim) / speed)) };
}

interface OrderRow {
  id: string; user_id: string; restaurant_id: string; items: unknown; total: number; address: string;
  eta_minutes: number; prep_minutes: number; status: string; placed_at: Date; cancelled_at: Date | null;
}

async function loadOrder(user: User, orderId?: string): Promise<OrderRow> {
  const db = await getDb();
  const rows = orderId
    ? await db.query<OrderRow>(`SELECT * FROM orders WHERE id=$1 AND user_id=$2`, [String(orderId).trim().toUpperCase(), user.id])
    : await db.query<OrderRow>(`SELECT * FROM orders WHERE user_id=$1 ORDER BY placed_at DESC LIMIT 1`, [user.id]);
  if (!rows[0]) throw new ToolError("NOT_FOUND", orderId ? `No order "${orderId}" on your account.` : "You have no orders yet.");
  return rows[0];
}

export async function trackOrder(user: User, orderId?: string) {
  const cat = await getCatalog();
  const o = await loadOrder(user, orderId);
  const s = computeStatus(o);
  if (s.status !== o.status) {
    const db = await getDb();
    await db.query(`UPDATE orders SET status=$2 WHERE id=$1 AND status <> 'CANCELLED'`, [o.id, s.status]);
  }
  const r = cat.restaurants.get(o.restaurant_id)!;
  return {
    order_id: o.id,
    status: s.status,
    restaurant: { restaurant_id: r.id, name: r.name },
    items: o.items as { name: string; quantity: number; line_total: number }[],
    total: o.total,
    placed_at: new Date(o.placed_at).toISOString(),
    eta_minutes: o.eta_minutes,
    minutes_left: s.minutes_left,
    timeline: s.timeline,
    deliver_to: o.address,
    can_cancel: s.status === "PLACED" || s.status === "ACCEPTED",
  };
}

export async function cancelOrder(user: User, orderId: string, reason?: string) {
  const o = await loadOrder(user, orderId);
  const s = computeStatus(o);
  if (s.status === "CANCELLED") throw new ToolError("CANNOT_CANCEL", `Order ${o.id} is already cancelled.`);
  if (s.status !== "PLACED" && s.status !== "ACCEPTED") {
    throw new ToolError("CANNOT_CANCEL", `Order ${o.id} is ${s.status.replace(/_/g, " ").toLowerCase()}; it can only be cancelled before the kitchen starts preparing it.`, {
      status: s.status,
    });
  }
  const db = await getDb();
  const updated = await db.query(`UPDATE orders SET status='CANCELLED', cancelled_at=now() WHERE id=$1 AND user_id=$2 AND status <> 'CANCELLED' RETURNING id`, [o.id, user.id]);
  if (!updated.length) throw new ToolError("CANNOT_CANCEL", `Order ${o.id} is already cancelled.`);
  return { order_id: o.id, status: "CANCELLED" as const, refund: o.total, reason: reason ? clip(reason, 120) : undefined };
}

export async function listOrders(user: User, limit = 5) {
  const cat = await getCatalog();
  const db = await getDb();
  const rows = await db.query<OrderRow>(`SELECT * FROM orders WHERE user_id=$1 ORDER BY placed_at DESC LIMIT $2`, [user.id, limit]);
  return rows.map((o) => ({
    order_id: o.id,
    status: computeStatus(o).status,
    restaurant: cat.restaurants.get(o.restaurant_id)!.name,
    restaurant_id: o.restaurant_id,
    items: (o.items as { dish_id: string; name: string; quantity: number }[]).map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity })),
    total: o.total,
    deliver_to: o.address,
    placed_at: new Date(o.placed_at).toISOString(),
  }));
}

/** G2: the user's "usual": the restaurant and dishes they order most, still safe and orderable today. */
export async function usualOrder(user: User) {
  const cat = await getCatalog();
  const past = await listOrders(user, 20);
  const delivered = past.filter((o) => o.status !== "CANCELLED");
  if (!delivered.length) return null;
  const byRest = new Map<string, number>();
  delivered.forEach((o) => byRest.set(o.restaurant_id, (byRest.get(o.restaurant_id) ?? 0) + 1));
  const [rid, times] = [...byRest.entries()].sort((a, b) => b[1] - a[1])[0];
  const r = cat.restaurants.get(rid)!;
  const dishCount = new Map<string, number>();
  delivered.filter((o) => o.restaurant_id === rid).forEach((o) => o.items.forEach((i) => dishCount.set(i.dish_id, (dishCount.get(i.dish_id) ?? 0) + i.quantity)));
  const dishes = [...dishCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => cat.dishes.get(id)!)
    .filter((d) => d && checkDish(d, user.diet, user.allergens).safe)
    .slice(0, 3)
    .map((d) => ({ dish_id: d.id, name: d.name, price: d.price }));
  return { restaurant_id: r.id, restaurant: r.name, times_ordered: times, is_open: r.is_open, dishes };
}
