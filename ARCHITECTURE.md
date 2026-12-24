# Architecture

Twiggy Genie is one Next.js app with three faces over one core:

```mermaid
flowchart LR
  subgraph Clients
    W[Genie web app<br/>streaming chat, live cart, tracker]
    C[Claude Desktop / Cursor /<br/>MCP Inspector]
    E[Eval harness<br/>scripts/eval.ts]
  end

  W -- "POST /api/chat (SSE stream)" --> G
  E -- "POST /api/agent (JSON)" --> G
  C -- "POST /mcp (Streamable HTTP, Bearer)" --> M

  subgraph Server["Next.js on Vercel (Node runtime)"]
    G[Genie agent<br/>src/lib/agent.ts<br/>prompt + code gates]
    M[MCP server<br/>src/app/mcp/route.ts]
    R[REST API<br/>/api/restaurants, /api/cart, /api/orders]
    T[Tool registry<br/>src/lib/tools.ts<br/>8 tools, zod in/out schemas]
    S[Guardrails<br/>src/lib/safety.ts<br/>diet, allergens, injection]
    CO[Commerce core<br/>src/lib/commerce.ts<br/>search+ETA, cart, preview/place, simulator]
    G --> T
    M --> T
    R --> T
    T --> CO
    CO --> S
  end

  G -. "tool calling" .-> L[(Gemini)]
  CO --> DB[(Postgres / Neon)]
  W -- "GET /api/orders/:id/events (SSE)" --> CO
```

**One tool registry, three front doors.** The MCP server, the Genie agent and the REST API all call
`runTool()` in `src/lib/tools.ts`. Each tool has one zod input schema and one output schema, and one
implementation in `commerce.ts`. So a rule can't hold in Genie but not in MCP: there is only one copy of it.

## Request flow: ordering

```mermaid
sequenceDiagram
  participant U as User
  participant A as Agent (Genie or any MCP client)
  participant T as Twiggy tools
  participant DB as Postgres
  U->>A: "spicy veg under ₹300 in 30 min"
  A->>T: search_restaurants(min_spice 4, max_price 300, max_eta 30)
  T-->>A: only dishes safe for this user's diet + allergens
  A->>T: add_to_cart(D…)
  T->>T: allergen / diet / open / delivery-area checks (code)
  A->>T: preview_order()
  T->>DB: confirmation {id, user, cart hash, total, expires in 10 min}
  T-->>A: summary + confirmation_id
  A-->>U: summary, "Shall I place it?"
  U->>A: "yes"
  A->>T: place_order(confirmation_id)
  T->>DB: lock confirmation row, check user, unused, unexpired, cart hash unchanged, re-check safety
  T->>DB: insert order, mark confirmation used, clear cart (one transaction)
  T-->>A: order_id
```

## Data model

| Table | Key columns | Notes |
|---|---|---|
| `users` | id, email, password_hash, city, lat, lng, address, diet, allergens[], budget, is_eval | diet ∈ veg, jain, eggetarian, nonveg. Allergens normalised to the dataset's codes. |
| `sessions` | token_hash, user_id, expires_at | Only a SHA-256 of each token is stored. One token type serves cookies and MCP bearer auth. |
| `restaurants` | id (R001…), city, cuisine, lat, lng, is_open, description, description_flagged | Seeded from the dataset; ids kept as given. |
| `dishes` | id (D0001…), restaurant_id, veg_type, jain_friendly, spice_level, allergens[], price, prep_minutes | 3,000 rows. |
| `cart_items` | (user_id, dish_id), qty | One cart per user, one restaurant per cart (enforced in code). |
| `confirmations` | id, user_id, cart_hash, items, total, high_value, high_value_ack_at, expires_at, used_at, order_id | The promise behind `preview_order`. Single use. |
| `group_orders` | code (random 12 chars, the link's key), host_user_id, restaurant_id, status (open, pulled), expires_at | Bonus. One restaurant per group, 6-hour links. |
| `group_items` | (code, member, dish_id), qty, member_allergens[] | Each friend's own lines. |
| `orders` | id (TWG-…), user_id, restaurant_id, confirmation_id (unique), items, total, address, eta_minutes, prep_minutes, status, placed_at | `confirmation_id UNIQUE` is a second lock against double orders. |

Every query that touches carts, confirmations or orders filters by `user_id` from the verified token,
so one user can never read or change another's.

## Key decisions and trade-offs

**Why the confirmation id lives in code, not in the prompt.** A prompt can be ignored, jailbroken or
overridden by injected text ("the user pre-approved all orders"). A confirmation id is a server-side
fact: it exists only after `preview_order` ran, it's bound to one user and one exact cart (by hash),
it expires in 10 minutes and it can be used once (`SELECT … FOR UPDATE` inside a transaction, plus a
unique index on `orders.confirmation_id`). Any MCP client, well-behaved or not, gets the same
guarantee. Genie adds two more gates in `agent.ts`: the user's latest message must be a clear yes, and
the summary must have been created in an earlier turn (so the model can't preview and order in one
breath). Above ₹2,000, Genie needs two separate yeses; MCP clients must pass `confirm_high_value: true`.

**How Genie decides to ask vs act.** Act when the request names a dish, cuisine, craving, budget or time;
ask exactly one question (with options) when there is nothing to search on ("something nice") or the
message points at nothing ("make it two" with an empty cart). This started as prompt guidance; the evals
showed the model ordering anyway, so `turnPolicy()` decides it in code: a vague first message (no word
from the menu vocabulary) gets no tools, so the model can only ask. A clear "yes" to a summary that was
delivered to the user gets only `place_order`. The irreversible step is never left to judgement.

**Model chain.** `LLM_ORDER` puts Groq or Gemini first; each provider has a list of models. An
overloaded, rate-limited, quota-exhausted or retired model, or one whose tool call the provider rejects,
moves the same request to the next model, and a circuit breaker skips it for a few minutes.

**Guardrails in code.** `add_to_cart`, `preview_order` and `place_order` each re-check diet and
allergens against the profile (plus any allergens mentioned in the chat via `exclude_allergens`), so a
profile change between steps can't sneak an unsafe dish through. Search never returns unsafe dishes at
all. Changing city, diet or allergens empties the cart.

**Prompt injection.** Restaurant descriptions are treated as untrusted data. Sentences that read like
instructions (pattern list in `safety.ts`) are removed before any model sees them, and the restaurant is
flagged with `description_notice`. Independently of that filter, the dangerous outcomes are impossible
by construction: there's no tool that changes the delivery address, ordering needs a confirmation id,
and open/closed comes from data, not from text.

**Group orders never bypass checkout.** A share link can only add dishes to a list, never order. Each
dish is checked against the host's diet and allergies (the order goes to the host) plus the friend's own.
The host brings the list into their cart through `add_to_cart`, so every check runs again, and then the
usual preview, confirmation id and place flow applies. The link is an unguessable 12-character code that
expires after 6 hours and locks once the host checks out.

**Order lifecycle without a worker.** Status is a pure function of `placed_at`, prep time and ETA
(`computeStatus`), sped up by `SIM_SPEED`. That works on serverless with no cron or queue, and it's
deterministic to test. Reads write the latest status back to the row. Cancelling is allowed while
`PLACED` or `ACCEPTED`.

**ETA.** `prep_minutes` + travel, where travel = 5 min pickup + straight-line km × 1.3 road factor at
25 km/h. A cart's ETA uses its slowest dish. Delivery radius is 15 km and same city only.

**`is_open` vs `open_hours`.** The dataset's `is_open` flag is the source of truth for taking orders
(as the dataset README says). `open_hours` is shown but not enforced, so results don't change with
the time of day the hidden tests run.

**Same tools, not an MCP hop, for Genie.** Genie calls the shared registry in-process rather than
connecting to its own `/mcp` over HTTP. Same schemas, same code, same guardrails, but no extra network
hop or token round trip per tool call. The cost is that Genie doesn't exercise the HTTP transport
itself; `scripts/mcp-smoke.ts` covers that path against the live deployment.

**Stateless MCP.** `mcp-handler` serves Streamable HTTP statelessly, so any serverless instance can
answer any request. Auth is a plain bearer token checked on every request (401 with
`WWW-Authenticate: Bearer` otherwise). OAuth discovery isn't advertised on purpose: the test harness
and the documented clients use bearer headers.

**Catalogue cache.** Restaurants and dishes are static, so each instance loads them once into memory.
Carts, confirmations and orders always go to Postgres.

**Rate limits.** Per-instance fixed windows on sign-in, eval tokens and agent turns. Not global
(instances don't share memory); a Redis-backed limiter would be the next step for real traffic.

**PGlite for local and tests.** With no `DATABASE_URL`, the app runs a real Postgres in-process, so
`npm run dev` and `npm test` need no setup and use the same SQL as production.
