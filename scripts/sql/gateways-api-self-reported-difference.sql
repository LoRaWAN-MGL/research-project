WITH gw AS (
  SELECT DISTINCT r.gateway_id
  FROM ttn.uplinks u
  JOIN ttn.receptions r ON r.uplink_id = u.id
  WHERE u.dev_eui = '70B3D57ED0079575'
    AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:00:00+00'
    AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 12:00:00+00'
),
pairs AS (
  SELECT gw.gateway_id,
         ST_Distance(
           ST_SetSRID(ST_MakePoint(g.longitude_deg, g.latitude_deg), 4326)::geography,
           ST_SetSRID(ST_MakePoint(ga.longitude,    ga.latitude),    4326)::geography
         ) AS diff_m
  FROM gw
  JOIN (SELECT DISTINCT ON (gateway_id) * FROM ttn.gateways     ORDER BY gateway_id) g
       ON g.gateway_id = gw.gateway_id
  JOIN (SELECT DISTINCT ON (gateway_id) * FROM ttn.api_gateways ORDER BY gateway_id) ga
       ON ga.gateway_id = gw.gateway_id
  WHERE g.latitude_deg IS NOT NULL AND g.longitude_deg IS NOT NULL
    AND ga.latitude    IS NOT NULL AND ga.longitude    IS NOT NULL
)
SELECT COUNT(*)                                                                AS gateways_with_both,
       ROUND(AVG(diff_m)::numeric, 1)                                          AS avg_diff_m,
       ROUND((PERCENTILE_CONT(0.5)  WITHIN GROUP (ORDER BY diff_m))::numeric, 1) AS median_diff_m,
       ROUND((PERCENTILE_CONT(0.9)  WITHIN GROUP (ORDER BY diff_m))::numeric, 1) AS p90_diff_m,
       ROUND(MAX(diff_m)::numeric, 1)                                          AS max_diff_m,
       COUNT(*) FILTER (WHERE diff_m < 10)                                     AS under_10_m,
       COUNT(*) FILTER (WHERE diff_m >= 10   AND diff_m < 100)                 AS m10_to_100,
       COUNT(*) FILTER (WHERE diff_m >= 100  AND diff_m < 1000)                AS m100_to_1km,
       COUNT(*) FILTER (WHERE diff_m >= 1000)                                  AS over_1km
FROM pairs;
