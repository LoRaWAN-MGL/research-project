"""SNR-weighted centroid of the receiving gateways. Evaluation baseline, not a TDoA method."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

from .types import Fix, Observation, SolverConfig


@dataclass
class Centroid:
    name: str = "centroid"
    version: str = "1"
    weighted: bool = True  # weight by received power when SNR is available
    min_gateways: int = 1

    def params(self) -> dict[str, Any]:
        return {"weighted": self.weighted, "min_gateways": self.min_gateways}

    def solve(self, observations: list[Observation], cfg: SolverConfig) -> Fix:
        n = len(observations)
        if n < self.min_gateways or n == 0:
            return Fix(status="too_few_gateways", n_available=n,
                       message=f"{n} gateways, need {max(self.min_gateways, 1)}")
        w = np.ones(n)
        if self.weighted and all(o.snr_db is not None for o in observations):
            snr = np.array([o.snr_db for o in observations], dtype=float)
            w = 10.0 ** ((snr - snr.max()) / 10.0)
        pos = np.array([o.position[:2] for o in observations], dtype=float)
        east, north = (w[:, None] * pos).sum(axis=0) / w.sum()
        return Fix(status="ok", east_m=float(east), north_m=float(north), n_available=n, n_used=n,
                   used=[o.gateway_id for o in observations], converged=True,
                   weights={o.gateway_id: float(x) for o, x in zip(observations, w)})
