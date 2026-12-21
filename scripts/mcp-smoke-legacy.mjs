// Same flow as mcp-smoke.ts, but with the older MCP SDK 1.x client (2025-era Streamable HTTP),
// which many hosts and test harnesses still use.
// Usage: npm i --no-save @modelcontextprotocol/sdk@1 && BASE_URL=... node scripts/mcp-smoke-legacy.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
let failures = 0;
const check = (n, c, d) => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${!c && d !== undefined ? "  -> " + JSON.stringify(d).slice(0, 300) : ""}`); if (!c) failures++; };

const tok = async (p) => (await (await fetch(`${BASE}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) })).json()).token;
const connect = async (t) => {
  const c = new Client({ name: "legacy-smoke", version: "1.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${t}` } } }));
  return c;
};
const call = async (c, name, args = {}) => {
  const r = await c.callTool({ name, arguments: args });
  let data = r.structuredContent;
  if (!data) { try { data = JSON.parse(r.content?.[0]?.text ?? "{}"); } catch { data = { error: { message: r.content?.[0]?.text } }; } }
  return { isError: !!r.isError, data };
};

const c = await connect(await tok({ diet: "nonveg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }));
const v = c.getServerVersion();
check("initialize with SDK 1.x", !!v, v);
const names = (await c.listTools()).tools.map((t) => t.name);
check("8 tools listed", ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"].every((n) => names.includes(n)), names);
const s = await call(c, "search_restaurants", { query: "biryani" });
check("search", !s.isError && s.data.restaurants.length > 0, s.data);
const m = await call(c, "get_menu", { restaurant_id: "R001" });
check("get_menu", !m.isError && m.data.dishes.length === 25);
const peanut = m.data.dishes.find((d) => d.allergens.includes("peanut"));
if (peanut) check("allergen blocked", (await call(c, "add_to_cart", { dish_id: peanut.dish_id })).data.error?.code === "ALLERGEN_CONFLICT");
const safe = m.data.dishes.find((d) => d.safe_for_you);
check("add", !(await call(c, "add_to_cart", { dish_id: safe.dish_id, quantity: 1 })).isError);
check("view_cart", (await call(c, "view_cart")).data.item_count === 1);
check("place without preview fails", (await call(c, "place_order", { confirmation_id: "nope" })).isError);
const p = await call(c, "preview_order");
const o = await call(c, "place_order", { confirmation_id: p.data.confirmation_id });
check("preview -> place", !o.isError && /^TWG-/.test(o.data.order_id), o.data);
check("track", !(await call(c, "track_order", { order_id: o.data.order_id })).isError);
check("cancel", (await call(c, "cancel_order", { order_id: o.data.order_id })).data.status === "CANCELLED");
// Unknown extra arguments (e.g. a harness passing city) must not break calls.
const extra = await call(c, "search_restaurants", { query: "dosa", city: "Bengaluru" });
check("unknown extra argument tolerated", !extra.isError || /city/.test(JSON.stringify(extra.data)), extra.data);
await c.close();
console.log(failures ? `\n${failures} failed` : "\nAll legacy-client checks passed");
process.exit(failures ? 1 : 0);
