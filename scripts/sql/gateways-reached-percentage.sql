WITH flight AS (
  SELECT u.id, u.network_received_at
  FROM ttn.uplinks u
  WHERE u.dev_eui = '70B3D57ED0079575'
    AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:01:41+00'
    AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 11:52:18+00'
),
launch AS (                      -- position of the first uplink
  SELECT ST_SetSRID(ST_MakePoint(l.longtitude, l.lattitude), 4326)::geography AS geog
  FROM flight f
  JOIN ttn.locations_uplinks lu ON lu.uplink_id = f.id
  JOIN ttn.locations l          ON l.id = lu.location_id
  ORDER BY f.network_received_at
  LIMIT 1
),
api AS (
  SELECT DISTINCT ON (LOWER(TRIM(gateway_id)))
         LOWER(TRIM(gateway_id))               AS gw_key,
         UPPER(NULLIF(TRIM(country_code), '')) AS country_code,
         ST_SetSRID(ST_MakePoint(longitude, latitude), 4326) AS pt
  FROM ttn.api_gateways
  WHERE latitude IS NOT NULL AND longitude IS NOT NULL
    AND NOT (latitude = 0 AND longitude = 0)
  ORDER BY LOWER(TRIM(gateway_id)), (NULLIF(TRIM(country_code), '') IS NULL)
),
api_c AS (                       -- missing country: nearest gateway that has one
  SELECT a.gw_key,
         a.pt::geography AS geog,
         COALESCE(a.country_code, nn.country_code) AS country
  FROM api a
  LEFT JOIN LATERAL (
    SELECT n.country_code
    FROM api n
    WHERE a.country_code IS NULL AND n.country_code IS NOT NULL
    ORDER BY n.pt <-> a.pt
    LIMIT 1
  ) nn ON TRUE
),
reached AS (                     -- direct receptions only
  SELECT DISTINCT LOWER(TRIM(r.gateway_id)) AS gw_key
  FROM flight f
  JOIN ttn.receptions r ON r.uplink_id = f.id
  WHERE LOWER(TRIM(r.gateway_id)) <> 'packetbroker'
),
radius AS (                      -- launch site to farthest receiving gateway
  SELECT MAX(ST_Distance(l.geog, c.geog)) AS r_m
  FROM api_c c
  JOIN reached USING (gw_key)
  CROSS JOIN launch l
)
SELECT c.country,
       ROUND((rd.r_m / 1000.0)::numeric)                        AS radius_km,
       COUNT(rc.gw_key)                                         AS reached,
       COUNT(*)                                                 AS registered_within_radius,
       ROUND(100.0 * COUNT(rc.gw_key) / COUNT(*), 1)            AS pct_reached
FROM api_c c
CROSS JOIN launch l
CROSS JOIN radius rd
LEFT JOIN reached rc USING (gw_key)
WHERE c.country IN ('DK', 'DE', 'SE')
  AND ST_DWithin(c.geog, l.geog, rd.r_m)
GROUP BY c.country, rd.r_m
ORDER BY pct_reached DESC;
