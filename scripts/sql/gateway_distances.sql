SELECT r.gateway_id,
       ROUND((MAX(ST_Distance(
         ST_SetSRID(ST_MakePoint(l.longtitude, l.lattitude), 4326)::geography,
         ST_SetSRID(ST_MakePoint(ga.longitude, ga.latitude), 4326)::geography
       )) / 1000)::numeric, 2) AS max_distance_km
FROM ttn.receptions r
JOIN ttn.locations_uplinks lu ON lu.uplink_id = r.uplink_id
JOIN ttn.locations l          ON l.id = lu.location_id
LEFT JOIN ttn.api_gateways ga ON ga.gateway_id = r.gateway_id
GROUP BY r.gateway_id
ORDER BY max_distance_km DESC NULLS LAST;
