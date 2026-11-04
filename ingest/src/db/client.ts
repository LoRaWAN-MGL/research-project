import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { log } from "../log.js";
import * as schema from "./schema.js";

export type Db = ReturnType<typeof createDb>["db"];

export function createDb(databaseUrl: string) {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 5,
    // Without a timeout an unreachable host hangs the service instead of failing fast.
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
  });
  // The database can restart under a running service (a redeploy, a host reboot). pg reports a
  // broken idle connection as an 'error' event on the pool, and an unhandled one kills the process.
  // Log it and let the pool open a fresh connection on the next query.
  pool.on("error", (err) => log.warn({ err: err.message }, "idle database connection lost"));
  const db = drizzle(pool, { schema, casing: "snake_case" });
  return { db, pool };
}

/** Where a connection string points, without the credentials, for logging. */
export function describeDatabase(databaseUrl: string): { host: string; port: string; database: string } {
  try {
    const u = new URL(databaseUrl);
    return { host: u.hostname, port: u.port || "5432", database: u.pathname.replace(/^\//, "") };
  } catch {
    return { host: "(unparseable DATABASE_URL)", port: "", database: "" };
  }
}

export interface WaitOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

/**
 * Waits until the database answers, retrying with a fixed pause. On a fresh deploy the database
 * service can come up after this one; failing immediately would just restart-loop the container.
 */
export async function waitForDatabase(
  pool: Pick<pg.Pool, "query">,
  { timeoutMs = 60_000, intervalMs = 2_000 }: WaitOptions = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query("select 1");
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (Date.now() + intervalMs > deadline) {
        throw new Error(`database not reachable after ${attempt} attempts: ${message}`);
      }
      log.warn({ attempt, err: message }, "database not reachable yet, retrying");
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }
}

/** Applies pending migrations from ./drizzle. Safe to run on every start. */
export async function runMigrations(db: Db): Promise<void> {
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)),
  });
}
