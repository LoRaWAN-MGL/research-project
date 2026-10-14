import type { FastifyPluginAsync } from "fastify";
import { sql } from "drizzle-orm";
import type { ApiDeps } from "../server.js";
import { BackfillBusy } from "../server.js";
import { iso, rows } from "../sql.js";

export const statusRoutes =
  (deps: ApiDeps): FastifyPluginAsync =>
  async (app) => {
    const { db } = deps;

    // Health of the ingest itself: is data still arriving, and do receptions have fine timestamps?
    app.get("/api/status", async () => {
      const [counts, streams, runs] = await Promise.all([
        rows<Record<string, unknown>>(
          db,
          sql`select
                (select count(*) from ttn.uplinks where not simulated)::int as "uplinks",
                (select count(*) from ttn.uplinks where simulated)::int as "simulatedUplinks",
                (select count(*) from ttn.devices)::int as "devices",
                (select count(*) from ttn.gateways where eui is not null)::int as "gateways",
                (select count(*) from ttn.receptions r join ttn.uplinks u on u.id = r.uplink_id where not u.simulated)::int as "receptions",
                (select count(*) from ttn.receptions r join ttn.uplinks u on u.id = r.uplink_id
                   where not u.simulated and r.fine_timestamp_ns is not null)::int as "receptionsWithFineTimestamp",
                (select count(*) from ttn.v_tdoa_candidates)::int as "tdoaCandidates",
                (select ${iso("max(received_at)")} from ttn.uplinks where not simulated) as "newestUplinkAt"`,
        ),
        rows<Record<string, unknown>>(
          db,
          sql`select stream, ${iso("cursor_received_at")} as "cursorReceivedAt", ${iso("last_success_at")} as "lastSuccessAt",
                     ${iso("last_message_at")} as "lastMessageAt", last_error as "lastError", rows_total::float8 as "rowsTotal"
              from ttn.ingest_state order by stream`,
        ),
        rows<Record<string, unknown>>(
          db,
          sql`select id::int, source, ${iso("started_at")} as "startedAt", ${iso("finished_at")} as "finishedAt", fetched, inserted,
                     duplicates, with_fine_ts as "withFineTs", without_fine_ts as "withoutFineTs", error
              from ttn.ingest_runs order by id desc limit 5`,
        ),
      ]);
      return { counts: counts[0], streams, recentRuns: runs };
    });

    app.post("/api/ingest/run", async (_req, reply) => {
      if (!deps.triggerBackfill) return reply.code(501).send({ error: "backfill trigger not available" });
      try {
        return await deps.triggerBackfill();
      } catch (err) {
        if (err instanceof BackfillBusy) throw err;
        return reply.code(502).send({ error: err instanceof Error ? err.message : "backfill failed" });
      }
    });
  };
