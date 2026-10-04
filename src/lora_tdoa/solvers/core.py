"""The TDoA measurement model shared by every solver.

Unknown: node horizontal position (east, north). Its up coordinate follows the constant-height
surface, so it is not free. Measurements: range differences against one reference gateway.

With independent timing noise sigma_i per gateway, differences against reference r have the
covariance  R = diag(sigma_i^2) + sigma_r^2 * 11^T.  The maximum-likelihood fit weights residuals
with R^-1, which makes the result independent of the reference choice.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.linalg import cholesky, solve_triangular

from .types import C, Fix, Observation, SolverConfig


def wrap_ns(diff_ns: np.ndarray, period_ns: int | None) -> np.ndarray:
    """Wrap integer nanosecond differences into [-period/2, period/2)."""
    if period_ns is None:
        return diff_ns
    half = period_ns // 2
    return (diff_ns + half) % period_ns - half


def sigma_ns_for(obs: Observation, cfg: SolverConfig) -> float:
    if obs.sigma_ns is not None:
        return obs.sigma_ns
    sigma = cfg.sigma_ns
    if cfg.snr_weighting and obs.snr_db is not None and obs.snr_db < cfg.snr_ref_db:
        sigma *= 10.0 ** ((cfg.snr_ref_db - obs.snr_db) / 20.0)
    return sigma


def choose_reference(observations: list[Observation], rule: str) -> int:
    """Index of the reference gateway.

    Rule 'highest_snr': highest SNR; without SNR, the earliest corrected arrival; then the lowest
    gateway id. Any other value is taken as a gateway id (falls back to the rule if absent).
    """
    ids = [o.gateway_id for o in observations]
    if rule in ids:
        return ids.index(rule)
    t0 = min(o.arrival_ns for o in observations)
    key = [
        (-(o.snr_db if o.snr_db is not None else -1e9),
         (o.arrival_ns - t0) - o.correction_ns,
         o.gateway_id)
        for o in observations
    ]
    return int(min(range(len(observations)), key=key.__getitem__))


@dataclass
class Problem:
    """Prepared TDoA problem for one set of observations. Reference gateway is index `ref`."""

    ids: list[str]
    g: np.ndarray  # (N, 3)
    ref: int
    idx: np.ndarray  # indices of the non-reference gateways, shape (N-1,)
    d_m: np.ndarray  # measured range differences r_i - r_ref in metres, shape (N-1,)
    sigma_m: np.ndarray  # per-gateway range sigma, shape (N,)
    lower: np.ndarray  # Cholesky factor of R (metres^2)
    up0: float
    radius: float
    sigma_base_m: float
    box: tuple[float, float, float, float]  # plausible area (east min, east max, north min, north max)

    def inside(self, east: float, north: float) -> bool:
        e0, e1, n0, n1 = self.box
        return bool(e0 <= east <= e1 and n0 <= north <= n1)

    @property
    def n(self) -> int:
        return len(self.ids)

    @property
    def dof(self) -> int:
        return self.n - 3  # N-1 measurements minus 2 unknowns

    def node_point(self, east, north) -> np.ndarray:
        e, n = np.asarray(east, dtype=float), np.asarray(north, dtype=float)
        up = self.up0 - (e * e + n * n) / (2.0 * self.radius)
        return np.stack(np.broadcast_arrays(e, n, up), axis=-1)

    def ranges(self, east, north) -> np.ndarray:
        """Ranges from node point(s) to all gateways, shape (..., N)."""
        p = self.node_point(east, north)
        return np.linalg.norm(p[..., None, :] - self.g, axis=-1)

    def model_d(self, east, north) -> np.ndarray:
        r = self.ranges(east, north)
        return r[..., self.idx] - r[..., [self.ref]]

    def whiten(self, res: np.ndarray) -> np.ndarray:
        """Apply L^-1 along the last axis, so that sum(whitened^2) = res^T R^-1 res."""
        flat = res.reshape(-1, res.shape[-1]).T
        out = solve_triangular(self.lower, flat, lower=True)
        return out.T.reshape(res.shape)

    def whitened_residual(self, x: np.ndarray) -> np.ndarray:
        return self.whiten(self.model_d(x[0], x[1]) - self.d_m)

    def cost_at(self, east, north, lower: np.ndarray | None = None) -> np.ndarray:
        res = self.model_d(east, north) - self.d_m
        if lower is None:
            w = self.whiten(res)
        else:
            flat = res.reshape(-1, res.shape[-1]).T
            w = solve_triangular(lower, flat, lower=True).T.reshape(res.shape)
        return np.sum(w * w, axis=-1)

    def smoothed_lower(self, delta_m: float) -> np.ndarray:
        """Cholesky factor of R + delta^2 I. A cost built on it has valleys about delta wide, so a
        coarse grid cannot step over them."""
        return cholesky(self.lower @ self.lower.T + delta_m**2 * np.eye(self.n - 1), lower=True)

    def jacobian_d(self, x) -> np.ndarray:
        """d(model range differences)/d(east, north), shape (N-1, 2)."""
        e, n = float(x[0]), float(x[1])
        p = self.node_point(e, n)
        diff = p - self.g
        r = np.linalg.norm(diff, axis=1)
        dp = np.array([[1.0, 0.0, -e / self.radius], [0.0, 1.0, -n / self.radius]])
        jr = (diff @ dp.T) / r[:, None]
        return jr[self.idx] - jr[self.ref]

    def whitened_jacobian(self, x) -> np.ndarray:
        return solve_triangular(self.lower, self.jacobian_d(x), lower=True)


def prepare(observations: list[Observation], cfg: SolverConfig) -> Problem:
    """Build the TDoA problem. Time differences are formed in exact integer arithmetic."""
    ref = choose_reference(observations, cfg.reference)
    ids = [o.gateway_id for o in observations]
    g = np.array([o.position for o in observations], dtype=float)
    idx = np.array([i for i in range(len(observations)) if i != ref])
    t = np.array([o.arrival_ns for o in observations], dtype=np.int64)
    diff = wrap_ns(t[idx] - t[ref], cfg.time_wrap_ns).astype(float)
    corr = np.array([o.correction_ns for o in observations], dtype=float)
    d_ns = diff - (corr[idx] - corr[ref])
    sigma_ns = np.array([sigma_ns_for(o, cfg) for o in observations], dtype=float)
    sigma_m = sigma_ns * 1e-9 * C
    cov = np.diag(sigma_m[idx] ** 2) + sigma_m[ref] ** 2
    ge, gn = g[:, 0], g[:, 1]
    margin = max(cfg.area_margin_min_m, cfg.area_margin_frac * max(np.ptp(ge), np.ptp(gn), 1.0))
    return Problem(
        ids=ids, g=g, ref=ref, idx=idx, d_m=d_ns * 1e-9 * C, sigma_m=sigma_m,
        lower=cholesky(cov, lower=True), up0=cfg.node_up_m, radius=cfg.earth_radius_m,
        sigma_base_m=cfg.sigma_ns * 1e-9 * C,
        box=(float(ge.min() - margin), float(ge.max() + margin),
             float(gn.min() - margin), float(gn.max() + margin)),
    )


def too_few(n_available: int, cfg: SolverConfig) -> Fix | None:
    if n_available < cfg.min_gateways:
        return Fix(status="too_few_gateways", n_available=n_available,
                   message=f"{n_available} gateways, need {cfg.min_gateways}")
    return None


def finish(problem: Problem, east: float, north: float, n_available: int, *,
           converged: bool, extra: dict | None = None, message: str = "") -> Fix:
    """Fill the diagnostics for a solution: covariance, DOP, residuals, cost."""
    x = np.array([east, north])
    res_m = problem.model_d(east, north) - problem.d_m
    white = problem.whiten(res_m)
    cost = float(white @ white)
    res_ns = {problem.ids[problem.ref]: 0.0}
    res_ns.update({problem.ids[i]: float(r / C * 1e9) for i, r in zip(problem.idx, res_m)})
    rms = float(np.sqrt(np.mean((res_m / C * 1e9) ** 2))) if problem.dof > 0 else None

    jw = problem.whitened_jacobian(x)
    info = jw.T @ jw
    major = minor = orient = hdop = None
    cond = np.linalg.cond(info)
    if np.isfinite(cond) and cond < 1e12:
        cov = np.linalg.inv(info)
        vals, vecs = np.linalg.eigh(cov)  # ascending
        major, minor = float(np.sqrt(vals[1])), float(np.sqrt(max(vals[0], 0.0)))
        v = vecs[:, 1]  # components (east, north)
        orient = float(np.degrees(np.arctan2(v[0], v[1])) % 180.0)
        hdop = float(np.sqrt(np.trace(cov)) / problem.sigma_base_m)
    else:
        hdop = float("inf")
    base = problem.sigma_base_m
    weights = {problem.ids[i]: float((base / problem.sigma_m[i]) ** 2) for i in range(problem.n)}
    ex = dict(extra or {})
    if not problem.inside(east, north):
        converged, message = False, "solution outside the plausible area"
        ex["outside_area"] = True
    ex["poor_geometry"] = not (np.isfinite(cond) and cond < 1e12)
    if problem.dof > 0:
        ex["reduced_chi2"] = cost / problem.dof
    return Fix(
        status="ok" if converged else "no_convergence",
        east_m=float(east), north_m=float(north), sigma_major_m=major, sigma_minor_m=minor,
        orientation_deg=orient, hdop=hdop, rms_residual_ns=rms, n_available=n_available,
        n_used=problem.n, used=list(problem.ids), residuals_ns=res_ns, weights=weights,
        reference_id=problem.ids[problem.ref], converged=converged, cost=cost, extra=ex,
        message=message,
    )


def residuals_all_ns(observations: list[Observation], cfg: SolverConfig, ref_id: str,
                     east: float, north: float) -> dict[str, float]:
    """Residual of every observation against a solution, using one gateway as the reference.

    Used by the consensus wrapper to test gateways that were not part of a solution.
    """
    problem = prepare(observations, SolverConfig(**{**cfg.to_dict(), "reference": ref_id}))
    res = problem.model_d(east, north) - problem.d_m
    out = {problem.ids[problem.ref]: 0.0}
    out.update({problem.ids[i]: float(r / C * 1e9) for i, r in zip(problem.idx, res)})
    return out
