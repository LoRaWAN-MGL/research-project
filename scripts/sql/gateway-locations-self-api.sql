SELECT COUNT(DISTINCT r.gateway_id)                                          AS gateways_total,
       COUNT(DISTINCT r.gateway_id) FILTER (
         WHERE g.latitude_deg IS NOT NULL AND g.longitude_deg IS NOT NULL)   AS location_in_gateways,
       COUNT(DISTINCT r.gateway_id) FILTER (
         WHERE (g.latitude_deg IS NULL OR g.longitude_deg IS NULL)
           AND ga.latitude IS NOT NULL AND ga.longitude IS NOT NULL)         AS location_only_in_api_gateways,
       COUNT(DISTINCT r.gateway_id) FILTER (
         WHERE (g.latitude_deg IS NULL OR g.longitude_deg IS NULL)
           AND (ga.latitude IS NULL OR ga.longitude IS NULL))                AS no_location
FROM ttn.uplinks u
JOIN ttn.receptions r         ON r.uplink_id = u.id
LEFT JOIN ttn.gateways g      ON g.gateway_id  = r.gateway_id
LEFT JOIN ttn.api_gateways ga ON ga.gateway_id = r.gateway_id
WHERE u.dev_eui = '70B3D57ED0079575'
  AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:01:41+00'
  AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 11:52:18+00';
