"use client";

import { useCallback, useEffect, useState } from "react";

type Group = {
  code: string;
  status: "open" | "pulled" | "expired";
  host: string;
  restaurant: { restaurant_id: string; name: string; cuisine: string; is_open: boolean };
  house_rules: { diet: string; allergens: string[] };
  menu: { dish_id: string; name: string; price: number; veg_type: string; spice_level: number; allergens: string[]; allowed: boolean; why_not: string[] }[];
  lines: { member: string; dish_id: string; name: string; quantity: number; line_total: number }[];
  total: number;
};

const DIET: Record<string, string> = { veg: "vegetarian", jain: "Jain", eggetarian: "eggetarian", nonveg: "non-veg" };
const ALLERGENS: [string, string][] = [["peanut", "Peanuts"], ["tree_nut", "Tree nuts"], ["dairy", "Dairy"], ["gluten", "Gluten"], ["soy", "Soy"], ["egg", "Egg"], ["shellfish", "Shellfish"]];

function remembered(): string {
  try {
    return localStorage.getItem("twiggy-group-name") ?? "";
  } catch {
    return "";
  }
}

export default function GroupPage({ code }: { code: string }) {
  const [g, setG] = useState<Group | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [mine, setMine] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/groups/${encodeURIComponent(code)}`, { cache: "no-store" });
    const j = await r.json();
    if (r.ok) {
      setG(j);
      setError(null);
    } else setError(j?.error?.message ?? "This group order link doesn't work.");
  }, [code]);

  useEffect(() => {
    setName(remembered());
    load();
    const t = setInterval(load, 5000); // see friends' additions without reloading
    return () => clearInterval(t);
  }, [load]);

  async function change(dishId: string, quantity: number) {
    const n = name.trim();
    if (!n) {
      setError("Enter your name first so the host knows what's yours.");
      return;
    }
    try {
      localStorage.setItem("twiggy-group-name", n);
    } catch {}
    setBusy(dishId);
    const r = await fetch(`/api/groups/${encodeURIComponent(code)}/items`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: n, dish_id: dishId, quantity, allergens: mine }),
    });
    const j = await r.json();
    setBusy(null);
    if (r.ok) {
      setG(j);
      setError(null);
    } else setError(j?.error?.message ?? "Couldn't update the order.");
  }

  if (!g) {
    return (
      <main className="auth">
        <h1>Group order</h1>
        <p className="lead">{error ?? "Loading…"}</p>
      </main>
    );
  }

  const open = g.status === "open";
  const myName = name.trim();
  const myQty = (dishId: string) => g.lines.find((l) => l.member === myName && l.dish_id === dishId)?.quantity ?? 0;
  const byMember = g.lines.reduce<Record<string, typeof g.lines>>((acc, l) => ((acc[l.member] ??= []).push(l), acc), {});
  const rules = [DIET[g.house_rules.diet], ...(g.house_rules.allergens.length ? [`no ${g.house_rules.allergens.join(", ").replace(/_/g, " ")}`] : [])].join(", ");

  return (
    <>
      <header className="bar">
        <a className="wordmark" href="/">Twiggy <span>Genie</span></a>
        <span className="chip">Group order</span>
      </header>
      <div className="app">
        <section className="chat">
          <div className="empty" style={{ marginBottom: 16 }}>
            <h1>{g.host}&apos;s order from {g.restaurant.name}</h1>
            <p>
              Add what you&apos;d like. {g.host} reviews everything and places the order. It goes to {g.host}&apos;s address, so dishes
              that don&apos;t fit {g.host}&apos;s order ({rules}) can&apos;t be added.
            </p>
          </div>

          {!open && <p className="guard">{g.status === "pulled" ? `${g.host} has taken this order to checkout. It can't be changed now.` : "This link has expired."}</p>}

          {open && (
            <>
              <div className="field">
                <label htmlFor="g-name">Your name</label>
                <input id="g-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={30} placeholder="e.g. Priya" />
              </div>
              <div className="field">
                <label>Your allergies (dishes with these are blocked for you)</label>
                <div className="checks">
                  {ALLERGENS.map(([v, l]) => (
                    <label key={v}>
                      <input type="checkbox" checked={mine.includes(v)} onChange={(e) => setMine((m) => (e.target.checked ? [...m, v] : m.filter((x) => x !== v)))} />
                      <span>{l}</span>
                    </label>
                  ))}
                </div>
              </div>
            </>
          )}
          {error && <p className="err" role="alert">{error}</p>}

          <ul style={{ listStyle: "none", padding: 0, margin: "8px 0 0" }}>
            {g.menu.map((d) => {
              const q = myQty(d.dish_id);
              return (
                <li key={d.dish_id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderBottom: "1px solid var(--line)", opacity: d.allowed ? 1 : 0.55 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>{d.name}</div>
                    <div style={{ fontSize: 13, color: "var(--ink-2)" }}>
                      ₹{d.price} · {d.veg_type === "veg" ? "veg" : d.veg_type === "egg" ? "egg" : "non-veg"} · spice {d.spice_level}/5
                      {d.allergens.length ? ` · contains ${d.allergens.join(", ").replace(/_/g, " ")}` : ""}
                      {!d.allowed && <span style={{ color: "var(--chilli)" }}> · not allowed: {d.why_not.join("; ")}</span>}
                    </div>
                  </div>
                  {open && d.allowed && (
                    q > 0 ? (
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <button className="btn ghost" disabled={busy === d.dish_id} onClick={() => change(d.dish_id, q - 1)} aria-label={`One less ${d.name}`}>−</button>
                        <span style={{ minWidth: 18, textAlign: "center" }}>{q}</span>
                        <button className="btn ghost" disabled={busy === d.dish_id || q >= 10} onClick={() => change(d.dish_id, q + 1)} aria-label={`One more ${d.name}`}>+</button>
                      </div>
                    ) : (
                      <button className="btn go" disabled={busy === d.dish_id} onClick={() => change(d.dish_id, 1)}>Add</button>
                    )
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        <aside className="side open static">
          <div className="ticket" aria-label="Group order so far">
            <h2>GROUP ORDER</h2>
            <div className="sub">{g.restaurant.name}</div>
            <hr />
            {g.lines.length === 0 ? (
              <div className="blank">Nothing yet.<br />Be the first to add a dish.</div>
            ) : (
              <>
                {Object.entries(byMember).map(([member, lines]) => (
                  <div key={member} style={{ marginBottom: 8 }}>
                    <div style={{ fontWeight: 700 }}>{member}{member === myName ? " (you)" : ""}</div>
                    {lines.map((l) => (
                      <div className="row" key={l.dish_id}><span className="q">{l.quantity}x</span><span className="n">{l.name}</span><span>₹{l.line_total}</span></div>
                    ))}
                  </div>
                ))}
                <hr />
                <div className="row total"><span>TOTAL</span><span>₹{g.total}</span></div>
              </>
            )}
          </div>
        </aside>
      </div>
    </>
  );
}
