SELECT COUNT(DISTINCT r.gateway_id) AS gateways_with_location
FROM ttn.uplinks u
JOIN ttn.receptions r ON r.uplink_id = u.id
JOIN ttn.gateways g   ON g.gateway_id = r.gateway_id
WHERE u.dev_eui = '70B3D57ED0079575'
  AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:00:00+00'
  AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 12:00:00+00'
  AND g.latitude_deg  IS NOT NULL
  AND g.longitude_deg IS NOT NULL;
