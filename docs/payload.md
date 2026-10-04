# Node payload

Status: team proposal of 2026-10-04, adopted as the working basis. Codec: [src/lora_tdoa/payload.py](../src/lora_tdoa/payload.py). Items marked **TO CONFIRM** are my assumptions, not stated by the team.

## Uplink (13 bytes, as proposed)

| Bytes | Field | Encoding (**TO CONFIRM**) |
|---|---|---|
| 1 | `fix_valid` | 0 or 1 |
| 4 | `latitude` | signed int32, degrees times 1e7, big-endian |
| 4 | `longitude` | signed int32, degrees times 1e7, big-endian |
| 2 | `altitude` | signed int16, metres |
| 1 | `hdop` | unsigned, HDOP times 10, saturating at 255 |
| 1 | `satellites` | unsigned |

The sizes add up: 1 + 4 + 4 + 2 + 1 + 1 = 13.

Mapping to the schema: `fix_valid`, `latitude`, `longitude`, `altitude`, `hdop`, `satellites` go to `uplinks.gps_fix_quality` (0 or 1), `gps_latitude_deg`, `gps_longitude_deg`, `gps_altitude_m`, `gps_hdop`, `gps_satellites`. With no valid fix the position columns stay NULL. `gps_time` stays NULL, because the payload carries no time.

Altitude is worth keeping: the solver can use it as the node height (`from_payload` mode, see solver-research.md section 2.2).

## Suggested additions (spare capacity)

The EU868 application payload limit at SF12 is 51 bytes [R], and the PHY payload is 13 bytes larger than the application payload because of LoRaWAN overhead [R]. By my hand calculation with the Semtech airtime formula [R], 13 and 17 application bytes need the same number of symbols at SF12 and 125 kHz, so a few extra bytes cost nothing there. At lower SF they may add a symbol or two.

- **`boot_count`, 2 bytes, unsigned.** The frame counter restarts when the node reboots (ABP) or rejoins (OTAA) [R]. This maps to `uplinks.session` and keeps `(session, f_cnt)` unique. Without it, a reboot mid-run silently breaks the join between node log and server.
- **`fix_age_ms`, 2 bytes, unsigned.** The vessel moves, so a GPS fix taken 1 s before transmission is about 10 m from the true position at 10 m/s (about 20 knots) [R, arithmetic]. The NEO-6M updates at 1 Hz by default [R], so fix age can approach 1 s. For TDoA errors of tens of metres, this is a real error source in the evaluation. Alternatively the node log can record fix time and TX time, which also fixes it offline, but then the payload GPS and the log differ.

That would make 17 bytes. Both are suggestions for the group member to accept or reject.

## Downlink (as proposed): length mismatch

The message lists ref_fcnt 3, lat 4, lon 4, accuracy 2, gateways 1, which adds up to **14 bytes, not 15**. One field is missing or the total is wrong.

Other notes (the project brief puts downlink out of scope, so this is only recorded):

- A downlink needs an **online** solver, not our offline one, and in Class A it arrives only in the receive windows after an uplink (the first about 1 s after the uplink by default [R]), or at the next uplink if it is queued late. The `ref_fcnt` field handles exactly that, by saying which uplink the position refers to.
- The units for `lat`, `lon` and `accuracy` (metres?) would need defining the same way as the uplink.

## Questions for the group member

1. Byte order (big or little endian), and the scaling and signedness of lat, lon, alt and hdop?
2. Is `fix_valid` just 0 or 1, or the NMEA fix quality?
3. Can a 2-byte boot counter be added (and a fix age)?
4. Which LoRaWAN FPort carries this payload, and is the node on ABP or OTAA?
5. Downlink: which byte is missing from the 15?
