import type pg from "pg";
import type { TtnConfig } from "../config.js";
import type { Db } from "../db/client.js";
import { getStreamState } from "../db/repo.js";
import { log } from "../log.js";
import { RawWriter } from "../raw/rawWriter.js";
import { startMqttListener, type Listener } from "../ttn/mqttListener.js";
import { fetchStoredUplinks } from "../ttn/storageClient.js";
import { pgTimestampToDate, runBackfill } from "./backfill.js";
import { Pipeline } from "./pipeline.js";

export interface SupervisorEnv {
  db: Db;
  pool: pg.Pool;
  ttn: TtnConfig;
  rawDir: string;
  pageSize: number;
  backfillIntervalSec: number;
  initialWindow: string;
}

export interface SupervisorParts {
  mqtt: boolean;
  backfill: boolean;
}

/** TTN keeps stored uplinks ~24 h. If backfill has not succeeded for half that, say so loudly. */
const STALE_AFTER_MS = 12 * 3600 * 1000;

export interface Supervisor {
  stop(): Promise<void>;
}

/**
 * Runs the permanent part of the service: live MQTT listener plus periodic backfill. Everything
 * funnels through one Pipeline. MQTT messages are processed one at a time, in arrival order.
 */
export function startSupervisor(env: SupervisorEnv, parts: SupervisorParts): Supervisor {
  const raw = new RawWriter(env.rawDir);
  const pipeline = new Pipeline(env.db, raw);
  let stopping = false;

  // --- live MQTT, serialised ---
  let queue: Promise<void> = Promise.resolve();
  let listener: Listener | undefined;
  if (parts.mqtt) {
    listener = startMqttListener(env.ttn, (message) => {
      queue = queue.then(async () => {
        try {
          const out = await pipeline.ingest(message, "mqtt");
          log.info({ status: out.status }, "mqtt message");
        } catch (err) {
          // Typically the database is unreachable. The message is in the raw log if the write
          // got that far, and backfill will recover it from TTN storage.
          log.error({ err: err instanceof Error ? err.message : String(err) }, "mqtt message not stored");
        }
      });
    });
  }

  // --- periodic backfill ---
  let timer: NodeJS.Timeout | undefined;
  let backfillRunning: Promise<void> = Promise.resolve();
  const tick = () => {
    backfillRunning = (async () => {
      try {
        await runBackfill(
          { db: env.db, pipeline, pageSize: env.pageSize, fetchPage: (q) => fetchStoredUplinks(env.ttn, q) },
          { initialWindow: env.initialWindow },
        );
      } catch (err) {
        log.error({ err: err instanceof Error ? err.message : String(err) }, "backfill failed; will retry");
      }
      await warnIfStale(env.db);
      if (!stopping) timer = setTimeout(tick, env.backfillIntervalSec * 1000);
    })();
  };
  if (parts.backfill) tick();

  return {
    async stop() {
      stopping = true;
      if (timer) clearTimeout(timer);
      await listener?.close();
      await queue;
      await backfillRunning;
      await raw.close();
      await env.pool.end();
      log.info("stopped cleanly");
    },
  };
}

async function warnIfStale(db: Db): Promise<void> {
  try {
    const state = await getStreamState(db, "storage");
    const last = state?.lastSuccessAt ? pgTimestampToDate(state.lastSuccessAt).getTime() : NaN;
    if (!Number.isNaN(last) && Date.now() - last > STALE_AFTER_MS) {
      log.error({ lastSuccessAt: state?.lastSuccessAt }, "no successful backfill for 12h; TTN storage only keeps ~24h");
    }
  } catch {
    // the database being down is already reported by the caller's failure
  }
}
