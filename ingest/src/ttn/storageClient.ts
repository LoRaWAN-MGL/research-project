import type { TtnConfig } from "../config.js";
import { log } from "../log.js";

export interface StorageQuery {
  /** ISO timestamp; only messages received after this. */
  after?: string;
  /** Relative window such as "24h"; alternative to `after`. */
  last?: string;
  limit: number;
  /** Unverified against the live API; the spike checks it. */
  order?: "received_at" | "-received_at";
}

export class TtnHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * One request to the Storage Integration. Returns each stored uplink as its original JSON
 * line (`{"result":{...}}`), untouched, so the caller can write it to the raw log verbatim.
 */
export async function fetchStoredUplinks(cfg: TtnConfig, q: StorageQuery): Promise<string[]> {
  const url = new URL(
    `/api/v3/as/applications/${encodeURIComponent(cfg.applicationId)}/packages/storage/uplink_message`,
    cfg.baseUrl,
  );
  url.searchParams.set("limit", String(q.limit));
  if (q.after) url.searchParams.set("after", q.after);
  if (q.last) url.searchParams.set("last", q.last);
  if (q.order) url.searchParams.set("order", q.order);

  const maxAttempts = 4;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${cfg.apiKey}`, Accept: "text/event-stream" },
    });

    if (res.ok) return splitLines(await res.text());

    const body = (await res.text()).slice(0, 500);
    // 401/403/404 mean a config problem (key rights, storage not enabled, wrong app id): retrying won't help.
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= maxAttempts) {
      throw new TtnHttpError(res.status, `Storage API ${res.status}: ${body}`);
    }
    const waitMs = 1000 * 2 ** (attempt - 1);
    log.warn({ status: res.status, attempt, waitMs }, "storage API error, retrying");
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

/** Handles plain NDJSON and SSE-style `data:` framing; blank lines and comments are skipped. */
export function splitLines(body: string): string[] {
  const out: string[] = [];
  for (const raw of body.split("\n")) {
    let line = raw.trim();
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("data:")) line = line.slice(5).trim();
    if (line.startsWith("{")) out.push(line);
  }
  return out;
}
