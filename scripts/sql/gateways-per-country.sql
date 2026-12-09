SELECT CASE
         WHEN GROUPING(ga.country_code) = 1 THEN 'TOTAL'
         ELSE COALESCE(ga.country_code, '(unknown)')
       END                              AS country,
       COUNT(DISTINCT r.gateway_id)     AS gateways
FROM ttn.uplinks u
JOIN ttn.receptions r         ON r.uplink_id = u.id
LEFT JOIN ttn.api_gateways ga ON ga.gateway_id = r.gateway_id
WHERE u.dev_eui = '70B3D57ED0079575'
  AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:00:00+00'
  AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 12:00:00+00'
GROUP BY ROLLUP (ga.country_code)
ORDER BY GROUPING(ga.country_code) DESC, gateways DESC;
