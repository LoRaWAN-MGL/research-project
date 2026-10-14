import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BackfillBusy, buildServer } from "../src/api/server.js";
import { insertUplink } from "../src/db/repo.js";
import { parseUplink } from "../src/parse/uplink.js";
import { createTestDb } from "./helpers/testDb.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const storageLines = fixture("storage-24.ndjson").split("\n").filter(Boolean);
const mqttSimulated = fixture("mqtt-simulated.json").trim();

const KEY = "test-api-key-0123456789";
let t: Awaited<ReturnType<typeof createTestDb>>;
let app: FastifyInstance;
let busy = false;

function variant(line: string, mutate: (msg: any) => void): string {
  const obj = JSON.parse(line);
  mutate(obj.result ?? obj);
  return JSON.stringify(obj);
}

const get = (url: string, key: string | null = KEY) =>
  app.inject({ method: "GET", url, headers: key ? { "x-api-key": key } : {} });

beforeAll(async () => {
  t = await createTestDb();
  const store = async (raw: string) => insertUplink(t.db, parseUplink(raw), raw, "storage");
  for (const l of storageLines) await store(l);
  await store(mqttSimulated);
  // Three gateways with fine timestamps (a TDoA candidate), 1.7e18 ns: beyond 2^53.
  await store(
    variant(storageLines[0]!, (m) => {
      m.received_at = "2026-10-14T15:00:00.000000000Z";
      m.uplink_message.f_cnt = 5000;
      m.uplink_message.rx_metadata = ["gw-a", "gw-b", "gw-c"].map((id, i) => ({
        ...m.uplink_message.rx_metadata[0],
        gateway_ids: { gateway_id: id, eui: `AAAAAAAAAAAAAA0${i}` },
        fine_timestamp: String(1791465928223456789n + BigInt(i) * 1234n),
      }));
    }),
  );
  // A real GPS fix.
  await store(
    variant(storageLines[0]!, (m) => {
      m.received_at = "2026-10-14T15:05:00.000000000Z";
      m.uplink_message.f_cnt = 6000;
      m.uplink_message.decoded_payload = { fix: true, latitude: 55.6761, longitude: 12.5683, altitude: 12, hdop: 0.9, sats: 9 };
    }),
  );
  app = buildServer({
    db: t.db,
    apiKey: KEY,
    triggerBackfill: async () => {
      if (busy) throw new BackfillBusy();
      return { fetched: 3, inserted: 2, duplicates: 1, invalid: 0, withFineTs: 0, withoutFineTs: 2, pages: 1 };
    },
  });
  await app.ready();
}, 180_000);

afterAll(async () => {
  await app?.close();
  await t?.drop();
}, 60_000);

describe("auth", () => {
  it("leaves /health open", async () => {
    const res = await get("/health", null);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it("rejects /api requests without or with a wrong key", async () => {
    expect((await get("/api/status", null)).statusCode).toBe(401);
    expect((await get("/api/status", "wrong-key-wrong-key-")).statusCode).toBe(401);
    expect((await get("/api/uplinks", "")).statusCode).toBe(401);
  });

  it("rejects the key given as a query parameter", async () => {
    const res = await app.inject({ method: "GET", url: `/api/status?x-api-key=${KEY}` });
    expect(res.statusCode).toBe(401);
  });
});

describe("GET /api/status", () => {
  it("reports counts, fine-timestamp coverage and TDoA candidates", async () => {
    const body = (await get("/api/status")).json();
    expect(body.counts).toMatchObject({
      uplinks: 26, // 24 + fine-timestamp + fix, simulated excluded
      simulatedUplinks: 1,
      devices: 1,
      receptionsWithFineTimestamp: 3,
      tdoaCandidates: 1,
    });
    expect(body.counts.newestUplinkAt).toBe("2026-10-14T15:05:00.000000Z");
  });
});

describe("GET /api/uplinks", () => {
  it("lists newest first, hides simulated uplinks, and exposes summary fields", async () => {
    const body = (await get("/api/uplinks?limit=3")).json();
    expect(body.items.map((u: any) => u.fCnt)).toEqual([6000, 5000, 15]);
    expect(body.items[1]).toMatchObject({ receptions: 3, receptionsWithFineTimestamp: 3, deviceId: "t-beam-madsd", simulated: false });
    expect(body.items[0]).toMatchObject({ gpsFix: true, gpsLatitudeDeg: 55.6761 });
    expect(body.items[0].receivedAt).toBe("2026-10-14T15:05:00.000000Z");
  });

  it("pages through everything with the cursor, with no repeats or gaps", async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const body: any = (await get(`/api/uplinks?limit=10${cursor ? `&cursor=${cursor}` : ""}`)).json();
      seen.push(...body.items.map((u: any) => u.id));
      cursor = body.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(26);
    expect(new Set(seen).size).toBe(26);
  });

  it("includes simulated uplinks only on request", async () => {
    const body = (await get("/api/uplinks?simulated=true&limit=500")).json();
    expect(body.items).toHaveLength(27);
    expect(body.items.some((u: any) => u.simulated)).toBe(true);
  });

  it("filters by device (DevEUI or device id, any case) and by time range", async () => {
    expect((await get("/api/uplinks?device=70b3d57ed0079575&limit=500")).json().items).toHaveLength(26);
    expect((await get("/api/uplinks?device=t-beam-madsd&limit=500")).json().items).toHaveLength(26);
    expect((await get("/api/uplinks?device=nobody")).json().items).toHaveLength(0);
    const range = (await get("/api/uplinks?from=2026-10-14T00:00:00Z&limit=500")).json();
    expect(range.items).toHaveLength(2);
  });

  it("rejects bad parameters with 400", async () => {
    expect((await get("/api/uplinks?limit=0")).statusCode).toBe(400);
    expect((await get("/api/uplinks?limit=9999")).statusCode).toBe(400);
    expect((await get("/api/uplinks?from=yesterday")).statusCode).toBe(400);
    expect((await get("/api/uplinks?cursor=garbage")).statusCode).toBe(400);
  });

  it("is not vulnerable to SQL in the device filter", async () => {
    const res = await get(`/api/uplinks?device=${encodeURIComponent("x' or '1'='1")}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toHaveLength(0);
  });
});

describe("GET /api/uplinks/:id", () => {
  it("returns the uplink with receptions and fine timestamps as exact strings", async () => {
    const list = (await get("/api/uplinks?limit=2")).json();
    const id = list.items[1].id; // f_cnt 5000, the 3-gateway one
    const body = (await get(`/api/uplinks/${id}`)).json();
    expect(body).toMatchObject({ fCnt: 5000, deviceId: "t-beam-madsd", payloadHex: "0000000000000000000000ff00", spreadingFactor: 7 });
    expect(body.receptions.map((r: any) => r.fineTimestampNs)).toEqual(["1791465928223456789", "1791465928223458023", "1791465928223459257"]);
    expect(body.receptions[0].gatewayEui).toBe("AAAAAAAAAAAAAA00");
    expect(body.raw).toBeUndefined();
  });

  it("includes the raw message only when asked", async () => {
    const id = (await get("/api/uplinks?limit=1")).json().items[0].id;
    const body = (await get(`/api/uplinks/${id}?raw=true`)).json();
    // Stored exactly as received: this fixture came from the storage API, so it keeps its "result" wrapper.
    expect(body.raw.result.uplink_message.f_cnt).toBe(6000);
  });

  it("404s for an unknown id and 400s for a malformed one", async () => {
    expect((await get("/api/uplinks/999999")).statusCode).toBe(404);
    expect((await get("/api/uplinks/abc")).statusCode).toBe(400);
  });
});

describe("GET /api/track, /api/devices, /api/gateways", () => {
  it("returns only real GPS fixes", async () => {
    const body = (await get("/api/track")).json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({ fCnt: 6000, latitudeDeg: 55.6761, longitudeDeg: 12.5683, satellites: 9 });
  });

  it("lists the device with its real-uplink count", async () => {
    const body = (await get("/api/devices")).json();
    expect(body.items).toEqual([expect.objectContaining({ devEui: "70B3D57ED0079575", deviceId: "t-beam-madsd", uplinks: 26 })]);
  });

  it("hides gateways without an EUI unless all=true", async () => {
    const ids = (r: any) => r.json().items.map((g: any) => g.gatewayId);
    expect(ids(await get("/api/gateways"))).not.toContain("test");
    expect(ids(await get("/api/gateways"))).toContain("dasya-purple-01");
    expect(ids(await get("/api/gateways?all=true"))).toContain("test");
  });
});

describe("POST /api/ingest/run", () => {
  const post = (a: FastifyInstance, key: string | null = KEY) =>
    a.inject({ method: "POST", url: "/api/ingest/run", headers: key ? { "x-api-key": key } : {} });

  it("requires the key", async () => {
    expect((await post(app, null)).statusCode).toBe(401);
  });

  it("runs a backfill and returns its stats", async () => {
    expect((await post(app)).json()).toMatchObject({ fetched: 3, inserted: 2 });
  });

  it("answers 409 while one is already running", async () => {
    busy = true;
    expect((await post(app)).statusCode).toBe(409);
    busy = false;
  });

  it("answers 501 when no trigger is configured", async () => {
    const bare = buildServer({ db: t.db, apiKey: KEY });
    expect((await post(bare)).statusCode).toBe(501);
    await bare.close();
  });
});
