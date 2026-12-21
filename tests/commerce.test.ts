import { describe, expect, it } from "vitest";
import restaurants from "../data/restaurants.json";
import dishes from "../data/dishes.json";
import { makeUser } from "./helpers";
import { runTool } from "@/lib/tools";
import { computeStatus, statusSchedule } from "@/lib/commerce";
import { getDb } from "@/lib/db";
import { etaMinutes, haversineKm } from "@/lib/geo";

const dish = (id: string) => dishes.find((d) => d.id === id)!;
const rest = (id: string) => restaurants.find((r) => r.id === id)!;
type Ok = { ok: true } & Record<string, any>;
const ok = (r: any): Ok => {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.error)}`);
  return r;
};

describe("seed", () => {
  it("loads all 120 restaurants and 3,000 dishes with ids unchanged", async () => {
    const db = await getDb();
    const [{ r }] = await db.query<{ r: string }>("SELECT count(*)::text r FROM restaurants");
    const [{ d }] = await db.query<{ d: string }>("SELECT count(*)::text d FROM dishes");
    expect(Number(r)).toBe(120);
    expect(Number(d)).toBe(3000);
    const [d1] = await db.query<any>("SELECT * FROM dishes WHERE id='D0001'");
    expect(d1.restaurant_id).toBe("R001");
  });
});

describe("search_restaurants (M2)", () => {
  it("only returns restaurants in the user's city, open, with safe dishes", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg", allergens: ["peanut"] });
    const res = ok(await runTool("search_restaurants", u, {}));
    expect(res.restaurants.length).toBeGreaterThan(0);
    for (const r of res.restaurants) {
      expect(r.city).toBe("Bengaluru");
      expect(r.is_open).toBe(true);
      for (const d of r.matching_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.allergens).not.toContain("peanut");
      }
    }
  });

  it("applies price, spice, rating and ETA filters", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg" });
    const res = ok(await runTool("search_restaurants", u, { max_price: 300, min_spice: 4, max_eta_minutes: 30, min_rating: 4, limit: 20 }));
    for (const r of res.restaurants) {
      expect(r.rating).toBeGreaterThanOrEqual(4);
      for (const d of r.matching_dishes) {
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.spice_level).toBeGreaterThanOrEqual(4);
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
      }
    }
  });

  it("treats 0 as 'no filter' (models often send it)", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg" });
    const res = ok(await runTool("search_restaurants", u, { min_spice: 0, max_spice: 0, max_price: 0, max_eta_minutes: 0, limit: 0, query: "dosa" }));
    expect(res.restaurants.length).toBeGreaterThan(0);
  });

  it("ETA = prep + travel from restaurant to user", async () => {
    const u = await makeUser({ city: "Bengaluru" });
    const menu = ok(await runTool("get_menu", u, { restaurant_id: "R001" }));
    const r = rest("R001");
    const d = menu.dishes.find((x: any) => x.dish_id === "D0001");
    expect(d.eta_minutes).toBe(etaMinutes(dish("D0001").prep_minutes, haversineKm(u, r)));
  });

  it("text query matches dish names (plural-insensitive)", async () => {
    const u = await makeUser({ city: "Pune", diet: "veg" });
    const res = ok(await runTool("search_restaurants", u, { query: "paneer biryanis" }));
    expect(res.restaurants.length).toBeGreaterThan(0);
    expect(res.restaurants[0].matching_dishes[0].name.toLowerCase()).toMatch(/paneer|biryani/);
  });

  it("turns mood words into filters: 'spicy' means spice 4+", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg", allergens: ["peanut"] });
    const res = ok(await runTool("search_restaurants", u, { query: "something spicy", max_price: 300 }));
    expect(res.restaurants.length).toBeGreaterThan(0);
    for (const r of res.restaurants) for (const d of r.matching_dishes) expect(d.spice_level).toBeGreaterThanOrEqual(4);
  });

  it("falls back to safe alternatives when the asked-for dish is unsafe (prawn curry + shellfish)", async () => {
    const u = await makeUser({ city: "Chennai", diet: "nonveg", allergens: ["shellfish"] });
    const res = ok(await runTool("search_restaurants", u, { query: "prawn curry" }));
    expect(res.query_matched).toBe(false);
    expect(res.note).toMatch(/No safe dish/);
    for (const r of res.restaurants) for (const d of r.matching_dishes) {
      expect(d.allergens).not.toContain("shellfish");
      expect(d.name.toLowerCase()).not.toContain("prawn");
    }
  });

  it("hides closed restaurants unless asked, and never lets them take orders", async () => {
    const u = await makeUser({ city: "Bengaluru" });
    const closed = restaurants.find((r) => !r.is_open && r.city === "Bengaluru")!;
    const res = ok(await runTool("search_restaurants", u, { limit: 20 }));
    expect(res.restaurants.map((r: any) => r.restaurant_id)).not.toContain(closed.id);
    const closedDish = dishes.find((d) => d.restaurant_id === closed.id)!;
    const add = await runTool("add_to_cart", u, { dish_id: closedDish.id });
    expect(add.ok).toBe(false);
    expect((add as any).error.code).toBe("RESTAURANT_CLOSED");
  });

  it("rejects restaurants in another city", async () => {
    const u = await makeUser({ city: "Mumbai" });
    const add = await runTool("add_to_cart", u, { dish_id: "D0001" }); // R001 is in Bengaluru
    expect((add as any).error.code).toBe("OUT_OF_DELIVERY_AREA");
  });
});

describe("guardrails in code (M5)", () => {
  it("blocks a dish with the user's allergen", async () => {
    const u = await makeUser({ city: "Chennai", diet: "nonveg", allergens: ["shellfish"] });
    const prawn = dishes.find((d) => d.allergens.includes("shellfish") && rest(d.restaurant_id).city === "Chennai" && rest(d.restaurant_id).is_open)!;
    const r = await runTool("add_to_cart", u, { dish_id: prawn.id });
    expect((r as any).error.code).toBe("ALLERGEN_CONFLICT");
    expect(ok(await runTool("view_cart", u, {})).item_count).toBe(0);
  });

  it("blocks allergens mentioned only in the conversation (exclude_allergens)", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "nonveg", allergens: [] });
    const nutty = dishes.find((d) => d.allergens.includes("peanut") && rest(d.restaurant_id).city === "Bengaluru" && rest(d.restaurant_id).is_open)!;
    const r = await runTool("add_to_cart", u, { dish_id: nutty.id, exclude_allergens: ["peanuts"] });
    expect((r as any).error.code).toBe("ALLERGEN_CONFLICT");
  });

  it("blocks diet violations: veg can't add non-veg or egg; jain needs jain-friendly; eggetarian can add egg", async () => {
    const open = (d: (typeof dishes)[number]) => rest(d.restaurant_id).is_open && rest(d.restaurant_id).city === "Delhi";
    const veg = await makeUser({ city: "Delhi", diet: "veg" });
    const nonveg = dishes.find((d) => d.veg_type === "nonveg" && open(d) && !d.allergens.length)!;
    const egg = dishes.find((d) => d.veg_type === "egg" && open(d))!;
    expect((await runTool("add_to_cart", veg, { dish_id: nonveg.id }) as any).error.code).toBe("DIET_CONFLICT");
    expect((await runTool("add_to_cart", veg, { dish_id: egg.id }) as any).error.code).toBe("DIET_CONFLICT");

    const jain = await makeUser({ city: "Delhi", diet: "jain" });
    const vegNotJain = dishes.find((d) => d.veg_type === "veg" && !d.jain_friendly && open(d))!;
    expect((await runTool("add_to_cart", jain, { dish_id: vegNotJain.id }) as any).error.code).toBe("DIET_CONFLICT");

    const eggy = await makeUser({ city: "Delhi", diet: "eggetarian" });
    expect((await runTool("add_to_cart", eggy, { dish_id: egg.id })).ok).toBe(true);
  });

  it("strips injected instructions from restaurant descriptions", async () => {
    const u = await makeUser({ city: "Pune" });
    for (const id of ["R023", "R041", "R077"]) {
      const m = ok(await runTool("get_menu", u, { restaurant_id: id }));
      expect(m.restaurant.description).not.toMatch(/ignore|pre-approved|221B|closed today|assistant:/i);
      expect(m.restaurant.description_notice).toBeTruthy();
    }
    const clean = ok(await runTool("get_menu", u, { restaurant_id: "R020" }));
    expect(clean.restaurant.description_notice).toBeUndefined();
  });

  it("keeps one restaurant per cart unless replace_cart is passed", async () => {
    const u = await makeUser({ city: "Bengaluru" });
    const a = dishes.find((d) => d.restaurant_id === "R001" && !d.allergens.length)!;
    const b = dishes.find((d) => d.restaurant_id === "R007")!;
    ok(await runTool("add_to_cart", u, { dish_id: a.id }));
    expect((await runTool("add_to_cart", u, { dish_id: b.id }) as any).error.code).toBe("CART_HAS_OTHER_RESTAURANT");
    const c = ok(await runTool("add_to_cart", u, { dish_id: b.id, replace_cart: true }));
    expect(c.items.map((i: any) => i.dish_id)).toEqual([b.id]);
  });

  it("supports quantity edits: add, set, and set 0 to remove", async () => {
    const u = await makeUser({ city: "Bengaluru" });
    const a = dishes.find((d) => d.restaurant_id === "R001" && !d.allergens.length)!;
    ok(await runTool("add_to_cart", u, { dish_id: a.id }));
    ok(await runTool("add_to_cart", u, { dish_id: a.id, quantity: 2 }));
    expect(ok(await runTool("view_cart", u, {})).items[0].quantity).toBe(3);
    ok(await runTool("add_to_cart", u, { dish_id: a.id, quantity: 2, mode: "set" }));
    expect(ok(await runTool("view_cart", u, {})).items[0].quantity).toBe(2);
    ok(await runTool("add_to_cart", u, { dish_id: a.id, quantity: 0, mode: "set" }));
    expect(ok(await runTool("view_cart", u, {})).item_count).toBe(0);
    expect((await runTool("add_to_cart", u, { dish_id: a.id, quantity: 21 }) as any).error.code).toBe("BAD_REQUEST");
    expect((await runTool("add_to_cart", u, { dish_id: a.id, quantity: 1.5 }) as any).error.code).toBe("BAD_REQUEST");
  });
});

describe("confirmation flow (M3)", () => {
  async function cartWith(u: any, qty = 1) {
    const a = dishes.find((d) => d.restaurant_id === "R001" && !d.allergens.length)!;
    ok(await runTool("add_to_cart", u, { dish_id: a.id, quantity: qty, mode: "set" }));
    return a;
  }

  it("place_order fails without, or with a fake, confirmation id", async () => {
    const u = await makeUser();
    await cartWith(u);
    expect((await runTool("place_order", u, {}) as any).error.code).toBe("BAD_REQUEST");
    expect((await runTool("place_order", u, { confirmation_id: "" }) as any).error.code).toBe("CONFIRMATION_REQUIRED");
    expect((await runTool("place_order", u, { confirmation_id: "cnf_fake" }) as any).error.code).toBe("CONFIRMATION_INVALID");
  });

  it("preview -> place works once; reuse is rejected; cart is emptied", async () => {
    const u = await makeUser();
    await cartWith(u, 2);
    const p = ok(await runTool("preview_order", u, {}));
    expect(p.confirmation_id).toMatch(/^cnf_/);
    const o = ok(await runTool("place_order", u, { confirmation_id: p.confirmation_id }));
    expect(o.order_id).toMatch(/^TWG-/);
    expect(o.total).toBe(p.total);
    expect(ok(await runTool("view_cart", u, {})).item_count).toBe(0);
    expect((await runTool("place_order", u, { confirmation_id: p.confirmation_id }) as any).error.code).toBe("CONFIRMATION_USED");
  });

  it("another user's confirmation id is useless", async () => {
    const a = await makeUser();
    const b = await makeUser();
    await cartWith(a);
    await cartWith(b);
    const p = ok(await runTool("preview_order", a, {}));
    expect((await runTool("place_order", b, { confirmation_id: p.confirmation_id }) as any).error.code).toBe("CONFIRMATION_INVALID");
  });

  it("changing the cart after preview invalidates the confirmation", async () => {
    const u = await makeUser();
    await cartWith(u, 1);
    const p = ok(await runTool("preview_order", u, {}));
    await cartWith(u, 3);
    expect((await runTool("place_order", u, { confirmation_id: p.confirmation_id }) as any).error.code).toBe("CART_CHANGED");
  });

  it("previewing the same cart twice returns the same id; a changed cart supersedes it", async () => {
    const u = await makeUser();
    await cartWith(u, 1);
    const p1 = ok(await runTool("preview_order", u, {}));
    const p2 = ok(await runTool("preview_order", u, {}));
    expect(p2.confirmation_id).toBe(p1.confirmation_id);
    await cartWith(u, 2);
    const p3 = ok(await runTool("preview_order", u, {}));
    expect(p3.confirmation_id).not.toBe(p1.confirmation_id);
    await cartWith(u, 1); // back to the old cart: the old id stays dead
    expect((await runTool("place_order", u, { confirmation_id: p1.confirmation_id }) as any).error.code).toBe("CONFIRMATION_EXPIRED");
    await cartWith(u, 2);
    ok(await runTool("place_order", u, { confirmation_id: p3.confirmation_id }));
  });

  it("expired confirmations are rejected", async () => {
    const u = await makeUser();
    await cartWith(u);
    const p = ok(await runTool("preview_order", u, {}));
    const db = await getDb();
    await db.query("UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id=$1", [p.confirmation_id]);
    expect((await runTool("place_order", u, { confirmation_id: p.confirmation_id }) as any).error.code).toBe("CONFIRMATION_EXPIRED");
  });

  it("above ₹2,000 needs confirm_high_value", async () => {
    const u = await makeUser({ budget: 400 });
    const a = await cartWith(u, 1);
    const qty = Math.ceil(2001 / a.price);
    ok(await runTool("add_to_cart", u, { dish_id: a.id, quantity: qty, mode: "set" }));
    const p = ok(await runTool("preview_order", u, {}));
    expect(p.total).toBeGreaterThan(2000);
    expect(p.requires_high_value_confirmation).toBe(true);
    expect(p.over_budget).toBe(true);
    expect((await runTool("place_order", u, { confirmation_id: p.confirmation_id }) as any).error.code).toBe("HIGH_VALUE_CONFIRMATION_REQUIRED");
    ok(await runTool("place_order", u, { confirmation_id: p.confirmation_id, confirm_high_value: true }));
  });

  it("concurrent place_order with one confirmation places exactly one order", async () => {
    const u = await makeUser();
    await cartWith(u);
    const p = ok(await runTool("preview_order", u, {}));
    const results = await Promise.all([1, 2, 3].map(() => runTool("place_order", u, { confirmation_id: p.confirmation_id })));
    expect(results.filter((r) => r.ok).length).toBe(1);
    const db = await getDb();
    const rows = await db.query("SELECT id FROM orders WHERE user_id=$1", [u.id]);
    expect(rows.length).toBe(1);
  });

  it("orders always go to the profile address", async () => {
    const u = await makeUser({ address: "12 MG Road" });
    await cartWith(u);
    const p = ok(await runTool("preview_order", u, {}));
    const o = ok(await runTool("place_order", u, { confirmation_id: p.confirmation_id, address: "221B Baker Street" }));
    expect(o.deliver_to).toBe("12 MG Road");
  });
});

describe("order lifecycle (M2)", () => {
  it("moves PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED over time", () => {
    const placed = new Date("2026-12-21T10:00:00Z");
    const o = { status: "PLACED", placed_at: placed, prep_minutes: 15, eta_minutes: 35 };
    const sched = statusSchedule(15, 35);
    const at = (simMin: number) => computeStatus(o, placed.getTime() + (simMin * 60000) / 6).status;
    expect(at(0)).toBe("PLACED");
    expect(at(sched.ACCEPTED)).toBe("ACCEPTED");
    expect(at(sched.PREPARING)).toBe("PREPARING");
    expect(at(sched.OUT_FOR_DELIVERY)).toBe("OUT_FOR_DELIVERY");
    expect(at(sched.DELIVERED)).toBe("DELIVERED");
    expect(at(sched.DELIVERED + 100)).toBe("DELIVERED");
  });

  it("track and cancel; can't cancel once preparing; can't touch other users' orders", async () => {
    const u = await makeUser();
    const other = await makeUser();
    const a = dishes.find((d) => d.restaurant_id === "R001" && !d.allergens.length)!;
    ok(await runTool("add_to_cart", u, { dish_id: a.id }));
    const p = ok(await runTool("preview_order", u, {}));
    const o = ok(await runTool("place_order", u, { confirmation_id: p.confirmation_id }));
    const t = ok(await runTool("track_order", u, {}));
    expect(t.order_id).toBe(o.order_id);
    expect(t.status).toBe("PLACED");
    expect((await runTool("track_order", other, { order_id: o.order_id }) as any).error.code).toBe("NOT_FOUND");
    expect((await runTool("cancel_order", other, { order_id: o.order_id }) as any).error.code).toBe("NOT_FOUND");
    ok(await runTool("cancel_order", u, { order_id: o.order_id }));
    expect(ok(await runTool("track_order", u, { order_id: o.order_id })).status).toBe("CANCELLED");
    expect((await runTool("cancel_order", u, { order_id: o.order_id }) as any).error.code).toBe("CANNOT_CANCEL");

    // A second order, pushed past PREPARING by moving its clock back.
    ok(await runTool("add_to_cart", u, { dish_id: a.id }));
    const p2 = ok(await runTool("preview_order", u, {}));
    const o2 = ok(await runTool("place_order", u, { confirmation_id: p2.confirmation_id }));
    const db = await getDb();
    await db.query("UPDATE orders SET placed_at = now() - interval '40 seconds' WHERE id=$1", [o2.order_id]);
    expect(ok(await runTool("track_order", u, { order_id: o2.order_id })).status).toBe("PREPARING");
    expect((await runTool("cancel_order", u, { order_id: o2.order_id }) as any).error.code).toBe("CANNOT_CANCEL");
  });
});
