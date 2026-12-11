WITH params AS (
  SELECT 1000.0::float8 AS band_m          -- band width in metres; try 1000 or 2000
),
rx AS (
  SELECT u.spreading_factor,
         l.altitude_m,
         ST_Distance(
           ST_SetSRID(ST_MakePoint(l.longtitude, l.lattitude), 4326)::geography,
           ga.geog) / 1000.0 AS range_km
  FROM ttn.uplinks u
  JOIN ttn.receptions r         ON r.uplink_id = u.id
  JOIN ttn.locations_uplinks lu ON lu.uplink_id = u.id
  JOIN ttn.locations l          ON l.id = lu.location_id
  JOIN (SELECT DISTINCT ON (LOWER(TRIM(gateway_id)))
               LOWER(TRIM(gateway_id)) AS gw_key,
               ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography AS geog
        FROM ttn.api_gateways
        WHERE latitude IS NOT NULL AND longitude IS NOT NULL
        ORDER BY LOWER(TRIM(gateway_id))) ga
    ON ga.gw_key = LOWER(TRIM(r.gateway_id))
  WHERE u.dev_eui = '70B3D57ED0079575'
    AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 1000:00:00+00'
    AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 12:00:00+00'
    AND LOWER(TRIM(r.gateway_id)) <> 'packetbroker'
    AND l.altitude_m IS NOT NULL
)
SELECT rx.spreading_factor,
       FLOOR(rx.altitude_m / p.band_m) * p.band_m       AS altitude_m,
       ROUND(MAX(rx.range_km)::numeric, 2)              AS max_range_km
FROM rx
CROSS JOIN params p
GROUP BY rx.spreading_factor, FLOOR(rx.altitude_m / p.band_m), p.band_m
ORDER BY rx.spreading_factor, altitude_m;
