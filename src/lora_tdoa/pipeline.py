"""Thin database adapter: read receptions, run a solver, write position estimates.

The solvers themselves never touch the database. A local ENU frame is fixed once per run, centred
on the gateways that heard it, so all fixes of a run share one frame.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import numpy as np

from . import db
from .geo import LocalFrame
from .models import EstimateGateway, PositionEstimate
from .solvers import Observation, Solver, SolverConfig
from .solvers.centroid import Centroid
from .solvers.chan import ChanHo
from .solvers.consensus import Consensus
from .solvers.grid import GridML
from .solvers.wls import WLS

SOLVERS = {"centroid": Centroid, "grid_ml": GridML, "wls": WLS, "chan_ho": ChanHo}
_NAMESPACE = uuid.UUID("6f1d9a52-3c1b-4d6e-9a41-0b7d6f2f9a10")


def make_solver(name: str, consensus: bool = False, **kwargs: Any) -> Solver:
    if name not in SOLVERS:
        raise ValueError(f"unknown solver {name!r}, choose from {sorted(SOLVERS)}")
    solver = SOLVERS[name](**kwargs)
    return Consensus(solver) if consensus else solver


@dataclass
class SolveSettings:
    node_height_mode: str = "fixed"  # 'fixed' or 'from_payload'
    node_height_m: float | None = None  # overrides runs.node_antenna_height_m
    sigma_ns: float = 100.0
    snr_weighting: bool = False
    reference: str = "highest_snr"
    min_gateways: int = 3


def _gateway_rows(conn: sqlite3.Connection, run_id: str):
    return conn.execute(
        """SELECT DISTINCT g.gateway_id, g.latitude_deg, g.longitude_deg, g.height_m
           FROM gateways g JOIN receptions r ON r.gateway_id = g.gateway_id
           JOIN uplinks u ON u.uplink_id = r.uplink_id WHERE u.run_id = ?
           ORDER BY g.gateway_id""", (run_id,)).fetchall()


def _calibration(conn: sqlite3.Connection, gateway_id: str, at: str | None):
    """Calibration valid at `at` (the run start), else the latest one. Returns (id, correction ns)."""
    if at is None:
        row = conn.execute(
            """SELECT calibration_id, cable_delay_ns, calibration_offset_ns FROM gateway_calibrations
               WHERE gateway_id = ? ORDER BY valid_from DESC LIMIT 1""", (gateway_id,)).fetchone()
    else:
        row = conn.execute(
            """SELECT calibration_id, cable_delay_ns, calibration_offset_ns FROM gateway_calibrations
               WHERE gateway_id = ? AND valid_from <= ? AND (valid_to IS NULL OR valid_to > ?)
               ORDER BY valid_from DESC LIMIT 1""", (gateway_id, at, at)).fetchone()
    return (None, 0.0) if row is None else (row[0], float(row[1]) + float(row[2]))


def solve_run(conn: sqlite3.Connection, run_id: str, solver: Solver,
              settings: SolveSettings | None = None) -> dict[str, int]:
    """Solve every uplink of a run and store the estimates. Re-running replaces the same estimates."""
    st = settings or SolveSettings()
    run = conn.execute("SELECT node_antenna_height_m, started_at FROM runs WHERE run_id = ?",
                       (run_id,)).fetchone()
    if run is None:
        raise ValueError(f"unknown run {run_id!r}")
    fixed_height = st.node_height_m if st.node_height_m is not None else run[0]
    if fixed_height is None:
        raise ValueError("no node height: set runs.node_antenna_height_m or pass node_height_m")

    gws = _gateway_rows(conn, run_id)
    if not gws:
        return {"uplinks": 0, "ok": 0, "no_fix": 0}
    frame = LocalFrame.around([g[1] for g in gws], [g[2] for g in gws], [g[3] for g in gws])
    pos = {g[0]: frame.to_enu(g[1], g[2], g[3]) for g in gws}
    calib = {g[0]: _calibration(conn, g[0], run[1]) for g in gws}

    base = SolverConfig(earth_radius_m=frame.radius_m, sigma_ns=st.sigma_ns,
                        snr_weighting=st.snr_weighting, reference=st.reference,
                        min_gateways=st.min_gateways)
    params = {
        "solver": solver.name, "solver_version": solver.version, "solver_params": solver.params(),
        "config": base.to_dict(), "node_height_mode": st.node_height_mode,
        "node_height_m": fixed_height,
        "calibrations": {k: v[0] for k, v in sorted(calib.items())},
        "frame": [frame.lat0_deg, frame.lon0_deg, frame.h0_m],
    }
    params_json = json.dumps(params, sort_keys=True, default=str)
    params_hash = hashlib.sha1(params_json.encode()).hexdigest()[:16]

    counts = {"uplinks": 0, "ok": 0, "no_fix": 0}
    uplinks = conn.execute("SELECT uplink_id, gps_altitude_m FROM uplinks WHERE run_id = ? "
                           "ORDER BY f_cnt, uplink_id", (run_id,)).fetchall()
    for uplink_id, gps_alt in uplinks:
        rows = conn.execute(
            "SELECT gateway_id, fine_time_ns, snr_db FROM receptions "
            "WHERE uplink_id = ? AND fine_time_ns IS NOT NULL ORDER BY gateway_id", (uplink_id,)
        ).fetchall()
        obs = [Observation(g, pos[g], int(t), None if s is None else float(s), calib[g][1])
               for g, t, s in rows]
        height = gps_alt if (st.node_height_mode == "from_payload" and gps_alt is not None) else fixed_height
        cfg = SolverConfig(**{**base.to_dict(), "node_up_m": float(height) - frame.h0_m})
        fix = solver.solve(obs, cfg)

        lat = lon = None
        if fix.east_m is not None:
            up = float(frame.surface_up(fix.east_m, fix.north_m, cfg.node_up_m))
            la, lo, _ = frame.to_geodetic(np.array([fix.east_m, fix.north_m, up]))
            lat, lon = float(la), float(lo)
        estimate_id = str(uuid.uuid5(_NAMESPACE, f"{uplink_id}|{solver.name}|{solver.version}|{params_hash}"))
        conn.execute("DELETE FROM estimate_gateways WHERE estimate_id = ?", (estimate_id,))
        conn.execute("DELETE FROM position_estimates WHERE estimate_id = ?", (estimate_id,))
        db.insert(conn, PositionEstimate(
            estimate_id=estimate_id, uplink_id=uplink_id, solver_name=solver.name,
            solver_version=solver.version, params_hash=params_hash, params_json=params_json,
            status=fix.status, n_gateways_available=len(obs), n_gateways_used=fix.n_used,
            created_at=datetime.now(UTC).replace(tzinfo=None), latitude_deg=lat, longitude_deg=lon,
            altitude_m=float(height) if lat is not None else None, sigma_major_m=fix.sigma_major_m,
            sigma_minor_m=fix.sigma_minor_m, orientation_deg=fix.orientation_deg, hdop=fix.hdop,
            rms_residual_ns=fix.rms_residual_ns, reference_gateway_id=fix.reference_id,
            converged=fix.converged, ambiguous=fix.extra.get("ambiguous")))
        for o in obs:
            db.insert(conn, EstimateGateway(
                estimate_id=estimate_id, gateway_id=o.gateway_id, used=o.gateway_id in fix.used,
                residual_ns=fix.residuals_ns.get(o.gateway_id), weight=fix.weights.get(o.gateway_id)))
        counts["uplinks"] += 1
        counts["ok" if fix.status == "ok" else "no_fix"] += 1
    conn.commit()
    return counts
