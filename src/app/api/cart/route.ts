import { requireUser } from "@/lib/auth";
import { clearCart } from "@/lib/commerce";
import { json, route, toolRoute } from "@/lib/http";

export const GET = toolRoute("view_cart", () => ({}));
export const DELETE = route(async (req) => json({ ok: true, ...(await clearCart(await requireUser(req))) }));
