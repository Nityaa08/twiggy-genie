import { SCHEMA_SQL } from "./schema";
import { seedIfEmpty } from "./seed";

// One tiny query interface over two drivers:
//  - DATABASE_URL set  -> node-postgres Pool (Neon in production)
//  - not set           -> PGlite, an in-process Postgres (local dev and tests)
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Runs fn inside BEGIN/COMMIT on a single connection. */
  tx<T>(fn: (q: Db["query"]) => Promise<T>): Promise<T>;
}

// Kept on globalThis: Next.js bundles pages and route handlers separately, and with an
// in-process database they must still share one instance (and one pool in production).
const g = globalThis as unknown as { __twiggyDb?: Promise<Db> | null };

export function getDb(): Promise<Db> {
  if (!g.__twiggyDb) {
    g.__twiggyDb = createDb().catch((e) => {
      g.__twiggyDb = null; // let the next request retry instead of caching a failure
      throw e;
    });
  }
  return g.__twiggyDb;
}

async function createDb(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  let db: Db;
  if (url) {
    const { Pool } = await import("pg");
    // pg treats sslmode=require as verify-full already and warns about it on every cold start.
    // Spell out the behaviour we rely on so the warning goes away and nothing changes.
    const conn = url.replace(/([?&])sslmode=(prefer|require|verify-ca)\b/, "$1sslmode=verify-full");
    const pool = new Pool({
      connectionString: conn,
      max: 5,
      ssl: url.includes("localhost") ? undefined : { rejectUnauthorized: false },
    });
    db = {
      async query(sql, params = []) {
        const r = await pool.query(sql, params as unknown[]);
        return r.rows;
      },
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const out = await fn(async (sql, params = []) => (await client.query(sql, params as unknown[])).rows);
          await client.query("COMMIT");
          return out;
        } catch (e) {
          await client.query("ROLLBACK").catch(() => {});
          throw e;
        } finally {
          client.release();
        }
      },
    };
  } else {
    if (process.env.VERCEL) throw new Error("DATABASE_URL is required in production");
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite(process.env.PGLITE_DIR || undefined); // in-memory unless a dir is given
    db = {
      async query(sql, params = []) {
        const r = await pg.query(sql, params as unknown[]);
        return r.rows as never[];
      },
      async tx(fn) {
        return pg.transaction(async (t) => fn(async (sql, params = []) => (await t.query(sql, params as unknown[])).rows as never[]));
      },
    };
  }
  // Many serverless instances can cold-start at once; an advisory lock makes
  // schema creation and seeding run one at a time.
  await db.tx(async (q) => {
    await q("SELECT pg_advisory_xact_lock(727274)");
    for (const stmt of SCHEMA_SQL.split(";").map((s) => s.trim()).filter(Boolean)) {
      await q(stmt);
    }
    await seedIfEmpty(q);
  });
  return db;
}

/** Test helper: drop the cached connection so each test file can start clean. */
export function __resetDbForTests() {
  g.__twiggyDb = null;
}
