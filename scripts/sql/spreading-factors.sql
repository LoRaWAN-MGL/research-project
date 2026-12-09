SELECT  spreading_factor,
        COUNT(DISTINCT u.id) AS transmission_count,
        COUNT(DISTINCT gateways.gateway_id) AS unique_gateways,
        ROUND(
            COUNT(DISTINCT (u.id, gateways.gateway_id))::numeric
            / COUNT(DISTINCT u.id),
        2) AS avg_gateways_per_uplink
FROM ttn.uplinks as u
LEFT JOIN ttn.receptions ON receptions.uplink_id = u.id
INNER JOIN ttn.gateways ON receptions.gateway_id = gateways.gateway_id
WHERE u.dev_eui = '70B3D57ED0079575'
  AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:00:00+00'
  AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 12:00:00+00'
  AND receptions.gateway_id != 'packetbroker'
GROUP BY dev_eui, spreading_factor
ORDER BY spreading_factor ASC;
