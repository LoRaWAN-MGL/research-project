import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ParseError, parseUplink } from "../src/parse/uplink.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const storageLines = fixture("storage-24.ndjson").split("\n").filter(Boolean);
const mqttSimulated = fixture("mqtt-simulated.json").trim();

/** A real storage message, found by frame counter and (for the reset case) index. */
const storage = (fCnt: number) =>
  storageLines.find((l) => JSON.parse(l).result.uplink_message.f_cnt === fCnt)!;

/** Copy of a real message with a mutation applied; returns the raw string the parser would see. */
function variant(line: string, mutate: (msg: any) => void): string {
  const obj = JSON.parse(line);
  mutate(obj.result ?? obj);
  return JSON.stringify(obj);
}

describe("real captures", () => {
  it("parses all 24 storage lines", () => {
    const parsed = storageLines.map(parseUplink);
    expect(parsed).toHaveLength(24);
    expect(new Set(parsed.map((p) => p.device.devEui))).toEqual(new Set(["70B3D57ED0079575"]));
  });

  it("keeps the frame-counter reset distinguishable by received_at", () => {
    const keys = storageLines.map((l) => {
      const p = parseUplink(l);
      return `${p.uplink.devEui}|${p.uplink.fCnt}|${p.uplink.receivedAt}`;
    });
    expect(new Set(keys).size).toBe(24);
    const counters = storageLines.map((l) => parseUplink(l).uplink.fCnt);
    expect(counters.filter((c) => c === 1)).toHaveLength(1);
    expect(counters).toContain(271);
  });

  it("extracts radio settings and payload from a normal uplink", () => {
    const { uplink } = parseUplink(storage(251));
    expect(uplink).toMatchObject({
      fCnt: 251,
      fPort: 1,
      frequencyHz: 867_900_000,
      spreadingFactor: 7,
      bandwidthHz: 125_000,
      codingRate: "4/5",
      consumedAirtimeS: 0.061696,
      clusterId: "eu1",
      receivedAt: "2026-10-08T08:50:42.496270374Z",
      simulated: false,
    });
    expect(uplink.frmPayload).toHaveLength(13);
  });

  it("treats a no-fix payload as no position, not as 0/0", () => {
    const { uplink } = parseUplink(storage(251));
    expect(uplink.gpsFix).toBe(false);
    expect(uplink.gpsLatitudeDeg).toBeNull();
    expect(uplink.gpsLongitudeDeg).toBeNull();
    expect(uplink.gpsSatellites).toBe(0);
  });

  it("keeps TTN's frm-payload location separate from the GPS columns", () => {
    const { uplink } = parseUplink(storage(251));
    expect(uplink.ttnLocationLatitudeDeg).toBeCloseTo(55.6575177, 6);
    expect(uplink.ttnLocationSource).toBe("SOURCE_GPS");
    expect(uplink.gpsLatitudeDeg).toBeNull();
  });

  it("reads one gateway with its registry location and no fine timestamp", () => {
    const p = parseUplink(storage(251));
    expect(p.gateways).toEqual([
      {
        gatewayId: "7276ff0000805024b",
        eui: "7276FF000805024B",
        latitudeDeg: 55.659854888916,
        longitudeDeg: 12.5909194946289,
        altitudeM: 29,
        locationSource: "SOURCE_REGISTRY",
      },
    ]);
    expect(p.receptions).toHaveLength(1);
    expect(p.receptions[0]).toMatchObject({
      rxIndex: 0,
      rssiDbm: -114,
      snrDb: 4.5,
      concentratorTimestampUs: 2919600411,
      fineTimestampNs: null,
    });
  });

  it("reads two gateways with different id styles", () => {
    const p = parseUplink(storage(256));
    expect(p.receptions).toHaveLength(2);
    expect(p.gateways.map((g) => g.gatewayId).sort()).toEqual(["7276ff0000805024b", "dasya-purple-01"]);
    expect(p.gateways.find((g) => g.gatewayId === "dasya-purple-01")?.eui).toBe("B827EBFFFE51B07E");
    expect(p.receptions.map((r) => r.rxIndex)).toEqual([0, 1]);
  });

  it("tolerates a missing snr (f_cnt 264) and missing time / channel_index", () => {
    expect(parseUplink(storage(264)).receptions[0]?.snrDb).toBeNull();
    const noTime = storageLines.map(parseUplink).filter((p) => p.receptions.some((r) => r.rxTime === null));
    expect(noTime.length).toBeGreaterThan(0);
    const noChannel = storageLines.map(parseUplink).filter((p) => p.receptions.some((r) => r.channelIndex === null));
    expect(noChannel.length).toBeGreaterThan(0);
  });
});

describe("simulated MQTT message", () => {
  const p = parseUplink(mqttSimulated);

  it("parses the unwrapped MQTT shape", () => {
    expect(p.device.devEui).toBe("70B3D57ED0079575");
    expect(p.device.devAddr).toBeNull();
    expect(p.uplink.receivedAt).toBe("2026-10-08T13:52:28.856959482Z");
  });

  it("defaults the missing f_cnt to 0 and flags it as simulated", () => {
    expect(p.uplink.fCnt).toBe(0);
    expect(p.uplink.simulated).toBe(true);
  });

  it("copes with the sparse fake gateway", () => {
    expect(p.gateways).toEqual([
      {
        gatewayId: "test",
        eui: null,
        latitudeDeg: null,
        longitudeDeg: null,
        altitudeM: null,
        locationSource: null,
      },
    ]);
    expect(p.receptions[0]).toMatchObject({ rssiDbm: 42, snrDb: 4.2, rxTime: null, fineTimestampNs: null });
  });
});

describe("shapes", () => {
  it("gives identical rows for the MQTT and storage wrapping of one message", () => {
    const inner = JSON.stringify(JSON.parse(storage(251)).result);
    expect(parseUplink(inner)).toEqual(parseUplink(storage(251)));
  });
});

describe("GPS fix", () => {
  const withFix = (mutate: (decoded: any) => void) =>
    parseUplink(
      variant(storage(251), (m) => {
        m.uplink_message.decoded_payload = {
          fix: true,
          latitude: 55.6761,
          longitude: 12.5683,
          altitude: 12,
          hdop: 0.9,
          sats: 9,
        };
        mutate(m.uplink_message.decoded_payload);
      }),
    ).uplink;

  it("fills the GPS columns when the node reports a fix", () => {
    expect(withFix(() => {})).toMatchObject({
      gpsFix: true,
      gpsLatitudeDeg: 55.6761,
      gpsLongitudeDeg: 12.5683,
      gpsAltitudeM: 12,
      gpsHdop: 0.9,
      gpsSatellites: 9,
    });
  });

  it("drops out-of-range coordinates even with fix = true", () => {
    const u = withFix((d) => (d.latitude = 123));
    expect(u.gpsFix).toBe(true);
    expect(u.gpsLatitudeDeg).toBeNull();
  });

  it("leaves everything null when the decoder has no fix field", () => {
    const u = parseUplink(variant(storage(251), (m) => (m.uplink_message.decoded_payload = { latitude: 55, longitude: 12 })))
      .uplink;
    expect(u.gpsFix).toBeNull();
    expect(u.gpsLatitudeDeg).toBeNull();
  });
});

describe("fine timestamps", () => {
  const withRx = (patch: Record<string, unknown>) =>
    parseUplink(variant(storage(256), (m) => Object.assign(m.uplink_message.rx_metadata[0], patch)));

  it("keeps a nanosecond timestamp above 2^53 exact", () => {
    const ns = "1791465928223456789"; // > Number.MAX_SAFE_INTEGER (9007199254740991)
    const rec = withRx({ fine_timestamp: ns }).receptions[0];
    expect(rec?.fineTimestampNs).toBe(1791465928223456789n);
    expect(String(rec?.fineTimestampNs)).toBe(ns);
  });

  it("keeps encrypted fine timestamps as text", () => {
    const rec = withRx({ encrypted_fine_timestamp: "AAECAwQ=", encrypted_fine_timestamp_key_id: "k1" }).receptions[0];
    expect(rec).toMatchObject({
      encryptedFineTimestamp: "AAECAwQ=",
      encryptedFineTimestampKeyId: "k1",
      fineTimestampNs: null,
    });
  });

  it("rejects an unsafe JSON number instead of silently rounding it", () => {
    const raw = variant(storage(256), () => {}).replace(
      '"rssi":',
      '"fine_timestamp":1791465928223456789,"rssi":',
    );
    expect(raw).toContain("1791465928223456789");
    expect(() => parseUplink(raw)).toThrow(ParseError);
  });
});

describe("bad input", () => {
  it("rejects invalid JSON", () => {
    expect(() => parseUplink("{nope")).toThrow(ParseError);
  });

  it("rejects a message with no dev_eui", () => {
    const raw = variant(storage(251), (m) => delete m.end_device_ids.dev_eui);
    expect(() => parseUplink(raw)).toThrow(ParseError);
  });

  it("rejects a message with no uplink_message", () => {
    const raw = variant(storage(251), (m) => delete m.uplink_message);
    expect(() => parseUplink(raw)).toThrow(ParseError);
  });
});
