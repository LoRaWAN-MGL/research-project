import { mkdir, open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

export type RawSource = "mqtt" | "storage";

/**
 * Append-only NDJSON log of exactly what TTN sent. One file per source per UTC day, chosen
 * from the message's own `received_at` so a backfilled message lands in the right day's file.
 * The line is written verbatim (never re-serialised), so nothing is lost to parsing decisions.
 */
export class RawWriter {
  private handles = new Map<string, FileHandle>();

  constructor(private readonly rootDir: string) {}

  async append(source: RawSource, line: string): Promise<string> {
    const path = await this.pathFor(source, receivedAtOf(line));
    let fh = this.handles.get(path);
    if (!fh) {
      fh = await open(path, "a");
      this.handles.set(path, fh);
    }
    // One write per line keeps lines whole even if the process dies between calls.
    await fh.write(line.replace(/\r?\n/g, " ") + "\n");
    return path;
  }

  /** fsync every open file. Call after each batch, before treating the data as safely stored. */
  async flush(): Promise<void> {
    await Promise.all([...this.handles.values()].map((fh) => fh.sync()));
  }

  async close(): Promise<void> {
    await this.flush();
    await Promise.all([...this.handles.values()].map((fh) => fh.close()));
    this.handles.clear();
  }

  private async pathFor(source: RawSource, receivedAt: Date): Promise<string> {
    const dir = join(this.rootDir, source);
    await mkdir(dir, { recursive: true });
    return join(dir, `${receivedAt.toISOString().slice(0, 10)}.ndjson`);
  }
}

/** `received_at` text of an MQTT message (top level) or a storage line (`result.received_at`), as sent. */
export function receivedAtText(line: string): string | null {
  try {
    const obj = JSON.parse(line) as { received_at?: string; result?: { received_at?: string } };
    const ts = obj.received_at ?? obj.result?.received_at;
    return ts && !Number.isNaN(new Date(ts).getTime()) ? ts : null;
  } catch {
    return null;
  }
}

/** Same as receivedAtText as a Date; unparseable lines are stored under today's date. */
export function receivedAtOf(line: string): Date {
  const ts = receivedAtText(line);
  return ts ? new Date(ts) : new Date();
}
