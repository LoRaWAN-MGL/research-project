WITH per_gateway AS (
  SELECT LOWER(TRIM(r.gateway_id)) AS gw_key,
         MAX(2 * 6371 * ASIN(SQRT(
             POWER(SIN(RADIANS(ga.latitude - l.lattitude) / 2), 2)
           + COS(RADIANS(l.lattitude)) * COS(RADIANS(ga.latitude))
           * POWER(SIN(RADIANS(ga.longitude - l.longtitude) / 2), 2)
         ))) AS max_km
  FROM ttn.uplinks u
  JOIN ttn.receptions r         ON r.uplink_id = u.id
  JOIN ttn.locations_uplinks lu ON lu.uplink_id = u.id
  JOIN ttn.locations l          ON l.id = lu.location_id
  LEFT JOIN (SELECT DISTINCT ON (LOWER(TRIM(gateway_id)))
                    LOWER(TRIM(gateway_id)) AS gw_key, latitude, longitude
             FROM ttn.api_gateways
             WHERE latitude IS NOT NULL AND longitude IS NOT NULL
             ORDER BY LOWER(TRIM(gateway_id))) ga
         ON ga.gw_key = LOWER(TRIM(r.gateway_id))
  WHERE u.dev_eui = '70B3D57ED0079575'
    AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:01:41+00'
    AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 11:52:18+00'
    AND LOWER(TRIM(r.gateway_id)) <> 'packetbroker'
  GROUP BY LOWER(TRIM(r.gateway_id))
)
SELECT ROUND(AVG(max_km)::numeric, 2) AS avg_range_km,
       COUNT(max_km)                  AS gateways_with_position,
       COUNT(*)                       AS gateways_total
FROM per_gateway;
