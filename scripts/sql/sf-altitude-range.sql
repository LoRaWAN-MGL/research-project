WITH params AS (
  SELECT 5000.0::float8 AS band_m,
         1000.0::float8 AS m_per_km
)
SELECT u.spreading_factor,
       (FLOOR(l.altitude_m / p.band_m) * p.band_m)::int                AS altitude_band_start_m,
       ROUND((MAX(ST_Distance(
         ST_SetSRID(ST_MakePoint(l.longtitude, l.lattitude), 4326)::geography,
         ST_SetSRID(ST_MakePoint(ga.longitude, ga.latitude), 4326)::geography
       )) / p.m_per_km)::numeric, 2)                                    AS max_range_km
FROM ttn.uplinks u
CROSS JOIN params p
JOIN ttn.receptions r         ON r.uplink_id = u.id
JOIN ttn.locations_uplinks lu ON lu.uplink_id = u.id
JOIN ttn.locations l          ON l.id = lu.location_id
LEFT JOIN ttn.api_gateways ga ON ga.gateway_id = r.gateway_id
WHERE u.dev_eui = '70B3D57ED0079575'
  AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:01:41+00'
  AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 11:52:18+00'
GROUP BY u.spreading_factor, FLOOR(l.altitude_m / p.band_m), p.band_m, p.m_per_km
ORDER BY u.spreading_factor, altitude_band_start_m;
