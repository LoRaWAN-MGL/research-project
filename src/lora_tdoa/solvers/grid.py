"""Grid-search maximum likelihood, coarse to fine.

Global and independent of any starting point. The coarse grid covers the gateways plus a margin;
the best local minima are refined by repeatedly zooming in. If a window's best node lies on its
edge, the window moves instead of shrinking, so the search cannot stall short of a minimum.
It also reports whether a second, distinct minimum fits almost as well (ambiguity).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
from scipy.ndimage import minimum_filter

from .core import Problem, finish, prepare, too_few
from .types import Fix, Observation, SolverConfig

AMBIGUITY_DCOST = 4.0  # second minimum within this chi-square distance counts as ambiguous


@dataclass
class GridML:
    name: str = "grid_ml"
    version: str = "1"
    step_m: float = 1.0  # final grid step
    margin_frac: float = 0.5  # search area margin as a fraction of the gateway span
    margin_min_m: float = 10_000.0
    coarse_cells: int = 200
    n_candidates: int = 6
    zoom: int = 4

    def params(self) -> dict[str, Any]:
        return {k: getattr(self, k) for k in
                ("step_m", "margin_frac", "margin_min_m", "coarse_cells", "n_candidates", "zoom")}

    # ----- building blocks, also used by the NLLS solver for starting points -----

    def coarse_search(self, problem: Problem) -> tuple[list[tuple[float, float, float]], float, bool]:
        """Return (candidates sorted by cost as (east, north, cost), coarse step, best_on_edge)."""
        ge, gn = problem.g[:, 0], problem.g[:, 1]
        span = max(np.ptp(ge), np.ptp(gn), 1.0)
        m = max(self.margin_min_m, self.margin_frac * span)
        e0, e1, n0, n1 = ge.min() - m, ge.max() + m, gn.min() - m, gn.max() + m
        step = max(e1 - e0, n1 - n0) / self.coarse_cells
        es = np.arange(e0, e1 + step, step)
        ns = np.arange(n0, n1 + step, step)
        ee, nn = np.meshgrid(es, ns, indexing="ij")
        cost = np.concatenate([
            problem.cost_at(ee.ravel()[i:i + 20_000], nn.ravel()[i:i + 20_000])
            for i in range(0, ee.size, 20_000)
        ]).reshape(ee.shape)
        is_min = cost == minimum_filter(cost, size=3, mode="nearest")
        ii, jj = np.nonzero(is_min)
        order = np.argsort(cost[ii, jj])[: self.n_candidates]
        cands = [(float(ee[ii[k], jj[k]]), float(nn[ii[k], jj[k]]), float(cost[ii[k], jj[k]]))
                 for k in order]
        bi, bj = np.unravel_index(np.argmin(cost), cost.shape)
        on_edge = bi in (0, cost.shape[0] - 1) or bj in (0, cost.shape[1] - 1)
        return cands, float(step), bool(on_edge)

    def refine(self, problem: Problem, e: float, n: float, step: float) -> tuple[float, float, float]:
        s = step
        cost = float(problem.cost_at(e, n))
        while s > self.step_m:
            sub = s / self.zoom
            offs = np.arange(-2 * self.zoom, 2 * self.zoom + 1) * sub
            for _ in range(200):
                ee, nn = np.meshgrid(e + offs, n + offs, indexing="ij")
                c = problem.cost_at(ee.ravel(), nn.ravel()).reshape(ee.shape)
                i, j = np.unravel_index(np.argmin(c), c.shape)
                new_e, new_n, cost = float(ee[i, j]), float(nn[i, j]), float(c[i, j])
                moved = (new_e, new_n) != (e, n)
                e, n = new_e, new_n
                on_edge = i in (0, c.shape[0] - 1) or j in (0, c.shape[1] - 1)
                if not (on_edge and moved):
                    break
            s = sub
        return e, n, cost

    # ----- solver interface -----

    def solve(self, observations: list[Observation], cfg: SolverConfig) -> Fix:
        if (early := too_few(len(observations), cfg)) is not None:
            return early
        problem = prepare(observations, cfg)
        cands, step, on_edge = self.coarse_search(problem)
        refined = sorted((self.refine(problem, e, n, step) for e, n, _ in cands), key=lambda t: t[2])
        best = refined[0]
        sep_min = max(20.0 * self.step_m, 3.0 * problem.sigma_base_m)
        second = next((r for r in refined[1:] if np.hypot(r[0] - best[0], r[1] - best[1]) > sep_min), None)
        extra: dict[str, Any] = {"best_on_search_boundary": on_edge, "ambiguous": False}
        if second is not None:
            dcost = second[2] - best[2]
            extra.update(second_east_m=second[0], second_north_m=second[1], second_dcost=dcost,
                         ambiguous=bool(dcost < AMBIGUITY_DCOST))
        return finish(problem, best[0], best[1], len(observations),
                      converged=not on_edge, extra=extra,
                      message="best node on search boundary" if on_edge else "")
