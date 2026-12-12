WITH params AS (
  SELECT 1000.0::float8 AS m_per_km
)
SELECT u.id                                   AS uplink_id,
       u.spreading_factor,
       l.altitude_m,
       LOWER(TRIM(r.gateway_id))              AS gateway_id,
       r.snr_db,
       ROUND((ST_3DDistance(
         ST_Transform(ST_SetSRID(ST_MakePoint(l.longtitude, l.lattitude, l.altitude_m), 4326), 4978),
         ST_Transform(ST_SetSRID(ST_MakePoint(ga.longitude, ga.latitude, COALESCE(ga.altitude, 0)), 4326), 4978)
       ) / p.m_per_km)::numeric, 3)           AS distance_km
FROM ttn.uplinks u
CROSS JOIN params p
JOIN ttn.receptions r         ON r.uplink_id = u.id
JOIN ttn.locations_uplinks lu ON lu.uplink_id = u.id
JOIN ttn.locations l          ON l.id = lu.location_id
JOIN ttn.api_gateways ga      ON ga.gateway_id = r.gateway_id
WHERE u.dev_eui = '70B3D57ED0079575'
  AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:01:41+00'
  AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 11:52:18+00'
  AND ga.latitude  IS NOT NULL
  AND ga.longitude IS NOT NULL
  AND r.snr_db     IS NOT NULL;
