// Entry point. Verbs so far: migrate, import-file and the capture-* spike commands; listen | backfill | serve come later.
import { readFile } from "node:fs/promises";
import { loadDatabaseUrl, loadPageSize, loadRawDir, loadTtnConfig } from "./config.js";
import { createDb, runMigrations } from "./db/client.js";
import { insertUplink } from "./db/repo.js";
import { log } from "./log.js";
import { parseUplink } from "./parse/uplink.js";
import { RawWriter } from "./raw/rawWriter.js";
import { startMqttListener } from "./ttn/mqttListener.js";
import { fetchStoredUplinks } from "./ttn/storageClient.js";

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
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
  const { db, pool } = createDb(loadDatabaseUrl());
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
  const { db, pool } = createDb(loadDatabaseUrl());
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

const verbs: Record<string, () => Promise<void>> = {
  migrate: migrateDb,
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
