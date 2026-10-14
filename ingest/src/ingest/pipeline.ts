import { createHash } from "node:crypto";
import type { Db } from "../db/client.js";
import { insertUplink, updateStreamState, uplinkExists, type MessageSource } from "../db/repo.js";
import { log } from "../log.js";
import { parseUplink } from "../parse/uplink.js";
import type { RawWriter } from "../raw/rawWriter.js";

export type IngestOutcome =
  | { status: "inserted"; receptions: number; withFineTs: number; withoutFineTs: number }
  | { status: "duplicate" }
  | { status: "invalid"; error: string };

/**
 * The single entry point both sources feed. For each raw message:
 *   parse -> already in the DB? skip -> append to the raw log (fsync) -> insert.
 * Raw first, so a crash between the two steps can leave an extra raw line but never a DB row
 * without its raw record. A message that cannot be parsed is still kept in the raw log (once per
 * process), so a parser bug never costs data; it can be re-imported after a fix.
 */
export class Pipeline {
  private invalidSeen = new Set<string>();

  constructor(
    private readonly db: Db,
    private readonly raw: RawWriter,
  ) {}

  async ingest(rawMessage: string, source: MessageSource): Promise<IngestOutcome> {
    let parsed;
    try {
      parsed = parseUplink(rawMessage);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      const hash = createHash("sha1").update(rawMessage).digest("hex");
      if (!this.invalidSeen.has(hash)) {
        this.invalidSeen.add(hash);
        await this.raw.append(source, rawMessage);
        await this.raw.flush();
        log.error({ source, error }, "unparseable message kept in raw log only");
      }
      return { status: "invalid", error };
    }

    if (await uplinkExists(this.db, parsed.uplink)) return { status: "duplicate" };

    await this.raw.append(source, rawMessage);
    await this.raw.flush();

    const result = await insertUplink(this.db, parsed, rawMessage, source);
    if (result.status === "duplicate") return { status: "duplicate" }; // lost a race with the other source

    const withFineTs = parsed.receptions.filter((r) => r.fineTimestampNs != null).length;
    if (source === "mqtt") {
      await updateStreamState(this.db, "mqtt", {
        lastMessageAt: parsed.uplink.receivedAt,
        lastSuccessAt: new Date().toISOString(),
        lastError: null,
        addRows: 1,
      });
    }
    return {
      status: "inserted",
      receptions: result.receptions,
      withFineTs,
      withoutFineTs: parsed.receptions.length - withFineTs,
    };
  }
}
