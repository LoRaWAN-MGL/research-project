SELECT COUNT(*) AS uplinks_at_cap
FROM (
  SELECT u.id
  FROM ttn.uplinks u
  JOIN ttn.receptions r ON r.uplink_id = u.id
  WHERE u.dev_eui = '70B3D57ED0079575'
    AND u.network_received_at >= TIMESTAMPTZ '2026-10-28 10:00:00+00'
    AND u.network_received_at <  TIMESTAMPTZ '2026-10-28 12:00:00+00'
  GROUP BY u.id
  HAVING COUNT(*) >= 50
) capped;
