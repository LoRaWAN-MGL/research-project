import { z } from "zod";

/**
 * Validation at the TTN boundary. Only the fields we extract are described; everything else passes
 * through (looseObject), so new TTN fields never break ingest. Almost everything is optional:
 * real data shows snr, channel_index, time, gps_time and even f_cnt missing on some messages
 * (protobuf JSON omits default values, so f_cnt = 0 is absent).
 */

/**
 * uint64 values (fine timestamps, in ns) are JSON strings in TTN output. They exceed 2^53, so a JSON
 * *number* that large was already rounded by JSON.parse; reject it rather than store a wrong value.
 */
const uint64 = z.union([z.string().regex(/^\d+$/), z.number()]).transform((v, ctx) => {
  if (typeof v === "string") return BigInt(v);
  if (!Number.isSafeInteger(v) || v < 0) {
    ctx.addIssue({ code: "custom", message: `unsafe uint64 sent as a JSON number: ${v}` });
    return z.NEVER;
  }
  return BigInt(v);
});

const location = z.looseObject({
  latitude: z.number().nullish(),
  longitude: z.number().nullish(),
  altitude: z.number().nullish(),
  source: z.string().nullish(),
});

const rxMetadata = z.looseObject({
  gateway_ids: z.looseObject({
    gateway_id: z.string().min(1),
    eui: z.string().nullish(),
  }),
  antenna_index: z.number().int().nullish(),
  time: z.string().nullish(),
  gps_time: z.string().nullish(),
  received_at: z.string().nullish(),
  timestamp: z.number().int().nullish(), // u32 concentrator counter, microseconds
  fine_timestamp: uint64.nullish(),
  encrypted_fine_timestamp: z.string().nullish(),
  encrypted_fine_timestamp_key_id: z.string().nullish(),
  rssi: z.number().nullish(),
  channel_rssi: z.number().nullish(),
  snr: z.number().nullish(),
  channel_index: z.number().int().nullish(),
  location: location.nullish(),
});

const uplinkMessage = z.looseObject({
  f_port: z.number().int().nullish(),
  f_cnt: z.number().int().nonnegative().nullish(), // absent when 0
  frm_payload: z.string().nullish(), // base64
  decoded_payload: z.record(z.string(), z.unknown()).nullish(),
  rx_metadata: z.array(rxMetadata).nullish(),
  settings: z
    .looseObject({
      data_rate: z
        .looseObject({
          lora: z
            .looseObject({
              bandwidth: z.number().int().nullish(),
              spreading_factor: z.number().int().nullish(),
              coding_rate: z.string().nullish(),
            })
            .nullish(),
        })
        .nullish(),
      frequency: z.union([z.string().regex(/^\d+$/), z.number()]).nullish(),
    })
    .nullish(),
  received_at: z.string().nullish(),
  consumed_airtime: z.string().nullish(), // e.g. "0.061696s"
  packet_error_rate: z.number().nullish(),
  locations: z.record(z.string(), location).nullish(),
  network_ids: z
    .looseObject({
      net_id: z.string().nullish(),
      cluster_id: z.string().nullish(),
    })
    .nullish(),
});

/** One uplink as delivered by MQTT, or the inner object of a storage `{"result": ...}` line. */
export const uplinkEnvelope = z.looseObject({
  end_device_ids: z.looseObject({
    device_id: z.string().min(1),
    application_ids: z.looseObject({ application_id: z.string().min(1) }),
    dev_eui: z.string().min(1),
    join_eui: z.string().nullish(),
    dev_addr: z.string().nullish(),
  }),
  received_at: z.string().min(1),
  simulated: z.boolean().nullish(),
  uplink_message: uplinkMessage,
});

export type UplinkEnvelope = z.infer<typeof uplinkEnvelope>;
export type RxMetadata = z.infer<typeof rxMetadata>;
