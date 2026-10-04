"""Mock data generator: gateways on both Oresund coasts, a vessel track, and a noisy reception model.

Everything here is a placeholder until real gateways and a real campaign exist. Gateway
coordinates are rough guesses near towns on each coast and the track has not been checked against
a sea chart. The output follows db/schema.sql exactly, so solvers and evaluation cannot tell mock
data from field data except through runs.data_source and the mock_truth table.
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import numpy as np

from . import db
from .geo import geodetic_to_ecef
from .models import (Device, Gateway, GatewayCalibration, MockTruth, NodeLogEntry, Reception, Run,
                     Uplink)
from .payload import UplinkPayload, decode, encode
from .solvers.types import C

_NAMESPACE = uuid.UUID("0c5f6b0e-8d54-4b9a-8d6f-52a1c3d0f7aa")


@dataclass
class MockGateway:
    gateway_id: str
    name: str
    latitude_deg: float
    longitude_deg: float
    height_m: float


@dataclass
class TrackLeg:
    kind: str  # 'stationary' or 'transect'
    start: tuple[float, float]  # (lat, lon)
    end: tuple[float, float] | None = None
    duration_s: float | None = None  # stationary
    speed_mps: float | None = None  # transect


def _default_gateways() -> list[MockGateway]:
    # PLACEHOLDER coordinates, three or four per coast.
    raw = [
        ("MOCK-DK-Helsingor", 56.036, 12.614, 30.0),
        ("MOCK-DK-Charlottenlund", 55.750, 12.580, 35.0),
        ("MOCK-DK-Amager", 55.630, 12.650, 25.0),
        ("MOCK-SE-Helsingborg", 56.046, 12.694, 40.0),
        ("MOCK-SE-Landskrona", 55.870, 12.830, 30.0),
        ("MOCK-SE-Malmo", 55.605, 13.000, 45.0),
        ("MOCK-SE-Falsterbo", 55.385, 12.820, 25.0),
    ]
    return [MockGateway(f"00000000000000{i + 1:02x}", n, la, lo, h) for i, (n, la, lo, h) in enumerate(raw)]


def _default_legs() -> list[TrackLeg]:
    # PLACEHOLDER track: stop, cross the strait, stop, run north-west.
    return [
        TrackLeg("stationary", (55.72, 12.68), duration_s=300.0),
        TrackLeg("transect", (55.72, 12.68), (55.72, 12.85), speed_mps=6.0),
        TrackLeg("stationary", (55.72, 12.85), duration_s=300.0),
        TrackLeg("transect", (55.72, 12.85), (55.95, 12.72), speed_mps=6.0),
    ]


@dataclass
class MockConfig:
    run_id: str = "mock-run-1"
    name: str = "mock campaign"
    seed: int = 1
    start_time: str = "2026-06-01 10:00:00"  # UTC
    dev_eui: str = "00000000000000a1"
    node_height_m: float = 5.0
    spreading_factor: int = 9
    tx_power_dbm: float = 14.0
    tx_interval_s: float = 20.0
    # timing
    timing_sigma_ns: float = 100.0
    gateway_bias_sigma_ns: float = 0.0  # static per-gateway bias, drawn once
    write_calibrations: bool = True  # store the true biases as calibration offsets
    outlier_prob: float = 0.0  # per reception, adds a late error
    outlier_min_ns: float = 1_000.0
    outlier_max_ns: float = 5_000.0
    # reception probability falls with distance: p = p_max / (1 + exp((d - d50) / width))
    p_max: float = 0.98
    d50_m: float = 40_000.0
    width_m: float = 8_000.0
    # signal model (rough, for RSSI and SNR columns only)
    path_loss_exponent: float = 3.0
    shadow_sigma_db: float = 3.0
    # node GPS as sent in the payload
    gps_sigma_m: float = 2.5
    gps_alt_sigma_m: float = 5.0
    no_fix_prob: float = 0.0
    gateways: list[MockGateway] = field(default_factory=_default_gateways)
    legs: list[TrackLeg] = field(default_factory=_default_legs)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "MockConfig":
        d = dict(d)
        if "gateways" in d:
            d["gateways"] = [MockGateway(**g) for g in d["gateways"]]
        if "legs" in d:
            d["legs"] = [TrackLeg(**{**leg, "start": tuple(leg["start"]),
                                     "end": tuple(leg["end"]) if leg.get("end") else None})
                         for leg in d["legs"]]
        return cls(**d)


def _iso(ns: int) -> datetime:
    return datetime(1970, 1, 1) + timedelta(microseconds=ns // 1000)


def track_samples(cfg: MockConfig) -> list[tuple[float, float, str]]:
    """(lat, lon, leg kind) at every tx_interval_s along the legs."""
    legs = []
    for leg in cfg.legs:
        if leg.kind == "stationary":
            legs.append((leg, leg.duration_s))
        else:
            d = float(np.linalg.norm(
                geodetic_to_ecef(*leg.end, 0.0) - geodetic_to_ecef(*leg.start, 0.0)))
            legs.append((leg, d / leg.speed_mps))
    total = sum(d for _, d in legs)
    out = []
    for k in range(int(total // cfg.tx_interval_s)):
        t = k * cfg.tx_interval_s
        for leg, dur in legs:
            if t < dur or leg is legs[-1][0]:
                f = 0.0 if leg.kind == "stationary" else min(t / dur, 1.0)
                end = leg.start if leg.end is None else leg.end
                out.append((leg.start[0] + f * (end[0] - leg.start[0]),
                            leg.start[1] + f * (end[1] - leg.start[1]), leg.kind))
                break
            t -= dur
    return out


def generate(conn: sqlite3.Connection, cfg: MockConfig | None = None) -> dict[str, int]:
    """Write one mock run into the database. Returns counts."""
    cfg = cfg or MockConfig()
    rng = np.random.default_rng(cfg.seed)
    start = datetime.fromisoformat(cfg.start_time).replace(tzinfo=UTC)
    t0_ns = int(start.timestamp()) * 1_000_000_000
    interval_ns = round(cfg.tx_interval_s * 1e9)

    db.insert(conn, Run(
        run_id=cfg.run_id, name=cfg.name, data_source="mock", started_at=start.replace(tzinfo=None),
        vessel="mock vessel", spreading_factor=cfg.spreading_factor, tx_power_dbm=cfg.tx_power_dbm,
        adr_enabled=False, node_antenna_height_m=cfg.node_height_m,
        config_json=json.dumps(cfg.to_dict(), default=list), notes="MOCK DATA, placeholder geometry"))
    if conn.execute("SELECT 1 FROM devices WHERE dev_eui = ?", (cfg.dev_eui,)).fetchone() is None:
        db.insert(conn, Device(dev_eui=cfg.dev_eui, name="mock node",
                               hardware="mock (LilyGO T-Beam v1.1 868 MHz)"))
    biases = {}
    for g in cfg.gateways:
        biases[g.gateway_id] = float(rng.normal(0.0, cfg.gateway_bias_sigma_ns)) if cfg.gateway_bias_sigma_ns > 0 else 0.0
        if conn.execute("SELECT 1 FROM gateways WHERE gateway_id = ?", (g.gateway_id,)).fetchone() is None:
            db.insert(conn, Gateway(
                gateway_id=g.gateway_id, name=g.name, latitude_deg=g.latitude_deg,
                longitude_deg=g.longitude_deg, height_m=g.height_m, position_source="placeholder",
                notes="MOCK placeholder position"))
        if cfg.write_calibrations and biases[g.gateway_id] != 0.0:
            db.insert(conn, GatewayCalibration(
                calibration_id=str(uuid.uuid5(_NAMESPACE, f"{cfg.run_id}|{g.gateway_id}")),
                gateway_id=g.gateway_id, valid_from=start.replace(tzinfo=None) - timedelta(days=1),
                calibration_offset_ns=biases[g.gateway_id], method="mock truth"))

    g_ecef = {g.gateway_id: geodetic_to_ecef(g.latitude_deg, g.longitude_deg, g.height_m)
              for g in cfg.gateways}
    n_uplinks = n_receptions = 0
    samples = track_samples(cfg)
    for k, (lat, lon, leg) in enumerate(samples):
        tx_ns = t0_ns + k * interval_ns
        node = geodetic_to_ecef(lat, lon, cfg.node_height_m)
        heard = []
        for g in cfg.gateways:
            d = float(np.linalg.norm(node - g_ecef[g.gateway_id]))
            p = cfg.p_max / (1.0 + np.exp((d - cfg.d50_m) / cfg.width_m))
            if rng.random() >= p:
                continue
            noise = rng.normal(0.0, cfg.timing_sigma_ns)
            late = rng.uniform(cfg.outlier_min_ns, cfg.outlier_max_ns) if rng.random() < cfg.outlier_prob else 0.0
            arrival = tx_ns + round(d / C * 1e9 + biases[g.gateway_id] + noise + late)
            rssi = cfg.tx_power_dbm - (91.2 + 10 * cfg.path_loss_exponent * np.log10(d / 1000.0)) \
                + rng.normal(0.0, cfg.shadow_sigma_db)
            heard.append((g.gateway_id, arrival, float(rssi), float(rssi + 117.0)))

        # what the node sends and logs: its GPS fix, with noise, quantised by the payload format
        fix_valid = rng.random() >= cfg.no_fix_prob
        dn, de = rng.normal(0.0, cfg.gps_sigma_m, 2)
        payload = UplinkPayload(
            fix_valid, lat + dn / 111_320.0, lon + de / (111_320.0 * np.cos(np.radians(lat))),
            round(cfg.node_height_m + rng.normal(0.0, cfg.gps_alt_sigma_m)),
            round(float(rng.uniform(0.8, 1.6)), 1), int(rng.integers(7, 13))) if fix_valid \
            else UplinkPayload(False, None, None, None, None, int(rng.integers(0, 4)))
        raw = encode(payload)
        dec = decode(raw)
        gps = dict(gps_latitude_deg=dec.latitude_deg, gps_longitude_deg=dec.longitude_deg,
                   gps_altitude_m=dec.altitude_m, gps_time=_iso(tx_ns) if dec.fix_valid else None,
                   gps_fix_quality=int(dec.fix_valid), gps_satellites=dec.satellites, gps_hdop=dec.hdop)
        db.insert(conn, NodeLogEntry(
            run_id=cfg.run_id, dev_eui=cfg.dev_eui, f_cnt=k, logged_at_node=_iso(tx_ns),
            spreading_factor=cfg.spreading_factor, tx_power_dbm=cfg.tx_power_dbm,
            frequency_hz=868_100_000, **gps))
        if not heard:
            continue  # lost before reaching the server: only the node log knows about it
        uplink_id = str(uuid.uuid5(_NAMESPACE, f"{cfg.run_id}|{k}"))
        db.insert(conn, Uplink(
            uplink_id=uplink_id, run_id=cfg.run_id, dev_eui=cfg.dev_eui, f_cnt=k, f_port=1,
            network_time=_iso(tx_ns + 200_000_000), frequency_hz=868_100_000,
            spreading_factor=cfg.spreading_factor, bandwidth_hz=125_000, code_rate="CR_4_5",
            payload_hex=raw.hex(), **gps))
        db.insert(conn, MockTruth(uplink_id=uplink_id, true_latitude_deg=lat, true_longitude_deg=lon,
                                  true_altitude_m=cfg.node_height_m, leg=leg))
        for gid, arrival, rssi, snr in heard:
            db.insert(conn, Reception(
                uplink_id=uplink_id, gateway_id=gid, fine_time_ns=arrival,
                coarse_time_ns=round(arrival / 1000) * 1000, coarse_counter_us=(arrival // 1000) % 2**32,
                gateway_time=_iso(arrival), network_time=_iso(arrival + 50_000_000), rssi_dbm=rssi,
                snr_db=snr, channel=int(rng.integers(0, 3)), rf_chain=0, board=0, crc_status="CRC_OK"))
            n_receptions += 1
        n_uplinks += 1
    conn.commit()
    return {"transmissions": len(samples), "uplinks": n_uplinks, "receptions": n_receptions}
