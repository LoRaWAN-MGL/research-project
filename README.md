# LoRaWAN Balloon Flight Research

How far can a LoRaWAN signal reach from a high-altitude balloon? A T-Beam tracker sent uplinks over The Things Network on a flight from Odense on 2026-10-28. The balloon reached 32 km, and 478 gateways in five countries heard it.

## Run the flight inspector

An interactive 3D replay of the flight: the path, which gateways heard each uplink, and RSSI, SNR and spreading factor over time.

```bash
cd flight-inspector
npm install
npm run dev        # http://localhost:5173
```

Or with Docker:

```bash
docker build -t flight-inspector flight-inspector
docker run --rm -p 8080:80 flight-inspector   # http://localhost:8080
```

See [flight-inspector/README.md](flight-inspector/README.md) for deployment.

## What's in the repo

| Folder | What it is |
|---|---|
| [`tbeam-firmware/`](tbeam-firmware) | PlatformIO firmware for the T-Beam tracker (868 MHz) |
| [`ingest/`](ingest) | Collects TTN uplinks over MQTT into Postgres, with a read API |
| [`flight-inspector/`](flight-inspector) | The flight replay web app |
| [`DatabaseDump/`](DatabaseDump) | Postgres/PostGIS dump of all collected data |
| `raw-data/` | Flight track (KML/CSV), TTN gateway lists, Pinelo 2023 reference data |
| `refined-data/` | CSVs from the queries. Key numbers are in [`aggregates.md`](refined-data/aggregates.md) |
| `scripts/sql/` | Analysis queries |
| `scripts/figures/` | Python scripts that make the charts in `figures/` |
| `scripts/klm-to-csv/`, `scripts/api-to-csv/` | Converters for the flight track and the gateway API |

## Reproduce the analysis

1. Restore the database: create a PostGIS database (`postgis/postgis:18-3.6`), then run `DatabaseDump/TTN-Mapping-Postgres-Database.sql` in it.
2. Run the queries in `scripts/sql/` to get the CSVs in `refined-data/`.
3. Make the charts: `python scripts/figures/<chart>.py` (needs matplotlib). The PDFs are written to `figures/`.
