import type { devices, gateways, receptions, uplinks } from "../db/schema.js";
import { uplinkEnvelope } from "../ttn/schema.js";

type Omitted = "id" | "raw" | "source" | "ingestedAt";
export type DeviceRow = Omit<typeof devices.$inferInsert, "firstSeen" | "lastSeen">;
export type GatewayRow = Omit<typeof gateways.$inferInsert, "firstSeen" | "lastSeen">;
export type UplinkRow = Omit<typeof uplinks.$inferInsert, Omitted>;
export type ReceptionRow = Omit<typeof receptions.$inferInsert, "uplinkId">;

export interface ParsedUplink {
  device: DeviceRow;
  uplink: UplinkRow;
  gateways: GatewayRow[];
  receptions: ReceptionRow[];
}

export class ParseError extends Error {}

/**
 * Turns one raw TTN message into rows. Accepts both shapes: MQTT (fields at top level) and the
 * storage API (wrapped in `{"result": ...}`). The caller keeps the original string for the raw log
 * and the `raw` column; nothing here re-serialises it.
 */
export function parseUplink(rawMessage: string): ParsedUplink {
  let json: unknown;
  try {
    json = JSON.parse(rawMessage);
  } catch (err) {
    throw new ParseError(`not valid JSON: ${(err as Error).message}`);
  }
  const original = (json as { result?: unknown } | null)?.result ?? json;
  const parsed = uplinkEnvelope.safeParse(original);
  if (!parsed.success) {
    throw new ParseError(`unexpected message shape: ${parsed.error.message.slice(0, 500)}`);
  }
  const msg = parsed.data;
  const ids = msg.end_device_ids;
  const up = msg.uplink_message;
  const lora = up.settings?.data_rate?.lora;
  const gps = extractGps(up.decoded_payload);
  const ttnLoc = up.locations?.["frm-payload"];

  const originalRx = (original as { uplink_message: { rx_metadata?: unknown[] } }).uplink_message.rx_metadata ?? [];
  const gatewayById = new Map<string, GatewayRow>();
  const receptionRows: ReceptionRow[] = (up.rx_metadata ?? []).map((rx, rxIndex) => {
    const gw = rx.gateway_ids;
    const loc = rx.location;
    gatewayById.set(gw.gateway_id, {
      gatewayId: gw.gateway_id,
      eui: gw.eui?.toUpperCase() ?? null,
      latitudeDeg: loc?.latitude ?? null,
      longitudeDeg: loc?.longitude ?? null,
      altitudeM: loc?.altitude ?? null,
      locationSource: loc?.source ?? null,
    });
    return {
      rxIndex,
      gatewayId: gw.gateway_id,
      antennaIndex: rx.antenna_index ?? null,
      rxTime: rx.time ?? null,
      gpsTime: rx.gps_time ?? null,
      concentratorTimestampUs: rx.timestamp ?? null,
      fineTimestampNs: rx.fine_timestamp ?? null,
      encryptedFineTimestamp: rx.encrypted_fine_timestamp ?? null,
      encryptedFineTimestampKeyId: rx.encrypted_fine_timestamp_key_id ?? null,
      rssiDbm: rx.rssi ?? null,
      channelRssiDbm: rx.channel_rssi ?? null,
      snrDb: rx.snr ?? null,
      channelIndex: rx.channel_index ?? null,
      gatewayReceivedAt: rx.received_at ?? null,
      // The entry as TTN sent it, not the zod output (which holds BigInts that JSON cannot carry).
      rxJson: originalRx[rxIndex],
    };
  });

  return {
    device: {
      devEui: ids.dev_eui.toUpperCase(),
      deviceId: ids.device_id,
      applicationId: ids.application_ids.application_id,
      devAddr: ids.dev_addr ?? null,
      joinEui: ids.join_eui ?? null,
    },
    uplink: {
      devEui: ids.dev_eui.toUpperCase(),
      receivedAt: msg.received_at,
      networkReceivedAt: up.received_at ?? null,
      fCnt: up.f_cnt ?? 0, // TTN omits f_cnt when it is 0
      fPort: up.f_port ?? null,
      frmPayload: up.frm_payload ? Buffer.from(up.frm_payload, "base64") : null,
      decodedPayload: up.decoded_payload ?? null,
      frequencyHz: up.settings?.frequency == null ? null : Number(up.settings.frequency),
      spreadingFactor: lora?.spreading_factor ?? null,
      bandwidthHz: lora?.bandwidth ?? null,
      codingRate: lora?.coding_rate ?? null,
      consumedAirtimeS: parseSeconds(up.consumed_airtime),
      packetErrorRate: up.packet_error_rate ?? null,
      netId: up.network_ids?.net_id ?? null,
      clusterId: up.network_ids?.cluster_id ?? null,
      ...gps,
      ttnLocationLatitudeDeg: ttnLoc?.latitude ?? null,
      ttnLocationLongitudeDeg: ttnLoc?.longitude ?? null,
      ttnLocationAltitudeM: ttnLoc?.altitude ?? null,
      ttnLocationSource: ttnLoc?.source ?? null,
      simulated: msg.simulated === true,
    },
    gateways: [...gatewayById.values()],
    receptions: receptionRows,
  };
}

/**
 * Node position from the decoder output. Only trusted when the node says `fix: true`: a no-fix
 * payload decodes as 0/0, which is a valid-looking coordinate in the Gulf of Guinea, not "unknown".
 * Out-of-range values are dropped for the same reason.
 */
function extractGps(decoded: Record<string, unknown> | null | undefined) {
  const none = {
    gpsFix: null as boolean | null,
    gpsLatitudeDeg: null as number | null,
    gpsLongitudeDeg: null as number | null,
    gpsAltitudeM: null as number | null,
    gpsHdop: null as number | null,
    gpsSatellites: null as number | null,
  };
  if (!decoded) return none;
  const fix = typeof decoded.fix === "boolean" ? decoded.fix : null;
  const out = { ...none, gpsFix: fix, gpsSatellites: num(decoded.sats) };
  if (fix !== true) return out;
  const lat = num(decoded.latitude);
  const lon = num(decoded.longitude);
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return out;
  return {
    ...out,
    gpsLatitudeDeg: lat,
    gpsLongitudeDeg: lon,
    gpsAltitudeM: num(decoded.altitude),
    gpsHdop: num(decoded.hdop),
  };
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** "0.061696s" -> 0.061696 */
function parseSeconds(v: string | null | undefined): number | null {
  const m = v?.match(/^(\d+(?:\.\d+)?)s$/);
  return m ? Number(m[1]) : null;
}
