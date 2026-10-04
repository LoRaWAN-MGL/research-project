# research-project

Code for the research project on **LoRaWAN TDoA positioning of a vessel in the Oresund**, as a GNSS-independent supplement where GNSS is interfered with. The report lives in a separate repository in the same GitHub organization.

**Flow (uplink only):** vessel node (LilyGO T-Beam) -> GNSS-timed LoRaWAN gateways on both coasts -> ChirpStack -> raw database -> offline TDoA solver -> error analysis against the vessel's own GPS.

## Status

Pilot. No nodes or gateways exist yet, so all inputs are mocked. The code is meant to work on mock data now and on real ChirpStack data later.

## Layout

- `docs/solver-research.md`: survey of TDoA estimators and Python libraries, with sources.
- `docs/schema.md`: data schema proposal and the ChirpStack field mapping.
- `db/schema.sql`: portable DDL (SQLite for development, PostgreSQL as target).
- `src/lora_tdoa/`: Python package (models so far).
- `tests/`: pytest.
- `research-project-overleaf/`: report submodule (the separate report repository).

## Development

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -e ".[dev]"   # on Linux or macOS: .venv/bin/python
.venv/Scripts/python -m pytest
```
