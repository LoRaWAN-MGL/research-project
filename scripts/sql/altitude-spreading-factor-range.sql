SELECT (FLOOR(l.altitude_m / 1000) * 1000)::int || '–'
         || (FLOOR(l.altitude_m / 1000) * 1000 + 1000)::int || ' m'   AS altitude_band,
       u.spreading_factor,
       COUNT(DISTINCT u.id)                                          AS uplinks,
       COUNT(DISTINCT r.gateway_id)                                  AS gateways_heard,
       ROUND(COUNT(DISTINCT (u.id, r.gateway_id))::numeric
             / COUNT(DISTINCT u.id), 2)                              AS avg_gateways_per_uplink,
       ROUND((AVG(d.dist_m) / 1000)::numeric, 1)                     AS avg_distance_km,
       ROUND((MAX(d.dist_m) / 1000)::numeric, 1)                     AS max_range_km
FROM ttn.uplinks u
JOIN ttn.locations_uplinks lu ON lu.uplink_id = u.id
JOIN ttn.locations l          ON l.id = lu.location_id
LEFT JOIN ttn.receptions r    ON r.uplink_id = u.id
LEFT JOIN ttn.api_gateways ga ON ga.gateway_id = r.gateway_id
CROSS JOIN LATERAL (
  SELECT ST_Distance(
           ST_SetSRID(ST_MakePoint(l.longtitude, l.lattitude), 4326)::geography,
           ST_SetSRID(ST_MakePoint(ga.longitude, ga.latitude), 4326)::geography
         ) AS dist_m
) d
WHERE u.dev_eui = '70B3D57ED0079575'
  AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 00:00:00+00'
  AND u.network_received_at <  TIMESTAMPTZ '2026-10-29 00:00:00+00'
GROUP BY FLOOR(l.altitude_m / 1000), u.spreading_factor
ORDER BY FLOOR(l.altitude_m / 1000), u.spreading_factor;
