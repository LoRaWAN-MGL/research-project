# research-project

Code for the research project on **LoRaWAN TDoA positioning of a vessel in the Oresund**, as a GNSS-independent supplement where GNSS is interfered with. The report lives in a separate repository in the same GitHub organization.

**Flow (uplink only):** vessel node (LilyGO T-Beam) -> GNSS-timed LoRaWAN gateways on both coasts -> ChirpStack -> raw database -> offline TDoA solver -> error analysis against the vessel's own GPS.

## Status

Pilot. No nodes or gateways exist yet, so all inputs are mocked. The code is meant to work on mock data now and on real ChirpStack data later.

## Layout

- `docs/solver-research.md`: survey of TDoA estimators and Python libraries, with sources.
- `docs/schema.md`: data schema proposal and the ChirpStack field mapping.
- `db/schema.sql`: portable DDL (SQLite for development, PostgreSQL as target).
- `src/lora_tdoa/`: Python package: geometry, solvers, database pipeline, mock generator, evaluation, CLI.
- `tests/`: pytest.
- `research-project-overleaf/`: report submodule (the separate report repository).

## Usage

Everything runs on a SQLite file. Mock data and field data use the same schema.

```bash
lora-tdoa mock --db demo.sqlite --sigma-ns 100          # generate a mock campaign
lora-tdoa solve --db demo.sqlite --run mock-run-1        # centroid, grid_ml, wls, chan_ho
lora-tdoa solve --db demo.sqlite --run mock-run-1 --solver wls --consensus --height-mode from_payload
lora-tdoa evaluate --db demo.sqlite --run mock-run-1 --plots out/   # tables plus CDF and error maps
```

Solvers: `centroid` (baseline), `grid_ml` (grid-search maximum likelihood), `wls` (weighted nonlinear least squares), `chan_ho` (closed form), and `--consensus` for gateway-subset rejection. Results are stored in `position_estimates`, so several solvers and versions sit side by side. See `docs/solver-research.md` section 13 for what was learned while building them.

## PostgreSQL

`--db` takes a SQLite path or a `postgresql://` URL (add `--schema NAME` to keep a campaign in its own schema). A local PostgreSQL for development and tests:

```bash
docker compose up -d --wait        # postgres:17 on 127.0.0.1:55432, throwaway local credentials
lora-tdoa mock --db postgresql://lora_tdoa:lora_tdoa@127.0.0.1:55432/lora_tdoa --schema demo
```

The test suite runs every database test on SQLite and on PostgreSQL. PostgreSQL tests skip when the container is not running; set `LORA_TDOA_PG_URL` to use another server.

## Development

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -e ".[dev]"   # on Linux or macOS: .venv/bin/python
.venv/Scripts/python -m pytest
```
