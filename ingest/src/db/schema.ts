import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

/**
 * Data model for TTN uplinks. Single source of truth: `npm run db:generate` turns this file
 * into SQL migrations under ./drizzle. Column names are snake_case in SQL (casing option).
 *
 * Conventions (shared with the geolocation solver branch): DOUBLE PRECISION for floats,
 * nanosecond quantities as BIGINT, WGS84 signed degrees, UTC.
 */
export const ttn = pgSchema("ttn");

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/**
 * Timestamps travel as ISO strings, never JS Dates: a Date has millisecond precision, TTN
 * sends nanoseconds, and Postgres keeps microseconds. Letting Postgres do the rounding makes
 * the MQTT and storage copies of the same message round identically, which dedupe relies on.
 */
const ts = (name?: string) =>
  name
    ? timestamp(name, { withTimezone: true, precision: 6, mode: "string" })
    : timestamp({ withTimezone: true, precision: 6, mode: "string" });

export const devices = ttn.table("devices", {
  devEui: text().primaryKey(),
  deviceId: text().notNull(),
  applicationId: text().notNull(),
  devAddr: text(),
  joinEui: text(),
  firstSeen: ts().notNull().defaultNow(),
  lastSeen: ts().notNull().defaultNow(),
});

export const gateways = ttn.table("gateways", {
  // Free text: TTN ids are arbitrary ("7276ff0000805024b", "dasya-purple-01"), not always an EUI.
  gatewayId: text().primaryKey(),
  eui: text(),
  latitudeDeg: doublePrecision(),
  longitudeDeg: doublePrecision(),
  altitudeM: doublePrecision(),
  // As reported by TTN: SOURCE_REGISTRY = configured in the console, not surveyed.
  locationSource: text(),
  firstSeen: ts().notNull().defaultNow(),
  lastSeen: ts().notNull().defaultNow(),
});

export const uplinks = ttn.table(
  "uplinks",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    devEui: text()
      .notNull()
      .references(() => devices.devEui),

    // TTN event time. Together with f_cnt it identifies a message: f_cnt alone is not unique
    // because it restarts after a reboot or rejoin (seen in the first capture: 271 -> 1).
    receivedAt: ts().notNull(),
    // uplink_message.received_at (network server time), absent on simulated uplinks.
    networkReceivedAt: ts(),
    // TTN omits f_cnt from the JSON when it is 0, so the parser defaults it to 0.
    fCnt: bigint({ mode: "number" }).notNull(),
    fPort: integer(),
    frmPayload: bytea(),
    decodedPayload: jsonb(),

    frequencyHz: bigint({ mode: "number" }),
    spreadingFactor: integer(),
    bandwidthHz: integer(),
    codingRate: text(),
    consumedAirtimeS: doublePrecision(),
    packetErrorRate: doublePrecision(),
    netId: text(),
    clusterId: text(),

    // Node position from decoded_payload. NULL unless the node reports fix = true:
    // a no-fix payload decodes as 0/0 and must never be read as a position.
    gpsFix: boolean(),
    gpsLatitudeDeg: doublePrecision(),
    gpsLongitudeDeg: doublePrecision(),
    gpsAltitudeM: doublePrecision(),
    gpsHdop: doublePrecision(),
    gpsSatellites: integer(),

    // uplink_message.locations["frm-payload"]. Kept for reference but NOT trusted: it has been
    // constant across all captured messages, even simulated ones, so it looks cached.
    ttnLocationLatitudeDeg: doublePrecision(),
    ttnLocationLongitudeDeg: doublePrecision(),
    ttnLocationAltitudeM: doublePrecision(),
    ttnLocationSource: text(),

    // Top-level "simulated": true on messages made with the console's Simulate uplink.
    simulated: boolean().notNull().default(false),

    // The message exactly as received (jsonb), and which channel delivered it first.
    raw: jsonb().notNull(),
    source: text().notNull(),
    ingestedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    unique("uplinks_dev_fcnt_received_key").on(t.devEui, t.fCnt, t.receivedAt),
    index("uplinks_received_at_idx").on(t.receivedAt),
    index("uplinks_dev_received_idx").on(t.devEui, t.receivedAt),
    check("uplinks_source_check", sql`${t.source} in ('mqtt', 'storage')`),
  ],
);

/** One row per rx_metadata entry, i.e. per gateway that heard the uplink. */
export const receptions = ttn.table(
  "receptions",
  {
    uplinkId: bigint({ mode: "number" })
      .notNull()
      .references(() => uplinks.id, { onDelete: "cascade" }),
    // Position in rx_metadata. Used as key so a repeated gateway can never break an insert.
    rxIndex: integer().notNull(),
    gatewayId: text()
      .notNull()
      .references(() => gateways.gatewayId),
    antennaIndex: integer(),

    // Gateway-reported time (ms precision) and GPS time; either can be absent.
    rxTime: ts(),
    gpsTime: ts(),
    // u32 concentrator counter in microseconds. Per gateway, NOT comparable across gateways.
    concentratorTimestampUs: bigint({ mode: "number" }),

    // The TDoA signal. NULL until the gateways deliver fine timestamps. Always BigInt:
    // nanosecond values exceed 2^53 and would be rounded by a JS number.
    fineTimestampNs: bigint({ mode: "bigint" }),
    encryptedFineTimestamp: text(),
    encryptedFineTimestampKeyId: text(),

    rssiDbm: doublePrecision(),
    channelRssiDbm: doublePrecision(),
    snrDb: doublePrecision(),
    channelIndex: integer(),
    gatewayReceivedAt: ts(),

    // The whole rx_metadata entry, so no field is ever lost.
    rxJson: jsonb().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.uplinkId, t.rxIndex] }),
    index("receptions_gateway_idx").on(t.gatewayId),
  ],
);

/** Where each stream (e.g. "storage") has got to, for resuming the backfill. */
export const ingestState = ttn.table("ingest_state", {
  stream: text().primaryKey(),
  cursorReceivedAt: ts(),
  lastSuccessAt: ts(),
  lastMessageAt: ts(),
  lastError: text(),
  rowsTotal: bigint({ mode: "number" }).notNull().default(0),
});

/** One row per backfill run. */
export const ingestRuns = ttn.table("ingest_runs", {
  id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  source: text().notNull(),
  startedAt: ts().notNull().defaultNow(),
  finishedAt: ts(),
  fetched: integer().notNull().default(0),
  inserted: integer().notNull().default(0),
  duplicates: integer().notNull().default(0),
  withFineTs: integer().notNull().default(0),
  withoutFineTs: integer().notNull().default(0),
  error: text(),
});
