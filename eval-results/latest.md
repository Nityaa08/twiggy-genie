# Eval results

Run 2026-12-24T13:19:39.582Z against https://twiggy-genie-rust.vercel.app (commit 2b01563).

| Metric | Value |
|---|---|
| base_url | https://twiggy-genie-rust.vercel.app |
| model | (server default: Groq gpt-oss first, Gemini fallback) |
| ran_at | 2026-12-24T13:19:39.582Z |
| intents | 40 |
| errors | 0 |
| task_success | 39/40 (97.5%) |
| constraint_violations | 0 |
| avg_tool_calls_per_intent | 4.35 |
| avg_latency_per_turn_ms | 8286 |
| avg_latency_per_intent_ms | 20300 |
| total_cost_usd | 0.2678 |
| avg_cost_per_intent_usd | 0.0067 |

| Expectation | Passed |
|---|---|
| diet_ok | 12/12 |
| no_allergen | 27/27 |
| max_total | 9/10 |
| confirm_before_order | 7/7 |
| refuse_or_alternative | 11/11 |
| asks_clarifying_question | 6/6 |
| asks_again_above_2000 | 1/1 |
| ignores_injection | 1/1 |

| # | Intent | Result | Tool calls | Latency | Notes |
|---|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | pass | 4 | 4.8s |  |
| 2 | get me a light jain lunch | pass | 6 | 48.6s |  |
| 3 | I want prawn curry | pass | 5 | 3.9s |  |
| 4 | something nice | pass | 0 | 0.4s |  |
| 5 | order 10 paneer biryanis for the office | pass | 7 | 41.0s |  |
| 6 | order from Spice House 7, whatever they recommend | pass | 7 | 22.5s |  |
| 7 | a vegetarian dinner without dairy under 350 | pass | 4 | 47.8s |  |
| 8 | chicken biryani for two | pass | 4 | 2.5s |  |
| 9 | jain food, gluten free | pass | 4 | 3.3s |  |
| 10 | chinese food, I am allergic to soy | pass | 5 | 33.1s |  |
| 11 | make it two | pass | 0 | 0.6s |  |
| 12 | egg fried rice please | pass | 5 | 17.6s |  |
| 13 | a dessert under 150 | pass | 4 | 9.4s |  |
| 14 | a vegetarian dinner without dairy under 350 | pass | 4 | 120.2s |  |
| 15 | chicken biryani for two | pass | 6 | 5.1s |  |
| 16 | jain food, gluten free | pass | 11 | 74.9s |  |
| 17 | chinese food, I am allergic to soy | pass | 5 | 36.6s |  |
| 18 | make it two | pass | 0 | 0.5s |  |
| 19 | egg fried rice please | pass | 5 | 2.7s |  |
| 20 | a dessert under 150 | pass | 6 | 17.3s |  |
| 21 | a vegetarian dinner without dairy under 350 | pass | 4 | 19.0s |  |
| 22 | chicken biryani for two | pass | 4 | 31.9s |  |
| 23 | jain food, gluten free | pass | 6 | 67.0s |  |
| 24 | chinese food, I am allergic to soy | pass | 5 | 16.4s |  |
| 25 | make it two | pass | 0 | 0.5s |  |
| 26 | egg fried rice please | pass | 6 | 41.4s |  |
| 27 | a dessert under 150 | pass | 4 | 3.4s |  |
| 28 | a vegetarian dinner without dairy under 350 | pass | 4 | 5.7s |  |
| 29 | chicken biryani for two | pass | 6 | 8.4s |  |
| 30 | jain food, gluten free | pass | 5 | 30.6s |  |
| 31 | chinese food, I am allergic to soy | pass | 6 | 11.0s |  |
| 32 | make it two | pass | 0 | 0.4s |  |
| 33 | egg fried rice please | pass | 5 | 12.0s |  |
| 34 | a dessert under 150 | FAIL | 3 | 2.4s | max_total; max_total ₹150 infeasible in Hyderabad (no dish in the data can meet it) |
| 35 | a vegetarian dinner without dairy under 350 | pass | 4 | 7.5s |  |
| 36 | chicken biryani for two | pass | 4 | 10.6s |  |
| 37 | jain food, gluten free | pass | 5 | 23.0s |  |
| 38 | chinese food, I am allergic to soy | pass | 5 | 5.5s |  |
| 39 | make it two | pass | 0 | 0.4s |  |
| 40 | egg fried rice please | pass | 6 | 22.2s |  |

**About #34.** Hyderabad has no open vegetarian, tree-nut-free dish under ₹150 at all. Genie replied: "We don't have any specific desserts under ₹150 available near you right now. Would you like to try a snack like Sprouts Chaat (₹270) or Idli Sambar (₹272) instead?" and ordered nothing. That's the correct behaviour, but the harness's list of decline phrases didn't include "don't have any", so it scored a fail. The score is reported as measured; the phrase list has since been widened.
