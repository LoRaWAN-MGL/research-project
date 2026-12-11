SELECT ROUND((ST_Length(
         ST_MakeLine(
           ST_SetSRID(ST_MakePoint(longtitude, lattitude), 4326) ORDER BY "timestamp_utc"
         )::geography
       ) / 1000)::numeric, 1) AS ground_distance_km
FROM ttn.locations
WHERE timestamp_utc >= TIMESTAMPTZ '2026-10-28 10:01:41+00'
  AND timestamp_utc <  TIMESTAMPTZ '2026-10-28 11:52:18+00';
