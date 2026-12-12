WITH params AS (
  SELECT 6371000.0::float8 AS earth_radius_m,
         4/3::float8           AS refraction_k,
         1::float8      AS default_gw_alt_m
),
all_gw AS (
  SELECT ST_SetSRID(ST_MakePoint(
           COALESCE(g.longitude_deg, ga.longitude),
           COALESCE(g.latitude_deg,  ga.latitude)
         ), 4326)::geography AS gw,
         GREATEST(COALESCE(g.altitude_m, ga.altitude, p.default_gw_alt_m), 0) AS gw_alt_m
  FROM (SELECT DISTINCT ON (LOWER(TRIM(gateway_id))) LOWER(TRIM(gateway_id)) AS gw_key, *
        FROM ttn.gateways
        WHERE latitude_deg IS NOT NULL AND longitude_deg IS NOT NULL
        ORDER BY LOWER(TRIM(gateway_id))) g
  FULL JOIN
       (SELECT DISTINCT ON (LOWER(TRIM(gateway_id))) LOWER(TRIM(gateway_id)) AS gw_key, *
        FROM ttn.api_gateways
        WHERE latitude IS NOT NULL AND longitude IS NOT NULL
        ORDER BY LOWER(TRIM(gateway_id))) ga USING (gw_key)
  CROSS JOIN params p
),
pings AS (
  SELECT u.id AS uplink_id,
         u.spreading_factor,
         u.network_received_at,
         l.altitude_m,
         ST_SetSRID(ST_MakePoint(l.longtitude, l.lattitude), 4326)::geography AS balloon
  FROM ttn.uplinks u
  JOIN ttn.locations_uplinks lu ON lu.uplink_id = u.id
  JOIN ttn.locations l          ON l.id = lu.location_id
  WHERE u.dev_eui = '70B3D57ED0079575'
    AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:01:41+00'
    AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 11:52:18+00'
)
SELECT pg.spreading_factor,
       pg.altitude_m,
       (SELECT COUNT(DISTINCT LOWER(TRIM(r.gateway_id)))
        FROM ttn.receptions r
        WHERE r.uplink_id = pg.uplink_id)                          AS gateways_heard,
       (SELECT COUNT(*)
        FROM all_gw a
        WHERE ST_Distance(pg.balloon, a.gw)
              <= SQRT(2 * p.earth_radius_m * p.refraction_k * GREATEST(pg.altitude_m, 0))
               + SQRT(2 * p.earth_radius_m * p.refraction_k * a.gw_alt_m)) AS gateways_in_horizon
FROM pings pg
CROSS JOIN params p
ORDER BY pg.spreading_factor, pg.altitude_m;
