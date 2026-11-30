# Flight inspector

Interactive 3D replays of LoRaWAN balloon flights: the flight path, which gateways heard each
uplink, and RSSI, SNR and spreading factor over time. Rebuilt from an earlier single-HTML
prototype (removed in commit 3c80947) as a SvelteKit app so new flights and features can be added.

## Run

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # vitest: data pipeline, parsers, projection
npm run check      # svelte-check / TypeScript
npm run build      # static site in build/
```

`build/` is plain static files (adapter-static, `index.html` as SPA fallback), so any web server
can host it.

## Deploy (Docker / Dokploy)

The `Dockerfile` builds the site and serves it with nginx on port 80. `nginx.conf` sends
`/flights/<id>` and other routes to `index.html`, serves `*.json` data as files, and caches the
hashed `_app/immutable/` assets.

```bash
docker build -t flight-inspector .
docker run --rm -p 8080:80 flight-inspector   # http://localhost:8080
```

In Dokploy:

1. **Create Application** → source: this GitHub repository, branch `main`.
2. **Build type** `Dockerfile`, Dockerfile path `Dockerfile`, **build path** `flight-inspector`
   (the Docker context; the rest of the repo is not sent to the build).
3. **Watch paths** (for auto-deploy on push): `flight-inspector/**`, so commits elsewhere in the
   repo do not redeploy it.
4. **Domains** → add a domain or subdomain, container port `80`, HTTPS on with Let's Encrypt.
   Traefik terminates TLS; nginx only speaks HTTP inside the network. The site needs a host of its
   own: asset paths start at `/`, so it cannot live under a sub-path.
5. Deploy. No environment variables or volumes are needed: the flight data is baked into the image,
   so adding a flight is a commit + redeploy.

The image has a `HEALTHCHECK` on `/healthz`, so Dokploy only routes to a new container once nginx
answers. Missing files with an extension (`/foo.json`, `/x.png`) return 404 instead of the app,
so flight ids must not contain a `.`.
### Updating flight data without redeploying

Flight files are fetched at runtime and served with `Cache-Control: no-cache`, so you can replace them on the
server without rebuilding. Mount a folder over the bundled `flights/` directory:

```bash
docker run --rm -p 8080:80 -v "$PWD/static/flights:/usr/share/nginx/html/flights:ro" flight-inspector
```

The folder must contain `index.json` and the flight files it lists. Rebuild or edit a flight file in that
folder (see "Adding a flight" and "Gateway locations") and reload the page. In Dokploy, add the same
folder as a volume mount on `/usr/share/nginx/html/flights`.

In Dokploy: create an Application from this repository, build type Dockerfile, build path
`flight-inspector`, and add a domain with container port 80. Use a domain or subdomain of its own:
asset paths start at `/`, so the site cannot live under a sub-path.

## Stack

- SvelteKit 3 + Svelte 5 (runes), TypeScript, Vite
- three.js from npm (no CDN), fonts self-hosted via @fontsource. The page needs no internet.
- Vitest for unit tests

## Adding a flight

1. Export `uplinks`, `receptions`, `gateways` and `locations` from the database as CSV.
2. Build the replay file (until the ingest API serves it, see "Roadmap"):
   ```bash
   python scripts/build_flight.py --exports path/to/csvs \
     --dev-eui <DEV_EUI> --out static/flights/<flight-id>.json
   ```
3. Add an entry to `static/flights/index.json` (`id`, `title`, `date`, `node`, `devEui`, `file`, optional `description` and `note`).

## Gateway locations

Gateways missing from the TTN registry can be placed from a CSV (`gateway_id`, `latitude`, `longitude`,
optional `altitude` in metres; `NULL` means unknown):

```bash
python scripts/merge_gateways.py --flight static/flights/<id>.json --gateways ../gateways.csv [--overwrite]
```

Re-running it is safe. `--overwrite` also replaces locations the file already has. The Odense flight has
`../gateways.csv` merged in: 395 of 478 gateways are located.

## Using the view

- Left-drag pans across the map, right-drag (or ctrl/shift + left-drag) rotates, the scroll wheel zooms.
- **Re-centre on flight** (or `C`) appears when the balloon is off screen and flies back to the flight.
- **Full screen** (`F`) and **Hide UI** (`H`) give a clean view for screenshots. Click the top-right
  corner or press `H` to get the controls back.
- **Radio horizon** draws the line-of-sight horizon under the balloon (by default 4/3 Earth radius, receiver
  at ground level; both adjustable in Settings). It grows on the way up and shrinks on the way down, tinted by ascent and descent. The dashed ring is
  the widest horizon so far.
- **City names**: places of 1 M+ are always shown, 250 k+ from mid zoom, and 50 k+ close in. Labels are
  placed largest city first and skipped where they would overlap one already placed.
- **Flight line** (the path at altitude, solid) and **ground track** (its shadow on the map, dashed in ascent and
  descent colours) can each be shown or hidden and have their own width (Settings → Flight line and ground
  track, or the toggles under the legend). Seen straight down they overlap, so hide one to show the other.
  Exports scale the widths with the dpi.
- **Fit all gateways** (Settings → Figure export) looks straight down and frames every gateway currently shown
  (solo and the gateway filter apply) plus the track with 4 % padding. With aspect "Fit gateways (tight)" the
  image height follows their spread (capped at 9 in, the IEEE text block), so the crop is tight on all sides.
- **Export applies** (Settings → Figure export) sets figure-friendly options for the PNG only, so the screen
  stays as it is: Paper colours, no horizon fill, no lat/lon grid, a legend of what is drawn, larger text,
  smaller markers. The default aspect "As on screen" exports exactly the view you see; other aspects contain
  the screen's view (a narrower image widens the field of view instead of cropping), except a view framed by
  "Fit all gateways", which is kept as fitted. The legend lists only layers that appear in the image. Looking
  straight down (2D, top-down), gateways are drawn as dots and only the ground track is drawn, since the flight
  line would lie on it.
  In exports, map labels that would overlap each other, an annotation, the legend or the scale bar are left
  out, and the legend goes where it hides the least (gateways and a highlighted link count most).
- **Show farthest reception** (Settings → Figure export) jumps to the reception with the greatest ground
  distance in the flight, solos its gateway with only that link drawn, and frames it. A soloed gateway's link is
  drawn thick ("Solo link width") and labelled with its ground distance at its midpoint.
- **Settings** (top-right button) holds the finer controls, remembered per browser:
  - theme (System / Light / Dark / Paper) and minimum city population (10 k–5 M)
  - label and icon size (gateway masts, the balloon and pulses keep a fixed on-screen size at any zoom)
  - radio-horizon receiver height, refraction factor k (1 or 4/3), fill opacity and the widest-so-far ring
  - which gateways to show, the "recent" links window, and the coastline, border, lake and grid layers
- **2D map** (button next to 3D): the camera looks straight down with north up and cannot tilt; altitudes
  are flattened onto the map, so the whole image has one ground scale.
- **Flight data** toggles the HUD panel, also in full screen.
- **Solo** next to a gateway in the list shows only that gateway and its links ("Show all" undoes it).
- **Circle labels** name the radio horizon, the widest horizon and the furthest-gateway ring. Drag a label
  to slide it along its circle; a label whose spot is off screen waits at the screen edge so you can drag it
  in. Exports leave out labels that are not on their circle in the image.
- **Figures for papers**: choose the Paper theme, optionally "Top-down view", then "Export PNG" at IEEE column
  width (3.5 in single, 7.16 in double) and 300 or 600 dpi. Labels are drawn as real text at full resolution,
  13 px on screen comes out as ≈ 10 pt in print, and pulses are left out. In top-down view the export adds a
  scale bar and north arrow (the only view with one ground scale across the image). Map lines (coast,
  borders, links) stay 1 device pixel wide, so they are hairlines at print resolution; the flight line is not.
- Space plays or pauses, ← and → step between uplinks.

Formulas and data sources are referenced in [code_sources.md](code_sources.md).

## Basemap

`static/basemap/north-europe.json` holds filled land and lakes, coastlines, national borders and population
centres (≥ 10 000) from Natural Earth 10m, clipped to 5°W–30°E, 44–66°N and simplified to about
620 KB (about 250 KB gzipped). The box covers the radio horizon of a balloon at ~35 km around Denmark, and the whole box is drawn
regardless of where the flight is. To rebuild it, or widen the box, edit `BBOX` in the
script and run:

```bash
npm run basemap
```

## Layout

```
src/lib/data/types.ts          Flight file format and the derived Replay model
src/lib/data/finalize.ts       decodeFlight() + finalize(): dedupe, positions, distances, gateway history
src/lib/data/catalog.ts        Where flights come from (static files now, ingest API later)
src/lib/data/search.ts         Binary search and track interpolation
src/lib/geo/projection.ts      Azimuthal equidistant projection, haversine, geodesic destination, radio horizon
src/lib/player.svelte.ts       Playback state (time, speed, view options) and the animation loop
src/lib/scene/ReplayScene.ts   three.js view: buildWorld() once per data/theme change, update(t) per frame
src/lib/timeline/timelineDraw.ts  Timeline canvas: cached altitude profile and SF lanes, plus cursor
src/lib/style.ts               SF colours, colour ramps, number formatting
src/lib/components/            ReplayView (page shell, keys), SceneView, Hud, Timeline, Panel
src/routes/                    / (flight list) and /flights/[id] (replay)
```

Everything on screen is derived from the player's current time `t`. Svelte components read the
reactive state; the 3D scene registers a frame callback (`player.onFrame`) and rewrites
preallocated buffers, so playback allocates nothing per frame.

**Projection.** Positions are projected with an azimuthal equidistant projection centred on the
flight (km, x east, y north). Distances from the centre are exact and scale error stays under about 1%
out to 500 km. The old page used a flat lat/lon grid that was off by ~25% at the Czech border.

**WebGL failures** show a message in the view instead of a black canvas: renderer creation,
errors in the frame loop, and context loss/restore are all handled. In dev, the scene is
available as `window.__scene` for debugging.

## Roadmap

- **Phase 2:** add the `locations` / `locations_uplinks` tables to the ingest Drizzle schema (they exist in the
  live DB), a `flights` table, `GET /api/flights/:id/replay` (port of `build_flight.py`) and track upload.
  `catalog.ts` then points at the API.
- **Phase 3:** standalone single-file HTML export.
