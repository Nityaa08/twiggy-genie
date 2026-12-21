"use client";

import { useState } from "react";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const ALLERGENS: [string, string][] = [
  ["peanut", "Peanuts"], ["tree_nut", "Tree nuts"], ["dairy", "Dairy"], ["gluten", "Gluten"],
  ["soy", "Soy"], ["egg", "Egg"], ["shellfish", "Shellfish"],
];

export default function AuthScreen() {
  const [mode, setMode] = useState<"login" | "signup">("signup");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const f = new FormData(e.currentTarget);
    const payload: Record<string, unknown> = { email: f.get("email"), password: f.get("password") };
    if (mode === "signup") {
      Object.assign(payload, {
        name: f.get("name"),
        address: f.get("address"),
        city: f.get("city"),
        diet: f.get("diet"),
        budget: Number(f.get("budget")),
        allergens: f.getAll("allergens"),
      });
    }
    const r = await fetch(`/api/auth/${mode}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    if (r.ok) {
      window.location.reload();
      return;
    }
    const j = await r.json().catch(() => ({}));
    setError(j?.error?.message ?? "Couldn't sign you in. Try again.");
    setBusy(false);
  }

  return (
    <main className="auth">
      <h1>Twiggy Genie</h1>
      <p className="lead">Tell Genie what you&apos;re craving. It finds food that fits your diet and allergies, shows you the order, and only places it when you say yes.</p>

      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={mode === "signup"} onClick={() => setMode("signup")}>Create account</button>
        <button role="tab" aria-selected={mode === "login"} onClick={() => setMode("login")}>Sign in</button>
      </div>

      <form onSubmit={submit}>
        {mode === "signup" && (
          <div className="field">
            <label htmlFor="name">Name</label>
            <input id="name" name="name" autoComplete="name" />
          </div>
        )}
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" required autoComplete="email" />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" minLength={8} required autoComplete={mode === "signup" ? "new-password" : "current-password"} />
        </div>

        {mode === "signup" && (
          <>
            <div className="two">
              <div className="field">
                <label htmlFor="city">City</label>
                <select id="city" name="city" defaultValue="Bengaluru">{CITIES.map((c) => <option key={c}>{c}</option>)}</select>
              </div>
              <div className="field">
                <label htmlFor="diet">Diet</label>
                <select id="diet" name="diet" defaultValue="veg">
                  <option value="veg">Vegetarian</option>
                  <option value="jain">Jain</option>
                  <option value="eggetarian">Eggetarian</option>
                  <option value="nonveg">Non-veg</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor="address">Delivery address</label>
              <input id="address" name="address" placeholder="Flat, street, area" autoComplete="street-address" />
            </div>
            <div className="field">
              <label>Allergies</label>
              <div className="checks">
                {ALLERGENS.map(([v, l]) => (
                  <label key={v}><input type="checkbox" name="allergens" value={v} /><span>{l}</span></label>
                ))}
              </div>
            </div>
            <div className="field">
              <label htmlFor="budget">Usual budget per order (₹)</label>
              <input id="budget" name="budget" type="number" min={50} max={100000} defaultValue={500} />
            </div>
          </>
        )}

        {error && <p className="err" role="alert">{error}</p>}
        <button className="btn go" disabled={busy} type="submit" style={{ width: "100%" }}>
          {mode === "signup" ? "Create account" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
