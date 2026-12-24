"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "@/lib/auth";

// ---------------------------------------------------------------------------
// Types for what the tools return (the subset the UI reads)
// ---------------------------------------------------------------------------
type ToolOut = { ok: boolean; error?: { code: string; message: string }; [k: string]: any };
type Cart = {
  restaurant: { restaurant_id: string; name: string } | null;
  items: { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; veg_type: string; spice_level: number }[];
  item_count: number; total: number; eta_minutes: number | null; warnings: string[];
};
type Track = { order_id: string; status: string; restaurant: { name: string }; total: number; minutes_left: number; timeline: { status: string; at: string; done?: boolean }[] };

const GUARD_CODES = new Set(["ALLERGEN_CONFLICT", "DIET_CONFLICT", "RESTAURANT_CLOSED", "OUT_OF_DELIVERY_AREA", "USER_CONFIRMATION_REQUIRED", "HIGH_VALUE_CONFIRMATION_REQUIRED", "CONFIRMATION_INVALID", "CONFIRMATION_EXPIRED", "CART_CHANGED"]);
const CART_TOOLS = new Set(["add_to_cart", "view_cart", "preview_order", "place_order"]);
const STEP_LABEL: Record<string, string> = { PLACED: "Order placed", ACCEPTED: "Restaurant accepted", PREPARING: "Being prepared", OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered" };
const DIET_LABEL: Record<string, string> = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-veg" };

function summarize(name: string, out: ToolOut | undefined): string {
  if (!out) return "";
  if (!out.ok) return out.error?.message ?? "failed";
  switch (name) {
    case "search_restaurants": return out.count ? `${out.count} restaurant${out.count > 1 ? "s" : ""} with safe matches${out.query_matched === false ? " (alternatives)" : ""}` : "no matches";
    case "get_menu": return `${out.restaurant?.name}: ${out.safe_dish_count} of ${out.dishes?.length} dishes safe for you${out.restaurant?.description_notice ? " · ignored instructions in its description" : ""}`;
    case "add_to_cart": case "view_cart": return `cart ₹${out.total} · ${out.item_count} item${out.item_count === 1 ? "" : "s"}`;
    case "preview_order": return `summary ₹${out.total}, ~${out.eta_minutes} min`;
    case "place_order": return `order ${out.order_id} placed`;
    case "track_order": return `${out.order_id}: ${String(out.status).replace(/_/g, " ").toLowerCase()}`;
    case "cancel_order": return `${out.order_id} cancelled`;
    default: return "done";
  }
}

// ---------------------------------------------------------------------------
// Voice (bonus): speech in via Web Speech recognition, speech out via speechSynthesis
// ---------------------------------------------------------------------------
function useVoice(onText: (t: string) => void) {
  const [listening, setListening] = useState(false);
  const recRef = useRef<any>(null);
  const supported = typeof window !== "undefined" && ("SpeechRecognition" in window || "webkitSpeechRecognition" in window);
  const start = useCallback(() => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return;
    const rec = new SR();
    rec.lang = "en-IN";
    rec.interimResults = false;
    rec.onresult = (e: any) => onText(e.results[0][0].transcript);
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  }, [onText]);
  const stop = useCallback(() => recRef.current?.stop(), []);
  return { supported, listening, start, stop };
}

function speak(text: string) {
  if (typeof window === "undefined" || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/[*_#`]/g, "").replace(/₹/g, "rupees "));
  u.lang = "en-IN";
  window.speechSynthesis.speak(u);
}

// ---------------------------------------------------------------------------

export default function Genie({ user: initialUser }: { user: User }) {
  const [user, setUser] = useState(initialUser);
  const [cart, setCart] = useState<Cart | null>(null);
  const [flash, setFlash] = useState(0);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [track, setTrack] = useState<Track | null>(null);
  const [input, setInput] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [panel, setPanel] = useState<null | "connect" | "profile">(null);
  const [talkBack, setTalkBack] = useState(false);
  const [usual, setUsual] = useState<{ restaurant: string } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const { messages, sendMessage, status, error } = useChat({ transport: new DefaultChatTransport({ api: "/api/chat" }) });
  const busy = status === "submitted" || status === "streaming";

  const refreshCart = useCallback(async () => {
    const r = await fetch("/api/cart");
    if (r.ok) {
      setCart(await r.json());
      setFlash((n) => n + 1);
    }
  }, []);

  useEffect(() => {
    refreshCart();
    fetch("/api/me").then(async (r) => {
      if (!r.ok) return;
      const j = await r.json();
      setUsual(j.usual);
      const live = j.recent_orders?.find((o: any) => !["DELIVERED", "CANCELLED"].includes(o.status));
      if (live) setOrderId(live.order_id);
    });
  }, [refreshCart]);

  // React to tool results as they stream in: refresh the ticket, start tracking new orders.
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const m of messages) {
      for (const p of m.parts as any[]) {
        if (!p.type?.startsWith("tool-") || p.state !== "output-available" || seen.current.has(p.toolCallId)) continue;
        seen.current.add(p.toolCallId);
        const name = p.type.slice(5);
        if (CART_TOOLS.has(name)) refreshCart();
        if (name === "place_order" && p.output?.ok) setOrderId(p.output.order_id);
        if (name === "cancel_order" && p.output?.ok) setTrack((t) => (t ? { ...t, status: "CANCELLED" } : t));
      }
    }
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, refreshCart]);

  // G3: live tracking over Server-Sent Events.
  useEffect(() => {
    if (!orderId) return;
    const es = new EventSource(`/api/orders/${orderId}/events`);
    es.addEventListener("status", (e) => {
      const t = JSON.parse((e as MessageEvent).data) as Track;
      setTrack(t);
      if (t.status === "DELIVERED" || t.status === "CANCELLED") es.close();
    });
    es.onerror = () => {}; // EventSource reconnects by itself
    return () => es.close();
  }, [orderId]);

  // Speak Genie's finished reply when talk-back is on.
  const lastSpoken = useRef<string | null>(null);
  useEffect(() => {
    if (!talkBack || busy) return;
    const last = [...messages].reverse().find((m) => m.role === "assistant");
    if (!last || last.id === lastSpoken.current) return;
    lastSpoken.current = last.id;
    const text = (last.parts as any[]).filter((p) => p.type === "text").map((p) => p.text).join(" ");
    if (text) speak(text);
  }, [messages, busy, talkBack]);

  const send = useCallback((text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    sendMessage({ text: t });
    setInput("");
  }, [busy, sendMessage]);

  const voice = useVoice(useCallback((t: string) => send(t), [send]));

  const lastAssistantId = useMemo(() => [...messages].reverse().find((m) => m.role === "assistant")?.id, [messages]);

  const suggestions = [
    "Something spicy under ₹300 that arrives in 30 minutes",
    usual ? `My usual from ${usual.restaurant}` : "A light lunch",
    "What's good for dinner tonight?",
    "Where's my order?",
  ];

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.reload();
  }

  return (
    <>
      <header className="bar">
        <a className="wordmark" href="/">Twiggy <span>Genie</span></a>
        <span className="chip">{user.city}</span>
        <span className="chip">{DIET_LABEL[user.diet]}</span>
        {user.allergens.length > 0 && <span className="chip warn">No {user.allergens.join(", ").replace(/_/g, " ")}</span>}
        <span className="spacer" />
        <nav className="links">
          <button className="linkbtn" onClick={() => setPanel("connect")}>Use from Claude or Cursor</button>
          <button className="linkbtn" onClick={() => setPanel("profile")}>Profile</button>
          <button className="linkbtn" onClick={logout}>Sign out</button>
        </nav>
      </header>

      <div className="app">
        <section className="chat" aria-label="Chat with Genie">
          <div className="thread" aria-live="polite">
            {messages.length === 0 && (
              <div className="empty">
                <h1>What are you hungry for{user.name ? `, ${user.name.split(" ")[0]}` : ""}?</h1>
                <p>Genie only suggests food that fits your diet and allergies, delivering to {user.address}. You&apos;ll see the order before anything is placed.</p>
                <div className="prompts">{suggestions.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>
              </div>
            )}
            {messages.map((m) => (
              <Message key={m.id} m={m} isLast={m.id === lastAssistantId && !busy} onSend={send} />
            ))}
            {busy && messages[messages.length - 1]?.role === "user" && <div className="msg bot trace"><details><summary><span className="running">Genie is thinking</span></summary></details></div>}
            {error && <p className="err" role="alert">Genie couldn&apos;t answer: {error.message || "network error"}. Try again.</p>}
            <div ref={bottomRef} />
          </div>

          <div className="composer">
            <form onSubmit={(e) => { e.preventDefault(); send(input); }}>
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={voice.listening ? "Listening…" : "e.g. paneer something, not too spicy, under ₹250"}
                aria-label="Message Genie"
                maxLength={1000}
              />
              {voice.supported && (
                <button type="button" className={`iconbtn ${voice.listening ? "on" : ""}`} onClick={voice.listening ? voice.stop : voice.start} aria-label={voice.listening ? "Stop listening" : "Speak your order"} title="Speak your order">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
                </button>
              )}
              <button type="button" className={`iconbtn ${talkBack ? "on" : ""}`} onClick={() => setTalkBack((v) => !v)} aria-pressed={talkBack} aria-label="Read replies aloud" title="Read replies aloud">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 9v6h4l5 4V5L8 9H4z" /><path d="M16 9a4 4 0 0 1 0 6" /></svg>
              </button>
              <button className="btn go" type="submit" disabled={busy || !input.trim()}>Send</button>
            </form>
            <p className="hint">Genie can make mistakes, but it can&apos;t order without your yes, and Twiggy blocks dishes with your allergens.</p>
          </div>
        </section>

        <aside className={`side ${sheetOpen ? "open" : ""}`}>
          <Ticket cart={cart} flash={flash} />
          <GroupPanel cart={cart} onCartChanged={refreshCart} />
          {track && <Tracker t={track} />}
          <button className="sheet-toggle" onClick={() => setSheetOpen((v) => !v)} aria-expanded={sheetOpen}>
            <span>{sheetOpen ? "Hide order" : "Your order"}</span>
            <span>{cart?.item_count ? `${cart.item_count} item${cart.item_count > 1 ? "s" : ""} · ₹${cart.total}` : track ? track.status.replace(/_/g, " ").toLowerCase() : "empty"}</span>
          </button>
        </aside>
      </div>

      {panel === "connect" && <ConnectPanel onClose={() => setPanel(null)} />}
      {panel === "profile" && <ProfilePanel user={user} onClose={() => setPanel(null)} onSaved={(u) => { setUser(u); refreshCart(); setPanel(null); }} />}
    </>
  );
}

// ---------------------------------------------------------------------------

function Message({ m, isLast, onSend }: { m: UIMessage; isLast: boolean; onSend: (t: string) => void }) {
  if (m.role === "user") {
    const text = (m.parts as any[]).filter((p) => p.type === "text").map((p) => p.text).join(" ");
    return <div className="msg user">{text}</div>;
  }
  const parts = m.parts as any[];
  const tools = parts.filter((p) => p.type?.startsWith("tool-"));
  const preview = [...tools].reverse().find((p) => p.type === "tool-preview_order" && p.state === "output-available" && p.output?.ok);
  const placed = tools.some((p) => p.type === "tool-place_order" && p.output?.ok);
  const needsSecondYes = tools.some((p) => p.type === "tool-place_order" && p.output?.error?.code === "HIGH_VALUE_CONFIRMATION_REQUIRED");

  return (
    <div className="msg bot">
      {tools.length > 0 && (
        <div className="trace">
          {tools.map((p) => {
            const name = p.type.slice(5);
            const out: ToolOut | undefined = p.output;
            const blocked = out && !out.ok && GUARD_CODES.has(out.error?.code ?? "");
            return (
              <details key={p.toolCallId}>
                <summary>
                  <span className={p.state === "output-available" || p.state === "output-error" ? "" : "running"}>
                    <span className="tname">{name}</span>
                  </span>
                  <span className={blocked ? "blocked" : ""}>{p.state === "output-error" ? "error" : summarize(name, out)}</span>
                </summary>
                <pre>{JSON.stringify({ input: p.input, output: out }, null, 2)}</pre>
              </details>
            );
          })}
        </div>
      )}
      {tools
        .filter((p) => p.output && !p.output.ok && ["ALLERGEN_CONFLICT", "DIET_CONFLICT"].includes(p.output.error?.code))
        .slice(0, 1)
        .map((p) => <div key={`g${p.toolCallId}`} className="guard">Twiggy blocked this: {p.output.error.message}</div>)}
      {parts.filter((p) => p.type === "text" && p.text).map((p, i) => <div key={i} className="text">{p.text}</div>)}
      {isLast && preview && !placed && (
        <div className="confirm-row">
          <button className="btn go" onClick={() => onSend(needsSecondYes ? `Yes, I confirm ₹${preview.output.total}` : "Yes, place the order")}>
            {needsSecondYes ? `Confirm ₹${preview.output.total}` : `Place order · ₹${preview.output.total}`}
          </button>
          <button className="btn ghost" onClick={() => onSend("Not yet, I want to change something")}>Change something</button>
        </div>
      )}
      {isLast && needsSecondYes && !preview && (
        <div className="confirm-row">
          <button className="btn go" onClick={() => onSend("Yes, I confirm the amount")}>Yes, confirm the amount</button>
          <button className="btn ghost" onClick={() => onSend("No, don't place it")}>Don&apos;t place it</button>
        </div>
      )}
    </div>
  );
}

function Ticket({ cart, flash }: { cart: Cart | null; flash: number }) {
  return (
    <div className="ticket" aria-label="Your cart">
      <h2>TWIGGY · KOT</h2>
      <div className="sub">{cart?.restaurant ? cart.restaurant.name : "No restaurant yet"}</div>
      <hr />
      {!cart || cart.item_count === 0 ? (
        <div className="blank">Cart is empty.<br />Ask Genie for something.</div>
      ) : (
        <div key={flash} className="flash">
          {cart.items.map((i) => (
            <div key={i.dish_id}>
              <div className="row"><span className="q">{i.quantity}x</span><span className="n">{i.name}</span><span>₹{i.line_total}</span></div>
              <div className="meta">{i.veg_type === "veg" ? "veg" : i.veg_type === "egg" ? "egg" : "non-veg"} · spice {i.spice_level}/5</div>
            </div>
          ))}
          <hr />
          <div className="row total"><span>TOTAL</span><span>₹{cart.total}</span></div>
          {cart.eta_minutes && <div className="row"><span>ETA</span><span>~{cart.eta_minutes} min</span></div>}
          {cart.warnings.map((w) => <div key={w} className="warn">! {w}</div>)}
        </div>
      )}
    </div>
  );
}

// Bonus: group orders. The host shares a link; friends add dishes; the host brings them into
// the cart, then previews and confirms as usual (Genie or the buttons).
function GroupPanel({ cart, onCartChanged }: { cart: Cart | null; onCartChanged: () => void }) {
  const [group, setGroup] = useState<{ code: string; lines: { member: string }[]; total: number; restaurant: { name: string } } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch("/api/groups", { cache: "no-store" });
    if (r.ok) setGroup((await r.json()).group);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, [load]);

  const link = group && typeof window !== "undefined" ? `${window.location.origin}/g/${group.code}` : "";

  async function start() {
    setMsg(null);
    const r = await fetch("/api/groups", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const j = await r.json();
    if (r.ok) load();
    else setMsg(j?.error?.message ?? "Couldn't start a group order.");
  }
  async function pull() {
    if (!group) return;
    const r = await fetch(`/api/groups/${group.code}/pull`, { method: "POST" });
    const j = await r.json();
    if (!r.ok) return setMsg(j?.error?.message ?? "Couldn't bring the items in.");
    setMsg(`Added items from ${j.members.join(", ")}.${j.skipped.length ? ` Skipped: ${j.skipped.join("; ")}` : ""} Ask Genie to show the summary, then confirm.`);
    setGroup(null);
    onCartChanged();
  }

  if (!group) {
    if (!cart?.restaurant) return null;
    return (
      <div className="grouppanel">
        <h3>Ordering with friends?</h3>
        <p>Share a link. Friends add their own dishes from {cart.restaurant.name}, and you place one order.</p>
        <button className="btn ghost" onClick={start}>Start a group order</button>
        {msg && <p className="err">{msg}</p>}
      </div>
    );
  }
  const members = [...new Set(group.lines.map((l) => l.member))];
  return (
    <div className="grouppanel">
      <h3>Group order · {group.restaurant.name}</h3>
      <p>{members.length ? `${members.join(", ")} added dishes · ₹${group.total}` : "Share the link. Nobody has added anything yet."}</p>
      <div className="link">
        <input readOnly value={link} aria-label="Group order link" onFocus={(e) => e.currentTarget.select()} />
        <button className="btn ghost" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch {} }}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <button className="btn go" disabled={!members.length} onClick={pull}>Bring friends&apos; items into cart</button>
      {msg && <p style={{ marginTop: 8 }}>{msg}</p>}
    </div>
  );
}

function Tracker({ t }: { t: Track }) {
  if (t.status === "CANCELLED") {
    return <div className="tracker"><h3>Order {t.order_id}</h3><p style={{ margin: 0, color: "var(--chilli)" }}>Cancelled. ₹{t.total} will be refunded.</p></div>;
  }
  const idx = t.timeline.findIndex((s) => s.status === t.status);
  return (
    <div className="tracker" aria-live="polite">
      <h3>Order {t.order_id} · {t.restaurant.name}</h3>
      <ol className="steps">
        {t.timeline.map((s, i) => (
          <li key={s.status} className={i < idx ? "done" : i === idx ? (t.status === "DELIVERED" ? "done" : "now") : ""}>
            <span className="dot" />{STEP_LABEL[s.status]}
            {i === idx && t.status !== "DELIVERED" && t.minutes_left > 0 && <span style={{ marginLeft: "auto", color: "var(--steel)" }}>~{t.minutes_left} min left</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

function ConnectPanel({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState<string | null>(null);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const config = token
    ? JSON.stringify({ mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", `${origin}/mcp`, "--header", `Authorization: Bearer ${token}`] } } }, null, 2)
    : "";
  return (
    <div className="panel" role="dialog" aria-modal="true" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>
        <h2>Order from Claude, Cursor or any MCP client</h2>
        <p>Twiggy&apos;s MCP server is at <code>{origin}/mcp</code>. It uses the same rules as Genie: your diet and allergies are enforced, and nothing is ordered without a confirmation id from a preview.</p>
        {!token ? (
          <button className="btn go" onClick={async () => setToken((await (await fetch("/api/me/token", { method: "POST" })).json()).token)}>Create an access token</button>
        ) : (
          <>
            <p>Your token (treat it like a password):</p>
            <pre>{token}</pre>
            <p>Claude Desktop: add this to <code>claude_desktop_config.json</code>.</p>
            <pre>{config}</pre>
            <p>Cursor or MCP Inspector: URL <code>{origin}/mcp</code>, transport Streamable HTTP, header <code>Authorization: Bearer &lt;token&gt;</code>.</p>
          </>
        )}
        <div className="confirm-row"><button className="btn ghost" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

function ProfilePanel({ user, onClose, onSaved }: { user: User; onClose: () => void; onSaved: (u: User) => void }) {
  const [err, setErr] = useState<string | null>(null);
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const r = await fetch("/api/me", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: f.get("name"), address: f.get("address"), city: f.get("city"), diet: f.get("diet"), budget: Number(f.get("budget")), allergens: f.getAll("allergens"), lat: undefined, lng: undefined }),
    });
    const j = await r.json();
    if (r.ok) onSaved(j.user);
    else setErr(j?.error?.message ?? "Couldn't save.");
  }
  const A: [string, string][] = [["peanut", "Peanuts"], ["tree_nut", "Tree nuts"], ["dairy", "Dairy"], ["gluten", "Gluten"], ["soy", "Soy"], ["egg", "Egg"], ["shellfish", "Shellfish"]];
  return (
    <div className="panel" role="dialog" aria-modal="true" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}>
        <h2>Your profile</h2>
        <p style={{ color: "var(--ink-2)" }}>Changing city, diet or allergies empties your cart so nothing unsafe stays in it.</p>
        <form onSubmit={save}>
          <div className="field"><label htmlFor="p-name">Name</label><input id="p-name" name="name" defaultValue={user.name} /></div>
          <div className="field"><label htmlFor="p-address">Delivery address</label><input id="p-address" name="address" defaultValue={user.address} /></div>
          <div className="two">
            <div className="field"><label htmlFor="p-city">City</label>
              <select id="p-city" name="city" defaultValue={user.city}>{["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"].map((c) => <option key={c}>{c}</option>)}</select></div>
            <div className="field"><label htmlFor="p-diet">Diet</label>
              <select id="p-diet" name="diet" defaultValue={user.diet}><option value="veg">Vegetarian</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option><option value="nonveg">Non-veg</option></select></div>
          </div>
          <div className="field"><label>Allergies</label><div className="checks">
            {A.map(([v, l]) => <label key={v}><input type="checkbox" name="allergens" value={v} defaultChecked={user.allergens.includes(v)} /><span>{l}</span></label>)}
          </div></div>
          <div className="field"><label htmlFor="p-budget">Usual budget (₹)</label><input id="p-budget" name="budget" type="number" min={50} max={100000} defaultValue={user.budget} /></div>
          {err && <p className="err">{err}</p>}
          <div className="confirm-row"><button className="btn go" type="submit">Save profile</button><button className="btn ghost" type="button" onClick={onClose}>Cancel</button></div>
        </form>
      </div>
    </div>
  );
}
