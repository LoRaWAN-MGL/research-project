# Balloon uplink replay

Interactive 3D replay of the 28 Oct 2026 weather balloon flight from Odense, showing which
LoRaWAN gateways heard each uplink from the node `t-beam-madsd`, with RSSI, SNR and spreading factor.

## Layout

```
index.html               Built, self-contained page. Open it in a browser.
src/page.html            Source: HTML, CSS and JS. Contains __COAST__ and __FLIGHT__ placeholders.
data/flight.json         Flight dataset produced by build_flight.py
data/coast_min.json      Simplified coastline produced by build_coast.py
scripts/build_flight.py  DB table exports (CSV) -> data/flight.json
scripts/build_coast.py   Natural Earth coastline -> data/coast_min.json
scripts/build.py         src/page.html + data/*.json -> index.html
```

## Workflow

```
pip install pandas
python scripts/build_flight.py --exports path/to/csv-exports   # only when the data changes
python scripts/build.py                                        # after every edit to src/page.html
```

Then open `index.html`. It loads three.js r128 from jsDelivr and fonts from Google Fonts,
so it needs an internet connection. Everything else is inlined.

The page can also load files at runtime (buttons or drag and drop): a flight track
(KML, AeroAPI JSON or CSV such as `locations.csv`), TTN/ChirpStack uplink JSON, or a
gateway CSV with `gateway_id, lat, lon, alt`. A new track replaces the built-in one
and keeps the uplinks, which is the intended path for the fine-grained GPS.

## Data decisions (see the docstring in build_flight.py)

- Positions come from the reference GPS in `locations.csv`, interpolated to each uplink.
- Ground points are added before the first and after the last fix (GPS log starts at 259 m, ends at 518 m).
- Only uplinks between launch and landing are kept.
- Uplink time is TTN `received_at`; some gateways reported wrong timestamps.
- Packet Broker receptions are split per forwarding gateway (`<gateway_id>@<tenant>`).
- Lost uplinks are frame counter gaps; their SF follows `SF = 7 + f_cnt mod 6`.
- 111 of 478 gateways have a known location. The rest are counted but not drawn.

## Code map (src/page.html)

The script is plain JS in one file, in this order:

1. Constants and state (`S`): SF colours, demodulation thresholds, colour ramps.
2. `makeDemo()`: synthetic flight generator, no longer used by default.
3. `loadFlight()`: unpacks the embedded `FLIGHT` dataset.
4. Parsers: `parseTrack`, `parseUplinks`, `parseGateways`, `classify` for runtime file loading.
5. `finalize()`: dedupes uplinks, assigns positions, computes distances and per-gateway hit history.
6. three.js scene: `buildWorld()` builds static geometry (ground, graticule, coastline, path,
   gateways); `updateScene(t)` updates the balloon, links, pulses and gateway colours each frame.
   Coordinates are local east/north in km, altitude multiplied by the height exaggeration.
7. HUD and side panel: `updateHud`, `buildSfTable`, `buildGwList`, `updatePanel`.
8. Timeline: `drawTlStatic` (cached altitude profile and SF lanes) and `drawTl` (cursor).
9. Playback loop, UI wiring, file loading.
