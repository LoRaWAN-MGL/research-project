WITH params AS (
  SELECT 6371000.0::float8 AS r, 4.0 / 3 AS k, 15.0::float8 AS default_gw_alt_m
),
pings AS (
  SELECT u.id AS uplink_id,
         u.network_received_at,
         l.altitude_m,
         ST_SetSRID(ST_MakePoint(l.longtitude, l.lattitude), 4326)::geography AS balloon
  FROM ttn.uplinks u
  JOIN ttn.locations_uplinks lu ON lu.uplink_id = u.id
  JOIN ttn.locations l          ON l.id = lu.location_id
  WHERE u.dev_eui = '70B3D57ED0079575'
    AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 00:00:00+00'
    AND u.network_received_at <  TIMESTAMPTZ '2026-10-29 00:00:00+00'
),
gw_pos AS (
  SELECT DISTINCT ON (r.gateway_id)
         r.gateway_id,
         ST_SetSRID(ST_MakePoint(
           COALESCE(g.longitude_deg, ga.longitude),
           COALESCE(g.latitude_deg,  ga.latitude)
         ), 4326)::geography AS gw,
         GREATEST(COALESCE(g.altitude_m, ga.altitude, pr.default_gw_alt_m), 0) AS gw_alt_m
  FROM pings p
  CROSS JOIN params pr
  JOIN ttn.receptions r         ON r.uplink_id = p.uplink_id
  LEFT JOIN ttn.gateways g      ON g.gateway_id  = r.gateway_id
  LEFT JOIN ttn.api_gateways ga ON ga.gateway_id = r.gateway_id
  WHERE COALESCE(g.latitude_deg,  ga.latitude)  IS NOT NULL
    AND COALESCE(g.longitude_deg, ga.longitude) IS NOT NULL
  ORDER BY r.gateway_id
),
farthest AS (
  SELECT r.gateway_id
  FROM pings p
  JOIN ttn.receptions r ON r.uplink_id = p.uplink_id
  JOIN gw_pos gp        ON gp.gateway_id = r.gateway_id
  ORDER BY ST_Distance(p.balloon, gp.gw) DESC
  LIMIT 1
),
highest AS (
  SELECT * FROM pings ORDER BY altitude_m DESC, network_received_at LIMIT 1
)
SELECT gp.gateway_id                                                       AS gateway,
       ROUND(((SQRT(2 * p.r * p.k * h.altitude_m)
             + SQRT(2 * p.r * p.k * gp.gw_alt_m)) / 1000)::numeric, 1)     AS radio_horizon_km,
       ROUND((ST_Distance(h.balloon, gp.gw) / 1000)::numeric, 1)           AS distance_km,
       h.altitude_m                                                        AS balloon_alt_m,
       gp.gw_alt_m                                                         AS gateway_alt_m
FROM farthest f
JOIN gw_pos gp ON gp.gateway_id = f.gateway_id
CROSS JOIN highest h
CROSS JOIN params p;
