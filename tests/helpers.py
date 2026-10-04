"""Synthetic scenarios for solver tests, built straight in an ENU frame."""

import numpy as np

from lora_tdoa.solvers import C, Observation, SolverConfig

T0 = 1_790_000_000_000_000_000  # an absolute time near 2026 in Unix nanoseconds
RADIUS = 6_371_000.0

# Two coasts of a strait about 30 km wide, three gateways each (east, north, up in metres).
COAST_GATEWAYS = [
    ("gw1", (-15_000.0, -25_000.0, 30.0)),
    ("gw2", (-16_000.0, 0.0, 35.0)),
    ("gw3", (-14_000.0, 25_000.0, 25.0)),
    ("gw4", (15_000.0, -22_000.0, 40.0)),
    ("gw5", (16_000.0, 3_000.0, 30.0)),
    ("gw6", (14_000.0, 27_000.0, 45.0)),
]


def node_point(east, north, up0=5.0):
    return np.array([east, north, up0 - (east**2 + north**2) / (2 * RADIUS)])


def make_observations(truth=(2_000.0, 3_000.0), gateways=COAST_GATEWAYS, sigma_ns=0.0, up0=5.0,
                      rng=None, tx_ns=T0, bias_ns=None, snr=None):
    p = node_point(*truth, up0=up0)
    rng = rng or np.random.default_rng(0)
    obs = []
    for gid, pos in gateways:
        pos = np.array(pos, dtype=float)
        delay_ns = float(np.linalg.norm(p - pos)) / C * 1e9
        noise = rng.normal(0.0, sigma_ns) if sigma_ns > 0 else 0.0
        extra = (bias_ns or {}).get(gid, 0.0)
        obs.append(Observation(gid, pos, tx_ns + round(delay_ns + noise + extra),
                               snr_db=(snr or {}).get(gid)))
    return obs


def config(**kw):
    kw.setdefault("node_up_m", 5.0)
    kw.setdefault("earth_radius_m", RADIUS)
    return SolverConfig(**kw)


def error_m(fix, truth):
    return float(np.hypot(fix.east_m - truth[0], fix.north_m - truth[1]))
