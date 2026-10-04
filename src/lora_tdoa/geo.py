"""WGS84 geodesy and a local ENU frame.

The solvers work in a local east-north-up frame centred near the gateways. An ENU frame is a
rotation plus translation of ECEF, so straight-line (chord) distances, which is what radio
timing measures, are exact.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

WGS84_A = 6_378_137.0
WGS84_F = 1.0 / 298.257223563
WGS84_E2 = WGS84_F * (2.0 - WGS84_F)


def geodetic_to_ecef(lat_deg, lon_deg, h_m):
    """Geodetic (degrees, metres) to ECEF metres. Broadcasts; returns array of shape (..., 3)."""
    lat, lon = np.radians(lat_deg), np.radians(lon_deg)
    sl, cl = np.sin(lat), np.cos(lat)
    n = WGS84_A / np.sqrt(1.0 - WGS84_E2 * sl * sl)
    x = (n + h_m) * cl * np.cos(lon)
    y = (n + h_m) * cl * np.sin(lon)
    z = (n * (1.0 - WGS84_E2) + h_m) * sl
    return np.stack(np.broadcast_arrays(x, y, z), axis=-1)


def ecef_to_geodetic(xyz):
    """ECEF metres to (lat_deg, lon_deg, h_m). Iterative, converges to well below 1 mm."""
    xyz = np.asarray(xyz, dtype=float)
    x, y, z = xyz[..., 0], xyz[..., 1], xyz[..., 2]
    lon = np.arctan2(y, x)
    p = np.hypot(x, y)
    lat = np.arctan2(z, p * (1.0 - WGS84_E2))
    h = np.zeros_like(lat)
    for _ in range(6):
        sl = np.sin(lat)
        n = WGS84_A / np.sqrt(1.0 - WGS84_E2 * sl * sl)
        h = p / np.cos(lat) - n
        lat = np.arctan2(z, p * (1.0 - WGS84_E2 * n / (n + h)))
    return np.degrees(lat), np.degrees(lon), h


def gaussian_radius(lat_deg: float) -> float:
    """Gaussian mean radius of curvature of the ellipsoid at a latitude, in metres."""
    s2 = np.sin(np.radians(lat_deg)) ** 2
    return float(WGS84_A * np.sqrt(1.0 - WGS84_E2) / (1.0 - WGS84_E2 * s2))


@dataclass(frozen=True)
class LocalFrame:
    """East-north-up frame with its origin at (lat0, lon0, h0)."""

    lat0_deg: float
    lon0_deg: float
    h0_m: float

    @property
    def _origin(self) -> np.ndarray:
        return geodetic_to_ecef(self.lat0_deg, self.lon0_deg, self.h0_m)

    @property
    def _rot(self) -> np.ndarray:
        lat, lon = np.radians(self.lat0_deg), np.radians(self.lon0_deg)
        sl, cl, so, co = np.sin(lat), np.cos(lat), np.sin(lon), np.cos(lon)
        return np.array([[-so, co, 0.0], [-sl * co, -sl * so, cl], [cl * co, cl * so, sl]])

    @property
    def radius_m(self) -> float:
        return gaussian_radius(self.lat0_deg) + self.h0_m

    def to_enu(self, lat_deg, lon_deg, h_m) -> np.ndarray:
        """Geodetic to ENU metres, shape (..., 3)."""
        return (geodetic_to_ecef(lat_deg, lon_deg, h_m) - self._origin) @ self._rot.T

    def to_geodetic(self, enu) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """ENU metres to (lat_deg, lon_deg, h_m)."""
        return ecef_to_geodetic(self._origin + np.asarray(enu, dtype=float) @ self._rot)

    def surface_up(self, east, north, up0_m: float):
        """Up coordinate of the surface at constant height up0_m above the frame origin.

        The ENU plane is tangent at the origin, so a constant-height surface falls away from it
        as (e^2 + n^2) / (2 R). The next term is about 3 mm at 50 km.
        """
        return up0_m - (np.asarray(east) ** 2 + np.asarray(north) ** 2) / (2.0 * self.radius_m)

    @classmethod
    def around(cls, lat_deg, lon_deg, h_m) -> "LocalFrame":
        """Frame centred on the mean position of the given points."""
        lat, lon, h = (np.asarray(v, dtype=float) for v in (lat_deg, lon_deg, h_m))
        return cls(float(lat.mean()), float(lon.mean()), float(h.mean()))


def horizontal_error_m(lat_true, lon_true, lat_est, lon_est) -> np.ndarray:
    """Horizontal distance from the true to the estimated point, in the true point's local frame."""
    d = geodetic_to_ecef(lat_est, lon_est, 0.0) - geodetic_to_ecef(lat_true, lon_true, 0.0)
    lat, lon = np.radians(lat_true), np.radians(lon_true)
    east = -np.sin(lon) * d[..., 0] + np.cos(lon) * d[..., 1]
    north = (-np.sin(lat) * np.cos(lon) * d[..., 0] - np.sin(lat) * np.sin(lon) * d[..., 1]
             + np.cos(lat) * d[..., 2])
    return np.hypot(east, north)
