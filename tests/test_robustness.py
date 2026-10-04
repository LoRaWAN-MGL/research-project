import numpy as np
from helpers import COAST_GATEWAYS, config, error_m, make_observations

from lora_tdoa import db, evaluation, mock
from lora_tdoa.pipeline import SolveSettings, make_solver, solve_run
from lora_tdoa.solvers.grid import GridML
from lora_tdoa.solvers.wls import WLS

THREE = [COAST_GATEWAYS[0], COAST_GATEWAYS[4], COAST_GATEWAYS[2]]


def test_three_gateways_a_wrong_root_is_always_flagged_ambiguous():
    rng = np.random.default_rng(21)
    wrong = 0
    for _ in range(40):
        truth = (rng.uniform(-9_000, 9_000), rng.uniform(-20_000, 20_000))
        for solver in (GridML(), WLS()):
            fix = solver.solve(make_observations(truth, gateways=THREE), config())
            if error_m(fix, truth) > 5.0:
                wrong += 1
                assert fix.extra["ambiguous"], (solver.name, truth)
    assert wrong < 40  # most roots are right thanks to the centroid tie-break


def test_noisy_four_gateway_fixes_never_run_away():
    rng = np.random.default_rng(8)
    for _ in range(60):
        truth = (rng.uniform(-9_000, 9_000), rng.uniform(-20_000, 20_000))
        obs = make_observations(truth, gateways=COAST_GATEWAYS[:4], sigma_ns=1500.0, rng=rng)
        fix = WLS().solve(obs, config(sigma_ns=1000.0))
        if fix.status == "ok":
            assert error_m(fix, truth) < 60_000
        else:
            assert fix.status == "no_convergence"


def test_evaluation_filters_count_as_no_fix():
    conn = db.connect()
    db.create_schema(conn)
    mock.generate(conn, mock.MockConfig(tx_interval_s=60.0, timing_sigma_ns=300.0))
    solve_run(conn, "mock-run-1", make_solver("wls"), SolveSettings(sigma_ns=300.0))
    all_fixes = evaluation.evaluate(conn, "mock-run-1").solvers["wls"]
    strict = evaluation.evaluate(conn, "mock-run-1", exclude_ambiguous=True, max_hdop=1.5).solvers["wls"]
    assert strict.n_fixes < all_fixes.n_fixes and strict.p_fix < all_fixes.p_fix
    assert strict.median_m <= all_fixes.median_m * 1.2
