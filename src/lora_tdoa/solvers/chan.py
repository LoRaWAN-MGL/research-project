"""Chan and Ho (1994) closed-form two-step weighted least squares, extended to known heights.

Unknowns (x, y, R0) where R0 is the range to the reference gateway. With the node height z0
known, each range difference r_i = R_i - R0 gives one linear equation

    2 (dx_i x + dy_i y + r_i R0) = K_i - K_0 - r_i^2 - 2 z0 dz_i,        K = |g|^2.

Step 1 solves this by weighted least squares (needs 4 or more gateways). Step 2 uses the
constraint R0^2 = (x - x0)^2 + (y - y0)^2 + (z0 - z_ref)^2 to improve the estimate. With exactly
3 gateways the system is underdetermined and the constraint gives a quadratic with up to two
roots (the same situation as Fang's method), so the fix can be ambiguous.

Because the node height follows a curved surface, z0 is updated from the estimate and the
solution repeated a few times.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

from .core import Problem, finish, prepare, too_few
from .types import Fix, Observation, SolverConfig


def _wls(G: np.ndarray, h: np.ndarray, psi: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    wi = np.linalg.inv(psi)
    cov = np.linalg.inv(G.T @ wi @ G)
    return cov @ G.T @ wi @ h, cov


@dataclass
class ChanHo:
    name: str = "chan_ho"
    version: str = "1"
    z_iterations: int = 3

    def params(self) -> dict[str, Any]:
        return {"z_iterations": self.z_iterations}

    def _three_gateways(self, p: Problem, G, h, z0, centroid_xy):
        g0 = p.g[p.ref]
        dz = z0 - g0[2]
        theta_p = np.linalg.lstsq(G, h, rcond=None)[0]
        v = np.cross(G[0], G[1])
        a = v[0] ** 2 + v[1] ** 2 - v[2] ** 2
        ux, uy = theta_p[0] - g0[0], theta_p[1] - g0[1]
        b = 2.0 * (ux * v[0] + uy * v[1] - theta_p[2] * v[2])
        c = ux**2 + uy**2 + dz**2 - theta_p[2] ** 2
        if abs(a) < 1e-12 * max(abs(b), 1.0):
            ts = [] if b == 0 else [-c / b]
        else:
            disc = b * b - 4 * a * c
            ts = [] if disc < 0 else [(-b + s * np.sqrt(disc)) / (2 * a) for s in (1.0, -1.0)]
        sols = [theta_p + t * v for t in ts if (theta_p[2] + t * v[2]) > 0]
        if not sols:
            return None, False
        sols.sort(key=lambda s: np.hypot(s[0] - centroid_xy[0], s[1] - centroid_xy[1]))
        ambiguous = len(sols) == 2 and np.hypot(*(sols[0][:2] - sols[1][:2])) > 100.0
        return sols[0][:2], ambiguous

    def solve(self, observations: list[Observation], cfg: SolverConfig) -> Fix:
        if (early := too_few(len(observations), cfg)) is not None:
            return early
        p = prepare(observations, cfg)
        g0, gi, r = p.g[p.ref], p.g[p.idx], p.d_m
        dg = gi - g0
        k0, ki = g0 @ g0, np.einsum("ij,ij->i", gi, gi)
        q = p.lower @ p.lower.T
        centroid = p.g[:, :2].mean(axis=0)
        z0 = p.up0
        xy: np.ndarray | None = centroid.copy()
        ambiguous = False
        try:
            for _ in range(self.z_iterations):
                h = ki - k0 - r**2 - 2.0 * z0 * dg[:, 2]
                G = 2.0 * np.column_stack([dg[:, 0], dg[:, 1], r])
                if len(r) == 2:
                    xy, ambiguous = self._three_gateways(p, G, h, z0, centroid)
                    if xy is None:
                        return Fix(status="no_convergence", n_available=len(observations),
                                   message="no valid root for 3 gateways")
                else:
                    theta, _ = _wls(G, h, 4.0 * q)  # first pass, B = I
                    pt = np.array([theta[0], theta[1], z0])
                    b1 = np.diag(np.linalg.norm(pt - gi, axis=1))
                    theta, cov = _wls(G, h, 4.0 * b1 @ q @ b1)
                    dz = z0 - g0[2]
                    a = theta - np.array([g0[0], g0[1], 0.0])
                    h2 = np.array([a[0] ** 2, a[1] ** 2, a[2] ** 2 - dz**2])
                    g2 = np.array([[1.0, 0.0], [0.0, 1.0], [1.0, 1.0]])
                    b2 = np.diag(a)
                    z2, _ = _wls(g2, h2, 4.0 * b2 @ cov @ b2)
                    xy = g0[:2] + np.sign(a[:2]) * np.sqrt(np.maximum(z2, 0.0))
                z0 = p.up0 - (xy[0] ** 2 + xy[1] ** 2) / (2.0 * p.radius)
        except np.linalg.LinAlgError:
            return Fix(status="error", n_available=len(observations), message="singular system")
        if xy is None or not np.all(np.isfinite(xy)) or np.hypot(*xy) > 1e7:
            return Fix(status="no_convergence", n_available=len(observations), message="non-finite")
        return finish(p, float(xy[0]), float(xy[1]), len(observations), converged=True,
                      extra={"ambiguous": bool(ambiguous)})
