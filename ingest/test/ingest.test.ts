import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getStreamState } from "../src/db/repo.js";
import { pgTimestampToDate, runBackfill } from "../src/ingest/backfill.js";
import { Pipeline } from "../src/ingest/pipeline.js";
import { RawWriter } from "../src/raw/rawWriter.js";
import type { StorageQuery } from "../src/ttn/storageClient.js";
import { createTestDb } from "./helpers/testDb.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
import { readFileSync } from "node:fs";
const storageLines = fixture("storage-24.ndjson").split("\n").filter(Boolean);

let t: Awaited<ReturnType<typeof createTestDb>>;
let rawDir: string;
let raw: RawWriter;
let pipeline: Pipeline;

beforeAll(async () => {
  t = await createTestDb();
  rawDir = await mkdtemp(join(tmpdir(), "ttn-raw-"));
  raw = new RawWriter(rawDir);
  pipeline = new Pipeline(t.db, raw);
}, 60_000);
afterAll(async () => {
  await raw?.close();
  await t?.drop();
  if (rawDir) await rm(rawDir, { recursive: true, force: true });
}, 60_000);

async function rawLines(source: "mqtt" | "storage"): Promise<string[]> {
  try {
    const dir = join(rawDir, source);
    const files = await readdir(dir);
    const all = await Promise.all(files.map((f) => readFile(join(dir, f), "utf8")));
    return all.flatMap((s) => s.split("\n").filter(Boolean));
  } catch {
    return [];
  }
}

const receivedAtMs = (line: string) => Date.parse(JSON.parse(line).result.received_at);

/** A stand-in for the TTN storage API: ascending order, `limit`, and `after` (exclusive or inclusive). */
function fakeStorage(lines: () => string[], opts: { inclusiveAfter?: boolean } = {}) {
  const calls: StorageQuery[] = [];
  const fetchPage = async (q: StorageQuery): Promise<string[]> => {
    calls.push(q);
    let rows = lines();
    if (q.after) {
      const after = Date.parse(q.after);
      rows = rows.filter((l) => (opts.inclusiveAfter ? receivedAtMs(l) >= after : receivedAtMs(l) > after));
    }
    return rows.slice(0, q.limit);
  };
  return { fetchPage, calls };
}

describe("pipeline", () => {
  it("stores a message and writes its raw line verbatim", async () => {
    const out = await pipeline.ingest(storageLines[0]!, "storage");
    expect(out).toMatchObject({ status: "inserted", receptions: 1, withFineTs: 0, withoutFineTs: 1 });
    expect(await rawLines("storage")).toEqual([storageLines[0]]);
  });

  it("skips a message already stored, without touching the raw log", async () => {
    expect((await pipeline.ingest(storageLines[0]!, "storage")).status).toBe("duplicate");
    expect(await rawLines("storage")).toHaveLength(1);
  });

  it("treats the MQTT copy of a stored message as a duplicate and writes no mqtt raw line", async () => {
    const mqttShape = JSON.stringify(JSON.parse(storageLines[0]!).result);
    expect((await pipeline.ingest(mqttShape, "mqtt")).status).toBe("duplicate");
    expect(await rawLines("mqtt")).toEqual([]);
  });

  it("keeps an unparseable message in the raw log once, and reports it as invalid", async () => {
    const bad = '{"unexpected":"shape"}';
    expect((await pipeline.ingest(bad, "mqtt")).status).toBe("invalid");
    expect((await pipeline.ingest(bad, "mqtt")).status).toBe("invalid");
    expect(await rawLines("mqtt")).toEqual([bad]);
  });
});

describe("backfill", () => {
  let served = [...storageLines];

  it("pages through everything, stores it all, and saves a cursor", async () => {
    const fake = fakeStorage(() => served);
    const stats = await runBackfill({ db: t.db, pipeline, fetchPage: fake.fetchPage, pageSize: 10 });
    expect(stats).toMatchObject({ fetched: 24, inserted: 23, duplicates: 1, invalid: 0, pages: 3 });
    expect(fake.calls[0]).toMatchObject({ last: "24h", limit: 10 }); // first run: no cursor yet
    expect(fake.calls[1]?.after).toBeDefined();
    expect(await rawLines("storage")).toHaveLength(24); // the 1 stored earlier + 23 new, no repeats

    const state = await getStreamState(t.db, "storage");
    expect(pgTimestampToDate(state!.cursorReceivedAt!).toISOString()).toBe("2026-10-08T12:27:37.147Z");
    expect(state?.lastError).toBeNull();
    expect(Number(state?.rowsTotal)).toBe(23);
  }, 120_000);

  it("records the run", async () => {
    const r = await t.pool.query(`select fetched, inserted, duplicates, error, finished_at is not null done from ttn.ingest_runs`);
    expect(r.rows).toEqual([{ fetched: 24, inserted: 23, duplicates: 1, error: null, done: true }]);
  });

  it("a second run resumes from the cursor and adds nothing", async () => {
    const fake = fakeStorage(() => served);
    const stats = await runBackfill({ db: t.db, pipeline, fetchPage: fake.fetchPage, pageSize: 10 });
    expect(stats.inserted).toBe(0);
    expect(stats.fetched).toBeLessThan(24); // only the overlap window, not the whole history
    expect(fake.calls[0]?.last).toBeUndefined();
    expect(fake.calls[0]?.after).toBeDefined();
    expect(await rawLines("storage")).toHaveLength(24);
  }, 60_000);

  it("picks up only the new message when one appears", async () => {
    const newest = JSON.parse(storageLines.at(-1)!);
    newest.result.received_at = "2026-10-08T12:32:44.500000000Z";
    newest.result.uplink_message.f_cnt = 16;
    const line = JSON.stringify(newest);
    served = [...storageLines, line];

    const stats = await runBackfill({ db: t.db, pipeline, fetchPage: fakeStorage(() => served).fetchPage, pageSize: 10 });
    expect(stats.inserted).toBe(1);
    const lines = await rawLines("storage");
    expect(lines).toHaveLength(25);
    expect(lines.at(-1)).toBe(line);
  }, 60_000);

  it("terminates when the API treats `after` as inclusive and the page size is 1", async () => {
    const fake = fakeStorage(() => served, { inclusiveAfter: true });
    const stats = await runBackfill(
      { db: t.db, pipeline, fetchPage: fake.fetchPage, pageSize: 1 },
      { since: "2026-10-08T12:00:00Z" },
    );
    expect(stats.pages).toBeLessThanOrEqual(3);
  }, 60_000);

  it("on failure records the error and leaves the cursor where it was", async () => {
    const before = (await getStreamState(t.db, "storage"))!.cursorReceivedAt;
    await expect(
      runBackfill({
        db: t.db,
        pipeline,
        pageSize: 10,
        fetchPage: async () => {
          throw new Error("Storage API 503: unavailable");
        },
      }),
    ).rejects.toThrow("503");
    const state = await getStreamState(t.db, "storage");
    expect(state?.cursorReceivedAt).toBe(before);
    expect(state?.lastError).toContain("503");
    const run = (await t.pool.query(`select error from ttn.ingest_runs order by id desc limit 1`)).rows[0];
    expect(run.error).toContain("503");
  }, 60_000);
});

describe("pgTimestampToDate", () => {
  it("reads Postgres' text form including the bare +00 offset", () => {
    expect(pgTimestampToDate("2026-10-08 12:27:37.147101+00").toISOString()).toBe("2026-10-08T12:27:37.147Z");
    expect(pgTimestampToDate("2026-10-08 14:27:37+02").toISOString()).toBe("2026-10-08T12:27:37.000Z");
  });
  it("throws on garbage instead of returning Invalid Date", () => {
    expect(() => pgTimestampToDate("not a date")).toThrow();
  });
});
