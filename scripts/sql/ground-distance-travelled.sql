SELECT ROUND((ST_Length(
         ST_MakeLine(
           ST_SetSRID(ST_MakePoint(longtitude, lattitude), 4326) ORDER BY "timestamp_utc"
         )::geography
       ) / 1000)::numeric, 1) AS ground_distance_km
FROM ttn.locations;
