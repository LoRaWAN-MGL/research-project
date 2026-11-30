WITH params AS (
  SELECT 6371000.0::float8 AS earth_radius_m,
         4.0 / 3            AS refraction_k,
         15.0::float8       AS default_gw_alt_m,
         1000.0::float8     AS m_per_km
),
peak AS (
  SELECT altitude_m,
         ST_SetSRID(ST_MakePoint(longtitude, lattitude), 4326)::geography AS balloon
  FROM ttn.locations
  ORDER BY altitude_m DESC
  LIMIT 1
),
all_gw AS (
  SELECT COALESCE(g.gateway_id, ga.gateway_id) AS gateway_id,
         ST_SetSRID(ST_MakePoint(
           COALESCE(g.longitude_deg, ga.longitude),
           COALESCE(g.latitude_deg,  ga.latitude)
         ), 4326)::geography AS gw,
         GREATEST(COALESCE(g.altitude_m, ga.altitude, pr.default_gw_alt_m), 0) AS gw_alt_m
  FROM (SELECT DISTINCT ON (gateway_id) * FROM ttn.gateways     ORDER BY gateway_id) g
  FULL OUTER JOIN
       (SELECT DISTINCT ON (gateway_id) * FROM ttn.api_gateways ORDER BY gateway_id) ga
       ON ga.gateway_id = g.gateway_id
  CROSS JOIN params pr
  WHERE COALESCE(g.latitude_deg,  ga.latitude)  IS NOT NULL
    AND COALESCE(g.longitude_deg, ga.longitude) IS NOT NULL
),
horizons AS (
  SELECT pk.altitude_m,
         pk.balloon,
         SQRT(2 * p.earth_radius_m * p.refraction_k * pk.altitude_m)               AS balloon_horizon_m,
         SQRT(2 * p.earth_radius_m * p.refraction_k * pk.altitude_m)
           + SQRT(2 * p.earth_radius_m * p.refraction_k * (SELECT MAX(gw_alt_m) FROM all_gw))
                                                                                   AS search_radius_m
  FROM peak pk
  CROSS JOIN params p
)
SELECT h.altitude_m                                                   AS peak_alt_m,
       ROUND((h.balloon_horizon_m / p.m_per_km)::numeric, 1)          AS balloon_horizon_km,
       COUNT(*)                                                       AS gateways_within_horizon
FROM all_gw a
CROSS JOIN horizons h
CROSS JOIN params p
WHERE ST_DWithin(h.balloon, a.gw, h.search_radius_m)
  AND ST_Distance(h.balloon, a.gw)
      <= h.balloon_horizon_m + SQRT(2 * p.earth_radius_m * p.refraction_k * a.gw_alt_m)
GROUP BY h.altitude_m, h.balloon_horizon_m, p.m_per_km;
