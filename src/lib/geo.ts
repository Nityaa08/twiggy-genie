// Delivery ETA = prep time + travel time (brief, M2).
// Travel: straight-line distance x 1.3 road factor, at 25 km/h city speed, plus 5 min pickup/handover.

export const CITY_CENTERS: Record<string, { lat: number; lng: number }> = {
  // Mean of the dataset's restaurant coordinates per city.
  Bengaluru: { lat: 12.968, lng: 77.5871 },
  Mumbai: { lat: 19.059, lng: 72.8782 },
  Delhi: { lat: 28.6225, lng: 77.2146 },
  Hyderabad: { lat: 17.3892, lng: 78.4804 },
  Pune: { lat: 18.5116, lng: 73.8745 },
  Chennai: { lat: 13.0689, lng: 80.2747 },
};
export const CITIES = Object.keys(CITY_CENTERS);

const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru", bengaluru: "Bengaluru", blr: "Bengaluru",
  mumbai: "Mumbai", bombay: "Mumbai",
  delhi: "Delhi", "new delhi": "Delhi", ncr: "Delhi",
  hyderabad: "Hyderabad", hyd: "Hyderabad",
  pune: "Pune", poona: "Pune",
  chennai: "Chennai", madras: "Chennai",
};

export function normalizeCity(input: string | undefined | null): string {
  const c = CITY_ALIASES[String(input ?? "").trim().toLowerCase()];
  if (!c) throw new Error(`Twiggy delivers in ${CITIES.join(", ")}. Unknown city "${input}".`);
  return c;
}

export const ROAD_FACTOR = 1.3;
export const SPEED_KMPH = 25;
export const PICKUP_MINUTES = 5;
export const MAX_DELIVERY_KM = 15; // straight-line radius

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function travelMinutes(km: number): number {
  return Math.ceil(PICKUP_MINUTES + ((km * ROAD_FACTOR) / SPEED_KMPH) * 60);
}

export function etaMinutes(prepMinutes: number, km: number): number {
  return prepMinutes + travelMinutes(km);
}
