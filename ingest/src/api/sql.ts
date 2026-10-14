import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";

/** Run a read query and return its rows. All user input must go through `sql` parameters. */
export async function rows<T extends Record<string, unknown>>(db: Db, query: SQL): Promise<T[]> {
  const result = await db.execute(query);
  // Row shapes are fixed by the aliases in each route's SQL, so the cast is checked there, not here.
  return result.rows as unknown as T[];
}

/**
 * ISO-8601 UTC with microseconds ("2026-10-14T14:40:29.531058Z"). Postgres' own text form is not
 * ISO, and a JS Date would drop the microseconds. `column` must be a literal, never user input.
 */
export const iso = (column: string): SQL =>
  sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);

export const WHERE = (conditions: SQL[]): SQL =>
  conditions.length ? sql`where ${sql.join(conditions, sql` and `)}` : sql``;

const isoDate = z.iso.datetime({ offset: true });

export const listQuery = z.object({
  device: z.string().min(1).max(64).optional(), // dev_eui or device_id
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  cursor: z.string().max(200).optional(),
  simulated: z.enum(["true", "false"]).default("false"),
});

export const trackQuery = z.object({
  device: z.string().min(1).max(64).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(10_000).default(2000),
});

export const idParams = z.object({ id: z.coerce.number().int().positive() });

/** Keyset cursor over (received_at, id): opaque to clients. */
export const encodeCursor = (receivedAt: string, id: number) =>
  Buffer.from(JSON.stringify([receivedAt, id])).toString("base64url");

export function decodeCursor(cursor: string): [string, number] {
  try {
    const parsed = z.tuple([isoDate, z.number().int()]).parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
    return parsed;
  } catch {
    throw new BadRequest("invalid cursor");
  }
}

export class BadRequest extends Error {}
