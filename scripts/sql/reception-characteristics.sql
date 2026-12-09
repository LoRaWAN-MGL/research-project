WITH params AS (
  SELECT 1000.0::float8 AS m_per_km
),
g AS (
  SELECT DISTINCT ON (LOWER(TRIM(gateway_id)))
         LOWER(TRIM(gateway_id)) AS gw_key, latitude_deg, longitude_deg
  FROM ttn.gateways
  WHERE latitude_deg IS NOT NULL AND longitude_deg IS NOT NULL
  ORDER BY LOWER(TRIM(gateway_id))
),
ga AS (
  SELECT DISTINCT ON (LOWER(TRIM(gateway_id)))
         LOWER(TRIM(gateway_id)) AS gw_key, latitude, longitude
  FROM ttn.api_gateways
  WHERE latitude IS NOT NULL AND longitude IS NOT NULL
  ORDER BY LOWER(TRIM(gateway_id))
),
gw_pos AS (
  SELECT COALESCE(g.gw_key, ga.gw_key) AS gw_key,
         ST_SetSRID(ST_MakePoint(
           COALESCE(g.longitude_deg, ga.longitude),
           COALESCE(g.latitude_deg,  ga.latitude)
         ), 4326)::geography AS gw
  FROM g
  FULL OUTER JOIN ga ON ga.gw_key = g.gw_key
),
rx AS (
  SELECT u.id                      AS uplink_id,
         u.spreading_factor,
         LOWER(TRIM(r.gateway_id)) AS gw_key,
         r.snr_db,
         r.rssi_dbm,
         ST_Distance(
           ST_SetSRID(ST_MakePoint(l.longtitude, l.lattitude), 4326)::geography,
           gp.gw
         )                         AS dist_m
  FROM ttn.uplinks u
  JOIN ttn.receptions r              ON r.uplink_id = u.id
  LEFT JOIN ttn.locations_uplinks lu ON lu.uplink_id = u.id
  LEFT JOIN ttn.locations l          ON l.id = lu.location_id
  LEFT JOIN gw_pos gp                ON gp.gw_key = LOWER(TRIM(r.gateway_id))
  WHERE u.dev_eui = '70B3D57ED0079575'
    AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:00:00+00'
    AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 12:00:00+00'
)
SELECT rx.spreading_factor,
       COUNT(DISTINCT rx.gw_key)                                  AS unique_gateways,
       ROUND(COUNT(DISTINCT (rx.uplink_id, rx.gw_key))::numeric
             / COUNT(DISTINCT rx.uplink_id), 2)                   AS avg_gateways_per_uplink,
       ROUND((MAX(rx.dist_m) / p.m_per_km)::numeric, 2)           AS max_range_km,
       ROUND(AVG(rx.snr_db)::numeric, 2)                          AS avg_snr_db,
       ROUND(AVG(rx.rssi_dbm)::numeric, 2)                        AS avg_rssi_dbm
FROM rx
CROSS JOIN params p
GROUP BY rx.spreading_factor, p.m_per_km
ORDER BY rx.spreading_factor;
