import type { Db } from "../db/client.js";
import { finishRun, getStreamState, startRun, updateStreamState } from "../db/repo.js";
import { log } from "../log.js";
import { receivedAtText } from "../raw/rawWriter.js";
import type { StorageQuery } from "../ttn/storageClient.js";
import type { Pipeline } from "./pipeline.js";

export interface BackfillDeps {
  db: Db;
  pipeline: Pipeline;
  /** One storage API request; production passes fetchStoredUplinks bound to the config. */
  fetchPage: (q: StorageQuery) => Promise<string[]>;
  pageSize: number;
}

export interface BackfillOptions {
  /** Start from this timestamp instead of the stored cursor. */
  since?: string;
  /** Used only when there is no cursor yet (first run). TTN keeps data ~24 h. */
  initialWindow?: string;
  /** Re-read this far before the cursor, so late-arriving rows are not skipped. */
  overlapSec?: number;
}

export interface BackfillStats {
  fetched: number;
  inserted: number;
  duplicates: number;
  invalid: number;
  withFineTs: number;
  withoutFineTs: number;
  pages: number;
}

/** Postgres text form ("2026-10-08 12:27:37.147101+00") to a Date; plain `new Date()` is unreliable on it. */
export function pgTimestampToDate(text: string): Date {
  let iso = text.trim().replace(" ", "T");
  if (/[+-]\d\d$/.test(iso)) iso += ":00";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`unparseable timestamp from database: ${text}`);
  return d;
}

/**
 * Pulls stored uplinks from TTN forward from a cursor and feeds them to the pipeline. Overlap with
 * MQTT or with a previous run is harmless: the pipeline skips what the database already has, and
 * only genuinely missing messages reach the raw log. The cursor moves only if the run succeeds.
 */
export async function runBackfill(deps: BackfillDeps, opts: BackfillOptions = {}): Promise<BackfillStats> {
  const { db, pipeline, fetchPage, pageSize } = deps;
  const overlapMs = (opts.overlapSec ?? 60) * 1000;
  const stats: BackfillStats = {
    fetched: 0,
    inserted: 0,
    duplicates: 0,
    invalid: 0,
    withFineTs: 0,
    withoutFineTs: 0,
    pages: 0,
  };
  const runId = await startRun(db, "storage");

  try {
    const state = await getStreamState(db, "storage");
    let after: string | undefined =
      opts.since ??
      (state?.cursorReceivedAt
        ? new Date(pgTimestampToDate(state.cursorReceivedAt).getTime() - overlapMs).toISOString()
        : undefined);
    let last: string | undefined = after ? undefined : (opts.initialWindow ?? "24h");
    let newestSeen: string | null = null;

    for (;;) {
      const lines = await fetchPage({ after, last, limit: pageSize });
      stats.pages++;
      stats.fetched += lines.length;

      for (const line of lines) {
        const out = await pipeline.ingest(line, "storage");
        if (out.status === "inserted") {
          stats.inserted++;
          stats.withFineTs += out.withFineTs;
          stats.withoutFineTs += out.withoutFineTs;
        } else if (out.status === "duplicate") stats.duplicates++;
        else stats.invalid++;
      }

      const lastLine = lines.at(-1);
      if (lastLine) newestSeen = receivedAtText(lastLine) ?? newestSeen;
      if (lines.length < pageSize) break; // a short page is the end of the data

      const next = lastLine ? receivedAtText(lastLine) : null;
      if (!next || next === after) {
        log.warn({ after, next }, "backfill cannot advance its cursor; stopping");
        break;
      }
      after = next;
      last = undefined;
    }

    await finishRun(db, runId, stats);
    await updateStreamState(db, "storage", {
      ...(newestSeen ? { cursorReceivedAt: newestSeen } : {}),
      lastSuccessAt: new Date().toISOString(),
      lastError: null,
      addRows: stats.inserted,
    });
    log.info(stats, "backfill done");
    return stats;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await finishRun(db, runId, stats, message);
    await updateStreamState(db, "storage", { lastError: message });
    throw err;
  }
}
