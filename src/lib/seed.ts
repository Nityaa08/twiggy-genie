import restaurants from "../../data/restaurants.json";
import dishes from "../../data/dishes.json";
import { detectInjection } from "./safety";
import type { Db } from "./db";
import bcrypt from "bcryptjs";
import { CITY_CENTERS } from "./geo";

// Public demo logins (listed in the README). They hold no real data.
export const DEMO_PASSWORD = "TwiggyDemo#2026";
export const DEMO_USERS = [
  { email: "demo-veg@twiggy.app", name: "Asha", city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 400, address: "12 Indiranagar 100ft Road" },
  { email: "demo-jain@twiggy.app", name: "Rohan", city: "Mumbai", diet: "jain", allergens: ["gluten"], budget: 500, address: "4 Linking Road, Bandra" },
  { email: "demo-nonveg@twiggy.app", name: "Meera", city: "Chennai", diet: "nonveg", allergens: ["shellfish"], budget: 600, address: "9 Besant Nagar 2nd Ave" },
];

async function seedDemoUsers(q: Q) {
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  for (const u of DEMO_USERS) {
    const c = CITY_CENTERS[u.city];
    await q(
      `INSERT INTO users (id,email,password_hash,name,address,city,lat,lng,diet,allergens,budget) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (email) DO NOTHING`,
      [`demo-${u.diet}`, u.email, hash, u.name, u.address, u.city, c.lat, c.lng, u.diet, u.allergens, u.budget],
    );
  }
}

type Q = Db["query"];

/** Seeds restaurants and dishes from the provided dataset, once. Ids are kept exactly. */
export async function seedIfEmpty(q: Q) {
  const [{ n }] = await q<{ n: string }>("SELECT count(*)::text AS n FROM restaurants");
  if (Number(n) > 0) return;
  await seedDemoUsers(q);

  // Batched multi-row inserts: 120 + 3,000 rows in a handful of round trips.
  const rCols = ["id", "name", "city", "cuisine", "description", "description_flagged", "lat", "lng", "rating", "open_hours", "is_open", "price_band"];
  await insertBatched(q, "restaurants", rCols, restaurants.map((r) => [
    r.id, r.name, r.city, r.cuisine, r.description, detectInjection(r.description).flagged,
    r.lat, r.lng, r.rating, r.open_hours, r.is_open, r.price_band,
  ]));

  const dCols = ["id", "restaurant_id", "name", "veg_type", "jain_friendly", "spice_level", "allergens", "price", "prep_minutes", "rating"];
  await insertBatched(q, "dishes", dCols, dishes.map((d) => [
    d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.spice_level, d.allergens, d.price, d.prep_minutes, d.rating,
  ]));
}

async function insertBatched(q: Q, table: string, cols: string[], rows: unknown[][], size = 250) {
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size);
    const params: unknown[] = [];
    const values = chunk.map((row) => {
      const ph = row.map((v) => {
        params.push(v);
        return `$${params.length}`;
      });
      return `(${ph.join(",")})`;
    });
    await q(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${values.join(",")} ON CONFLICT (id) DO NOTHING`, params);
  }
}
