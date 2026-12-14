WITH params AS (
  SELECT 5000.0 AS band_m,
         FALSE  AS include_pb_in_range),
pings AS (
  SELECT DISTINCT ON (u.id)
         u.id AS uplink_id,
         l.altitude_m,
         ST_SetSRID(ST_MakePoint(l.longtitude, l.lattitude), 4326)::geography AS balloon
  FROM ttn.uplinks u
  JOIN ttn.locations_uplinks lu ON lu.uplink_id = u.id
  JOIN ttn.locations l          ON l.id = lu.location_id
  WHERE u.dev_eui = '70B3D57ED0079575'
    AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:01:41+00'
    AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 11:52:18+00'
    AND l.altitude_m IS NOT NULL
  ORDER BY u.id
),
api AS (
  SELECT DISTINCT ON (LOWER(TRIM(gateway_id)))
         LOWER(TRIM(gateway_id)) AS gw_key,
         ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography AS geog
  FROM ttn.api_gateways
  WHERE latitude IS NOT NULL AND longitude IS NOT NULL
    AND NOT (latitude = 0 AND longitude = 0)
  ORDER BY LOWER(TRIM(gateway_id))
),
gw AS (
  SELECT DISTINCT ON (LOWER(TRIM(gateway_id)))
         LOWER(TRIM(gateway_id)) AS gw_key,
         ST_SetSRID(ST_MakePoint(longitude_deg, latitude_deg), 4326)::geography AS geog
  FROM ttn.gateways
  WHERE latitude_deg IS NOT NULL AND longitude_deg IS NOT NULL
    AND NOT (latitude_deg = 0 AND longitude_deg = 0)
  ORDER BY LOWER(TRIM(gateway_id))
),
rx AS (
  SELECT p.uplink_id, k.gw_key, k.via_pb,
         ST_Distance(p.balloon,
           CASE WHEN NOT k.via_pb THEN a.geog
                WHEN pr.include_pb_in_range THEN g.geog END) / 1000.0 AS range_km
  FROM pings p
  JOIN ttn.receptions r ON r.uplink_id = p.uplink_id
  CROSS JOIN params pr
  CROSS JOIN LATERAL (
    SELECT LOWER(TRIM(r.gateway_id)) = 'packetbroker' AS via_pb,
           LOWER(TRIM(CASE WHEN LOWER(TRIM(r.gateway_id)) = 'packetbroker'
                           THEN r.forwarder_gateway_id
                           ELSE r.gateway_id END))      AS gw_key
  ) k
  LEFT JOIN api a ON NOT k.via_pb AND a.gw_key = k.gw_key
  LEFT JOIN gw  g ON k.via_pb     AND g.gw_key = k.gw_key
),
per_uplink AS (
  SELECT p.uplink_id,
         p.altitude_m,
         LEAST(FLOOR(p.altitude_m / pr.band_m), 5)::int AS band,
         COUNT(rx.uplink_id)            AS n_entries,   -- metadata entries, what the 50 cap applies to
         COUNT(DISTINCT rx.gw_key)      AS n_gw,        -- distinct gateways, Packet Broker included
         MAX(rx.range_km)               AS max_range_km
  FROM pings p
  CROSS JOIN params pr
  LEFT JOIN rx ON rx.uplink_id = p.uplink_id
  GROUP BY p.uplink_id, p.altitude_m, pr.band_m
)
SELECT CASE WHEN band < 5 THEN (band * 5) || '–' || (band * 5 + 5)
            ELSE '25–' || ROUND(MAX(altitude_m) / 1000.0, 1) END AS altitude_km,
       COUNT(*)                                  AS uplinks,
       ROUND(AVG(n_gw), 1)                       AS gateways_per_uplink,
       COUNT(*) FILTER (WHERE n_entries >= 50)   AS at_limit,
       ROUND(AVG(max_range_km))                  AS mean_max_range_km,
       ROUND(MAX(max_range_km))                  AS max_range_km
FROM per_uplink
GROUP BY band
ORDER BY band;
