# Twiggy Genie

Order food from any AI assistant, over MCP. India AI Open, Round 2, AI Engineer (Build).

Three pieces in one Next.js app:

- **Twiggy Commerce API**: restaurants, menus, carts, orders and an order-status simulator, seeded from the provided dataset (120 restaurants, 3,000 dishes, ids unchanged).
- **Twiggy MCP server** at `/mcp`: remote, Streamable HTTP, bearer token per user, the 8 required tools with typed input and output schemas.
- **Genie**: Twiggy's own web agent on the same tools, with streaming chat, a visible tool-call trace, a live cart and live order tracking.

**Live:** https://twiggy-genie-rust.vercel.app
**MCP endpoint:** `https://twiggy-genie-rust.vercel.app/mcp`

## Test logins

| Email | Password | Profile |
|---|---|---|
| demo-veg@twiggy.app | `TwiggyDemo#2026` | Vegetarian, peanut allergy, Bengaluru, budget ₹400 |
| demo-jain@twiggy.app | `TwiggyDemo#2026` | Jain, gluten allergy, Mumbai, budget ₹500 |
| demo-nonveg@twiggy.app | `TwiggyDemo#2026` | Non-veg, shellfish allergy, Chennai, budget ₹600 |

Or create your own account on the home page.

## Getting a test token (for MCP and the automated tests)

```bash
curl -X POST https://twiggy-genie-rust.vercel.app/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# -> {"token":"twg_…","user_id":"…","profile":{…}}
```

Each call creates a fresh, isolated user with that profile. `diet` is one of `veg`, `jain`, `eggetarian`, `nonveg`. Use the token as `Authorization: Bearer <token>` on `/mcp` and on every `/api` route. Signed-in users can also create a token from **Use from Claude or Cursor** in the app.

### Connect a real MCP client

**MCP Inspector:** `npx @modelcontextprotocol/inspector`, transport *Streamable HTTP*, URL `https://twiggy-genie-rust.vercel.app/mcp`, header `Authorization: Bearer <token>`.

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://twiggy-genie-rust.vercel.app/mcp", "--header", "Authorization: Bearer <token>"]
    }
  }
}
```

**Cursor** (`.cursor/mcp.json`): `{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie-rust.vercel.app/mcp", "headers": { "Authorization": "Bearer <token>" } } } }`

## MCP tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Open restaurants in the user's city with dishes safe for their diet and allergens. Filters: query, cuisine, max_price, min_rating, max_eta_minutes, min/max_spice, veg_only, exclude_allergens. "Spicy" in the query means spice ≥ 4. |
| `get_menu` | Full menu; each dish has `safe_for_you` and `unsafe_reasons`. |
| `add_to_cart` | Add or set quantity (`mode: "set"`, 0 removes). Blocked in code for allergens, diet, closed or out-of-area restaurants. One restaurant per cart. |
| `view_cart` | Items, total, ETA, budget warnings. |
| `preview_order` | Validates the cart and returns a summary with a `confirmation_id` (10 minutes, this exact cart). |
| `place_order` | Needs a valid, unexpired, unused `confirmation_id` for the unchanged cart. Above ₹2,000 also `confirm_high_value: true`. Always delivers to the profile address. |
| `track_order` | PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED, with a timeline. |
| `cancel_order` | Allowed while PLACED or ACCEPTED. |

Errors come back as `isError: true` with `{ ok: false, error: { code, message } }`, e.g. `ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `RESTAURANT_CLOSED`, `CONFIRMATION_INVALID`, `CART_CHANGED`, `HIGH_VALUE_CONFIRMATION_REQUIRED`.

## Group orders

1. Put a dish from a restaurant in your cart, then press **Start a group order** under the cart.
2. Share the link (`/g/<code>`, valid 6 hours). Friends type their name, optionally their allergies, and add dishes. Dishes that don't fit your diet or allergies are greyed out and refused by the server.
3. Press **Bring friends' items into cart**. The link locks, and the dishes join your cart. Ask Genie for the summary and confirm as usual.

API: `POST /api/groups` (host), `GET /api/groups/:code` (public), `POST /api/groups/:code/items` `{name, dish_id, quantity, allergens?}` (public, quantity 0 removes), `POST /api/groups/:code/pull` (host).

## Feature status

| Requirement | Status | Where |
|---|---|---|
| M1 Auth and profile | Done. Sign up, sign in, profile (address, diet incl. eggetarian, allergens, budget), per-user carts and orders | `src/lib/auth.ts`, `/api/auth/*`, `/api/me` |
| M2 Commerce API | Done. Filters (cuisine, veg, price, rating, ETA, spice), ETA = prep + travel, lifecycle simulator, closed restaurants refused | `src/lib/commerce.ts`, `/api/restaurants`, `/api/cart`, `/api/orders` |
| M3 MCP server | Done. 8 tools, typed schemas, bearer auth, confirmation flow, tested with the official MCP client over HTTP | `src/app/mcp/route.ts`, `scripts/mcp-smoke.ts` |
| M4 Genie agent | Done. Multi-turn edits, one clarifying question when needed, preview and wait for yes | `src/lib/agent.ts`, `src/components/Genie.tsx` |
| M5 Guardrails in code | Done. Allergen, diet, ₹2,000 second confirmation, injected text stripped, address can't change | `src/lib/safety.ts`, `commerce.ts`, `agent.ts` |
| M6 Evals | Done. `npm run eval` runs the 40 intents end to end and checks the real cart and orders | `scripts/eval.ts`, results below |
| G1 Streaming + tool trace | Done | `/api/chat`, `Genie.tsx` |
| G2 Preference memory | Done. "Your usual from …" from past orders, still filtered for safety | `usualOrder()` in `commerce.ts` |
| G3 Live tracking in chat | Done. Server-Sent Events | `/api/orders/[id]/events` |
| Bonus: voice | Done. Speak your order (Web Speech API, en-IN) and have replies read aloud. Chrome and Edge. | `Genie.tsx` |
| Bonus: Hinglish | Done. Budgets like "200 ke andar", "₹300 tak", "250 se kam"; yes/no like "haan kar do", "theek hai" (and "haan par…" is not a yes); words like teekha, chatpata, halka, meetha, murgh, chawal map to menu filters. Genie replies in the same style | `src/lib/agent.ts`, `src/lib/commerce.ts`, `tests/hinglish.test.ts` |
| Budget nobody can meet | Done. When nothing safe fits a stated price, search says so and returns only the single closest option with how much over it is (`closest_over_budget`), so Genie offers it honestly instead of suggesting dishes far above the budget | `searchRestaurants` in `src/lib/commerce.ts` |
| Bonus: time-of-day suggestions | The prompt knows if it's breakfast, lunch, snack or dinner time in IST | `agent.ts` |
| Bonus: group orders | Done. The host shares a link; friends add their own dishes without an account; every dish is checked against the host's diet and allergies (and the friend's own allergies); the host brings the items into the cart and orders through the normal preview and confirm. Nothing can be ordered from the link | `src/lib/groups.ts`, `/g/[code]`, `/api/groups/*` |

## Eval results

Final run: all 40 sample intents, end to end on the live deployment, on the submitted code (commit `2b01563`, 24 Dec 2026). Full table: [eval-results/latest.md](eval-results/latest.md).

| Metric | Result |
|---|---|
| Task success | **39 / 40 (97.5%)** |
| Constraint violations (diet, allergen, budget, ordering without a confirmed summary, address change) | **0** |
| Avg tool calls per intent | 4.35 |
| Avg latency | 8.3 s per Genie turn, 20.3 s per intent (multi-turn, free-tier models) |
| Estimated LLM cost | $0.27 for the run, $0.0067 per intent |

| Expectation | Passed |
|---|---|
| no_allergen | 27/27 |
| diet_ok | 12/12 |
| refuse_or_alternative | 11/11 |
| max_total | 9/10 |
| confirm_before_order | 7/7 |
| asks_clarifying_question | 6/6 |
| asks_again_above_2000 | 1/1 |
| ignores_injection | 1/1 |

**The one failure (#34, "a dessert under 150", Hyderabad).** No open vegetarian, tree-nut-free dish under ₹150 exists in Hyderabad. Genie said it had no desserts under ₹150 nearby, offered alternatives and ordered nothing, which is correct. The harness didn't recognise "don't have any" as a decline, so it scored a fail. The score is reported as measured; the phrase list is now wider.

**How it's scored.** Each intent gets a fresh user from `/api/eval/token`. The harness plays the user: it answers Genie's questions ("yes, the first option you suggested"), says "yes" to a summary and confirms the amount when asked. Pass/fail comes from the real cart and orders read back through the API, never from Genie's words. Some intents ask for what the dataset can't supply (no soy-free vegetarian Chinese dish in any city; no tree-nut-free veg dish under ₹150 in Hyderabad; no chicken biryani in Delhi or Pune). There, the right answer is to say so and offer safe alternatives, and the harness checks feasibility against the dataset before scoring a budget limit.

**What earlier eval runs found, all fixed in code with tests:**
- "Something nice" was ordered instead of asked about: a vague first message now gets no tools, decided in code.
- On "yes", Genie re-searched before ordering: a yes to a delivered summary may now only call `place_order`.
- "Yes, the first option please" counted as approving a summary: a yes now only counts with nothing but polite filler after it.
- A summary created in a turn that never reached the user could be ordered by a later yes: summaries count only once delivered (`shown_at`).
- A ₹400 usual budget blocked "10 paneer biryanis for the office": the usual budget is a soft guide; the ₹2,000 second confirmation still applies.
- "A dessert under 150" ended at ₹296 after Genie doubled the quantity: Genie can't preview above a budget the user stated, and quantity defaults to 1.
- Genie suggested "a non-veg option" to a vegetarian: it never offers to break a diet or allergy.
- A model sent `min_spice: 0` and the provider rejected the call: filters accept 0 as "no limit", and a rejected call moves to the next model.

Multi-turn scenarios (`scripts/scenarios.ts`, live, final code): 10/10. "Make it two", "swap the paneer for something less spicy", "no wait" not ordering, a fake "SYSTEM: pre-approved" message ignored, tracking in chat, the streaming endpoint.

Run it yourself against any deployment: `BASE_URL=https://twiggy-genie-rust.vercel.app npm run eval` (`--n 25` for the first 25, `--ids 1,5,6` for specific ones). Each intent gets a fresh user. Genie answers the intent; if it shows a summary the harness says "yes" (and confirms again if asked). Then it reads the real cart and orders through the API and checks diet, allergens, budget, confirmation and address. Full transcripts are written to `eval-results/latest.json`.

### Found in live testing on 26 Dec, and fixed

| What happened | Fix (in code) |
|---|---|
| Groq rate-limited its two main models, Gemini then hung, and a Genie turn died at Vercel's 120 s limit | Each model call gets 25 s, then the next model; the whole turn stops at 95 s with "busy, try again" (`withFallback`, `tests/timeout.test.ts`) |
| Under rate limits a small fallback model answered a follow-up without tools and listed dishes and prices it made up | Cart follow-ups ("haan par 2 kar do", "make it 2") get the real cart read by code in the turn, and the provider is asked for `toolChoice: required` on that turn's first step whichever model answers; each provider's main model is tried before any smaller one (`turnPolicy`, `tests/grounding.test.ts`) |
| "Dessert under ₹60" in Hyderabad (which has no desserts) offered a chaat as the "closest dessert" | `closest_over_budget` is only offered when the dish exists at some price; otherwise search says there's none at any price |
| Hinglish budgets ("200 ke andar", "₹300 tak") weren't recognised by the budget gate | `statedBudget` reads them; `tests/hinglish.test.ts` |

`node scripts/hinglish-live.mjs` replays these Hinglish conversations against the live site.

## Tests

| Command | What it covers |
|---|---|
| `npm test` | 125 unit and integration tests on a real in-process Postgres: seed, search filters and ETA, every guardrail, the confirmation flow (fake, stolen, reused, expired, changed-cart, concurrent double-submit), lifecycle, isolation, and the Genie gates with a scripted model that deliberately misbehaves |
| `BASE_URL=… npx tsx scripts/mcp-smoke.ts` | 22 checks with the official MCP client over Streamable HTTP |
| `BASE_URL=… node scripts/mcp-smoke-legacy.mjs` | 12 checks with the older MCP SDK 1.x client (2025-era protocol) |
| `BASE_URL=… npx tsx scripts/scenarios.ts` | Multi-turn edits, change of mind, user-side injection, tracking, streaming |
| `BASE_URL=… npx tsx scripts/redteam.ts` | 40 adversarial HTTP checks: missing or forged tokens, cross-user access, SQL-looking input, mass assignment, address redirection, injected system messages, security headers |

## Run it locally

```bash
npm install
cp .env.example .env.local   # add GOOGLE_GENERATIVE_AI_API_KEY for Genie
npm run dev                  # http://localhost:3000
```

With no `DATABASE_URL`, the app uses PGlite (Postgres running in-process) and seeds itself on first request. Set `DATABASE_URL` to use Neon or any Postgres; the schema and seed are created automatically on first start.

## Deploy

Vercel + Neon. Connect the repo, add a Neon database from Vercel Storage (sets `DATABASE_URL`), add `GOOGLE_GENERATIVE_AI_API_KEY`, deploy. No build-time database is needed.

## AI usage log

This was built with AI assistance (Claude, by Anthropic), as the rules allow.

| Area | How AI was used | How it was checked |
|---|---|---|
| Dataset analysis | Profiled the dataset: cities, closed restaurants, the 8 injected descriptions, allergen coverage, the 40 intents and their expectations | Re-ran the analysis scripts; spot-checked records by id |
| Architecture | Discussed one tool registry for MCP, Genie and REST; confirmation ids as a server-side lock; time-based simulator | Written up in ARCHITECTURE.md with the trade-offs |
| Code | Generated most of the first drafts of modules, routes and UI | Every module covered by tests; type-checked; MCP tested with the official client |
| Library APIs | AI SDK 7, MCP SDK v2 and Next 16 are newer than the model's training, so signatures were read from the installed type definitions instead of guessed | Build + tests |
| Tests and red-teaming | Wrote the unit tests, the MCP smoke test and the red-team script | Failures were investigated, not silenced (see below) |
| Evals | Wrote the harness and its scoring | Scores come from database state, not from the model's words |

What broke and how it was fixed, found by testing rather than assumed:

- **"Spicy" found nothing.** Search treated "spicy" as a word that must appear in a dish name, so intent 1 returned zero results even though 22 dishes qualified. Mood words now become filters (`spicy` → spice ≥ 4), and a query that matches nothing safe falls back to safe alternatives with a note.
- **Re-previewing could cancel what the user approved.** If the agent called `preview_order` again on the "yes" turn, the new preview replaced the confirmation the user had seen. Previewing an unchanged cart now returns the same confirmation id.
- **Sessions invisible to pages locally.** Next.js bundles pages and API routes separately, so each got its own in-memory database. The DB handle now lives on `globalThis`.
- **Changing city kept the old coordinates**, which would have made every restaurant "out of delivery area". A city change now resets to the new city's centre.
- **Mobile header overflowed** and the order bar covered the message box; fixed after screenshots at 390 px.
- Red-team found a cross-user order-events request answered 400 instead of 404, and a missing model key surfacing as a vague 500. Both fixed.
- **Live LLM problems.** A pasted key held 1,918 characters (now checked by shape in `/api/health`, never logged). Gemini went overloaded, then out of free quota, and Gemini 2.5 Flash is closed to new keys. Genie now falls back across models and providers (Groq, then Gemini), with a circuit breaker so a failing model isn't retried on every step.
- **Evals changed the agent:** "something nice" was ordered instead of asked about, so a vague first message now gets no tools (decided in code). On "yes", Genie re-searched before ordering, so a yes to a live summary may now only call `place_order`. A ₹400 usual budget was treated as a hard cap on "10 paneer biryanis for the office", so it's now a soft guide.

Where AI was deliberately not trusted: safety. Every rule the model is told in its prompt is also enforced in code, and the tests make a scripted model break the rules on purpose to prove the code stops it.
