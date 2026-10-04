"""Inputs and outputs shared by all solvers. No database or file access in this package."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Literal, Protocol

import numpy as np

C = 299_792_458.0  # speed of light, m/s

Status = Literal["ok", "too_few_gateways", "no_convergence", "rejected", "error"]


@dataclass(frozen=True)
class Observation:
    """One gateway's reception of one uplink, in a local ENU frame.

    arrival_ns is an integer number of nanoseconds on an epoch shared by all gateways. Only
    differences between gateways are used, so the epoch itself does not matter.
    """

    gateway_id: str
    position: np.ndarray  # shape (3,), ENU metres
    arrival_ns: int
    snr_db: float | None = None
    correction_ns: float = 0.0  # cable delay plus calibration offset, subtracted from arrival
    sigma_ns: float | None = None  # per-gateway timing noise override


@dataclass(frozen=True)
class SolverConfig:
    """Settings common to all solvers. Heights are in the frame's up direction."""

    node_up_m: float = 0.0  # node height above the frame origin height
    earth_radius_m: float = 6_371_000.0  # curvature of the constant-height surface
    sigma_ns: float = 100.0  # timing noise of one gateway (1 sigma)
    snr_weighting: bool = False  # inflate sigma for gateways below snr_ref_db
    snr_ref_db: float = 10.0
    reference: str = "highest_snr"  # 'highest_snr' or a gateway id
    min_gateways: int = 3
    area_margin_frac: float = 0.5  # plausible area: gateway bounding box plus this fraction of its span
    area_margin_min_m: float = 10_000.0  # ... but at least this much on each side
    time_wrap_ns: int | None = 1_000_000_000  # difference arrival times modulo this, None to disable

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class Fix:
    """Result of one solve. Positions are ENU metres in the frame of the observations."""

    status: Status
    east_m: float | None = None
    north_m: float | None = None
    sigma_major_m: float | None = None
    sigma_minor_m: float | None = None
    orientation_deg: float | None = None  # major axis, clockwise from north
    hdop: float | None = None  # position sigma divided by the range sigma of one gateway
    rms_residual_ns: float | None = None  # None when there is no redundancy (3 gateways)
    n_available: int = 0
    n_used: int = 0
    used: list[str] = field(default_factory=list)
    residuals_ns: dict[str, float] = field(default_factory=dict)
    weights: dict[str, float] = field(default_factory=dict)
    reference_id: str | None = None
    converged: bool | None = None
    cost: float | None = None  # weighted sum of squared residuals (chi-square if the model holds)
    extra: dict[str, Any] = field(default_factory=dict)
    message: str = ""


class Solver(Protocol):
    name: str
    version: str

    def params(self) -> dict[str, Any]: ...

    def solve(self, observations: list[Observation], cfg: SolverConfig) -> Fix: ...
