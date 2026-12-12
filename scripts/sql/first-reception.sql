SELECT MIN(timestamp_utc) FROM ttn.locations
WHERE timestamp_utc >= TIMESTAMPTZ '2026-10-28 10:01:41+00'
  AND timestamp_utc <  TIMESTAMPTZ '2026-10-28 11:52:18+00';
