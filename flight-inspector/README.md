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

The page can also load files at runtime by drag and drop or the header buttons: a track (KML,
AeroAPI JSON, or CSV such as `locations.csv`), TTN or ChirpStack uplink JSON, a reception CSV,
or a gateway list (CSV or JSON, including the ingest API's `/api/gateways`).

## Basemap

`static/basemap/north-europe.json` holds coastlines, national borders and large lakes from
Natural Earth 10m, clipped to 2–24°E, 46–61°N (Netherlands to Poland, the Alps to southern
Norway) and simplified to about 160 KB. To rebuild it, or widen the box, edit `BBOX` in the
script and run:

```bash
npm run basemap
```

## Layout

```
src/lib/data/types.ts          Flight file format and the derived Replay model
src/lib/data/finalize.ts       decodeFlight() + finalize(): dedupe, positions, distances, gateway history
src/lib/data/parsers.ts        Runtime file parsers (track / uplinks / gateways) and classify()
src/lib/data/catalog.ts        Where flights come from (static files now, ingest API later)
src/lib/data/search.ts         Binary search and track interpolation
src/lib/geo/projection.ts      Azimuthal equidistant projection centred on the flight
src/lib/player.svelte.ts       Playback state (time, speed, view options) and the animation loop
src/lib/scene/ReplayScene.ts   three.js view: buildWorld() once per data/theme change, update(t) per frame
src/lib/timeline/timelineDraw.ts  Timeline canvas: cached altitude profile and SF lanes, plus cursor
src/lib/style.ts               SF colours, colour ramps, number formatting
src/lib/components/            ReplayView (page shell, file loading), SceneView, Hud, Timeline, Panel, HelpDialog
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
- **Phase 3:** flight picker and upload in the UI, standalone single-file HTML export.
