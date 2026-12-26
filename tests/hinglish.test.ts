import { describe, expect, it } from "vitest";
import { makeUser } from "./helpers";
import { runTool } from "@/lib/tools";
import { interpretQuery } from "@/lib/commerce";
import { isAffirmative, isVague, statedBudget } from "@/lib/agent";
import { getCatalog } from "@/lib/catalog";

const ok = (r: any) => {
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r as Record<string, any>;
};

describe("Hinglish budgets", () => {
  it.each([
    ["kuch spicy chahiye 200 ke andar", 200],
    ["₹300 tak kuch bhi", 300],
    ["250 se kam mein biryani", 250],
    ["paneer ₹180 mein mil jayega?", 180],
    ["dosa 150 rupees tak", 150],
    ["something under ₹1,200 for the team", 1200],
    ["not more than 400 please", 400],
  ])("%s -> %d", (text, n) => expect(statedBudget([text])).toBe(n));

  it("ignores numbers that aren't a budget", () => {
    expect(statedBudget(["2 dosa chahiye"])).toBeNull();
    expect(statedBudget(["order 3 biryani"])).toBeNull();
  });

  it("the latest stated budget wins", () => {
    expect(statedBudget(["under 200", "accha 350 tak chalega"])).toBe(350);
  });
});

describe("Hinglish yes and no", () => {
  it.each(["haan order kar do", "theek hai, place kar do", "haan ji", "pakka", "haan bhai kar do", "ok kardo"])(
    "'%s' approves",
    (t) => expect(isAffirmative(t)).toBe(true),
  );
  it.each(["haan par paneer wala", "nahi ruko", "haan lekin 2 karo", "theek hai but change the dosa", "haan, pehla wala"])(
    "'%s' does not approve",
    (t) => expect(isAffirmative(t)).toBe(false),
  );
});

describe("Hinglish requests", () => {
  it("'kuch accha' is too vague to act on, 'kuch chatpata' is not", async () => {
    expect(await isVague("kuch accha khilao")).toBe(true);
    expect(await isVague("kuch chatpata chahiye")).toBe(false);
    expect(await isVague("bhook lagi hai, meetha chahiye")).toBe(false);
  });

  it("maps Hinglish words to menu words and filters", () => {
    const a = interpretQuery("kuch teekha murgh chahiye", {});
    expect(a.words).toEqual(["chicken"]);
    expect(a.filters.min_spice).toBe(4);
    expect(interpretQuery("halka khana", {}).filters.max_spice).toBe(2);
    expect(interpretQuery("meetha", {}).words).toEqual(["dessert"]);
  });

  it("finds spicy safe dishes for 'kuch spicy chahiye 200 ke andar'", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg", allergens: ["peanut"] });
    const res = ok(await runTool("search_restaurants", u, { query: "kuch spicy chahiye", max_price: 200 }));
    for (const r of res.restaurants) for (const d of r.matching_dishes) {
      expect(d.price).toBeLessThanOrEqual(200);
      expect(d.spice_level).toBeGreaterThanOrEqual(4);
      expect(d.veg_type).toBe("veg");
      expect(d.allergens).not.toContain("peanut");
    }
  });
});

describe("nothing fits the budget", () => {
  it("says so and offers only the single closest safe option, marked as over budget", async () => {
    const cat = await getCatalog();
    const u = await makeUser({ city: "Hyderabad", diet: "veg", allergens: [] });
    // Find a price below every safe dish in the city, so nothing can fit.
    const prices = [...cat.dishes.values()]
      .filter((d) => cat.restaurants.get(d.restaurant_id)?.city === "Hyderabad" && d.veg_type === "veg")
      .map((d) => d.price);
    const cap = Math.min(...prices) - 1;
    const res = ok(await runTool("search_restaurants", u, { max_price: cap }));
    expect(res.total_matches).toBe(0);
    expect(res.restaurants).toEqual([]);
    expect(res.closest_over_budget.price).toBeGreaterThan(cap);
    expect(res.closest_over_budget.over_by).toBe(res.closest_over_budget.price - cap);
    expect(res.closest_over_budget.dish.safe_for_you).toBe(true);
    expect(res.note).toMatch(/Nothing safe/);
  });

  it("adds nothing extra when dishes do fit", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg", allergens: [] });
    const res = ok(await runTool("search_restaurants", u, { max_price: 400 }));
    expect(res.total_matches).toBeGreaterThan(0);
    expect(res.closest_over_budget).toBeUndefined();
  });
});

describe("no match at any price", () => {
  it("doesn't offer a different dish as the 'closest' (Hyderabad has no desserts)", async () => {
    const u = await makeUser({ city: "Hyderabad", diet: "veg", allergens: [] });
    const res = ok(await runTool("search_restaurants", u, { query: "dessert", max_price: 60 }));
    expect(res.closest_over_budget).toBeUndefined();
    expect(res.note).toMatch(/no safe "dessert" in Hyderabad at any price/);
  });
});
