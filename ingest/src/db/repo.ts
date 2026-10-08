import { sql } from "drizzle-orm";
import type { ParsedUplink } from "../parse/uplink.js";
import type { Db } from "./client.js";
import { devices, gateways, receptions, uplinks } from "./schema.js";

export type MessageSource = "mqtt" | "storage";

export type InsertResult =
  | { status: "duplicate" }
  | { status: "inserted"; uplinkId: number; receptions: number };

/**
 * Stores one parsed message, atomically. A message already stored (same dev_eui, f_cnt and
 * received_at, from either MQTT or storage) is reported as a duplicate and changes nothing
 * except possibly widening a device's or gateway's first/last-seen window.
 *
 * `rawMessage` is the exact string TTN sent; it goes into `uplinks.raw` as jsonb via a SQL cast,
 * not via a parsed object, so the stored JSON is not altered by our own parsing.
 */
export async function insertUplink(
  db: Db,
  parsed: ParsedUplink,
  rawMessage: string,
  source: MessageSource,
): Promise<InsertResult> {
  const seenAt = parsed.uplink.receivedAt;

  return db.transaction(async (tx) => {
    await tx
      .insert(devices)
      .values({ ...parsed.device, firstSeen: seenAt, lastSeen: seenAt })
      .onConflictDoUpdate({
        target: devices.devEui,
        set: {
          deviceId: sql`excluded.device_id`,
          devAddr: sql`coalesce(excluded.dev_addr, ${devices.devAddr})`,
          joinEui: sql`coalesce(excluded.join_eui, ${devices.joinEui})`,
          firstSeen: sql`least(${devices.firstSeen}, excluded.first_seen)`,
          lastSeen: sql`greatest(${devices.lastSeen}, excluded.last_seen)`,
        },
      });

    if (parsed.gateways.length > 0) {
      await tx
        .insert(gateways)
        .values(parsed.gateways.map((g) => ({ ...g, firstSeen: seenAt, lastSeen: seenAt })))
        .onConflictDoUpdate({
          target: gateways.gatewayId,
          // A message without location data must not erase a location we already know.
          set: {
            eui: sql`coalesce(excluded.eui, ${gateways.eui})`,
            latitudeDeg: sql`coalesce(excluded.latitude_deg, ${gateways.latitudeDeg})`,
            longitudeDeg: sql`coalesce(excluded.longitude_deg, ${gateways.longitudeDeg})`,
            altitudeM: sql`coalesce(excluded.altitude_m, ${gateways.altitudeM})`,
            locationSource: sql`coalesce(excluded.location_source, ${gateways.locationSource})`,
            firstSeen: sql`least(${gateways.firstSeen}, excluded.first_seen)`,
            lastSeen: sql`greatest(${gateways.lastSeen}, excluded.last_seen)`,
          },
        });
    }

    const [row] = await tx
      .insert(uplinks)
      .values({ ...parsed.uplink, raw: sql`${rawMessage}::jsonb`, source })
      .onConflictDoNothing({ target: [uplinks.devEui, uplinks.fCnt, uplinks.receivedAt] })
      .returning({ id: uplinks.id });

    if (!row) return { status: "duplicate" } as const;

    if (parsed.receptions.length > 0) {
      await tx
        .insert(receptions)
        .values(parsed.receptions.map((r) => ({ ...r, uplinkId: row.id })));
    }
    return { status: "inserted", uplinkId: row.id, receptions: parsed.receptions.length } as const;
  });
}
