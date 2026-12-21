import { getDb } from "./db";

// The catalogue (120 restaurants, 3,000 dishes) is static seed data, so each server
// instance loads it once and keeps it in memory. Carts and orders always hit the database.

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  description_flagged: boolean;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface Catalog {
  restaurants: Map<string, Restaurant>;
  dishes: Map<string, Dish>;
  dishesByRestaurant: Map<string, Dish[]>;
  byCity: Map<string, Restaurant[]>;
}

let catalogPromise: Promise<Catalog> | null = null;

export function getCatalog(): Promise<Catalog> {
  if (!catalogPromise) {
    catalogPromise = load().catch((e) => {
      catalogPromise = null;
      throw e;
    });
  }
  return catalogPromise;
}

async function load(): Promise<Catalog> {
  const db = await getDb();
  const rs = await db.query<Restaurant>(`SELECT * FROM restaurants ORDER BY id`);
  const ds = await db.query<Dish>(`SELECT * FROM dishes ORDER BY id`);
  const restaurants = new Map<string, Restaurant>();
  const byCity = new Map<string, Restaurant[]>();
  for (const r of rs) {
    const rr = { ...r, rating: Number(r.rating), lat: Number(r.lat), lng: Number(r.lng) };
    restaurants.set(r.id, rr);
    byCity.set(r.city, [...(byCity.get(r.city) ?? []), rr]);
  }
  const dishes = new Map<string, Dish>();
  const dishesByRestaurant = new Map<string, Dish[]>();
  for (const d of ds) {
    const dd = { ...d, rating: Number(d.rating) };
    dishes.set(d.id, dd);
    dishesByRestaurant.set(d.restaurant_id, [...(dishesByRestaurant.get(d.restaurant_id) ?? []), dd]);
  }
  return { restaurants, dishes, dishesByRestaurant, byCity };
}

export function __resetCatalogForTests() {
  catalogPromise = null;
}
