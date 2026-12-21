import { requireUser } from "@/lib/auth";
import { trackOrder } from "@/lib/commerce";
import { route } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 300;

// G3: Server-Sent Events. Pushes the order's status whenever it changes, until it is
// DELIVERED or CANCELLED. The browser's EventSource reconnects by itself if the stream ends.
export const GET = route(async (req, ctx: { params: Promise<{ id: string }> }) => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const first = await trackOrder(user, id); // 404s via ToolError if not this user's order
  const enc = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  const started = Date.now();

  const stream = new ReadableStream({
    start(controller) {
      let last = "";
      const send = (data: unknown) => controller.enqueue(enc.encode(`event: status\ndata: ${JSON.stringify(data)}\n\n`));
      const done = (s: string) => s === "DELIVERED" || s === "CANCELLED";
      send(first);
      last = first.status;
      if (done(last)) return controller.close();
      timer = setInterval(async () => {
        try {
          const t = await trackOrder(user, id);
          if (t.status !== last) {
            last = t.status;
            send(t);
          } else controller.enqueue(enc.encode(`: keep-alive\n\n`));
          if (done(t.status) || Date.now() - started > 270_000) {
            clearInterval(timer);
            controller.close();
          }
        } catch {
          clearInterval(timer);
          controller.close();
        }
      }, 3000);
    },
    cancel() {
      clearInterval(timer);
    },
  });
  req.signal.addEventListener("abort", () => clearInterval(timer));
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive" } });
});
