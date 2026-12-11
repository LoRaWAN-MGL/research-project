SELECT COUNT(DISTINCT LOWER(TRIM(r.gateway_id))) AS gateways_with_gps_time,
       (SELECT COUNT(DISTINCT LOWER(TRIM(r2.gateway_id)))
        FROM ttn.uplinks u2
        JOIN ttn.receptions r2 ON r2.uplink_id = u2.id
        WHERE u2.dev_eui = '70B3D57ED0079575'
          AND u2.network_received_at >= TIMESTAMPTZ '2026-10-28 10:00:00+00'
          AND u2.network_received_at <  TIMESTAMPTZ '2026-10-28 12:00:00+00') AS gateways_total
FROM ttn.uplinks u
JOIN ttn.receptions r ON r.uplink_id = u.id
WHERE u.dev_eui = '70B3D57ED0079575'
  AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:00:00+00'
  AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 12:00:00+00'
  AND r.gps_time IS NOT NULL;
