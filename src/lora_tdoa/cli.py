"""Command line: lora-tdoa mock | solve | evaluate (also: python -m lora_tdoa)."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import db, evaluation, mock
from .pipeline import SOLVERS, SolveSettings, make_solver, solve_run

DEFAULT_SOLVERS = ["centroid", "grid_ml", "wls", "chan_ho"]


def _open(a: argparse.Namespace) -> db.Conn:
    conn = db.connect(a.db, schema=a.schema)
    if not db.has_schema(conn):
        db.create_schema(conn)
    return conn


def _mock(a: argparse.Namespace) -> int:
    cfg = mock.MockConfig.from_dict(json.loads(Path(a.config).read_text())) if a.config else mock.MockConfig()
    for field_, attr in (("run_id", "run_id"), ("seed", "seed"), ("timing_sigma_ns", "sigma_ns"),
                         ("tx_interval_s", "interval_s"), ("node_height_m", "node_height"),
                         ("outlier_prob", "outlier_prob"), ("gateway_bias_sigma_ns", "bias_sigma_ns")):
        if getattr(a, attr) is not None:
            setattr(cfg, field_, getattr(a, attr))
    conn = _open(a)
    print(mock.generate(conn, cfg))
    return 0


def _solve(a: argparse.Namespace) -> int:
    conn = _open(a)
    settings = SolveSettings(node_height_mode=a.height_mode, node_height_m=a.node_height,
                             sigma_ns=a.sigma_ns, snr_weighting=a.snr_weighting,
                             reference=a.reference, min_gateways=a.min_gateways)
    for name in a.solver or DEFAULT_SOLVERS:
        solver = make_solver(name, consensus=a.consensus and name != "centroid")
        print(f"{solver.name}: {solve_run(conn, a.run, solver, settings)}")
    return 0


def _evaluate(a: argparse.Namespace) -> int:
    conn = _open(a)
    report = evaluation.evaluate(conn, a.run, truth=a.truth, cell_m=a.cell_m,
                                 exclude_ambiguous=a.exclude_ambiguous, max_hdop=a.max_hdop)
    print(json.dumps(evaluation.report_to_dict(report), indent=2) if a.json else evaluation.format_report(report))
    if a.plots:
        out = Path(a.plots)
        out.mkdir(parents=True, exist_ok=True)
        evaluation.plot_cdf(report, out / "error_cdf.png")
        for label in report.solvers:
            evaluation.plot_error_map(report, label, out / f"error_map_{label.replace('#', '_')}.png")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="lora-tdoa", description="LoRaWAN TDoA pilot tools")
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--schema", help="PostgreSQL schema to use (default: the connection default)")
    sub = p.add_subparsers(dest="cmd", required=True)

    m = sub.add_parser("mock", parents=[common], help="generate a mock run into a SQLite database")
    m.add_argument("--db", required=True, help="SQLite path or postgresql:// URL")
    m.add_argument("--config", help="JSON file with MockConfig fields")
    m.add_argument("--run-id")
    m.add_argument("--seed", type=int)
    m.add_argument("--sigma-ns", type=float, help="timing noise per gateway")
    m.add_argument("--interval-s", type=float)
    m.add_argument("--node-height", type=float)
    m.add_argument("--outlier-prob", type=float)
    m.add_argument("--bias-sigma-ns", type=float)
    m.set_defaults(func=_mock)

    s = sub.add_parser("solve", parents=[common], help="solve all uplinks of a run and store the estimates")
    s.add_argument("--db", required=True)
    s.add_argument("--run", required=True)
    s.add_argument("--solver", action="append", choices=sorted(SOLVERS),
                   help=f"repeat to run several (default: {' '.join(DEFAULT_SOLVERS)})")
    s.add_argument("--consensus", action="store_true", help="wrap TDoA solvers in subset consensus")
    s.add_argument("--height-mode", choices=["fixed", "from_payload"], default="fixed")
    s.add_argument("--node-height", type=float, help="node height in metres, overrides the run")
    s.add_argument("--sigma-ns", type=float, default=100.0)
    s.add_argument("--snr-weighting", action="store_true")
    s.add_argument("--reference", default="highest_snr")
    s.add_argument("--min-gateways", type=int, default=3)
    s.set_defaults(func=_solve)

    e = sub.add_parser("evaluate", parents=[common], help="error statistics of stored estimates")
    e.add_argument("--db", required=True)
    e.add_argument("--run", required=True)
    e.add_argument("--truth", choices=["payload", "mock"], default="payload")
    e.add_argument("--cell-m", type=float, default=5_000.0, help="cell size for error by position")
    e.add_argument("--exclude-ambiguous", action="store_true", help="count ambiguous fixes as no fix")
    e.add_argument("--max-hdop", type=float, help="count fixes with a worse HDOP as no fix")
    e.add_argument("--json", action="store_true")
    e.add_argument("--plots", help="directory for CDF and error map PNGs (needs matplotlib)")
    e.set_defaults(func=_evaluate)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
