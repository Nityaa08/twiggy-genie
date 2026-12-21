import { body, toolRoute } from "@/lib/http";

// POST /api/cart/items { dish_id, quantity?, mode?: "add"|"set", replace_cart? }
export const POST = toolRoute("add_to_cart", (req) => body(req));
