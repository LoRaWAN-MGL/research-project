SELECT r.gateway_id,
       ROUND(MAX(
         2 * 6371 * ASIN(SQRT(
             POWER(SIN(RADIANS(ga.latitude - l.lattitude) / 2), 2)
           + COS(RADIANS(l.lattitude)) * COS(RADIANS(ga.latitude))
           * POWER(SIN(RADIANS(ga.longitude - l.longtitude) / 2), 2)
         ))
       )::numeric, 2) AS max_distance_km
FROM ttn.receptions r
JOIN ttn.locations_uplinks lu ON lu.uplink_id = r.uplink_id
JOIN ttn.locations l          ON l.id = lu.location_id
LEFT JOIN ttn.api_gateways ga ON ga.gateway_id = r.gateway_id
GROUP BY r.gateway_id
ORDER BY max_distance_km DESC NULLS LAST;
