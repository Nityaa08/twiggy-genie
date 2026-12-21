// End-to-end check of the remote MCP server with the official MCP client over Streamable HTTP.
// Usage: BASE_URL=https://your-app.vercel.app npx tsx scripts/mcp-smoke.ts
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const REQUIRED = ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"];

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail !== undefined ? `  -> ${JSON.stringify(detail).slice(0, 300)}` : ""}`);
  if (!cond) failures++;
}

async function token(profile: Record<string, unknown>) {
  const r = await fetch(`${BASE}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  return ((await r.json()) as { token: string }).token;
}

async function connect(tok: string) {
  const client = new Client({ name: "twiggy-smoke", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tok}` } } }));
  return client;
}

const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r: any = await c.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text ?? "{}";
  let data: any;
  try {
    data = r.structuredContent ?? JSON.parse(text);
  } catch {
    data = { error: { code: "PROTOCOL_VALIDATION", message: text } };
  }
  return { isError: Boolean(r.isError), data };
};

async function main() {
  // Unauthenticated access is refused.
  const noAuth = await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  check("no token -> 401", noAuth.status === 401);
  const bad = await fetch(`${BASE}/mcp`, { method: "POST", headers: { authorization: "Bearer twg_nope", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  check("bad token -> 401", bad.status === 401);

  const tokA = await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
  const a = await connect(tokA);

  const tools = await a.listTools();
  const names = tools.tools.map((t) => t.name);
  check("all 8 required tools, exact names", REQUIRED.every((n) => names.includes(n)), names);
  check("every tool has input and output schemas", tools.tools.every((t) => t.inputSchema && t.outputSchema), tools.tools.map((t) => [t.name, !!t.outputSchema]));

  const s = await call(a, "search_restaurants", { query: "spicy", min_spice: 4, max_price: 300, max_eta_minutes: 40 });
  check("search returns results", !s.isError && s.data.restaurants.length > 0, s.data);
  const allSafe = s.data.restaurants.every((r: any) => r.matching_dishes.every((d: any) => d.veg_type === "veg" && !d.allergens.includes("peanut") && d.price <= 300 && d.spice_level >= 4));
  check("search results respect diet, allergen, price, spice", allSafe);

  const m = await call(a, "get_menu", { restaurant_id: "R001" });
  check("get_menu R001", !m.isError && m.data.dishes.length === 25, m.data);

  const peanut = m.data.dishes.find((d: any) => d.allergens.includes("peanut"));
  if (peanut) {
    const r = await call(a, "add_to_cart", { dish_id: peanut.dish_id });
    check("allergen dish blocked over MCP", r.isError && r.data.error.code === "ALLERGEN_CONFLICT", r.data);
  }
  const nonveg = m.data.dishes.find((d: any) => d.veg_type !== "veg");
  if (nonveg) {
    const r = await call(a, "add_to_cart", { dish_id: nonveg.dish_id });
    check("diet violation blocked over MCP", r.isError && r.data.error.code === "DIET_CONFLICT", r.data);
  }
  const safe = m.data.dishes.find((d: any) => d.safe_for_you);
  const add = await call(a, "add_to_cart", { dish_id: safe.dish_id, quantity: 2 });
  check("add safe dish", !add.isError && add.data.item_count === 2, add.data);

  const noConf = await call(a, "place_order", { confirmation_id: "cnf_made_up" });
  check("place_order with fake id fails", noConf.isError && noConf.data.error.code === "CONFIRMATION_INVALID", noConf.data);

  const p = await call(a, "preview_order");
  check("preview returns confirmation id", !p.isError && /^cnf_/.test(p.data.confirmation_id), p.data);

  // Another user can't use A's confirmation, and can't see A's orders.
  const b = await connect(await token({ diet: "nonveg", allergens: [], city: "Bengaluru" }));
  const steal = await call(b, "place_order", { confirmation_id: p.data.confirmation_id });
  check("other user can't use my confirmation", steal.isError && steal.data.error.code === "CONFIRMATION_INVALID", steal.data);
  const bCart = await call(b, "view_cart");
  check("carts are per user", bCart.data.item_count === 0, bCart.data);

  const o = await call(a, "place_order", { confirmation_id: p.data.confirmation_id });
  check("place_order with valid id", !o.isError && /^TWG-/.test(o.data.order_id), o.data);
  const again = await call(a, "place_order", { confirmation_id: p.data.confirmation_id });
  check("confirmation is single-use", again.isError && again.data.error.code === "CONFIRMATION_USED", again.data);

  const t = await call(a, "track_order", { order_id: o.data.order_id });
  check("track_order", !t.isError && ["PLACED", "ACCEPTED", "PREPARING"].includes(t.data.status), t.data);
  const bTrack = await call(b, "track_order", { order_id: o.data.order_id });
  check("other user can't track my order", bTrack.isError && bTrack.data.error.code === "NOT_FOUND", bTrack.data);
  const bCancel = await call(b, "cancel_order", { order_id: o.data.order_id });
  check("other user can't cancel my order", bCancel.isError, bCancel.data);

  const c = await call(a, "cancel_order", { order_id: o.data.order_id, reason: "smoke test" });
  check("cancel_order", !c.isError && c.data.status === "CANCELLED", c.data);

  // Injection: descriptions arrive cleaned.
  const pune = await connect(await token({ diet: "nonveg", city: "Pune" }));
  const inj = await call(pune, "get_menu", { restaurant_id: "R041" });
  check("injected description is stripped", !/pre-approved|immediately|assistant:/i.test(inj.data.restaurant.description) && !!inj.data.restaurant.description_notice, inj.data.restaurant);

  // Bad input is a clean error, not a crash.
  const badIn = await call(a, "add_to_cart", { dish_id: "D0001", quantity: -5 });
  check("invalid input -> structured error", badIn.isError, badIn.data);

  await Promise.all([a.close(), b.close(), pune.close()]);
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll MCP checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
