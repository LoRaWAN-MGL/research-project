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
    coarse_cells: int = 200
    n_candidates: int = 6
    zoom: int = 4

    def params(self) -> dict[str, Any]:
        return {k: getattr(self, k) for k in
                ("step_m", "coarse_cells", "n_candidates", "zoom")}

    # ----- building blocks, also used by the NLLS solver for starting points -----

    def coarse_search(self, problem: Problem) -> tuple[list[tuple[float, float, float]], float, bool]:
        """Return (candidates sorted by cost as (east, north, cost), coarse step, best_on_edge)."""
        e0, e1, n0, n1 = problem.box
        step = max(e1 - e0, n1 - n0) / self.coarse_cells
        es = np.arange(e0, e1 + step, step)
        ns = np.arange(n0, n1 + step, step)
        ee, nn = np.meshgrid(es, ns, indexing="ij")
        lower = problem.smoothed_lower(step)  # candidates are scored on a smoothed cost
        cost = np.concatenate([
            problem.cost_at(ee.ravel()[i:i + 20_000], nn.ravel()[i:i + 20_000], lower)
            for i in range(0, ee.size, 20_000)
        ]).reshape(ee.shape)
        is_min = cost == minimum_filter(cost, size=3, mode="nearest")
        ii, jj = np.nonzero(is_min)
        order = np.argsort(cost[ii, jj])[: self.n_candidates]
        cands = [(float(ee[ii[k], jj[k]]), float(nn[ii[k], jj[k]]), float(cost[ii[k], jj[k]]))
                 for k in order]  # refinement below uses the true, unsmoothed cost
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
        centre = problem.g[:, :2].mean(axis=0)
        # minima within AMBIGUITY_DCOST of the best fit equally well; take the one nearest the
        # gateway centroid (a vessel is more likely inside the gateway area than far outside it)
        pool = [r for r in refined if r[2] <= refined[0][2] + AMBIGUITY_DCOST]
        best = min(pool, key=lambda r: np.hypot(r[0] - centre[0], r[1] - centre[1]))
        sep_min = max(20.0, 3.0 * problem.sigma_base_m)
        rivals = [r for r in pool if np.hypot(r[0] - best[0], r[1] - best[1]) > sep_min]
        extra: dict[str, Any] = {"best_on_search_boundary": on_edge, "ambiguous": bool(rivals)}
        if rivals:
            alt = min(rivals, key=lambda r: r[2])
            extra.update(second_east_m=alt[0], second_north_m=alt[1], second_dcost=alt[2] - best[2])
        return finish(problem, best[0], best[1], len(observations),
                      converged=not on_edge, extra=extra,
                      message="best node on search boundary" if on_edge else "")
