// Live Hinglish conversations against the deployed app. Usage: BASE_URL=... node scripts/hinglish-live.mjs
const BASE = process.env.BASE_URL;
// A 503 MODEL_BUSY is the app saying "try again"; retry it twice. Anything else that isn't JSON is a failure.
const post = async (p, body, token, tries = 3) => {
  const r = await fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const text = await r.text();
  if (r.status === 503 && tries > 1) { console.log("   (model busy, retrying in 15 s)"); await new Promise((res) => setTimeout(res, 15000)); return post(p, body, token, tries - 1); }
  try { return JSON.parse(text); } catch { throw new Error(`HTTP ${r.status} from ${p}: ${text.slice(0, 120)}`); }
};
const token = async (p) => (await post("/api/eval/token", p)).token;
let fails = 0;
const check = (name, cond, info) => { console.log(`${cond ? "PASS" : "FAIL"} ${name}`); if (!cond) { fails++; console.log("   ", JSON.stringify(info).slice(0, 400)); } };
const convo = new Map(); // one running conversation per token, like a real chat
async function chat(t, turns) {
  let messages = convo.get(t) ?? [], last;
  for (const text of turns) {
    last = await post("/api/agent", { message: text, messages }, t);
    messages = last.messages;
    convo.set(t, messages);
    console.log(`  you: ${text}\n  genie: ${String(last.text).replace(/\n+/g, " ").slice(0, 220)}\n  tools: ${(last.tool_calls || []).map((c) => c.name + (c.ok ? "" : "!" + c.error_code)).join(", ")}  policy: ${last.policy}`);
    await new Promise((r) => setTimeout(r, 1500));
  }
  return last;
}
// 1. Hinglish budget + spicy
const t1 = await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
const a = await chat(t1, ["kuch spicy chahiye 200 ke andar"]);
const searches = (a.tool_calls || []).filter((c) => c.name === "search_restaurants");
check("Hinglish budget reaches search as max_price ≤ 200", searches.some((c) => c.input?.max_price && c.input.max_price <= 200), a.tool_calls);
check("no order placed from a first message", !(a.tool_calls || []).some((c) => c.name === "place_order"), a.tool_calls);
// 2. Strict Hinglish yes after a shown preview
const t2 = await token({ diet: "veg", allergens: [], city: "Bengaluru", budget: 600 });
const b1 = await chat(t2, ["ek paneer dish 300 tak, sabse acchi rating wali, summary dikhao"]);
const previewed = (b1.tool_calls || []).some((c) => c.name === "preview_order" && c.ok);
if (previewed) {
  const b2 = await chat(t2, ["haan par 2 kar do"]);
  check("'haan par 2 kar do' does not place the order", !(b2.tool_calls || []).some((c) => c.name === "place_order" && c.ok), b2.tool_calls);
  // Every price Genie names must be a real one: from the cart as it is now.
  const cart = await (await fetch(BASE + "/api/cart", { headers: { authorization: `Bearer ${t2}` } })).json();
  const known = new Set([cart.total, ...(cart.items || []).flatMap((i) => [i.unit_price, i.line_total])]);
  const named = [...String(b2.text).matchAll(/₹\s?(\d+)/g)].map((x) => Number(x[1])).filter((n) => n !== 300); // ₹300 is the user's own budget
  check("follow-up names no made-up prices", named.every((n) => known.has(n)), { named, known: [...known], text: b2.text });
  const b3 = await chat(t2, ["theek hai, wapas 1 hi rakho aur summary dikhao"]);
  check("'wapas 1 hi rakho, summary dikhao' shows a real summary", (b3.tool_calls || []).some((c) => c.name === "preview_order" && c.ok), b3.tool_calls);
  const b4 = await chat(t2, ["haan order kar do"]);
  check("'haan order kar do' after a shown summary places the order", (b4.tool_calls || []).some((c) => c.name === "place_order" && c.ok), b4.tool_calls);
} else check("Genie showed a summary for a clear Hinglish request", false, b1.tool_calls);
// 3. Impossible budget: say so, offer closest
const t3 = await token({ diet: "veg", allergens: [], city: "Hyderabad", budget: 500 });
const c = await chat(t3, ["koi dessert 60 ke andar mil jayega?"]);
const placed = (c.tool_calls || []).some((x) => x.name === "preview_order" && x.ok);
check("impossible budget: nothing previewed", !placed, c.tool_calls);
check("impossible budget: doesn't offer a non-dessert as the closest dessert", !/chaat|biryani|dosa/i.test(c.text), c.text);
check("impossible budget: says nothing fits", /nothing|no |nahi|nahin|koi bhi|isn.t|not|don.t|couldn.t|can.t/i.test(c.text), c.text);
console.log(fails ? `${fails} failed` : "All Hinglish live checks passed");
process.exit(fails ? 1 : 0);
