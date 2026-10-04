import numpy as np
import pytest

from lora_tdoa.geo import LocalFrame, ecef_to_geodetic, geodetic_to_ecef, horizontal_error_m

ORESUND = (55.7, 12.7, 20.0)


def test_geodetic_ecef_round_trip():
    lat, lon, h = ecef_to_geodetic(geodetic_to_ecef(*ORESUND))
    assert (lat, lon, h) == pytest.approx(ORESUND, abs=1e-9)


def test_matches_pyproj():
    pyproj = pytest.importorskip("pyproj")
    t = pyproj.Transformer.from_crs("EPSG:4979", "EPSG:4978", always_xy=True)
    x, y, z = t.transform(12.7, 55.7, 20.0)
    assert geodetic_to_ecef(*ORESUND) == pytest.approx([x, y, z], abs=1e-3)


def test_enu_axes_and_round_trip():
    frame = LocalFrame(*ORESUND)
    north = frame.to_enu(55.8, 12.7, 20.0)
    east = frame.to_enu(55.7, 12.8, 20.0)
    assert north[1] > 10_000 and abs(north[0]) < 1.0  # north point is mostly +n
    assert east[0] > 5_000 and abs(east[1]) < 100  # east point is mostly +e
    lat, lon, h = frame.to_geodetic(frame.to_enu(55.9, 12.9, 33.0))
    assert (lat, lon, h) == pytest.approx((55.9, 12.9, 33.0), abs=1e-9)


def test_chord_distance_is_preserved_by_enu():
    frame = LocalFrame(*ORESUND)
    a, b = (55.4, 12.2, 10.0), (56.0, 13.0, 50.0)
    chord = np.linalg.norm(geodetic_to_ecef(*a) - geodetic_to_ecef(*b))
    assert np.linalg.norm(frame.to_enu(*a) - frame.to_enu(*b)) == pytest.approx(chord, abs=1e-6)


def test_surface_up_matches_true_constant_height_surface():
    frame = LocalFrame(*ORESUND)
    # A point 50 km east at the same ellipsoidal height should sit near surface_up in the frame.
    p = frame.to_enu(55.7, 13.4, 20.0)
    assert float(frame.surface_up(p[0], p[1], 0.0)) == pytest.approx(p[2], abs=1.5)


def test_horizontal_error_is_about_111km_per_degree_of_latitude():
    assert horizontal_error_m(55.0, 12.0, 56.0, 12.0) == pytest.approx(111_300, rel=0.01)
    assert horizontal_error_m(55.7, 12.7, 55.7, 12.7) == pytest.approx(0.0, abs=1e-6)
