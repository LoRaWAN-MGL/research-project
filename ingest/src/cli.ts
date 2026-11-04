// Entry point. Verbs: migrate | listen | backfill | serve | import-file, plus capture-* spike commands.
import { readFile } from "node:fs/promises";
import { loadApiSettings, loadBackfillSettings, loadDatabaseUrl, loadPageSize, loadRawDir, loadTtnConfig } from "./config.js";
import { createDb, describeDatabase, runMigrations, waitForDatabase } from "./db/client.js";
import { insertUplink } from "./db/repo.js";
import { runBackfill } from "./ingest/backfill.js";
import { Pipeline } from "./ingest/pipeline.js";
import { startSupervisor, type SupervisorParts } from "./ingest/supervisor.js";
import { log } from "./log.js";
import { parseUplink } from "./parse/uplink.js";
import { RawWriter } from "./raw/rawWriter.js";
import { startMqttListener } from "./ttn/mqttListener.js";
import { fetchStoredUplinks } from "./ttn/storageClient.js";

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Connects to DATABASE_URL, logs where (never the credentials), and waits until it answers. */
async function openDb() {
  const url = loadDatabaseUrl();
  const handle = createDb(url);
  log.info(describeDatabase(url), "database target");
  try {
    await waitForDatabase(handle.pool);
  } catch (err) {
    await handle.pool.end().catch(() => undefined);
    throw err;
  }
  return handle;
}

/** What does this message contain? Prints structure only, never credentials or payload bytes. */
function describe(line: string): string {
  const obj = JSON.parse(line) as Record<string, any>;
  const msg = obj.result ?? obj;
  const up = msg.uplink_message ?? {};
  const rx: Record<string, unknown>[] = up.rx_metadata ?? [];
  const keys = new Set(rx.flatMap((r) => Object.keys(r)));
  const fine = rx.filter((r) => r.fine_timestamp !== undefined || r.encrypted_fine_timestamp !== undefined).length;
  return (
    `${msg.end_device_ids?.device_id} f_cnt=${up.f_cnt} received_at=${msg.received_at} ` +
    `gateways=${rx.length} with_fine_ts=${fine} rx_metadata_keys=[${[...keys].join(",")}]`
  );
}

async function captureStorage(): Promise<void> {
  const cfg = loadTtnConfig();
  const raw = new RawWriter(loadRawDir());
  const order = flag("order") as "received_at" | "-received_at" | undefined;
  const lines = await fetchStoredUplinks(cfg, {
    limit: Number(flag("limit") ?? loadPageSize()),
    last: flag("last") ?? (flag("after") ? undefined : "24h"),
    after: flag("after"),
    order,
  });
  for (const line of lines) {
    await raw.append("storage", line);
    console.log(describe(line));
  }
  await raw.close();
  log.info({ received: lines.length, order: order ?? "(default)" }, "storage capture done");
}

async function captureMqtt(): Promise<void> {
  const cfg = loadTtnConfig();
  const raw = new RawWriter(loadRawDir());
  const seconds = Number(flag("seconds") ?? 120);
  let n = 0;
  const listener = startMqttListener(cfg, async (message) => {
    await raw.append("mqtt", message);
    await raw.flush();
    n++;
    console.log(describe(message));
  });
  log.info({ seconds }, "listening; trigger an uplink from the node now");
  await new Promise((r) => setTimeout(r, seconds * 1000));
  await listener.close();
  await raw.close();
  log.info({ received: n }, "mqtt capture done");
}

async function migrateDb(): Promise<void> {
  const { db, pool } = await openDb();
  try {
    await runMigrations(db);
    log.info("migrations applied");
  } finally {
    await pool.end();
  }
}

/** Loads a raw NDJSON file (from data/raw) through the same parse + insert path as live ingest. */
async function importFile(): Promise<void> {
  const path = process.argv[3];
  const source = flag("source");
  if (!path || path.startsWith("--") || (source !== "mqtt" && source !== "storage")) {
    throw new Error("usage: import-file <file.ndjson> --source mqtt|storage");
  }
  const { db, pool } = await openDb();
  const tally = { read: 0, inserted: 0, duplicate: 0, invalid: 0, receptions: 0 };
  try {
    for (const line of (await readFile(path, "utf8")).split("\n")) {
      if (!line.trim()) continue;
      tally.read++;
      try {
        const result = await insertUplink(db, parseUplink(line), line, source);
        if (result.status === "inserted") {
          tally.inserted++;
          tally.receptions += result.receptions;
        } else tally.duplicate++;
      } catch (err) {
        tally.invalid++;
        log.error({ line: tally.read, err: err instanceof Error ? err.message : String(err) }, "message skipped");
      }
    }
  } finally {
    await pool.end();
  }
  log.info({ path, source, ...tally }, "import done");
}

/** One-shot backfill from TTN storage, then exit. `--since <ISO>` overrides the stored cursor. */
async function backfillOnce(): Promise<void> {
  const ttn = loadTtnConfig();
  const { db, pool } = await openDb();
  const raw = new RawWriter(loadRawDir());
  try {
    await runMigrations(db);
    await runBackfill(
      {
        db,
        pipeline: new Pipeline(db, raw),
        pageSize: loadPageSize(),
        fetchPage: (q) => fetchStoredUplinks(ttn, q),
      },
      { since: flag("since"), initialWindow: loadBackfillSettings().initialWindow },
    );
  } finally {
    await raw.close();
    await pool.end();
  }
}

/** Long-running service: `listen` = live MQTT only, `serve` = MQTT + periodic backfill. */
function service(parts: SupervisorParts): () => Promise<void> {
  return async () => {
    const { db, pool } = await openDb();
    await runMigrations(db);
    const backfill = loadBackfillSettings();
    const api = loadApiSettings();
    const supervisor = await startSupervisor(
      {
        db,
        pool,
        ttn: loadTtnConfig(),
        rawDir: loadRawDir(),
        pageSize: loadPageSize(),
        backfillIntervalSec: backfill.intervalSec,
        initialWindow: backfill.initialWindow,
        api: api ?? undefined,
      },
      parts,
    );
    if (!api) log.warn("API_KEY is not set: the read API is disabled");
    log.info(parts, "service started; Ctrl+C or SIGTERM to stop");
    await new Promise<void>((resolve) => {
      for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => resolve());
    });
    log.info("shutting down");
    await supervisor.stop();
  };
}

const verbs: Record<string, () => Promise<void>> = {
  migrate: migrateDb,
  listen: service({ mqtt: true, backfill: false }),
  backfill: backfillOnce,
  serve: service({ mqtt: true, backfill: true }),
  "import-file": importFile,
  "capture-storage": captureStorage,
  "capture-mqtt": captureMqtt,
};

const verb = process.argv[2] ?? "";
const run = verbs[verb];
if (!run) {
  console.error(`usage: cli <${Object.keys(verbs).join("|")}> (other verbs not implemented yet)`);
  process.exit(1);
}
run().catch((err: unknown) => {
  log.error({ err: err instanceof Error ? err.message : String(err) }, `${verb} failed`);
  process.exit(1);
});
