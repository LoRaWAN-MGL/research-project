"""Gateway-subset consensus around any base solver.

Solve with all gateways. If every gateway is consistent with the solution (residual within
k_sigma of its expected noise), return it. Otherwise try dropping gateways, largest subsets first,
and keep the subset solution that is consistent with the most gateways. The final fix is the base
solver run on the consensus set.

With 4 gateways there is only one degree of freedom: an inconsistency can be detected but not
attributed to a gateway, so the fix is rejected. Identifying a bad gateway needs 5 or more.
"""

from __future__ import annotations

from dataclasses import dataclass
from itertools import combinations
from typing import Any

import numpy as np

from .core import residuals_all_ns, sigma_ns_for
from .types import Fix, Observation, Solver, SolverConfig


@dataclass
class Consensus:
    base: Solver
    k_sigma: float = 3.0
    max_drop: int = 2
    version: str = "1"

    @property
    def name(self) -> str:
        return f"consensus({self.base.name})"

    def params(self) -> dict[str, Any]:
        return {"base": self.base.name, "base_params": self.base.params(),
                "k_sigma": self.k_sigma, "max_drop": self.max_drop}

    def _inliers(self, obs: list[Observation], cfg: SolverConfig, fix: Fix) -> list[str]:
        res = residuals_all_ns(obs, cfg, fix.reference_id, fix.east_m, fix.north_m)
        sig = {o.gateway_id: sigma_ns_for(o, cfg) for o in obs}
        sref = sig[fix.reference_id]
        return [gid for gid, r in res.items()
                if gid == fix.reference_id or abs(r) <= self.k_sigma * np.hypot(sig[gid], sref)]

    def solve(self, observations: list[Observation], cfg: SolverConfig) -> Fix:
        n = len(observations)
        full = self.base.solve(observations, cfg)
        full.extra["consensus"] = {"excluded": [], "tested": 1}
        if full.status != "ok" or n < 4:
            return full  # nothing to test with 3 gateways, or the base solver failed
        inl = self._inliers(observations, cfg, full)
        if len(inl) == n:
            return full
        if n == 4:
            full.status = "rejected"
            full.message = "inconsistent with 4 gateways, cause cannot be identified"
            full.extra["consensus"]["inconsistent"] = True
            return full

        best: tuple[int, float, list[str]] | None = None
        tested = 1
        for drop in range(1, min(self.max_drop, n - 3) + 1):
            for keep in combinations(range(n), n - drop):
                subset = [observations[i] for i in keep]
                sub = self.base.solve(subset, cfg)
                tested += 1
                if sub.status != "ok":
                    continue
                inliers = self._inliers(observations, cfg, sub)
                key = (len(inliers), -(sub.cost or 0.0), inliers)
                if best is None or key[:2] > best[:2]:
                    best = key
            if best is not None and best[0] >= n - drop:
                break  # a subset with this many gateways is fully consistent, stop searching
        if best is None or best[0] < 3:
            full.status = "rejected"
            full.message = "no consistent subset"
            full.extra["consensus"]["tested"] = tested
            return full
        chosen = [o for o in observations if o.gateway_id in best[2]]
        fix = self.base.solve(chosen, cfg)
        fix.n_available = n
        excluded = [o.gateway_id for o in observations if o.gateway_id not in best[2]]
        fix.extra["consensus"] = {"excluded": excluded, "tested": tested}
        return fix
