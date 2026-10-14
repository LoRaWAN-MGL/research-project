import { createHash, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";
import { ZodError } from "zod";
import type { Db } from "../db/client.js";
import type { BackfillStats } from "../ingest/backfill.js";
import { BadRequest } from "./sql.js";
import { dataRoutes } from "./routes/data.js";
import { statusRoutes } from "./routes/status.js";

/** Thrown by the trigger when a backfill is already in progress. */
export class BackfillBusy extends Error {}

export interface ApiDeps {
  db: Db;
  apiKey: string;
  /** Runs a backfill now. Omit to disable POST /api/ingest/run (501). */
  triggerBackfill?: () => Promise<BackfillStats>;
}

const digest = (s: string) => createHash("sha256").update(s).digest();

export function buildServer(deps: ApiDeps): FastifyInstance {
  const app = Fastify({ logger: false });
  const expected = digest(deps.apiKey);

  // Everything under /api needs the key; only /health is open. Comparing digests in constant
  // time avoids leaking the key through response timing.
  app.addHook("onRequest", async (req, reply) => {
    if (!req.url.startsWith("/api/") && req.url !== "/api") return;
    const given = req.headers["x-api-key"];
    const ok = typeof given === "string" && timingSafeEqual(digest(given), expected);
    if (!ok) return reply.code(401).send({ error: "unauthorized" });
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: "invalid request", issues: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
    }
    if (err instanceof BadRequest) return reply.code(400).send({ error: err.message });
    if (err instanceof BackfillBusy) return reply.code(409).send({ error: "a backfill is already running" });
    app.log.error(err);
    return reply.code(500).send({ error: "internal error" });
  });

  app.get("/health", async (_req, reply) => {
    try {
      await deps.db.execute(sql`select 1`);
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false, error: "database unreachable" });
    }
  });

  app.register(statusRoutes(deps));
  app.register(dataRoutes(deps));
  return app;
}
