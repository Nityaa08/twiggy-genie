import { requireUser } from "@/lib/auth";
import { listOrders } from "@/lib/commerce";
import { body, json, route, toolRoute } from "@/lib/http";

// POST /api/orders { confirmation_id, confirm_high_value? }
export const POST = toolRoute("place_order", (req) => body(req));
export const GET = route(async (req) => json({ orders: await listOrders(await requireUser(req), 20) }));
