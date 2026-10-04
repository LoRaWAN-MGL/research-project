import json

import numpy as np
import pytest
from conftest import BACKENDS, PG_URL, close_db, open_db

from lora_tdoa import cli, db, evaluation, mock
from lora_tdoa.pipeline import SolveSettings, make_solver, solve_run


@pytest.fixture(scope="module", params=BACKENDS)
def solved(request):
    conn = open_db(request.param)
    mock.generate(conn, mock.MockConfig(tx_interval_s=30.0, timing_sigma_ns=50.0, seed=3))
    for name in ("centroid", "grid_ml", "wls", "chan_ho"):
        solve_run(conn, "mock-run-1", make_solver(name), SolveSettings(sigma_ns=50.0))
    yield conn
    close_db(conn)


def test_delivery_probabilities_match_the_database(solved):
    r = evaluation.evaluate(solved, "mock-run-1")
    n_tx = solved.execute("SELECT COUNT(*) FROM node_log").fetchone()[0]
    n_up = solved.execute("SELECT COUNT(*) FROM uplinks").fetchone()[0]
    ge3 = solved.execute("""SELECT COUNT(*) FROM uplinks u WHERE
        (SELECT COUNT(*) FROM receptions WHERE uplink_id = u.uplink_id) >= 3""").fetchone()[0]
    assert (r.n_transmissions, r.n_uplinks) == (n_tx, n_up)
    assert r.p_ge1 == pytest.approx(n_up / n_tx) and r.p_ge3 == pytest.approx(ge3 / n_tx)
    assert 0 < r.p_ge3 <= r.p_ge1 <= 1


def test_tdoa_beats_the_centroid_baseline(solved):
    r = evaluation.evaluate(solved, "mock-run-1")
    assert set(r.solvers) == {"centroid", "grid_ml", "wls", "chan_ho"}
    assert r.solvers["wls"].median_m < r.solvers["centroid"].median_m / 3
    for name in ("grid_ml", "wls"):
        s = r.solvers[name]
        assert s.median_m < s.p90_m <= s.max_m and s.std_m > 0 and s.n_fixes > 50


def test_common_subset_is_comparable_and_p_fix_is_per_transmission(solved):
    r = evaluation.evaluate(solved, "mock-run-1")
    assert r.n_common > 0
    assert len({s.n_fixes for s in r.common.values()}) == 1  # same uplinks for every solver
    assert r.solvers["wls"].p_fix == pytest.approx(r.solvers["wls"].n_fixes / r.n_transmissions)


def test_truth_modes_differ_by_the_gps_noise(solved):
    payload = evaluation.evaluate(solved, "mock-run-1", truth="payload").solvers["wls"]
    truth = evaluation.evaluate(solved, "mock-run-1", truth="mock").solvers["wls"]
    assert payload.n_fixes == truth.n_fixes
    assert payload.median_m != truth.median_m
    assert abs(payload.median_m - truth.median_m) < 15  # GPS noise is a few metres


def test_error_by_position_and_cdf(solved):
    s = evaluation.evaluate(solved, "mock-run-1", cell_m=5_000.0).solvers["wls"]
    assert sum(c["n"] for c in s.by_position) == s.n_fixes
    x, p = evaluation.cdf(s.errors_m)
    assert p[-1] == 1.0 and np.all(np.diff(x) >= 0) and np.all(np.diff(p) > 0)


def test_report_text_and_json(solved):
    r = evaluation.evaluate(solved, "mock-run-1")
    text = evaluation.format_report(r)
    assert "median m" in text and "wls" in text and "p(at least 3 gateways" in text
    json.dumps(evaluation.report_to_dict(r))


def test_cli_end_to_end(tmp_path, capsys):
    path = str(tmp_path / "x.sqlite")
    assert cli.main(["mock", "--db", path, "--interval-s", "60", "--sigma-ns", "50"]) == 0
    assert cli.main(["solve", "--db", path, "--run", "mock-run-1", "--sigma-ns", "50"]) == 0
    assert cli.main(["solve", "--db", path, "--run", "mock-run-1", "--solver", "wls", "--consensus"]) == 0
    capsys.readouterr()
    assert cli.main(["evaluate", "--db", path, "--run", "mock-run-1", "--json"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert {"wls", "consensus(wls)", "centroid"} <= set(out["solvers"])


def test_cli_end_to_end_on_postgres():
    conn = open_db("postgres")  # skips when no server is reachable
    schema = conn.schema
    try:
        base = ["--db", PG_URL, "--schema", schema]
        assert cli.main(["mock", *base, "--interval-s", "60", "--sigma-ns", "50"]) == 0
        assert cli.main(["solve", *base, "--run", "mock-run-1", "--solver", "wls", "--sigma-ns", "50"]) == 0
        assert cli.main(["evaluate", *base, "--run", "mock-run-1", "--json"]) == 0
    finally:
        close_db(conn)


def test_plots_are_written(solved, tmp_path):
    pytest.importorskip("matplotlib")
    r = evaluation.evaluate(solved, "mock-run-1")
    evaluation.plot_cdf(r, tmp_path / "cdf.png")
    evaluation.plot_error_map(r, "wls", tmp_path / "map.png")
    assert (tmp_path / "cdf.png").stat().st_size > 1000 and (tmp_path / "map.png").stat().st_size > 1000
