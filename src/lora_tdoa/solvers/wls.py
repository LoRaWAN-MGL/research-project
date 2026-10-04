"""Weighted nonlinear least squares (Foy-style Gauss-Newton), via scipy.optimize.least_squares.

This is the maximum-likelihood estimator for Gaussian timing noise. Residuals are whitened with
the full covariance of the reference-differenced measurements, so the result does not depend on
the reference gateway. The cost surface has several local minima when geometry is poor, so the
solver starts from the Chan-Ho solution, the gateway centroid and the best coarse-grid minima and
keeps the best result.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
from scipy.optimize import least_squares

from .chan import ChanHo
from .core import finish, prepare, too_few
from .grid import AMBIGUITY_DCOST, GridML
from .types import Fix, Observation, SolverConfig


@dataclass
class WLS:
    name: str = "wls"
    version: str = "1"
    loss: str = "linear"  # 'linear', 'soft_l1', 'huber', 'cauchy', 'arctan'
    f_scale: float = 2.0  # inlier margin in whitened (sigma) units, ignored for 'linear'
    grid_starts: int = 3
    max_nfev: int = 200

    def params(self) -> dict[str, Any]:
        return {"loss": self.loss, "f_scale": self.f_scale, "grid_starts": self.grid_starts,
                "max_nfev": self.max_nfev}

    def solve(self, observations: list[Observation], cfg: SolverConfig) -> Fix:
        if (early := too_few(len(observations), cfg)) is not None:
            return early
        problem = prepare(observations, cfg)
        starts = [tuple(problem.g[:, :2].mean(axis=0))]
        chan = ChanHo().solve(observations, cfg)
        if chan.status == "ok" and np.isfinite(chan.east_m) and np.isfinite(chan.north_m):
            starts.append((chan.east_m, chan.north_m))
        starts += [(e, n) for e, n, _ in GridML().coarse_search(problem)[0][: self.grid_starts]]

        method = "lm" if self.loss == "linear" else "trf"
        results = []
        for s in starts:
            res = least_squares(
                problem.whitened_residual, np.array(s, dtype=float), jac=problem.whitened_jacobian,
                method=method, loss=self.loss, f_scale=self.f_scale, xtol=1e-12, ftol=1e-12,
                gtol=1e-12, max_nfev=self.max_nfev,
            )
            if np.all(np.isfinite(res.x)):
                results.append((float(res.cost), res.x, bool(res.success)))
        # the unconstrained optimum can run away to infinity when geometry is poor and noise high;
        # prefer the best result inside the plausible area, and let finish() flag it if none is
        inside = [r for r in results if problem.inside(*r[1])]
        results = inside or results
        if not results:
            return Fix(status="no_convergence", n_available=len(observations),
                       message="no start converged")
        results.sort(key=lambda t: t[0])
        chi2 = [float(problem.cost_at(*r[1])) for r in results]  # plain chi-square, loss independent
        centre = problem.g[:, :2].mean(axis=0)
        # solutions within AMBIGUITY_DCOST of the best fit equally well; take the one nearest the
        # gateway centroid (a vessel is more likely inside the gateway area than far outside it)
        pool = [r for r, c in zip(results, chi2) if c <= min(chi2) + AMBIGUITY_DCOST]
        cost, x, ok = min(pool, key=lambda r: np.hypot(r[1][0] - centre[0], r[1][1] - centre[1]))
        sep = max(20.0, 3.0 * problem.sigma_base_m)
        rivals = [r for r in pool if np.hypot(*(r[1] - x)) > sep]
        extra: dict[str, Any] = {"n_starts": len(starts), "ambiguous": bool(rivals), "loss": self.loss}
        if rivals:
            alt = rivals[0]
            extra.update(second_east_m=float(alt[1][0]), second_north_m=float(alt[1][1]),
                         second_dcost=float(problem.cost_at(*alt[1]) - problem.cost_at(*x)))
        return finish(problem, float(x[0]), float(x[1]), len(observations), converged=ok, extra=extra)
