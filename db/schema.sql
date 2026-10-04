-- LoRaWAN TDoA pilot: portable DDL (SQLite for development, PostgreSQL as target).
--
-- Conventions
--   * No autoincrement keys. Keys are natural (ChirpStack ids) or client-generated UUID text,
--     because SQLite and PostgreSQL disagree on autoincrement syntax.
--   * Integers that can exceed 32 bits use BIGINT (PostgreSQL INTEGER is 32-bit).
--   * Floating point columns are DOUBLE PRECISION, because PostgreSQL REAL is only 4 bytes (about
--     0.2 m of rounding error in a latitude near 56). SQLite treats DOUBLE PRECISION as REAL.
--   * Anything measured in nanoseconds is a BIGINT of integer nanoseconds, never TIMESTAMP and
--     never REAL. PostgreSQL TIMESTAMP has microsecond resolution, and a float64 near 1.4e18
--     (GPS or Unix time in ns) has a spacing of 256 ns.
--   * Working assumption (2026-10-04): fine timestamps are ordinary absolute timestamps with
--     nanosecond resolution on one common epoch (Unix or GPS, the choice cancels because TDoA only
--     uses differences between gateways). Not yet confirmed against a real ChirpStack event.
--   * Positions are WGS84 decimal degrees, signed: north and east positive, south and west negative
--     (the usual GPS format in code, EPSG:4326). Altitude is metres. NMEA altitude is normally
--     above mean sea level, not the ellipsoid.
--   * TIMESTAMP columns hold UTC, written as 'YYYY-MM-DD HH:MM:SS.ffffff' (no zone suffix).
--   * BOOLEAN columns are written with TRUE/FALSE (SQLite 3.23 or newer).
--   * JSON is stored as TEXT. In PostgreSQL these can later become JSONB.
--   * Enable foreign keys in SQLite with: PRAGMA foreign_keys = ON;

CREATE TABLE runs (
    run_id                  TEXT PRIMARY KEY,
    name                    TEXT NOT NULL,
    data_source             TEXT NOT NULL CHECK (data_source IN ('field', 'mock')),
    started_at              TIMESTAMP,
    ended_at                TIMESTAMP,
    vessel                  TEXT,
    spreading_factor        INTEGER CHECK (spreading_factor BETWEEN 7 AND 12),
    tx_power_dbm            DOUBLE PRECISION,
    adr_enabled             BOOLEAN NOT NULL DEFAULT FALSE,
    node_antenna_height_m   DOUBLE PRECISION,
    sea_state               INTEGER,     -- scale to be fixed by the team (Douglas 0-9 suggested)
    weather_json            TEXT,
    config_json             TEXT,        -- mock generator config, or campaign settings
    notes                   TEXT
);

CREATE TABLE devices (
    dev_eui     TEXT PRIMARY KEY,        -- 16 hex chars, lowercase
    name        TEXT,
    hardware    TEXT,                    -- e.g. 'LilyGO T-Beam v1.1, SX1276, NEO-6M'
    notes       TEXT
);

CREATE TABLE gateways (
    gateway_id          TEXT PRIMARY KEY,   -- ChirpStack gateway id, 16 hex chars, lowercase
    name                TEXT,
    latitude_deg        DOUBLE PRECISION NOT NULL CHECK (latitude_deg BETWEEN -90 AND 90),
    longitude_deg       DOUBLE PRECISION NOT NULL CHECK (longitude_deg BETWEEN -180 AND 180),
    height_m            DOUBLE PRECISION NOT NULL,      -- antenna phase centre, see height_reference
    height_reference    TEXT NOT NULL DEFAULT 'wgs84_ellipsoid'
                        CHECK (height_reference IN ('wgs84_ellipsoid', 'msl')),
    position_source     TEXT NOT NULL
                        CHECK (position_source IN ('surveyed', 'placeholder', 'chirpstack_reported')),
    surveyed_at         TIMESTAMP,
    notes               TEXT
);

-- Timing corrections are versioned so old campaigns can be re-solved with new calibrations.
-- Convention: t_corrected_ns = t_raw_ns - cable_delay_ns - calibration_offset_ns.
CREATE TABLE gateway_calibrations (
    calibration_id          TEXT PRIMARY KEY,
    gateway_id              TEXT NOT NULL REFERENCES gateways (gateway_id),
    valid_from              TIMESTAMP NOT NULL,
    valid_to                TIMESTAMP,                  -- NULL means still valid
    cable_delay_ns          DOUBLE PRECISION NOT NULL DEFAULT 0,
    calibration_offset_ns   DOUBLE PRECISION NOT NULL DEFAULT 0,
    method                  TEXT,
    notes                   TEXT
);

CREATE TABLE gateway_health (
    gateway_id          TEXT NOT NULL REFERENCES gateways (gateway_id),
    observed_at         TIMESTAMP NOT NULL,
    source              TEXT NOT NULL,              -- e.g. 'chirpstack_stats', 'gateway_agent', 'mock'
    gnss_locked         BOOLEAN,
    satellites_used     INTEGER,
    pps_present         BOOLEAN,
    reported_latitude_deg   DOUBLE PRECISION,
    reported_longitude_deg  DOUBLE PRECISION,
    detail_json         TEXT,
    PRIMARY KEY (gateway_id, observed_at, source)
);

-- Verbatim copy of every event as received (ChirpStack MQTT JSON), so nothing is ever lost
-- to a parsing decision made too early.
CREATE TABLE raw_events (
    raw_event_id    TEXT PRIMARY KEY,
    source          TEXT NOT NULL,                  -- 'chirpstack_mqtt', 'mock'
    topic           TEXT,
    received_at     TIMESTAMP NOT NULL,
    run_id          TEXT REFERENCES runs (run_id),
    payload         TEXT NOT NULL
);

-- One row per transmission as seen by the network server (after deduplication).
CREATE TABLE uplinks (
    uplink_id           TEXT PRIMARY KEY,           -- ChirpStack deduplication_id, or UUID for mock
    run_id              TEXT NOT NULL REFERENCES runs (run_id),
    dev_eui             TEXT NOT NULL REFERENCES devices (dev_eui),
    session             INTEGER NOT NULL DEFAULT 0, -- boot or join counter, scopes f_cnt resets
    f_cnt               BIGINT NOT NULL,
    f_port              INTEGER,
    network_time        TIMESTAMP,                  -- server receive time, informational only
    frequency_hz        BIGINT,
    spreading_factor    INTEGER CHECK (spreading_factor BETWEEN 7 AND 12),
    bandwidth_hz        INTEGER,
    code_rate           TEXT,
    payload_hex         TEXT,
    gps_latitude_deg    DOUBLE PRECISION CHECK (gps_latitude_deg BETWEEN -90 AND 90),
    gps_longitude_deg   DOUBLE PRECISION CHECK (gps_longitude_deg BETWEEN -180 AND 180),
    gps_altitude_m      DOUBLE PRECISION,
    gps_time            TIMESTAMP,                  -- GPS fix time from the payload, UTC
    gps_fix_quality     INTEGER,
    gps_satellites      INTEGER,
    gps_hdop            DOUBLE PRECISION,
    raw_event_id        TEXT REFERENCES raw_events (raw_event_id),
    UNIQUE (run_id, dev_eui, session, f_cnt)
);

-- One row per gateway per uplink. All times in nanoseconds are integers.
CREATE TABLE receptions (
    uplink_id                   TEXT NOT NULL REFERENCES uplinks (uplink_id),
    gateway_id                  TEXT NOT NULL REFERENCES gateways (gateway_id),
    antenna_id                  INTEGER NOT NULL DEFAULT 0,
    fine_time_ns                BIGINT,     -- arrival time, integer ns on one epoch shared by all gateways
    coarse_time_ns              BIGINT,     -- coarse GNSS-derived time on the same epoch, NULL without GNSS
    coarse_counter_us           BIGINT,     -- concentrator microsecond counter, if known
    context_hex                 TEXT,
    gateway_time                TIMESTAMP,
    network_time                TIMESTAMP,
    rssi_dbm                    DOUBLE PRECISION,
    snr_db                      DOUBLE PRECISION,
    channel                     INTEGER,
    rf_chain                    INTEGER,
    board                       INTEGER,
    crc_status                  TEXT,
    PRIMARY KEY (uplink_id, gateway_id, antenna_id)
);

-- What the node itself logged for every transmission, including those nobody received.
-- Joined to uplinks by (run_id, dev_eui, session, f_cnt), never by time.
CREATE TABLE node_log (
    run_id              TEXT NOT NULL REFERENCES runs (run_id),
    dev_eui             TEXT NOT NULL REFERENCES devices (dev_eui),
    session             INTEGER NOT NULL DEFAULT 0,
    f_cnt               BIGINT NOT NULL,
    logged_at_node      TIMESTAMP,          -- node clock, informational only, never a join key
    gps_latitude_deg    DOUBLE PRECISION CHECK (gps_latitude_deg BETWEEN -90 AND 90),
    gps_longitude_deg   DOUBLE PRECISION CHECK (gps_longitude_deg BETWEEN -180 AND 180),
    gps_altitude_m      DOUBLE PRECISION,
    gps_time            TIMESTAMP,
    gps_fix_quality     INTEGER,
    gps_satellites      INTEGER,
    gps_hdop            DOUBLE PRECISION,
    spreading_factor    INTEGER CHECK (spreading_factor BETWEEN 7 AND 12),
    tx_power_dbm        DOUBLE PRECISION,
    frequency_hz        BIGINT,
    notes               TEXT,
    PRIMARY KEY (run_id, dev_eui, session, f_cnt)
);

-- Several solvers and versions can sit side by side for the same uplink.
CREATE TABLE position_estimates (
    estimate_id             TEXT PRIMARY KEY,   -- UUID, deterministic from the unique key below
    uplink_id               TEXT NOT NULL REFERENCES uplinks (uplink_id),
    solver_name             TEXT NOT NULL,
    solver_version          TEXT NOT NULL,
    params_hash             TEXT NOT NULL,
    params_json             TEXT NOT NULL,      -- reference rule, weights, calibration ids, grid step
    status                  TEXT NOT NULL
                            CHECK (status IN ('ok', 'too_few_gateways', 'no_convergence', 'rejected', 'error')),
    latitude_deg            DOUBLE PRECISION,
    longitude_deg           DOUBLE PRECISION,
    altitude_m              DOUBLE PRECISION,
    sigma_major_m           DOUBLE PRECISION,
    sigma_minor_m           DOUBLE PRECISION,
    orientation_deg         DOUBLE PRECISION,               -- of the major axis, clockwise from north
    hdop                    DOUBLE PRECISION,
    rms_residual_ns         DOUBLE PRECISION,
    n_gateways_available    INTEGER NOT NULL,
    n_gateways_used         INTEGER NOT NULL,
    reference_gateway_id    TEXT REFERENCES gateways (gateway_id),
    converged               BOOLEAN,
    ambiguous               BOOLEAN,            -- another solution fits about equally well
    created_at              TIMESTAMP NOT NULL,
    UNIQUE (uplink_id, solver_name, solver_version, params_hash)
);

CREATE TABLE estimate_gateways (
    estimate_id     TEXT NOT NULL REFERENCES position_estimates (estimate_id),
    gateway_id      TEXT NOT NULL REFERENCES gateways (gateway_id),
    used            BOOLEAN NOT NULL,
    residual_ns     DOUBLE PRECISION,
    weight          DOUBLE PRECISION,
    PRIMARY KEY (estimate_id, gateway_id)
);

-- Ground truth that only exists for mock data.
CREATE TABLE mock_truth (
    uplink_id               TEXT PRIMARY KEY REFERENCES uplinks (uplink_id),
    true_latitude_deg       DOUBLE PRECISION NOT NULL,
    true_longitude_deg      DOUBLE PRECISION NOT NULL,
    true_altitude_m         DOUBLE PRECISION NOT NULL,
    leg                     TEXT                -- 'transect' or 'stationary'
);

CREATE INDEX idx_uplinks_run_dev_fcnt ON uplinks (run_id, dev_eui, f_cnt);
CREATE INDEX idx_receptions_gateway ON receptions (gateway_id);
CREATE INDEX idx_estimates_uplink ON position_estimates (uplink_id, solver_name);
CREATE INDEX idx_health_time ON gateway_health (observed_at);
CREATE INDEX idx_calibrations_gateway ON gateway_calibrations (gateway_id, valid_from);

-- Packet delivery per transmission: logged by the node versus what the gateways delivered.
-- n_receptions = 0 with uplink_id NULL means the frame was lost before reaching the server.
CREATE VIEW v_delivery AS
SELECT
    n.run_id,
    n.dev_eui,
    n.session,
    n.f_cnt,
    u.uplink_id,
    (SELECT COUNT(*) FROM receptions r WHERE r.uplink_id = u.uplink_id) AS n_receptions,
    (SELECT COUNT(*) FROM receptions r
      WHERE r.uplink_id = u.uplink_id AND r.fine_time_ns IS NOT NULL) AS n_fine_timestamps
FROM node_log n
LEFT JOIN uplinks u
       ON u.run_id = n.run_id AND u.dev_eui = n.dev_eui
      AND u.session = n.session AND u.f_cnt = n.f_cnt;
