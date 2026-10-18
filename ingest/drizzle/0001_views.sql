-- Read-side views for the UI and the geolocation solver. Simulated uplinks are excluded everywhere
-- except in v_uplink_summary, which carries the flag so it can be filtered.

CREATE VIEW "ttn"."v_uplink_summary" AS
SELECT
	u.id,
	u.dev_eui,
	u.received_at,
	u.f_cnt,
	u.simulated,
	u.gps_fix,
	u.spreading_factor,
	count(r.rx_index)::int AS n_receptions,
	count(r.fine_timestamp_ns)::int AS n_fine_timestamps,
	max(r.rssi_dbm) AS best_rssi_dbm,
	max(r.snr_db) AS best_snr_db
FROM "ttn"."uplinks" u
LEFT JOIN "ttn"."receptions" r ON r.uplink_id = u.id
GROUP BY u.id;
--> statement-breakpoint

-- Only uplinks where the node reported a real fix; no-fix payloads decode as 0/0 and are skipped.
CREATE VIEW "ttn"."v_gps_track" AS
SELECT
	id,
	dev_eui,
	received_at,
	f_cnt,
	gps_latitude_deg AS latitude_deg,
	gps_longitude_deg AS longitude_deg,
	gps_altitude_m AS altitude_m,
	gps_hdop,
	gps_satellites
FROM "ttn"."uplinks"
WHERE gps_fix IS TRUE
	AND gps_latitude_deg IS NOT NULL
	AND gps_longitude_deg IS NOT NULL
	AND NOT simulated;
--> statement-breakpoint

-- Hand-off to the solver: uplinks heard by at least 3 gateways with a fine timestamp (needed for TDoA).
CREATE VIEW "ttn"."v_tdoa_candidates" AS
SELECT id, dev_eui, received_at, f_cnt, n_receptions, n_fine_timestamps
FROM "ttn"."v_uplink_summary"
WHERE NOT simulated
	AND n_fine_timestamps >= 3;
