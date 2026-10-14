import { randomBytes } from "node:crypto";
import pg from "pg";
import { loadDatabaseUrl } from "../../src/config.js";
import { createDb, runMigrations } from "../../src/db/client.js";

/**
 * A throwaway database for one test file. The schema name `ttn` is fixed in the code, so isolation
 * comes from a separate database (ttn_test_<random>) on the same server, created and dropped here.
 * Your real data is never touched.
 */
export async function createTestDb() {
  const adminUrl = loadDatabaseUrl();
  const name = `ttn_test_${randomBytes(5).toString("hex")}`;

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const { db, pool } = createDb(url.toString());
  await runMigrations(db);

  return {
    db,
    pool,
    async drop() {
      await pool.end().catch(() => {}); // a test may already have ended it via supervisor.stop()
      const a = new pg.Client({ connectionString: adminUrl });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    },
  };
}
