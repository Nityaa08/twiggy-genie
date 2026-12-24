import { describe, expect, it } from "vitest";
import dishes from "../data/dishes.json";
import restaurants from "../data/restaurants.json";
import { makeUser } from "./helpers";
import { addGroupItem, createGroup, myOpenGroup, pullGroupIntoCart, viewGroup } from "@/lib/groups";
import { runTool } from "@/lib/tools";
import { getDb } from "@/lib/db";

const rest = (id: string) => restaurants.find((r) => r.id === id)!;
// An open Bengaluru restaurant with both veg dishes without peanuts and a dish a veg+peanut host can't have.
const R = restaurants.find(
  (r) => r.city === "Bengaluru" && r.is_open &&
    dishes.some((d) => d.restaurant_id === r.id && d.veg_type === "veg" && !d.allergens.includes("peanut")) &&
    dishes.some((d) => d.restaurant_id === r.id && (d.veg_type !== "veg" || d.allergens.includes("peanut"))),
)!;
const safe = dishes.filter((d) => d.restaurant_id === R.id && d.veg_type === "veg" && !d.allergens.includes("peanut"));
const unsafe = dishes.find((d) => d.restaurant_id === R.id && (d.veg_type !== "veg" || d.allergens.includes("peanut")))!;

async function hostWithGroup() {
  const host = await makeUser({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], name: "Asha" });
  await runTool("add_to_cart", host, { dish_id: safe[0].id });
  const g = await createGroup(host);
  return { host, code: g.code };
}

const errCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return (e as { code?: string }).code;
  }
};

describe("group orders (bonus)", () => {
  it("host starts a group from the cart's restaurant; the link shows the menu marked against the host's rules", async () => {
    const { code } = await hostWithGroup();
    const v = await viewGroup(code);
    expect(v.restaurant.restaurant_id).toBe(R.id);
    expect(v.host).toBe("Asha");
    expect(v.menu.find((d) => d.dish_id === unsafe.id)!.allowed).toBe(false);
    expect(v.menu.find((d) => d.dish_id === safe[0].id)!.allowed).toBe(true);
  });

  it("friends add, change and remove their own dishes", async () => {
    const { code } = await hostWithGroup();
    await addGroupItem(code, { name: "Priya", dish_id: safe[0].id });
    await addGroupItem(code, { name: "Rahul", dish_id: safe[1 % safe.length].id, quantity: 2 });
    let v = await viewGroup(code);
    expect(v.lines.map((l) => l.member).sort()).toEqual(["Priya", "Rahul"]);
    await addGroupItem(code, { name: "Priya", dish_id: safe[0].id, quantity: 3 });
    v = await viewGroup(code);
    expect(v.lines.find((l) => l.member === "Priya")!.quantity).toBe(3);
    await addGroupItem(code, { name: "Priya", dish_id: safe[0].id, quantity: 0 });
    v = await viewGroup(code);
    expect(v.lines.some((l) => l.member === "Priya")).toBe(false);
  });

  it("blocks dishes that break the host's diet or allergies, and a friend's own allergies", async () => {
    const { code } = await hostWithGroup();
    expect(await errCode(addGroupItem(code, { name: "Priya", dish_id: unsafe.id }))).toMatch(/DIET_CONFLICT|ALLERGEN_CONFLICT/);
    const withAllergen = safe.find((d) => d.allergens.length);
    if (withAllergen) {
      expect(await errCode(addGroupItem(code, { name: "Rahul", dish_id: withAllergen.id, allergens: [withAllergen.allergens[0]] }))).toBe("ALLERGEN_CONFLICT");
    }
  });

  it("rejects dishes from other restaurants, bad quantities, empty names and unknown links", async () => {
    const { code } = await hostWithGroup();
    const other = dishes.find((d) => d.restaurant_id !== R.id)!;
    expect(await errCode(addGroupItem(code, { name: "Priya", dish_id: other.id }))).toBe("NOT_FOUND");
    expect(await errCode(addGroupItem(code, { name: "Priya", dish_id: safe[0].id, quantity: 11 }))).toBe("INVALID_QUANTITY");
    expect(await errCode(addGroupItem(code, { name: "Priya", dish_id: safe[0].id, quantity: 1.5 }))).toBe("INVALID_QUANTITY");
    expect(await errCode(addGroupItem(code, { name: "   ", dish_id: safe[0].id }))).toBe("BAD_REQUEST");
    expect(await errCode(viewGroup("nope-not-a-real-code"))).toBe("NOT_FOUND");
    expect(await errCode(viewGroup("'; drop table users; --"))).toBe("NOT_FOUND");
  });

  it("strips markup from names", async () => {
    const { code } = await hostWithGroup();
    const v = await addGroupItem(code, { name: "<img src=x>Priya", dish_id: safe[0].id });
    expect(v.lines[0].member).not.toMatch(/[<>]/);
  });

  it("only the host can bring items into their cart; it then goes through the normal preview + confirm", async () => {
    const { host, code } = await hostWithGroup();
    const stranger = await makeUser({ city: "Bengaluru" });
    await addGroupItem(code, { name: "Priya", dish_id: safe[0].id, quantity: 2 });
    expect(await errCode(pullGroupIntoCart(stranger, code))).toBe("NOT_FOUND");

    const out = await pullGroupIntoCart(host, code);
    expect(out.members).toEqual(["Priya"]);
    expect(out.cart.items.find((i) => i.dish_id === safe[0].id)!.quantity).toBe(3); // host's 1 + Priya's 2

    // Nothing has been ordered yet; the host must preview and confirm.
    const db = await getDb();
    expect((await db.query("SELECT 1 FROM orders WHERE user_id=$1", [host.id])).length).toBe(0);
    const p: any = await runTool("preview_order", host, {});
    const o: any = await runTool("place_order", host, { confirmation_id: p.confirmation_id });
    expect(o.order_id).toMatch(/^TWG-/);
  });

  it("keeps the host's own dishes and adds friends' on top", async () => {
    const { host, code } = await hostWithGroup(); // host has 1x safe[0]
    await addGroupItem(code, { name: "Priya", dish_id: safe[0].id, quantity: 2 });
    const out = await pullGroupIntoCart(host, code);
    expect(out.cart.items.find((i) => i.dish_id === safe[0].id)!.quantity).toBe(3);
  });

  it("after checkout the link is locked", async () => {
    const { host, code } = await hostWithGroup();
    await addGroupItem(code, { name: "Priya", dish_id: safe[0].id });
    await pullGroupIntoCart(host, code);
    expect(await errCode(addGroupItem(code, { name: "Late", dish_id: safe[0].id }))).toBe("BAD_REQUEST");
    expect((await viewGroup(code)).status).toBe("pulled");
    expect(await myOpenGroup(host)).toBeNull();
  });

  it("expired links can't be changed", async () => {
    const { code } = await hostWithGroup();
    const db = await getDb();
    await db.query("UPDATE group_orders SET expires_at = now() - interval '1 minute' WHERE code=$1", [code]);
    expect(await errCode(addGroupItem(code, { name: "Priya", dish_id: safe[0].id }))).toBe("BAD_REQUEST");
    expect((await viewGroup(code)).status).toBe("expired");
  });

  it("a host can't start a group for a closed restaurant or another city", async () => {
    const host = await makeUser({ city: "Bengaluru" });
    const closed = restaurants.find((r) => r.city === "Bengaluru" && !r.is_open)!;
    const mumbai = restaurants.find((r) => r.city === "Mumbai" && r.is_open)!;
    expect(await errCode(createGroup(host, closed.id))).toBe("RESTAURANT_CLOSED");
    expect(await errCode(createGroup(host, mumbai.id))).toBe("OUT_OF_DELIVERY_AREA");
    expect(await errCode(createGroup(host))).toBe("CART_EMPTY");
    expect(rest(R.id).city).toBe("Bengaluru");
  });
});
