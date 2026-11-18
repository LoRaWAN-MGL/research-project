SELECT  spreading_factor,
        COUNT(DISTINCT uplinks.id) AS transmission_count,
        COUNT(DISTINCT gateways.gateway_id) AS unique_gateways,
        ROUND(
            COUNT(DISTINCT (uplinks.id, gateways.gateway_id))::numeric
            / COUNT(DISTINCT uplinks.id),
        2) AS avg_gateways_per_uplink
FROM ttn.uplinks
LEFT JOIN ttn.receptions ON receptions.uplink_id = uplinks.id
INNER JOIN ttn.gateways ON receptions.gateway_id = gateways.gateway_id
WHERE dev_eui = '70B3D57ED0079575'
  AND network_received_at::date = date '2026-10-28'
  AND receptions.gateway_id != 'packetbroker'
GROUP BY dev_eui, spreading_factor
ORDER BY spreading_factor ASC;
