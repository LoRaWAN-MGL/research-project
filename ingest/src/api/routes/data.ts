import type { FastifyPluginAsync } from "fastify";
import { sql, type SQL } from "drizzle-orm";
import type { ApiDeps } from "../server.js";
import { decodeCursor, encodeCursor, idParams, iso, listQuery, rows, trackQuery, WHERE } from "../sql.js";

type Row = Record<string, unknown>;

/** Filters shared by uplink listing and the GPS track. `u` is ttn.uplinks, `d` is ttn.devices. */
function commonFilters(q: { device?: string; from?: string; to?: string }): SQL[] {
  const c: SQL[] = [];
  if (q.device) c.push(sql`(u.dev_eui = ${q.device.toUpperCase()} or d.device_id = ${q.device})`);
  if (q.from) c.push(sql`u.received_at >= ${q.from}::timestamptz`);
  if (q.to) c.push(sql`u.received_at < ${q.to}::timestamptz`);
  return c;
}

export const dataRoutes =
  (deps: ApiDeps): FastifyPluginAsync =>
  async (app) => {
    const { db } = deps;

    app.get("/api/devices", async () => ({
      items: await rows<Row>(
        db,
        sql`select d.dev_eui as "devEui", d.device_id as "deviceId", d.application_id as "applicationId",
                   ${iso("d.first_seen")} as "firstSeen", ${iso("d.last_seen")} as "lastSeen",
                   (select count(*) from ttn.uplinks u where u.dev_eui = d.dev_eui and not u.simulated)::int as "uplinks"
            from ttn.devices d order by d.device_id`,
      ),
    }));

    // Gateways TTN reports without an EUI (e.g. the roaming "packetbroker", console-simulated "test")
    // are hidden unless asked for.
    app.get("/api/gateways", async (req) => {
      const all = (req.query as { all?: string }).all === "true";
      return {
        items: await rows<Row>(
          db,
          sql`select g.gateway_id as "gatewayId", g.eui, g.latitude_deg as "latitudeDeg", g.longitude_deg as "longitudeDeg",
                     g.altitude_m as "altitudeM", g.location_source as "locationSource",
                     ${iso("g.first_seen")} as "firstSeen", ${iso("g.last_seen")} as "lastSeen",
                     (select count(*) from ttn.receptions r join ttn.uplinks u on u.id = r.uplink_id
                       where r.gateway_id = g.gateway_id and not u.simulated)::int as "receptions",
                     (select count(*) from ttn.receptions r
                       where r.gateway_id = g.gateway_id and r.fine_timestamp_ns is not null)::int as "receptionsWithFineTimestamp"
              from ttn.gateways g ${all ? sql`` : sql`where g.eui is not null`} order by g.gateway_id`,
        ),
      };
    });

    // Newest first, keyset-paged on (received_at, id) so backfilled older rows cannot shuffle pages.
    app.get("/api/uplinks", async (req) => {
      const q = listQuery.parse(req.query);
      const conditions = commonFilters(q);
      if (q.simulated === "false") conditions.push(sql`not u.simulated`);
      if (q.cursor) {
        const [t, id] = decodeCursor(q.cursor);
        conditions.push(sql`(u.received_at, u.id) < (${t}::timestamptz, ${id})`);
      }
      const found = await rows<Row & { id: number; receivedAt: string }>(
        db,
        sql`select u.id::int as "id", u.dev_eui as "devEui", d.device_id as "deviceId", ${iso("u.received_at")} as "receivedAt",
                   u.f_cnt::float8 as "fCnt", u.simulated, u.gps_fix as "gpsFix", u.gps_latitude_deg as "gpsLatitudeDeg",
                   u.gps_longitude_deg as "gpsLongitudeDeg", u.gps_altitude_m as "gpsAltitudeM", u.gps_satellites as "gpsSatellites",
                   u.spreading_factor as "spreadingFactor", s.n_receptions as "receptions",
                   s.n_fine_timestamps as "receptionsWithFineTimestamp", s.best_rssi_dbm as "bestRssiDbm", s.best_snr_db as "bestSnrDb"
            from ttn.uplinks u
            join ttn.devices d on d.dev_eui = u.dev_eui
            join ttn.v_uplink_summary s on s.id = u.id
            ${WHERE(conditions)}
            order by u.received_at desc, u.id desc
            limit ${q.limit + 1}`,
      );
      const items = found.slice(0, q.limit);
      const last = items.at(-1);
      const nextCursor = found.length > q.limit && last ? encodeCursor(last.receivedAt, last.id) : null;
      return { items, nextCursor };
    });

    app.get("/api/uplinks/:id", async (req, reply) => {
      const { id } = idParams.parse(req.params);
      const withRaw = (req.query as { raw?: string }).raw === "true";
      const [uplink] = await rows<Row>(
        db,
        sql`select u.id::int as "id", u.dev_eui as "devEui", d.device_id as "deviceId", ${iso("u.received_at")} as "receivedAt",
                   ${iso("u.network_received_at")} as "networkReceivedAt", u.f_cnt::float8 as "fCnt", u.f_port as "fPort",
                   encode(u.frm_payload, 'hex') as "payloadHex", u.decoded_payload as "decodedPayload",
                   u.frequency_hz::float8 as "frequencyHz", u.spreading_factor as "spreadingFactor", u.bandwidth_hz as "bandwidthHz",
                   u.coding_rate as "codingRate", u.consumed_airtime_s as "consumedAirtimeS", u.simulated, u.source,
                   u.gps_fix as "gpsFix", u.gps_latitude_deg as "gpsLatitudeDeg", u.gps_longitude_deg as "gpsLongitudeDeg",
                   u.gps_altitude_m as "gpsAltitudeM", u.gps_hdop as "gpsHdop", u.gps_satellites as "gpsSatellites",
                   u.ttn_location_latitude_deg as "ttnLocationLatitudeDeg", u.ttn_location_longitude_deg as "ttnLocationLongitudeDeg",
                   u.ttn_location_source as "ttnLocationSource"
                   ${withRaw ? sql`, u.raw as "raw"` : sql``}
            from ttn.uplinks u join ttn.devices d on d.dev_eui = u.dev_eui where u.id = ${id}`,
      );
      if (!uplink) return reply.code(404).send({ error: "not found" });

      // fine_timestamp_ns is nanoseconds and can exceed 2^53, so it travels as a string.
      const receptions = await rows<Row>(
        db,
        sql`select r.rx_index as "index", r.gateway_id as "gatewayId", g.eui as "gatewayEui",
                   g.latitude_deg as "gatewayLatitudeDeg", g.longitude_deg as "gatewayLongitudeDeg", g.altitude_m as "gatewayAltitudeM",
                   r.fine_timestamp_ns::text as "fineTimestampNs", r.encrypted_fine_timestamp as "encryptedFineTimestamp",
                   r.concentrator_timestamp_us::float8 as "concentratorTimestampUs",
                   ${iso("r.rx_time")} as "rxTime", ${iso("r.gps_time")} as "gpsTime",
                   r.rssi_dbm as "rssiDbm", r.snr_db as "snrDb", r.channel_index as "channelIndex"
            from ttn.receptions r join ttn.gateways g on g.gateway_id = r.gateway_id
            where r.uplink_id = ${id} order by r.rx_index`,
      );
      return { ...uplink, receptions };
    });

    // GPS points for map drawing: only uplinks where the node reported a real fix.
    app.get("/api/track", async (req) => {
      const q = trackQuery.parse(req.query);
      const found = await rows<Row>(
        db,
        sql`select u.id::int as "id", u.dev_eui as "devEui", ${iso("u.received_at")} as "receivedAt", u.f_cnt::float8 as "fCnt",
                   u.latitude_deg as "latitudeDeg", u.longitude_deg as "longitudeDeg", u.altitude_m as "altitudeM",
                   u.gps_hdop as "hdop", u.gps_satellites as "satellites"
            from ttn.v_gps_track u join ttn.devices d on d.dev_eui = u.dev_eui
            ${WHERE(commonFilters(q))}
            order by u.received_at asc, u.id asc
            limit ${q.limit}`,
      );
      return { items: found };
    });
  };
