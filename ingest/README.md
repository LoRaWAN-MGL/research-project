# TTN ingest

Collects uplinks from The Things Network: live over MQTT, with the Storage API as backfill. Every message is kept as raw JSON on disk and normalised into Postgres, with a read API on top.

TTN keeps stored uplinks only ~24 h, so run this permanently and back up `data/raw`.

## Run

Needs Node 22+ and a Postgres. The TTN API key needs application traffic read rights, and the Storage Integration must be enabled on the application.

```bash
npm install
cp .env.example .env     # fill in TTN_API_KEY, TTN_APPLICATION_ID, DATABASE_URL
npm run serve            # migrates, then MQTT + periodic backfill (+ API if API_KEY is set)
```

| Command | |
|---|---|
| `npm run serve` / `listen` | MQTT + backfill + API / MQTT only |
| `npm run backfill [-- --since <ISO>]` | One-shot backfill |
| `npm run migrate` | Apply migrations |
| `npx tsx src/cli.ts import-file <file> --source mqtt\|storage` | Load a raw file (rebuild the DB) |
| `npm test` | Tests (need `DATABASE_URL` with `CREATE DATABASE`; each file uses a throwaway DB) |

Settings (env or `.env`, see `.env.example`): `TTN_API_KEY`, `TTN_APPLICATION_ID`, `DATABASE_URL` are required. Optional: `TTN_TENANT_ID` (`ttn`), `TTN_BASE_URL`, `TTN_MQTT_URL` (eu1), `API_KEY` (min 16 chars; API off if unset), `API_HOST`/`API_PORT` (`127.0.0.1`/`3000`), `RAW_DIR` (`./data/raw`), `BACKFILL_INTERVAL_SEC` (900), `BACKFILL_INITIAL_WINDOW` (`24h`, first run only), `PAGE_SIZE` (200), `LOG_LEVEL` (`info`).

## How it works

```mermaid
flowchart LR
    MQTT["TTN MQTT<br/>live"] --> P
    STORE["TTN Storage API<br/>last ~24 h"] -->|"backfill: startup,<br/>then every 15 min"| P
    subgraph svc["ingest service"]
        P["pipeline:<br/>parse, skip duplicates"] --> RAW[("data/raw<br/>*.ndjson")]
        P --> DB[("Postgres<br/>schema ttn")]
        API["read API"]
    end
    DB --> API
    API -->|"X-API-Key"| UI["SvelteKit server"]
    DB --> SOLVER["geolocation solver"]
```

Per message, from either source: parse, skip if already stored, append the original string to `data/raw/<mqtt|storage>/<date>.ndjson`, insert in one transaction. Unparseable messages are still written to the raw log. Backfill resumes from a saved cursor with a 60 s overlap; duplicates are skipped, so MQTT and backfill can overlap freely.

## Data model (schema `ttn`)

Defined in `src/db/schema.ts`; migrations in `drizzle/` (`npm run db:generate`).

```mermaid
erDiagram
    devices ||--o{ uplinks : sends
    uplinks ||--o{ receptions : "heard by"
    gateways ||--o{ receptions : receives
    uplinks {
        bigint id PK
        text dev_eui "unique with f_cnt, received_at"
        timestamptz received_at
        bigint f_cnt
        double gps_lat_lon "only if fix = true"
        jsonb raw "message as received"
    }
    receptions {
        bigint uplink_id PK
        int rx_index PK
        text gateway_id
        double rssi_snr
        bigint fine_timestamp_ns "NULL if gateway sends none"
        jsonb rx_json
    }
```

- `uplinks`: one per transmission; radio settings, decoded GPS, full message in `raw`
- `receptions`: one per gateway that heard it
- `ingest_state`, `ingest_runs`: backfill cursor and run history
- Views: `v_uplink_summary`, `v_gps_track` (real fixes only), `v_tdoa_candidates` (≥3 fine-timestamped receptions)

Gotchas:
- `f_cnt` restarts on reboot/rejoin, and TTN omits it from the JSON when 0 (stored as 0).
- `gps_*` is set only when the decoded payload has `fix: true`. No-fix payloads decode as 0/0.
- `locations.frm-payload` is constant even on simulated uplinks, so it is kept in `ttn_location_*` and not trusted.
- Console-simulated uplinks have `simulated = true` and are excluded from views and default API lists.
- Fine timestamps exceed 2^53: handled as `BigInt`, returned by the API as strings, never as JSON numbers. The only one seen so far was sub-second (take differences modulo 1 s); its exact meaning is unconfirmed.
- Gateways without an EUI (`packetbroker`, `test`) are hidden by the API unless `?all=true`.
- `concentrator_timestamp_us` is per gateway and not comparable across gateways.

## API

Every `/api/*` route needs `X-API-Key`. `/health` is open. Call it from SvelteKit server code only; never expose the key to the browser.

```bash
curl -H "x-api-key: $API_KEY" "http://127.0.0.1:3000/api/uplinks?limit=5"
```

| Route | |
|---|---|
| `GET /health` | DB check |
| `GET /api/status` | Counts, fine-timestamp coverage, cursors, recent runs |
| `GET /api/uplinks` | Newest first. `device`, `from`, `to`, `limit` (≤500), `cursor`, `simulated=true`. Returns `{items, nextCursor}` |
| `GET /api/uplinks/:id` | With receptions; `?raw=true` adds the original message |
| `GET /api/track` | Real GPS fixes. `device`, `from`, `to`, `limit` |
| `GET /api/devices`, `/api/gateways` | Lists |
| `POST /api/ingest/run` | Start a backfill (409 if running) |

Errors: 400 bad parameters, 401 bad/missing key, 404 unknown id.

## Docker

All settings come from env vars (same names as above); `docker-compose.yml` lists each one with its default.

- **Dokploy:** new Compose service from this repo, compose path `./ingest/docker-compose.yml`, variables in the Environment tab. To expose the API, add a domain on service `ingest`, port `API_PORT` (3000).
- **Plain Docker:** `cp .env.example .env`, fill it in, `docker compose up -d --build`. Uncomment `ports:` to reach the API from the host.
- **Database in Dokploy:** set `DATABASE_URL` to the database's *internal* connection URL (host = its App Name, port 5432). The compose file attaches `ingest` to `dokploy-network`, which is what lets that hostname resolve. Internal hostnames do not resolve from a laptop; use the external host:port there. The password must be URL-encoded.
- **Test against a local Postgres before migrating the deployed one:** `docker network create dokploy-network` (once), then `COMPOSE_PROFILES=localdb POSTGRES_PASSWORD=<url-safe> docker compose up --build` with `DATABASE_URL` unset. Migrations run on start, so this exercises them on a throwaway database first.
- The service logs `database target` (host, port, database; never the password) on start, waits up to 60 s for the database to answer, and survives the database restarting.
- Raw files live in the named volume `raw-data` (survives redeploys); back it up. `API_HOST` and `RAW_DIR` are fixed inside the container.

## Open items

- Fine timestamps: meaning/epoch unconfirmed; no uplink yet has ≥3 gateways reporting one.
- `locations.frm-payload` origin (probably the TTN payload formatter).
- Rotate the shared database password; use a dedicated DB role instead of `postgres`.
