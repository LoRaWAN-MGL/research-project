# Data schema proposal

Status: **proposal for approval**, written 2026-10-03. DDL is in [db/schema.sql](../db/schema.sql), Python models in [src/lora_tdoa/models.py](../src/lora_tdoa/models.py), checks in [tests/test_schema.py](../tests/test_schema.py). Evidence tags as in [solver-research.md](solver-research.md): **[V]** verified from a source read this session, **[S]** snippet only, **[R]** recalled or derived.

## 1. Principles

- **Raw first.** Store per-gateway receptions and the verbatim network-server event. Estimates are derived and replaceable.
- **Join by frame counter, never by time.** Node log to uplink is `(run_id, dev_eui, session, f_cnt)`. Node and server clocks are only informational columns.
- **Integers for nanoseconds.** An absolute time in ns since 1970 or 1980 is about 1.4e18 to 1.8e18. A float64 near that value has a spacing of 256 ns [R, derived], so a float column would erase the signal we are measuring. A test in `tests/test_schema.py` demonstrates this. PostgreSQL `TIMESTAMP` is microsecond resolution [R], so ns values are `BIGINT`, not `TIMESTAMP`.
- **Calibration applied at solve time, not stored in the raw data.** Cable delay and offsets are versioned, so an old campaign can be re-solved with a better calibration.
- **Mock and field data share one schema** and are separated by `runs.data_source`.

## 2. Tables

```mermaid
erDiagram
    runs ||--o{ uplinks : has
    runs ||--o{ node_log : has
    devices ||--o{ uplinks : sends
    devices ||--o{ node_log : logs
    uplinks ||--o{ receptions : "heard by"
    gateways ||--o{ receptions : receives
    gateways ||--o{ gateway_calibrations : has
    gateways ||--o{ gateway_health : reports
    uplinks ||--o{ position_estimates : solved_as
    position_estimates ||--o{ estimate_gateways : details
    uplinks ||--o| mock_truth : "mock only"
    raw_events ||--o{ uplinks : source
```

- **`runs`**: SF, TX power, ADR flag, node antenna height (the default `fixed` node height for the solver, for example a pole on the ship; per-uplink GPS altitude in `uplinks.gps_altitude_m` can be used instead, see solver-research.md section 2.2), vessel, sea state, weather, notes, `data_source` (`field` or `mock`), `config_json` for the mock config or campaign settings.
- **`devices`**: DevEUI, name, hardware note (for us: LilyGO T-Beam v1.1).
- **`gateways`**: id, surveyed latitude, longitude, height, `height_reference` (ellipsoid or MSL), `position_source` (`surveyed`, `placeholder`, `chirpstack_reported`), notes. Mock gateways are `placeholder`, so they cannot be mistaken for surveyed ones.
- **`gateway_calibrations`**: cable delay and calibration offset with a validity period. **Deviation from your list:** these two values moved out of `gateways` so they can change over time. Convention: `t_corrected = t_raw - cable_delay_ns - calibration_offset_ns`.
- **`gateway_health`**: GNSS lock, satellites used, PPS present, over time, with a `source` column. See section 4 for why the source is an open question.
- **`raw_events`**: verbatim MQTT JSON, topic and receive time.
- **`uplinks`**: one row per transmission: run, DevEUI, `session`, `f_cnt`, SF, bandwidth, frequency, code rate, payload hex, decoded GPS (lat, lon, alt, time, fix quality, satellites, HDOP). Unique on `(run_id, dev_eui, session, f_cnt)`.
- **`receptions`**: one row per gateway per uplink: `fine_time_ns`, coarse GNSS time, coarse counter, RSSI, SNR, channel, RF chain, board, CRC status. **Deviation from your list:** SF, bandwidth and frequency live in `uplinks` because they are properties of the transmission, identical at every gateway, and ChirpStack reports them once per uplink [V]. A reception row is still easy to join to them.
- **`node_log`**: what the node logged for every transmission, including lost ones: frame counter, GPS fix, SF, TX power, frequency, node clock time (informational).
- **`position_estimates`**: solver name and version, `params_hash` and `params_json`, status (`ok`, `too_few_gateways`, `no_convergence`, `rejected`, `error`), position, uncertainty ellipse, HDOP, RMS residual, gateways available and used, reference gateway, convergence flag, ambiguity flag. Unique on `(uplink_id, solver_name, solver_version, params_hash)`, so several solver versions coexist and reruns are idempotent. **No-fix rows are stored too**, which is what makes p(at least 3 gateways) computable.
- **`estimate_gateways`**: per gateway used flag, residual, weight.
- **`mock_truth`**: exact simulated position, so mock evaluation can use truth as well as the noisy payload GPS.
- **View `v_delivery`**: node log left-joined to uplinks with receptions and fine-timestamp counts. Packet loss, p(at least 1 gateway) and p(at least 3 gateways) come straight from it.

## 3. What ChirpStack provides, and the mapping

All fields below were read in ChirpStack's protobuf files (`gw.proto`, `integration.proto`, master branch) on 2026-10-03 [V], and the ChirpStack docs state that fine timestamps are in every uplink event "if supported by the gateway" [V].

| ChirpStack field | Our column | Note |
|---|---|---|
| `UplinkEvent.deduplication_id` | `uplinks.uplink_id` | UUID, a natural key |
| `UplinkEvent.time` | `uplinks.network_time` | server time |
| `device_info.dev_eui` | `uplinks.dev_eui` | |
| `f_cnt`, `f_port`, `dr`, `data` | `f_cnt`, `f_port`, `payload_hex` | `f_cnt` is uint32 |
| `tx_info` frequency, LoRa bandwidth, spreading factor, code rate | `uplinks.*` | once per uplink |
| `rx_info[].gateway_id` | `receptions.gateway_id` | one entry per gateway |
| `rx_info[].fine_time_since_gps_epoch` | `receptions.fine_time_ns` | the TDoA signal |
| `rx_info[].time_since_gps_epoch` | `receptions.coarse_time_ns` | "set if the gateway has a GNSS module" |
| `rx_info[].gw_time`, `ns_time` | `gateway_time`, `network_time` | |
| `rx_info[].rssi`, `snr`, `channel`, `rf_chain`, `board`, `antenna`, `crc_status`, `context` | same names | |
| `rx_info[].location`, `metadata` | only in `raw_events` | kept, not normalised |

**Missing or uncertain:**

- **GNSS lock and satellite count.** The gateway statistics message has gateway id, time, location, packet counters, per-frequency and per-modulation counts and a free `metadata` string map. I found **no GNSS lock or satellite field** in the parts I read [V, partial read]. A per-uplink proxy exists: `time_since_gps_epoch` is only set with a GNSS time source [V]. Real lock and satellite data needs a gateway-side agent or a populated `metadata` map. This is why `gateway_health.source` exists.
- **Working assumption (2026-10-04, from the team):** fine timestamps are ordinary absolute timestamps with nanosecond resolution on one epoch shared by all gateways, and positions are WGS84 decimal degrees with north and east positive. Columns are named `fine_time_ns` and `coarse_time_ns` (not "since GPS") so they hold either a Unix or a GPS epoch. The choice cancels, because TDoA only uses differences between gateways. The solver will still difference timestamps modulo 1 second as a cheap safeguard, since real TDoA is far below 1 s. If the assumption fails on real data, only the ingest parser changes.
- **Fine timestamp may be sub-second (why the assumption needs a check).** The only real ChirpStack example I found (SX1303 testbed, community forum) shows `"fineTimeSinceGpsEpoch": "0.841145814s"` for two gateways 159 ns apart, with no whole-second part [V, forum post]. If your gateways behave the same way, the whole second is ambiguous and the solver must difference timestamps **modulo 1 second** (real TDoA is far below 1 s, since 60 km is about 0.2 ms [R]). We store the raw value untouched.
- **JSON durations are strings** such as `"0.841145814s"`. The ingest code must parse them as exact integer nanoseconds from the string, never via a float [R].
- **Deduplication window.** ChirpStack emits one event per uplink after collecting gateway receptions for a short window, so a very late gateway reception may be missing from the event [R, unverified]. Gateway-level frames exist as a separate topic and could be used to recover them. Not planned for the pilot.
- **Encrypted fine timestamps.** ChirpStack decrypts per-gateway-key encrypted timestamps before forwarding [S, v3-era doc]. The SX1303 testbed shows plain values [V]. Only relevant for FPGA-based gateways such as Kerlink.
- **ChirpStack's InfluxDB integration does not help here.** It writes decoded payload values as measurements with device tags (`application_name`, `device_name`, `dev_eui`, `f_port`) [V]. The docs list no per-gateway reception data. Whatever database we pick, we need **our own subscriber** on the ChirpStack MQTT events that writes `raw_events` and `receptions`.
- **ChirpStack's PostgreSQL integration** writes device data to a separate database [V], but its table layout was not documented on the page I read, so I do not rely on it.

### Gateways the team will use

- **Final: RAK WisGate Edge Pro RAK7289V2.** SX1303 card, GPS in every listed model, "Fine timestamping (optional)" in the feature list, EU868 and EU433 among the supported bands, depending on the model [V, RAK datasheet]. The team reports that enabling fine timestamps in ChirpStack is a single toggle [user report, not yet seen by me].
- **Test: RAK7268 WisGate Edge Lite 2.** SX1302 card, 8 channels, same band list [V, RAK datasheet]. The datasheet text I searched shows no GPS and no fine-timestamp feature, and Semtech presents fine timestamp as new in the SX1303 [V, Semtech blog], so I expect it to deliver **no** `fine_time_since_gps_epoch` [R, not confirmed for this unit]. Use it to test ingest, MQTT and ChirpStack plumbing, not TDoA timing. The schema already allows `fine_time_ns` to be NULL.
- **Band check:** the gateway band must match the node band. The team will use 868 MHz T-Beams with EU868 gateways (section 5).
- **Still unverified:** the exact format of the fine timestamp in ChirpStack events (full GPS time or sub-second only). One real uplink JSON from the RAK7289V2 settles it.

## 4. Database engine: recommendation

**Status of the portability claim:** the DDL loads unchanged on PostgreSQL 17 and the whole test suite plus a mock campaign give identical results on SQLite and PostgreSQL (checked 2026-10-04 against a local Docker container, see README). One real portability bug was found that way: `REAL` is 4 bytes in PostgreSQL, so floating point columns are now `DOUBLE PRECISION`.

**Recommendation: PostgreSQL as the system of record, SQLite for development. Treat InfluxDB as an optional secondary sink, not the primary store.**

Reasons:

- **Our unit is the uplink, not a time series.** Analysis joins receptions, uplinks, node log, gateways, calibrations, runs and several solver versions. That is relational. InfluxDB is built for time-indexed measurements [R].
- **The timestamps that matter are values, not row times.** The fine timestamp is a measurement we difference. Time-series stores optimise for the row time. InfluxDB 3 does support integer fields [V], so ns values would fit, but nothing about it helps us query them.
- **Row identity.** In InfluxDB 3 a row's primary key is its timestamp plus tag set [V]. Our identity is `(run, device, session, frame counter, gateway)`. We would have to encode these as string tags, which works but gives up joins and constraints [R].
- **Schema discipline.** InfluxDB's own guidance asks for homogeneous, non-sparse tables [V]. Our calibrations, run metadata and estimates with null "no fix" rows fit that badly [R].
- **ChirpStack already runs PostgreSQL** [R, unverified this session], so it is likely already in the stack.
- **Where InfluxDB (or TimescaleDB) would pay off:** gateway health, RSSI and SNR trends, Grafana dashboards during campaigns. If the team wants that, dual-write `gateway_health` and keep the rest relational.

This is your decision. If the team prefers InfluxDB anyway, the schema still applies as a logical model, but joins, constraints and the idempotent estimate key would move into application code.

## 5. Node side (LilyGO T-Beam v1.1)

- The LilyGO wiki describes the T-Beam as ESP32 with an **SX1276/SX1278** LoRa module, a **NEO-6M or compatible** GPS module and an **AXP192** power chip [V, wiki.lilygo.cc]. Forum and search snippets say v1.1 added the AXP192 and v1.2 moved to the AXP2101 [S]. That matches v1.1 with SX1276 and NEO-6M.
- **Radio band: decided.** The module comes in 433 and 868/915 MHz versions [V, wiki]. One board the team has is labelled 433/470 MHz, which does not match an EU868 gateway, so the team will use its **868 MHz T-Beams** with the EU868 gateways. Use the 433/470 MHz board only if a gateway runs the EU433 plan (channels 433.175, 433.375 and 433.575 MHz, 1% duty cycle [S]). 470 MHz is the Chinese plan and not for use here [R]. TDoA accuracy and this schema are unaffected by the carrier frequency.
- **Still to confirm:** the band of the RAK7268 test gateway must also be EU868 to hear the 868 MHz node (the datasheet lists several bands depending on the model [V]), and the RAK7289V2 part number must be the EU868 one.
- The node radio chip does not affect TDoA accuracy, since timing is measured at the gateways [R].
- **Uplink payload:** the team's 13-byte layout (fix valid, lat, lon, alt, hdop, satellites) is the working basis. See [payload.md](payload.md) for the layout, my assumptions about encoding, and two suggested additions (boot counter, fix age).
- **Frame counter reset problem.** `f_cnt` restarts at 0 after a reboot with ABP, or after a new join with OTAA [R]. That is why keys include `session`. The firmware should send a persistent boot counter in the payload and log it to the node log. See question 3.

## 6. Questions that depend on your decisions

1. **Database:** do you accept PostgreSQL (SQLite for dev) with InfluxDB only as an optional health and dashboard sink? Or is there a reason the team wants InfluxDB as primary?
2. **Gateway timing:** does ChirpStack show `fine_time_since_gps_epoch` from the RAK7289V2 as a full GPS time or only a sub-second value? We can only answer this with a real uplink event, so please capture one raw uplink JSON as soon as the gateway is running with the toggle on. Also, which band is the RAK7268 test gateway?
3. **Sessions:** will the node use ABP or OTAA? Is a persistent boot counter in the payload acceptable?
4. **Gateway GNSS health:** can you run a small agent on each gateway that reports GNSS lock and satellite count (for example from gpsd or the concentrator logs), since ChirpStack's statistics do not carry them?
5. **Heights:** surveyed gateway heights above the WGS84 ellipsoid or above sea level? The column supports both, the solver needs one.
6. **Firmware stack for the T-Beam (open decision):** the options I know are RadioLib, MCCI LMIC and Semtech LoRaMac-node [R, not researched]. Do you want me to research and compare them against your needs (OTAA, persistent counters, GPS access, ESP32 and SX1276 support)?
7. **Repository layout:** I put code in `src/lora_tdoa/`, tests in `tests/`, DDL in `db/`. Fine?
