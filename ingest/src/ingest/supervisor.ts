import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { BackfillBusy, buildServer } from "../api/server.js";
import type { ApiSettings, TtnConfig } from "../config.js";
import type { Db } from "../db/client.js";
import { getStreamState } from "../db/repo.js";
import { log } from "../log.js";
import { RawWriter } from "../raw/rawWriter.js";
import { startMqttListener, type Listener } from "../ttn/mqttListener.js";
import { fetchStoredUplinks } from "../ttn/storageClient.js";
import { pgTimestampToDate, runBackfill, type BackfillStats } from "./backfill.js";
import { Pipeline } from "./pipeline.js";

export interface SupervisorEnv {
  db: Db;
  pool: pg.Pool;
  ttn: TtnConfig;
  rawDir: string;
  pageSize: number;
  backfillIntervalSec: number;
  initialWindow: string;
  /** Start the read API too. Omit to run ingest only. */
  api?: ApiSettings;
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
export async function startSupervisor(env: SupervisorEnv, parts: SupervisorParts): Promise<Supervisor> {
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

  // --- backfill: one at a time, whether started by the timer or by POST /api/ingest/run ---
  let inFlight: Promise<BackfillStats> | null = null;
  const backfillNow = (): Promise<BackfillStats> => {
    if (inFlight) throw new BackfillBusy();
    inFlight = runBackfill(
      { db: env.db, pipeline, pageSize: env.pageSize, fetchPage: (q) => fetchStoredUplinks(env.ttn, q) },
      { initialWindow: env.initialWindow },
    ).finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    try {
      await backfillNow();
    } catch (err) {
      if (!(err instanceof BackfillBusy)) {
        log.error({ err: err instanceof Error ? err.message : String(err) }, "backfill failed; will retry");
      }
    }
    await warnIfStale(env.db);
    if (!stopping) timer = setTimeout(() => void tick(), env.backfillIntervalSec * 1000);
  };
  const firstTick = parts.backfill ? tick() : Promise.resolve();

  // --- read API (only when an API key is configured) ---
  let api: FastifyInstance | undefined;
  if (env.api) {
    api = buildServer({ db: env.db, apiKey: env.api.apiKey, triggerBackfill: backfillNow });
    await api.listen({ host: env.api.host, port: env.api.port });
    log.info({ host: env.api.host, port: env.api.port }, "api listening");
  }

  return {
    async stop() {
      stopping = true;
      if (timer) clearTimeout(timer);
      await api?.close();
      await listener?.close();
      await queue;
      await firstTick;
      await inFlight?.catch(() => undefined);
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
