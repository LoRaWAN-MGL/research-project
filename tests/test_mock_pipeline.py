import json

import numpy as np
import pytest

from lora_tdoa import db, mock
from lora_tdoa.geo import geodetic_to_ecef, horizontal_error_m
from lora_tdoa.pipeline import SolveSettings, make_solver, solve_run


@pytest.fixture()
def conn():
    c = db.connect()
    db.create_schema(c)
    yield c
    c.close()


def _count(conn, table):
    return conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]


def test_mock_output_follows_the_schema(conn):
    summary = mock.generate(conn, mock.MockConfig(tx_interval_s=60.0))
    assert summary["uplinks"] > 20 and summary["receptions"] >= summary["uplinks"]
    assert _count(conn, "node_log") == summary["transmissions"]
    assert _count(conn, "uplinks") == _count(conn, "mock_truth") == summary["uplinks"]
    assert conn.execute("SELECT data_source FROM runs").fetchone()[0] == "mock"
    assert conn.execute("SELECT DISTINCT position_source FROM gateways").fetchall() == [("placeholder",)]
    assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    # the stored config round-trips
    cfg = mock.MockConfig(tx_interval_s=60.0)
    stored = conn.execute("SELECT config_json FROM runs").fetchone()[0]
    assert mock.MockConfig.from_dict(json.loads(stored)).to_dict() == cfg.to_dict()


def test_mock_is_deterministic_for_a_seed():
    rows = []
    for _ in range(2):
        c = db.connect()
        db.create_schema(c)
        mock.generate(c, mock.MockConfig(tx_interval_s=60.0, seed=5))
        rows.append(c.execute("SELECT fine_time_ns FROM receptions ORDER BY uplink_id, gateway_id").fetchall())
    assert rows[0] == rows[1]


def test_reception_probability_falls_with_distance(conn):
    mock.generate(conn, mock.MockConfig(tx_interval_s=5.0))
    rows = conn.execute(
        """SELECT g.latitude_deg, g.longitude_deg, g.height_m, t.true_latitude_deg, t.true_longitude_deg
           FROM receptions r JOIN gateways g USING (gateway_id) JOIN mock_truth t USING (uplink_id)""").fetchall()
    heard = [np.linalg.norm(geodetic_to_ecef(a, b, c) - geodetic_to_ecef(d, e, 5.0)) for a, b, c, d, e in rows]
    gw = {r[0]: r[1:] for r in conn.execute("SELECT gateway_id, latitude_deg, longitude_deg, height_m FROM gateways")}
    truth = conn.execute("SELECT true_latitude_deg, true_longitude_deg FROM mock_truth").fetchall()
    allp = [np.linalg.norm(geodetic_to_ecef(*g, ) - geodetic_to_ecef(t[0], t[1], 5.0)) for g in gw.values() for t in truth]
    near_all = sum(d < 25_000 for d in allp)
    far_all = sum(d > 55_000 for d in allp)
    near_heard = sum(d < 25_000 for d in heard)
    far_heard = sum(d > 55_000 for d in heard)
    assert near_all and far_all
    assert near_heard / near_all > 0.9 and far_heard / far_all < 0.2


def test_end_to_end_solve_and_idempotent_rerun(conn):
    mock.generate(conn, mock.MockConfig(tx_interval_s=60.0, timing_sigma_ns=50.0))
    solver = make_solver("wls")
    first = solve_run(conn, "mock-run-1", solver, SolveSettings(sigma_ns=50.0))
    assert first["uplinks"] == _count(conn, "uplinks") and first["ok"] > 0
    n_est, n_gw = _count(conn, "position_estimates"), _count(conn, "estimate_gateways")
    solve_run(conn, "mock-run-1", solver, SolveSettings(sigma_ns=50.0))
    assert (_count(conn, "position_estimates"), _count(conn, "estimate_gateways")) == (n_est, n_gw)
    # estimates land close to the truth when timing is good
    rows = conn.execute(
        """SELECT e.latitude_deg, e.longitude_deg, t.true_latitude_deg, t.true_longitude_deg
           FROM position_estimates e JOIN mock_truth t USING (uplink_id) WHERE e.status = 'ok'""").fetchall()
    err = horizontal_error_m(*np.array(rows).T[[2, 3, 0, 1]])
    assert np.median(err) < 300


def test_solvers_coexist_and_few_gateways_give_no_fix_rows(conn):
    mock.generate(conn, mock.MockConfig(tx_interval_s=60.0))
    for name in ("wls", "grid_ml", "chan_ho", "centroid"):
        solve_run(conn, "mock-run-1", make_solver(name))
    solve_run(conn, "mock-run-1", make_solver("wls", consensus=True))
    names = {r[0] for r in conn.execute("SELECT DISTINCT solver_name FROM position_estimates")}
    assert names == {"wls", "grid_ml", "chan_ho", "centroid", "consensus(wls)"}
    few = conn.execute("""SELECT COUNT(*) FROM position_estimates
                          WHERE solver_name = 'wls' AND n_gateways_available < 3 AND status = 'too_few_gateways'""").fetchone()[0]
    assert few == conn.execute("SELECT COUNT(*) FROM position_estimates WHERE solver_name = 'wls' AND n_gateways_available < 3").fetchone()[0]


def test_node_height_from_payload_mode_runs(conn):
    mock.generate(conn, mock.MockConfig(tx_interval_s=60.0))
    out = solve_run(conn, "mock-run-1", make_solver("wls"), SolveSettings(node_height_mode="from_payload"))
    assert out["ok"] > 0


def test_calibration_offsets_are_applied_to_biased_gateways(conn):
    cfg = mock.MockConfig(tx_interval_s=60.0, timing_sigma_ns=20.0, gateway_bias_sigma_ns=1_000.0)
    mock.generate(conn, cfg)
    assert _count(conn, "gateway_calibrations") > 0

    def median_error():
        solve_run(conn, "mock-run-1", make_solver("wls"), SolveSettings(sigma_ns=20.0))
        r = np.array(conn.execute(
            """SELECT e.latitude_deg, e.longitude_deg, t.true_latitude_deg, t.true_longitude_deg
               FROM position_estimates e JOIN mock_truth t USING (uplink_id)
               WHERE e.status = 'ok' AND e.solver_name = 'wls'""").fetchall())
        return float(np.median(horizontal_error_m(r[:, 2], r[:, 3], r[:, 0], r[:, 1])))

    corrected = median_error()
    conn.execute("DELETE FROM estimate_gateways")
    conn.execute("DELETE FROM position_estimates")
    conn.execute("DELETE FROM gateway_calibrations")
    uncorrected = median_error()
    assert corrected < 150 and uncorrected > 3 * corrected
