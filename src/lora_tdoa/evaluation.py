"""Error analysis of stored position estimates against the node's own GPS (or mock truth)."""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from .geo import LocalFrame, horizontal_error_m


@dataclass
class SolverStats:
    label: str
    n_fixes: int  # fixes with status ok and a truth position
    p_fix: float  # fixes divided by transmissions logged by the node
    mean_m: float | None
    median_m: float | None
    p90_m: float | None
    std_m: float | None
    rmse_m: float | None
    max_m: float | None
    errors_m: np.ndarray = field(repr=False, default_factory=lambda: np.empty(0))
    by_position: list[dict[str, float]] = field(default_factory=list)


@dataclass
class Report:
    run_id: str
    truth: str
    n_transmissions: int
    n_uplinks: int
    p_ge1: float | None  # share of transmissions heard by at least 1 gateway
    p_ge3: float | None  # share heard by at least 3 gateways with a fine timestamp
    solvers: dict[str, SolverStats]
    common: dict[str, SolverStats]  # same metrics on the uplinks where every solver has a fix
    n_common: int = 0


def _stats(label: str, err: np.ndarray, n_transmissions: int, lat, lon, cell_m: float) -> SolverStats:
    n = len(err)
    s = SolverStats(label=label, n_fixes=n, p_fix=n / n_transmissions if n_transmissions else 0.0,
                    mean_m=None, median_m=None, p90_m=None, std_m=None, rmse_m=None, max_m=None,
                    errors_m=np.sort(err))
    if n:
        s.mean_m, s.median_m = float(err.mean()), float(np.median(err))
        s.p90_m = float(np.percentile(err, 90))
        s.std_m = float(err.std(ddof=1)) if n > 1 else 0.0
        s.rmse_m, s.max_m = float(np.sqrt(np.mean(err**2))), float(err.max())
        frame = LocalFrame.around(lat, lon, np.zeros(n))
        enu = frame.to_enu(lat, lon, np.zeros(n))
        cells = np.floor(enu[:, :2] / cell_m).astype(int)
        for key in sorted({tuple(c) for c in cells}):
            m = np.all(cells == key, axis=1)
            centre = frame.to_geodetic(np.array([(key[0] + 0.5) * cell_m, (key[1] + 0.5) * cell_m, 0.0]))
            s.by_position.append({"lat": float(centre[0]), "lon": float(centre[1]), "n": int(m.sum()),
                                  "median_m": float(np.median(err[m]))})
    return s


def cdf(errors_m: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Empirical CDF: sorted errors and the fraction of fixes at or below each."""
    x = np.sort(np.asarray(errors_m, dtype=float))
    return x, (np.arange(1, len(x) + 1) / len(x) if len(x) else x)


def evaluate(conn: sqlite3.Connection, run_id: str, truth: str = "payload",
             cell_m: float = 5_000.0, exclude_ambiguous: bool = False,
             max_hdop: float | None = None) -> Report:
    """Compare every stored solver's fixes with the truth. truth is 'payload' or 'mock'.

    exclude_ambiguous drops fixes flagged ambiguous, max_hdop drops fixes with a worse HDOP. Both
    count as no fix, so p(fix) falls accordingly.
    """
    if truth not in ("payload", "mock"):
        raise ValueError("truth must be 'payload' or 'mock'")
    n_tx, ge1, ge3 = conn.execute(
        """SELECT COUNT(*), SUM(CASE WHEN n_receptions >= 1 THEN 1 ELSE 0 END),
                  SUM(CASE WHEN n_fine_timestamps >= 3 THEN 1 ELSE 0 END)
           FROM v_delivery WHERE run_id = ?""", (run_id,)).fetchone()
    n_up = conn.execute("SELECT COUNT(*) FROM uplinks WHERE run_id = ?", (run_id,)).fetchone()[0]
    if truth == "payload":
        tcols, tjoin = "u.gps_latitude_deg, u.gps_longitude_deg", ""
        twhere = "AND u.gps_latitude_deg IS NOT NULL"
    else:
        tcols, tjoin = "t.true_latitude_deg, t.true_longitude_deg", "JOIN mock_truth t ON t.uplink_id = u.uplink_id"
        twhere = ""
    rows = conn.execute(
        f"""SELECT e.solver_name, e.params_hash, e.uplink_id, e.latitude_deg, e.longitude_deg, {tcols}
            FROM position_estimates e JOIN uplinks u ON u.uplink_id = e.uplink_id {tjoin}
            WHERE u.run_id = ? AND e.status = 'ok' AND e.latitude_deg IS NOT NULL {twhere}
            {"AND (e.ambiguous IS NULL OR e.ambiguous = FALSE)" if exclude_ambiguous else ""}
            {"AND (e.hdop IS NULL OR e.hdop <= ?)" if max_hdop is not None else ""}""",
        (run_id,) if max_hdop is None else (run_id, max_hdop)).fetchall()

    configs: dict[str, set[str]] = {}
    for name, h, *_ in rows:
        configs.setdefault(name, set()).add(h)
    data: dict[str, dict[str, tuple]] = {}
    for name, h, uid, la, lo, tla, tlo in rows:
        label = name if len(configs[name]) == 1 else f"{name}#{h[:6]}"
        data.setdefault(label, {})[uid] = (la, lo, tla, tlo)

    def build(subset: set[str] | None) -> dict[str, SolverStats]:
        out = {}
        for label, d in sorted(data.items()):
            items = [v for uid, v in d.items() if subset is None or uid in subset]
            a = np.array(items, dtype=float).reshape(-1, 4)
            err = horizontal_error_m(a[:, 2], a[:, 3], a[:, 0], a[:, 1]) if len(a) else np.empty(0)
            out[label] = _stats(label, err, n_tx or 0, a[:, 2], a[:, 3], cell_m)
        return out

    common_ids = set.intersection(*(set(d) for d in data.values())) if data else set()
    return Report(
        run_id=run_id, truth=truth, n_transmissions=n_tx or 0, n_uplinks=n_up,
        p_ge1=(ge1 or 0) / n_tx if n_tx else None, p_ge3=(ge3 or 0) / n_tx if n_tx else None,
        solvers=build(None), common=build(common_ids), n_common=len(common_ids))


def _fmt(v: float | None, spec: str = ".1f") -> str:
    return "-" if v is None else format(v, spec)


def format_report(r: Report) -> str:
    lines = [
        f"Run {r.run_id}, truth = {r.truth} GPS",
        f"Transmissions logged by node: {r.n_transmissions}, received by server: {r.n_uplinks}",
        f"p(at least 1 gateway) = {_fmt(r.p_ge1, '.3f')}, p(at least 3 gateways with fine timestamp) = {_fmt(r.p_ge3, '.3f')}",
        "",
    ]
    for title, stats in (("All fixes", r.solvers), (f"Common subset ({r.n_common} uplinks where all solvers have a fix)", r.common)):
        lines += [title, "",
                  "| solver | fixes | p(fix) | median m | p90 m | std m | rmse m | max m |",
                  "|---|---|---|---|---|---|---|---|"]
        for s in stats.values():
            lines.append(f"| {s.label} | {s.n_fixes} | {s.p_fix:.3f} | {_fmt(s.median_m)} | {_fmt(s.p90_m)} "
                         f"| {_fmt(s.std_m)} | {_fmt(s.rmse_m)} | {_fmt(s.max_m)} |")
        lines.append("")
    return "\n".join(lines)


def report_to_dict(r: Report) -> dict[str, Any]:
    def one(s: SolverStats) -> dict[str, Any]:
        return {k: getattr(s, k) for k in ("label", "n_fixes", "p_fix", "mean_m", "median_m", "p90_m",
                                           "std_m", "rmse_m", "max_m", "by_position")}
    return {"run_id": r.run_id, "truth": r.truth, "n_transmissions": r.n_transmissions,
            "n_uplinks": r.n_uplinks, "p_ge1": r.p_ge1, "p_ge3": r.p_ge3, "n_common": r.n_common,
            "solvers": {k: one(v) for k, v in r.solvers.items()},
            "common": {k: one(v) for k, v in r.common.items()}}


def plot_cdf(r: Report, path: str | Path, common: bool = False) -> None:
    """Error CDF of every solver. Needs matplotlib (pip install .[plots])."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots(figsize=(6, 4))
    for s in (r.common if common else r.solvers).values():
        x, p = cdf(s.errors_m)
        if len(x):
            ax.step(x, p, where="post", label=f"{s.label} (n={s.n_fixes})")
    ax.set_xlabel("horizontal error (m)")
    ax.set_ylabel("fraction of fixes")
    ax.set_xscale("log")
    ax.grid(True, alpha=0.3)
    ax.legend()
    fig.tight_layout()
    fig.savefig(path, dpi=150)
    plt.close(fig)


def plot_error_map(r: Report, label: str, path: str | Path) -> None:
    """Median error per position cell for one solver."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    cells = r.solvers[label].by_position
    fig, ax = plt.subplots(figsize=(5, 5))
    sc = ax.scatter([c["lon"] for c in cells], [c["lat"] for c in cells],
                    c=[c["median_m"] for c in cells], s=[20 + 3 * c["n"] for c in cells], cmap="viridis")
    fig.colorbar(sc, label="median error (m)")
    ax.set_xlabel("longitude")
    ax.set_ylabel("latitude")
    ax.set_title(label)
    fig.tight_layout()
    fig.savefig(path, dpi=150)
    plt.close(fig)
