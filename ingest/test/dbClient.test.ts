import { describe, expect, it } from "vitest";
import { createDb, describeDatabase, waitForDatabase } from "../src/db/client.js";

describe("describeDatabase", () => {
  it("reports host, port and database of an internal Dokploy-style URL, without the password", () => {
    const d = describeDatabase("postgresql://ttn:s3cret%40pw@research-db-x7k2:5432/ttn");
    expect(d).toEqual({ host: "research-db-x7k2", port: "5432", database: "ttn" });
    expect(JSON.stringify(d)).not.toContain("s3cret");
  });

  it("defaults the port", () => {
    expect(describeDatabase("postgresql://u:p@host/db").port).toBe("5432");
  });

  it("does not throw on garbage, and does not echo it back", () => {
    const d = describeDatabase("not a url with password hunter2");
    expect(d.host).toContain("unparseable");
    expect(JSON.stringify(d)).not.toContain("hunter2");
  });
});

describe("waitForDatabase", () => {
  it("retries until the database answers", async () => {
    let calls = 0;
    const pool = {
      query: async () => {
        if (++calls < 3) throw new Error("getaddrinfo ENOTFOUND research-db-x7k2");
        return {} as never;
      },
    };
    await waitForDatabase(pool, { timeoutMs: 5_000, intervalMs: 10 });
    expect(calls).toBe(3);
  });

  it("gives up after the timeout with the last error", async () => {
    const pool = {
      query: async () => {
        throw new Error("connect ECONNREFUSED");
      },
    };
    await expect(waitForDatabase(pool, { timeoutMs: 60, intervalMs: 20 })).rejects.toThrow(/not reachable.*ECONNREFUSED/);
  });
});

describe("createDb", () => {
  it("survives an error on an idle connection instead of crashing the process", async () => {
    const { pool } = createDb("postgresql://u:p@127.0.0.1:1/db");
    // Without a pool 'error' listener, EventEmitter throws on emit and would take the process down.
    expect(() => pool.emit("error", new Error("terminating connection due to administrator command"))).not.toThrow();
    await pool.end();
  });
});
