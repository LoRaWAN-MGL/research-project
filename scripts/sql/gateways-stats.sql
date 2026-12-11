SELECT  COUNT(DISTINCT uplinks.id) AS transmission_count,
        COUNT(DISTINCT gateways.gateway_id) AS unique_gateways,
        ROUND(
            COUNT(DISTINCT (uplinks.id, gateways.gateway_id))::numeric
            / COUNT(DISTINCT uplinks.id),
        2) AS avg_gateways_per_uplink
FROM ttn.uplinks
LEFT JOIN ttn.receptions ON receptions.uplink_id = uplinks.id
INNER JOIN ttn.gateways ON receptions.gateway_id = gateways.gateway_id
WHERE dev_eui = '70B3D57ED0079575'
  AND network_received_at >= TIMESTAMPTZ '2026-10-28 10:01:41+00'
  AND network_received_at <  TIMESTAMPTZ '2026-10-28 11:52:18+00'
