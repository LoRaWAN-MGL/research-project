import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gateways, receptions, uplinks } from "../src/db/schema.js";
import { insertUplink, type MessageSource } from "../src/db/repo.js";
import { parseUplink } from "../src/parse/uplink.js";
import { createTestDb } from "./helpers/testDb.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const storageLines = fixture("storage-24.ndjson").split("\n").filter(Boolean);
const mqttSimulated = fixture("mqtt-simulated.json").trim();
// Derived from the fixture itself, independently of the parser.
const expectedReceptions = storageLines.reduce(
  (n, l) => n + (JSON.parse(l).result.uplink_message.rx_metadata?.length ?? 0),
  0,
);

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
}, 60_000);
afterAll(async () => {
  await t?.drop();
}, 60_000);

const store = (raw: string, source: MessageSource = "storage") => insertUplink(t.db, parseUplink(raw), raw, source);
const count = async (table: string) =>
  Number((await t.pool.query(`select count(*) from ttn.${table}`)).rows[0].count);

function variant(line: string, mutate: (msg: any) => void): string {
  const obj = JSON.parse(line);
  mutate(obj.result ?? obj);
  return JSON.stringify(obj);
}

describe("storing the real captures", () => {
  it("inserts all 24 storage messages with their receptions", async () => {
    const results = [];
    for (const l of storageLines) results.push(await store(l));
    expect(results.every((r) => r.status === "inserted")).toBe(true);
    expect(await count("uplinks")).toBe(24);
    expect(await count("devices")).toBe(1);
    expect(await count("gateways")).toBe(2);
    expect(await count("receptions")).toBe(expectedReceptions);
  }, 120_000);

  it("reports every message as a duplicate when stored again", async () => {
    const results = [];
    for (const l of storageLines) results.push(await store(l));
    expect(results.every((r) => r.status === "duplicate")).toBe(true);
    expect(await count("uplinks")).toBe(24);
    expect(await count("receptions")).toBe(expectedReceptions);
  }, 120_000);

  it("treats the MQTT copy of a stored message as a duplicate (nanosecond rounding agrees)", async () => {
    const mqttShape = JSON.stringify(JSON.parse(storageLines[0]!).result);
    expect((await store(mqttShape, "mqtt")).status).toBe("duplicate");
    expect(await count("uplinks")).toBe(24);
  });

  it("stores the message exactly as received", async () => {
    const [row] = await t.db.select({ raw: uplinks.raw }).from(uplinks).where(eq(uplinks.fCnt, 251));
    expect(row?.raw).toEqual(JSON.parse(storageLines[0]!));
  });

  it("keeps the f_cnt reset as two separate rows", async () => {
    // f_cnt 1..15 after the reboot and 251..271 before it are all present: 24 rows, none merged.
    const r = await t.pool.query(`select count(*) from ttn.uplinks where f_cnt = 1`);
    expect(Number(r.rows[0].count)).toBe(1);
    expect(await count("uplinks")).toBe(24);
  });

  it("records device and gateway first/last seen from the messages, not the clock", async () => {
    const d = (await t.pool.query(`select first_seen, last_seen from ttn.devices`)).rows[0];
    expect(d.first_seen.toISOString()).toBe("2026-10-08T08:50:42.496Z");
    expect(d.last_seen.toISOString()).toBe("2026-10-08T12:27:37.147Z");
  });
});

describe("simulated uplinks", () => {
  it("is stored, flagged, and kept out of the research views", async () => {
    const r = await store(mqttSimulated, "mqtt");
    expect(r.status).toBe("inserted");
    const row = (await t.pool.query(`select simulated, f_cnt, source from ttn.uplinks where simulated`)).rows;
    expect(row).toEqual([{ simulated: true, f_cnt: "0", source: "mqtt" }]);
    expect(Number((await t.pool.query(`select count(*) from ttn.v_gps_track`)).rows[0].count)).toBe(0);
    expect(Number((await t.pool.query(`select count(*) from ttn.v_tdoa_candidates`)).rows[0].count)).toBe(0);
  });
});

describe("gateways", () => {
  it("does not erase a known location when a later message has none", async () => {
    const before = await t.db.select().from(gateways).where(eq(gateways.gatewayId, "7276ff0000805024b"));
    expect(before[0]?.latitudeDeg).not.toBeNull();
    const stripped = variant(storageLines[0]!, (m) => {
      m.uplink_message.f_cnt = 9999;
      delete m.uplink_message.rx_metadata[0].location;
    });
    expect((await store(stripped)).status).toBe("inserted");
    const after = await t.db.select().from(gateways).where(eq(gateways.gatewayId, "7276ff0000805024b"));
    expect(after[0]?.latitudeDeg).toBe(before[0]?.latitudeDeg);
    expect(after[0]?.locationSource).toBe("SOURCE_REGISTRY");
  });
});

describe("fine timestamps", () => {
  const withThreeFineGateways = variant(storageLines[0]!, (m) => {
    m.uplink_message.f_cnt = 5000;
    const base = m.uplink_message.rx_metadata[0];
    m.uplink_message.rx_metadata = ["gw-a", "gw-b", "gw-c"].map((id, i) => ({
      ...base,
      gateway_ids: { gateway_id: id, eui: `AAAAAAAAAAAAAA0${i}` },
      fine_timestamp: String(1791465928223456789n + BigInt(i) * 1234n),
    }));
  });

  it("stores nanosecond timestamps above 2^53 exactly (and serialises rx_json)", async () => {
    const r = await store(withThreeFineGateways);
    expect(r.status).toBe("inserted");
    const rows = await t.db
      .select({ ns: receptions.fineTimestampNs, json: receptions.rxJson, gw: receptions.gatewayId })
      .from(receptions)
      .innerJoin(uplinks, eq(uplinks.id, receptions.uplinkId))
      .where(eq(uplinks.fCnt, 5000))
      .orderBy(receptions.rxIndex);
    expect(rows.map((x) => x.ns)).toEqual([1791465928223456789n, 1791465928223458023n, 1791465928223459257n]);
    expect((rows[0]!.json as any).fine_timestamp).toBe("1791465928223456789"); // as TTN sent it
  });

  it("makes the uplink appear in v_tdoa_candidates", async () => {
    const r = await t.pool.query(`select f_cnt, n_receptions, n_fine_timestamps from ttn.v_tdoa_candidates`);
    expect(r.rows).toEqual([{ f_cnt: "5000", n_receptions: 3, n_fine_timestamps: 3 }]);
  });
});

describe("GPS", () => {
  it("shows only real fixes in v_gps_track", async () => {
    const fix = variant(storageLines[0]!, (m) => {
      m.uplink_message.f_cnt = 6000;
      m.uplink_message.decoded_payload = { fix: true, latitude: 55.6761, longitude: 12.5683, altitude: 12, hdop: 0.9, sats: 9 };
    });
    expect((await store(fix)).status).toBe("inserted");
    const r = await t.pool.query(`select f_cnt, latitude_deg, gps_satellites from ttn.v_gps_track`);
    expect(r.rows).toEqual([{ f_cnt: "6000", latitude_deg: 55.6761, gps_satellites: 9 }]);
  });
});

describe("atomicity", () => {
  it("leaves nothing behind when the reception insert fails", async () => {
    const parsed = parseUplink(variant(storageLines[0]!, (m) => (m.uplink_message.f_cnt = 7000)));
    // Two receptions with the same rx_index violate the primary key after the uplink was inserted.
    parsed.receptions.push({ ...parsed.receptions[0]! });
    await expect(insertUplink(t.db, parsed, "{}", "storage")).rejects.toThrow();
    const n = await t.db.select({ n: sql<number>`count(*)::int` }).from(uplinks).where(eq(uplinks.fCnt, 7000));
    expect(n[0]?.n).toBe(0);
  });
});
