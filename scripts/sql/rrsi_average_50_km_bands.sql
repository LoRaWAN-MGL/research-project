WITH rx AS (
  SELECT b.h                                   AS altitude_m,
         ST_Distance(b.geog, ga.geog)          AS ground_m,
         6371000.0 + b.h                       AS r1,
         6371000.0 + ga.h                      AS r2,
         r.rssi_dbm,
         r.snr_db
  FROM ttn.uplinks u
  JOIN ttn.locations_uplinks lu ON lu.uplink_id = u.id
  JOIN ttn.locations l          ON l.id = lu.location_id
  CROSS JOIN LATERAL (
    SELECT ST_SetSRID(ST_MakePoint(l.longtitude, l.lattitude), 4326)::geography AS geog,
           GREATEST(l.altitude_m, 0)::float8 AS h
  ) b
  JOIN ttn.receptions r ON r.uplink_id = u.id
  JOIN (SELECT DISTINCT ON (LOWER(TRIM(gateway_id)))
               LOWER(TRIM(gateway_id)) AS gw_key,
               ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography AS geog,
               GREATEST(COALESCE(altitude, 0), 0)::float8 AS h
        FROM ttn.api_gateways
        WHERE latitude IS NOT NULL AND longitude IS NOT NULL
        ORDER BY LOWER(TRIM(gateway_id))) ga
    ON ga.gw_key = LOWER(TRIM(r.gateway_id))
  WHERE u.dev_eui = '70B3D57ED0079575'
    AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:00:00+00'
    AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 12:00:00+00'
    AND l.altitude_m > 1000
    AND r.rssi_dbm IS NOT NULL
    AND r.snr_db IS NOT NULL
)
SELECT altitude_m,
       SQRT((r1 - r2)^2 + 4 * r1 * r2 * SIN(ground_m / 6371000.0 / 2)^2) / 1000.0 AS distance_km,
       rssi_dbm + snr_db - 10 * LOG(1 + POWER(10, snr_db / 10.0))            AS rssi_dbm
FROM rx
ORDER BY distance_km;
