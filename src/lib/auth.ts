import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { getDb } from "./db";
import { normalizeAllergens, normalizeDiet, type Diet } from "./safety";
import { CITY_CENTERS, normalizeCity } from "./geo";

// Opaque bearer tokens. We store only a SHA-256 of each token, so a database leak
// does not leak live sessions. The same token works as a web cookie and as the MCP bearer.

export interface User {
  id: string;
  email: string;
  name: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number;
  is_eval: boolean;
}

const SESSION_DAYS = 30;
export const SESSION_COOKIE = "twiggy_session";

let DUMMY_HASH: string | undefined;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export class AuthError extends Error {
  constructor(message: string, public status = 401) {
    super(message);
  }
}

export interface ProfileInput {
  name?: string;
  address?: string;
  city: string;
  lat?: number;
  lng?: number;
  diet: string;
  allergens?: string[];
  budget?: number;
}

export function cleanProfile(p: ProfileInput) {
  const city = normalizeCity(p.city);
  const center = CITY_CENTERS[city];
  const lat = Number.isFinite(p.lat) ? Number(p.lat) : center.lat;
  const lng = Number.isFinite(p.lng) ? Number(p.lng) : center.lng;
  const budget = p.budget === undefined || p.budget === null ? 500 : Math.round(Number(p.budget));
  if (!Number.isFinite(budget) || budget < 50 || budget > 100000) throw new AuthError("Budget must be between 50 and 100000.", 400);
  return {
    name: String(p.name ?? "").slice(0, 80),
    address: String(p.address ?? "").slice(0, 200) || `${city} (city centre)`,
    city,
    lat,
    lng,
    diet: normalizeDiet(p.diet),
    allergens: normalizeAllergens(p.allergens ?? []),
    budget,
  };
}

export async function createUser(email: string, password: string, profile: ProfileInput, isEval = false): Promise<User> {
  const e = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new AuthError("Enter a valid email.", 400);
  if (password.length < 8) throw new AuthError("Password must be at least 8 characters.", 400);
  const p = cleanProfile(profile);
  const db = await getDb();
  const hash = await bcrypt.hash(password, 10);
  const id = randomUUID();
  try {
    const rows = await db.query<User>(
      `INSERT INTO users (id,email,password_hash,name,address,city,lat,lng,diet,allergens,budget,is_eval)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id,email,name,address,city,lat,lng,diet,allergens,budget,is_eval`,
      [id, e, hash, p.name, p.address, p.city, p.lat, p.lng, p.diet, p.allergens, p.budget, isEval],
    );
    return rows[0];
  } catch (err) {
    if (String((err as Error).message).includes("duplicate")) throw new AuthError("That email is already registered.", 409);
    throw err;
  }
}

export async function verifyPassword(email: string, password: string): Promise<User> {
  const db = await getDb();
  const rows = await db.query<User & { password_hash: string }>(
    `SELECT id,email,name,address,city,lat,lng,diet,allergens,budget,is_eval,password_hash FROM users WHERE email=$1`,
    [email.trim().toLowerCase()],
  );
  // Compare against a dummy hash when the user doesn't exist, so timing doesn't reveal which emails exist.
  DUMMY_HASH ??= await bcrypt.hash("not-a-real-password", 10);
  const hash = rows[0]?.password_hash ?? DUMMY_HASH;
  const ok = await bcrypt.compare(password, hash);
  if (!rows[0] || !ok) throw new AuthError("Wrong email or password.");
  const { password_hash: _ignored, ...user } = rows[0];
  return user;
}

export async function issueToken(userId: string): Promise<string> {
  const token = "twg_" + randomBytes(32).toString("base64url");
  const db = await getDb();
  await db.query(`INSERT INTO sessions (token_hash,user_id,expires_at) VALUES ($1,$2, now() + ($3 || ' days')::interval)`, [
    sha256(token),
    userId,
    String(SESSION_DAYS),
  ]);
  return token;
}

export async function revokeToken(token: string) {
  const db = await getDb();
  await db.query(`DELETE FROM sessions WHERE token_hash=$1`, [sha256(token)]);
}

export async function userFromToken(token: string | undefined | null): Promise<User | null> {
  if (!token || !token.startsWith("twg_") || token.length > 200) return null;
  const db = await getDb();
  const rows = await db.query<User>(
    `SELECT u.id,u.email,u.name,u.address,u.city,u.lat,u.lng,u.diet,u.allergens,u.budget,u.is_eval
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash=$1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  return rows[0] ?? null;
}

export async function getUser(id: string): Promise<User | null> {
  const db = await getDb();
  const rows = await db.query<User>(`SELECT id,email,name,address,city,lat,lng,diet,allergens,budget,is_eval FROM users WHERE id=$1`, [id]);
  return rows[0] ?? null;
}

export async function updateProfile(userId: string, input: ProfileInput): Promise<User> {
  const p = cleanProfile(input);
  const db = await getDb();
  const rows = await db.query<User>(
    `UPDATE users SET name=$2,address=$3,city=$4,lat=$5,lng=$6,diet=$7,allergens=$8,budget=$9 WHERE id=$1
     RETURNING id,email,name,address,city,lat,lng,diet,allergens,budget,is_eval`,
    [userId, p.name, p.address, p.city, p.lat, p.lng, p.diet, p.allergens, p.budget],
  );
  // Changing city/diet/allergens can make the current cart unsafe or undeliverable: clear it.
  await db.query(`DELETE FROM cart_items WHERE user_id=$1`, [userId]);
  return rows[0];
}

/** Reads the bearer token from Authorization header first, then the session cookie. */
export function tokenFromRequest(req: Request): string | null {
  const h = req.headers.get("authorization");
  if (h?.toLowerCase().startsWith("bearer ")) return h.slice(7).trim();
  const cookie = req.headers.get("cookie") ?? "";
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

export async function requireUser(req: Request): Promise<User> {
  const user = await userFromToken(tokenFromRequest(req));
  if (!user) throw new AuthError("Not signed in. Send Authorization: Bearer <token> or sign in.");
  return user;
}

export function sessionCookie(token: string) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`;
}
