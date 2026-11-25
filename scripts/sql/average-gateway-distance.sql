WITH per_gateway AS (
  SELECT r.gateway_id,
         MAX(2 * 6371 * ASIN(SQRT(
             POWER(SIN(RADIANS(ga.latitude - l.lattitude) / 2), 2)
           + COS(RADIANS(l.lattitude)) * COS(RADIANS(ga.latitude))
           * POWER(SIN(RADIANS(ga.longitude - l.longtitude) / 2), 2)
         ))) AS max_km
  FROM ttn.receptions r
  JOIN ttn.locations_uplinks lu ON lu.uplink_id = r.uplink_id
  JOIN ttn.locations l          ON l.id = lu.location_id
  LEFT JOIN ttn.api_gateways ga ON ga.gateway_id = r.gateway_id
  GROUP BY r.gateway_id
)
SELECT ROUND(AVG(max_km)::numeric, 2) AS avg_range_km,
       COUNT(max_km)                  AS gateways_with_position,
       COUNT(*)                       AS gateways_total
FROM per_gateway;
