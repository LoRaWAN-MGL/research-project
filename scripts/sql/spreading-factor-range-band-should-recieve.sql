WITH pairs AS (
  SELECT u.spreading_factor,
         ga.gateway_id,
         FLOOR(ST_Distance(b.geog, g.geog) / 100000) * 100 AS band_km,
         r.gateway_id IS NOT NULL                          AS heard
  FROM ttn.uplinks u
  JOIN ttn.locations_uplinks lu ON lu.uplink_id = u.id
  JOIN ttn.locations l          ON l.id = lu.location_id
  CROSS JOIN LATERAL (
    SELECT ST_SetSRID(ST_MakePoint(l.longtitude, l.lattitude), 4326)::geography AS geog
  ) b
  JOIN ttn.api_gateways ga
    ON ST_DWithin(b.geog, ST_SetSRID(ST_MakePoint(ga.longitude, ga.latitude), 4326)::geography, 725000)
  CROSS JOIN LATERAL (
    SELECT ST_SetSRID(ST_MakePoint(ga.longitude, ga.latitude), 4326)::geography AS geog
  ) g
  LEFT JOIN ttn.receptions r
    ON r.uplink_id = u.id AND r.gateway_id = ga.gateway_id
  WHERE u.dev_eui = '70B3D57ED0079575'
    AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 00:00:00+00'
    AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 00:00:00+00'
)
SELECT spreading_factor,
       band_km::int || '–' || (band_km + 100)::int || ' km'           AS distance_band,
       COUNT(DISTINCT gateway_id)                                     AS gateways_in_range,
       COUNT(DISTINCT gateway_id) FILTER (WHERE heard)                AS gateways_that_heard,
       ROUND(COUNT(DISTINCT gateway_id) FILTER (WHERE heard)::numeric
             / COUNT(DISTINCT gateway_id), 3)                         AS hit_rate
FROM pairs
GROUP BY spreading_factor, band_km
ORDER BY spreading_factor, band_km;
