import numpy as np
import pytest
from helpers import COAST_GATEWAYS, config, error_m, make_observations

from lora_tdoa.solvers.chan import ChanHo
from lora_tdoa.solvers.grid import GridML
from lora_tdoa.solvers.wls import WLS

TRUTH = (2_000.0, 3_000.0)
SOLVERS = [ChanHo(), WLS(), GridML()]


@pytest.mark.parametrize("solver", SOLVERS, ids=lambda s: s.name)
def test_noise_free_recovery(solver):
    fix = solver.solve(make_observations(TRUTH), config())
    assert fix.status == "ok"
    assert error_m(fix, TRUTH) < (1.5 if solver.name == "grid_ml" else 1.0)


@pytest.mark.parametrize("solver", SOLVERS, ids=lambda s: s.name)
@pytest.mark.parametrize("truth", [(-8_000.0, -12_000.0), (9_000.0, 15_000.0), (0.0, 0.0)])
def test_noise_free_recovery_at_other_positions(solver, truth):
    fix = solver.solve(make_observations(truth), config())
    assert fix.status == "ok" and error_m(fix, truth) < (1.5 if solver.name == "grid_ml" else 1.5)


@pytest.mark.parametrize("solver", [ChanHo(), WLS()], ids=lambda s: s.name)
def test_three_gateways_noise_free(solver):
    obs = make_observations(TRUTH, gateways=[COAST_GATEWAYS[0], COAST_GATEWAYS[4], COAST_GATEWAYS[2]])
    fix = solver.solve(obs, config())
    assert fix.status == "ok" and error_m(fix, TRUTH) < 1.0 and fix.rms_residual_ns is None


@pytest.mark.parametrize("solver", SOLVERS, ids=lambda s: s.name)
def test_two_gateways_gives_no_fix(solver):
    fix = solver.solve(make_observations(TRUTH)[:2], config())
    assert fix.status == "too_few_gateways"


def _median_error(solver, sigma_ns, trials=40, seed=1):
    rng = np.random.default_rng(seed)
    errs = [error_m(solver.solve(make_observations(TRUTH, sigma_ns=sigma_ns, rng=rng),
                                 config(sigma_ns=max(sigma_ns, 1.0))), TRUTH) for _ in range(trials)]
    return float(np.median(errs))


@pytest.mark.parametrize("solver", [WLS(), ChanHo()], ids=lambda s: s.name)
def test_error_grows_with_timing_noise(solver):
    e10, e100, e1000 = (_median_error(solver, s) for s in (10.0, 100.0, 1000.0))
    assert e10 < e100 < e1000
    assert e100 / e10 > 3.0 and e1000 / e100 > 3.0  # roughly proportional to sigma


def test_wls_error_matches_its_own_uncertainty():
    rng = np.random.default_rng(7)
    errs, sig = [], []
    for _ in range(300):
        fix = WLS().solve(make_observations(TRUTH, sigma_ns=100.0, rng=rng), config(sigma_ns=100.0))
        errs.append(error_m(fix, TRUTH))
        sig.append(np.hypot(fix.sigma_major_m, fix.sigma_minor_m))
    # RMS error should be close to sqrt(sigma_major^2 + sigma_minor^2)
    assert np.sqrt(np.mean(np.square(errs))) == pytest.approx(np.mean(sig), rel=0.25)


def test_chan_and_wls_agree_at_low_noise():
    obs = make_observations(TRUTH, sigma_ns=5.0, rng=np.random.default_rng(2))
    a, b = ChanHo().solve(obs, config(sigma_ns=5.0)), WLS().solve(obs, config(sigma_ns=5.0))
    assert np.hypot(a.east_m - b.east_m, a.north_m - b.north_m) < 5.0


def test_wls_is_independent_of_the_reference_gateway():
    obs = make_observations(TRUTH, sigma_ns=80.0, rng=np.random.default_rng(5))
    fixes = [WLS().solve(obs, config(sigma_ns=80.0, reference=gid)) for gid, _ in COAST_GATEWAYS]
    for f in fixes[1:]:
        assert np.hypot(f.east_m - fixes[0].east_m, f.north_m - fixes[0].north_m) < 0.01


def test_wls_agrees_with_grid_search():
    obs = make_observations(TRUTH, sigma_ns=100.0, rng=np.random.default_rng(9))
    a, b = WLS().solve(obs, config()), GridML().solve(obs, config())
    assert np.hypot(a.east_m - b.east_m, a.north_m - b.north_m) < 3.0


def test_robust_loss_reduces_the_effect_of_one_outlier():
    obs = make_observations(TRUTH, sigma_ns=20.0, rng=np.random.default_rng(4), bias_ns={"gw4": 4_000})
    plain = WLS().solve(obs, config(sigma_ns=20.0))
    robust = WLS(loss="cauchy", f_scale=3.0).solve(obs, config(sigma_ns=20.0))
    assert error_m(robust, TRUTH) < error_m(plain, TRUTH) / 2


def test_wrong_assumed_node_height_costs_little():
    obs = make_observations(TRUTH, up0=5.0)
    right = WLS().solve(obs, config(node_up_m=5.0))
    wrong = WLS().solve(obs, config(node_up_m=25.0))  # a pole 20 m taller than assumed
    assert error_m(right, TRUTH) < 1.0 and error_m(wrong, TRUTH) < 5.0


def test_snr_weighting_downweights_a_weak_noisy_gateway():
    rng = np.random.default_rng(11)
    errs = {False: [], True: []}
    for _ in range(60):
        obs = make_observations(TRUTH, sigma_ns=30.0, rng=rng)
        # gw6 is weak and much noisier than the rest
        obs = [o if o.gateway_id != "gw6" else type(o)(**{**o.__dict__, "snr_db": -12.0,
               "arrival_ns": o.arrival_ns + int(rng.normal(0, 600))}) for o in obs]
        obs = [o if o.snr_db is not None else type(o)(**{**o.__dict__, "snr_db": 12.0}) for o in obs]
        for w in (False, True):
            errs[w].append(error_m(WLS().solve(obs, config(sigma_ns=30.0, snr_weighting=w)), TRUTH))
    assert np.median(errs[True]) < np.median(errs[False])
