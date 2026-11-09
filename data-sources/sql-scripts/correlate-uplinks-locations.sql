BEGIN;
SET LOCAL TIME ZONE 'UTC';

INSERT INTO ttn.locations_uplinks (uplink_id, location_id)
SELECT u.id, t.id
FROM ttn.uplinks u
CROSS JOIN LATERAL (
    SELECT l.id
    FROM ttn.locations l
    ORDER BY abs(extract(epoch FROM l.timestamp_utc - u.received_at)), l.timestamp_utc
    LIMIT 1
) t
WHERE u.dev_eui = '70B3D57ED0079575'
  AND u.received_at >= '2026-10-28 00:00:00+00'
  AND u.received_at < '2026-10-29 00:00:00+00'
ON CONFLICT (uplink_id, location_id) DO NOTHING;

SELECT count(*) AS links,
       count(DISTINCT lu.uplink_id) AS uplinks_linked,
       count(DISTINCT lu.location_id) AS distinct_locations_used,
       (SELECT count(*) FROM ttn.locations) AS locations_total,
       max(abs(extract(epoch FROM l.timestamp_utc - u.received_at))) AS max_seconds_apart
FROM ttn.locations_uplinks lu
JOIN ttn.locations l ON l.id = lu.location_id
JOIN ttn.uplinks u ON u.id = lu.uplink_id;
