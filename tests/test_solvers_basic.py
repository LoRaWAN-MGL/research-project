import numpy as np
import pytest
from helpers import COAST_GATEWAYS, T0, config, error_m, make_observations

from lora_tdoa.solvers.centroid import Centroid
from lora_tdoa.solvers.grid import GridML

TRUTH = (2_000.0, 3_000.0)


def test_grid_recovers_noise_free_position():
    fix = GridML().solve(make_observations(TRUTH), config())
    assert fix.status == "ok" and fix.converged
    assert error_m(fix, TRUTH) < 1.5
    assert fix.n_used == 6 and fix.rms_residual_ns is not None and fix.rms_residual_ns < 2.0


def test_grid_with_exactly_three_gateways():
    obs = make_observations(TRUTH, gateways=[COAST_GATEWAYS[0], COAST_GATEWAYS[4], COAST_GATEWAYS[2]])
    fix = GridML().solve(obs, config())
    assert fix.status == "ok" and error_m(fix, TRUTH) < 1.5
    assert fix.rms_residual_ns is None  # no redundancy with 3 gateways


@pytest.mark.parametrize("n", [0, 1, 2])
def test_fewer_than_three_gateways_gives_no_fix(n):
    fix = GridML().solve(make_observations(TRUTH)[:n], config())
    assert fix.status == "too_few_gateways" and fix.east_m is None and fix.n_available == n


def test_reference_choice_does_not_change_the_ml_answer():
    obs = make_observations(TRUTH, sigma_ns=50.0, rng=np.random.default_rng(3))
    fixes = [GridML().solve(obs, config(reference=gid)) for gid, _ in COAST_GATEWAYS]
    for f in fixes[1:]:
        assert np.hypot(f.east_m - fixes[0].east_m, f.north_m - fixes[0].north_m) < 3.0


def test_arrival_times_wrapping_a_second_boundary_still_work():
    # Sub-second timestamps only, with some gateways just before and some just after a second.
    base = T0 - (T0 % 1_000_000_000) + 1_000_000_000 - 70_000
    obs = make_observations(TRUTH, tx_ns=base)
    obs = [type(o)(**{**o.__dict__, "arrival_ns": o.arrival_ns % 1_000_000_000}) for o in obs]
    values = [o.arrival_ns for o in obs]
    assert min(values) < 100_000 and max(values) > 999_000_000  # the wrap really happens
    assert error_m(GridML().solve(obs, config()), TRUTH) < 1.5


def test_collinear_gateways_have_huge_hdop_and_mirror_ambiguity():
    line = [(f"l{i}", (0.0, y, 20.0)) for i, y in enumerate((-20_000.0, -5_000.0, 10_000.0, 25_000.0))]
    good = GridML().solve(make_observations(TRUTH), config())
    bad = GridML().solve(make_observations((20_000.0, 3_000.0), gateways=line), config())
    assert bad.extra["ambiguous"]  # the mirror image across the gateway line fits equally well
    assert bad.hdop > 3 * good.hdop
    on_axis = GridML().solve(make_observations((0.0, 3_000.0), gateways=line), config())
    assert on_axis.hdop > 100  # node on the gateway line: almost no information across it


def test_node_outside_the_search_area_is_flagged_not_converged():
    line = [(f"l{i}", (0.0, y, 20.0)) for i, y in enumerate((-20_000.0, -5_000.0, 10_000.0, 25_000.0))]
    fix = GridML().solve(make_observations((60_000.0, 3_000.0), gateways=line), config())
    assert fix.status == "no_convergence" and fix.extra["best_on_search_boundary"]


def test_gateway_calibration_correction_is_applied():
    obs = make_observations(TRUTH, bias_ns={"gw3": 3_000})  # +3 us would be about 900 m
    biased = GridML().solve(obs, config())
    fixed_obs = [type(o)(**{**o.__dict__, "correction_ns": 3_000.0 if o.gateway_id == "gw3" else 0.0})
                 for o in obs]
    fixed = GridML().solve(fixed_obs, config())
    assert error_m(biased, TRUTH) > 50 and error_m(fixed, TRUTH) < 1.5


def test_centroid_baseline():
    fix = Centroid().solve(make_observations(TRUTH), config())
    assert fix.status == "ok" and abs(fix.east_m) < 2_000 and fix.n_used == 6
    assert Centroid().solve([], config()).status == "too_few_gateways"
    # a single gateway is enough for the centroid, unlike TDoA
    assert Centroid().solve(make_observations(TRUTH)[:1], config()).status == "ok"
