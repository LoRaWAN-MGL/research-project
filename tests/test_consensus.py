import numpy as np
from helpers import COAST_GATEWAYS, config, error_m, make_observations

from lora_tdoa.solvers.consensus import Consensus
from lora_tdoa.solvers.wls import WLS

TRUTH = (2_000.0, 3_000.0)


def test_clean_data_passes_through_unchanged():
    obs = make_observations(TRUTH, sigma_ns=30.0, rng=np.random.default_rng(1))
    fix = Consensus(WLS()).solve(obs, config(sigma_ns=30.0))
    assert fix.status == "ok" and fix.extra["consensus"]["excluded"] == []


def test_one_late_gateway_is_identified_and_excluded():
    obs = make_observations(TRUTH, sigma_ns=30.0, rng=np.random.default_rng(2), bias_ns={"gw5": 3_000})
    cfg = config(sigma_ns=30.0)
    plain, robust = WLS().solve(obs, cfg), Consensus(WLS()).solve(obs, cfg)
    assert robust.status == "ok" and robust.extra["consensus"]["excluded"] == ["gw5"]
    assert error_m(robust, TRUTH) < 100 < error_m(plain, TRUTH)
    assert robust.n_available == 6 and robust.n_used == 5


def test_two_outliers_with_six_gateways():
    obs = make_observations(TRUTH, sigma_ns=30.0, rng=np.random.default_rng(3),
                            bias_ns={"gw2": 2_500, "gw6": 4_000})
    fix = Consensus(WLS()).solve(obs, config(sigma_ns=30.0))
    assert fix.status == "ok" and sorted(fix.extra["consensus"]["excluded"]) == ["gw2", "gw6"]
    assert error_m(fix, TRUTH) < 100


def test_four_gateways_inconsistency_is_rejected_not_guessed():
    obs = make_observations(TRUTH, gateways=COAST_GATEWAYS[:4], bias_ns={"gw3": 3_000})
    fix = Consensus(WLS()).solve(obs, config(sigma_ns=30.0))
    assert fix.status == "rejected"


def test_three_gateways_cannot_be_checked():
    obs = make_observations(TRUTH, gateways=COAST_GATEWAYS[:3], bias_ns={"gw3": 3_000})
    fix = Consensus(WLS()).solve(obs, config(sigma_ns=30.0))
    assert fix.status == "ok"  # no redundancy, so nothing can be rejected


def test_too_few_gateways_passes_through():
    assert Consensus(WLS()).solve(make_observations(TRUTH)[:2], config()).status == "too_few_gateways"
