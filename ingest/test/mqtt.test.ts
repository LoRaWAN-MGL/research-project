import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { Aedes } from "aedes";
import mqtt from "mqtt";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TtnConfig } from "../src/config.js";
import { startSupervisor, type Supervisor } from "../src/ingest/supervisor.js";
import { createTestDb } from "./helpers/testDb.js";

const storageLines = readFileSync(new URL("./fixtures/storage-24.ndjson", import.meta.url), "utf8")
  .split("\n")
  .filter(Boolean);

/** An MQTT message as TTN publishes it: the stored uplink without the {"result": ...} wrapper. */
function mqttMessage(fCnt: number, receivedAt: string): string {
  const msg = JSON.parse(storageLines[0]!).result;
  msg.uplink_message.f_cnt = fCnt;
  msg.received_at = receivedAt;
  return JSON.stringify(msg);
}

async function startBroker(port = 0) {
  const broker = await Aedes.createBroker();
  const server = net.createServer(broker.handle);
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  const actualPort = (server.address() as net.AddressInfo).port;
  return {
    port: actualPort,
    async stop() {
      // Broker first: closing it drops the client connections, which server.close() waits for.
      await new Promise<void>((r) => broker.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

async function waitFor(check: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`condition not met within ${timeoutMs} ms`);
}

async function publish(port: number, topic: string, payload: string) {
  const c = await mqtt.connectAsync(`mqtt://127.0.0.1:${port}`);
  await c.publishAsync(topic, payload, { qos: 1 });
  await c.endAsync();
}

let t: Awaited<ReturnType<typeof createTestDb>>;
let rawDir: string;
let broker: Awaited<ReturnType<typeof startBroker>>;
let supervisor: Supervisor | undefined;
const TOPIC = "v3/test-app@ttn/devices/t-beam-madsd/up";

const uplinkCount = async () => Number((await t.pool.query("select count(*) from ttn.uplinks")).rows[0].count);

beforeAll(async () => {
  t = await createTestDb();
  rawDir = await mkdtemp(join(tmpdir(), "ttn-mqtt-"));
  broker = await startBroker();
  const ttn: TtnConfig = {
    baseUrl: "http://127.0.0.1:1",
    mqttUrl: `mqtt://127.0.0.1:${broker.port}`,
    applicationId: "test-app",
    tenantId: "ttn",
    apiKey: "not-a-real-key-for-tests",
  };
  supervisor = await startSupervisor(
    { db: t.db, pool: t.pool, ttn, rawDir, pageSize: 10, backfillIntervalSec: 900, initialWindow: "24h" },
    { mqtt: true, backfill: false },
  );
  await new Promise((r) => setTimeout(r, 1000)); // let the listener connect and subscribe
}, 60_000);

afterAll(async () => {
  await supervisor?.stop();
  await broker?.stop().catch(() => {});
  await t?.drop();
  if (rawDir) await rm(rawDir, { recursive: true, force: true });
}, 60_000);

describe("live MQTT listener", () => {
  it("stores a message published on the application's uplink topic", async () => {
    await publish(broker.port, TOPIC, mqttMessage(300, "2026-10-14T10:00:00.123456789Z"));
    await waitFor(async () => (await uplinkCount()) === 1, 10_000);
    const row = (await t.pool.query("select f_cnt, source from ttn.uplinks")).rows[0];
    expect(row).toEqual({ f_cnt: "300", source: "mqtt" });
    const state = (await t.pool.query("select rows_total from ttn.ingest_state where stream = 'mqtt'")).rows[0];
    expect(Number(state.rows_total)).toBe(1);
  }, 30_000);

  it("ignores a redelivered duplicate", async () => {
    await publish(broker.port, TOPIC, mqttMessage(300, "2026-10-14T10:00:00.123456789Z"));
    await publish(broker.port, TOPIC, mqttMessage(301, "2026-10-14T10:05:00.000000000Z"));
    await waitFor(async () => (await uplinkCount()) === 2, 10_000);
    await new Promise((r) => setTimeout(r, 500));
    expect(await uplinkCount()).toBe(2);
  }, 30_000);

  it("reconnects after the broker goes away and comes back", async () => {
    const port = broker.port;
    await broker.stop();
    broker = await startBroker(port);
    // MQTT.js retries every 5 s; wait for the new subscription to be usable by publishing until it lands.
    await waitFor(async () => {
      await publish(port, TOPIC, mqttMessage(302, "2026-10-14T10:10:00.000000000Z"));
      return (await uplinkCount()) === 3;
    }, 40_000);
    expect(await uplinkCount()).toBe(3);
  }, 60_000);
});
