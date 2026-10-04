"""Plain dataclasses mirroring db/schema.sql, one per table.

Each class names its table in `__table__`. tests/test_schema.py checks that the field names
match the DDL columns, so the two cannot drift silently. Field order differs from the DDL where
dataclasses need required fields first.

Conventions (same as the DDL): UTC datetimes, nanosecond quantities as integer ns.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import ClassVar, Literal

DataSource = Literal["field", "mock"]
PositionSource = Literal["surveyed", "placeholder", "chirpstack_reported"]
HeightReference = Literal["wgs84_ellipsoid", "msl"]
EstimateStatus = Literal["ok", "too_few_gateways", "no_convergence", "rejected", "error"]


@dataclass
class Run:
    __table__: ClassVar[str] = "runs"
    run_id: str
    name: str
    data_source: DataSource
    started_at: datetime | None = None
    ended_at: datetime | None = None
    vessel: str | None = None
    spreading_factor: int | None = None
    tx_power_dbm: float | None = None
    adr_enabled: bool = False
    node_antenna_height_m: float | None = None
    sea_state: int | None = None
    weather_json: str | None = None
    config_json: str | None = None
    notes: str | None = None


@dataclass
class Device:
    __table__: ClassVar[str] = "devices"
    dev_eui: str
    name: str | None = None
    hardware: str | None = None
    notes: str | None = None


@dataclass
class Gateway:
    __table__: ClassVar[str] = "gateways"
    gateway_id: str
    latitude_deg: float
    longitude_deg: float
    height_m: float
    position_source: PositionSource
    name: str | None = None
    height_reference: HeightReference = "wgs84_ellipsoid"
    surveyed_at: datetime | None = None
    notes: str | None = None


@dataclass
class GatewayCalibration:
    __table__: ClassVar[str] = "gateway_calibrations"
    calibration_id: str
    gateway_id: str
    valid_from: datetime
    valid_to: datetime | None = None
    cable_delay_ns: float = 0.0
    calibration_offset_ns: float = 0.0
    method: str | None = None
    notes: str | None = None


@dataclass
class GatewayHealth:
    __table__: ClassVar[str] = "gateway_health"
    gateway_id: str
    observed_at: datetime
    source: str
    gnss_locked: bool | None = None
    satellites_used: int | None = None
    pps_present: bool | None = None
    reported_latitude_deg: float | None = None
    reported_longitude_deg: float | None = None
    detail_json: str | None = None


@dataclass
class RawEvent:
    __table__: ClassVar[str] = "raw_events"
    raw_event_id: str
    source: str
    received_at: datetime
    payload: str
    topic: str | None = None
    run_id: str | None = None


@dataclass
class Uplink:
    __table__: ClassVar[str] = "uplinks"
    uplink_id: str
    run_id: str
    dev_eui: str
    f_cnt: int
    session: int = 0
    f_port: int | None = None
    network_time: datetime | None = None
    frequency_hz: int | None = None
    spreading_factor: int | None = None
    bandwidth_hz: int | None = None
    code_rate: str | None = None
    payload_hex: str | None = None
    gps_latitude_deg: float | None = None
    gps_longitude_deg: float | None = None
    gps_altitude_m: float | None = None
    gps_time: datetime | None = None
    gps_fix_quality: int | None = None
    gps_satellites: int | None = None
    gps_hdop: float | None = None
    raw_event_id: str | None = None


@dataclass
class Reception:
    __table__: ClassVar[str] = "receptions"
    uplink_id: str
    gateway_id: str
    antenna_id: int = 0
    fine_time_ns: int | None = None
    coarse_time_ns: int | None = None
    coarse_counter_us: int | None = None
    context_hex: str | None = None
    gateway_time: datetime | None = None
    network_time: datetime | None = None
    rssi_dbm: float | None = None
    snr_db: float | None = None
    channel: int | None = None
    rf_chain: int | None = None
    board: int | None = None
    crc_status: str | None = None


@dataclass
class NodeLogEntry:
    __table__: ClassVar[str] = "node_log"
    run_id: str
    dev_eui: str
    f_cnt: int
    session: int = 0
    logged_at_node: datetime | None = None
    gps_latitude_deg: float | None = None
    gps_longitude_deg: float | None = None
    gps_altitude_m: float | None = None
    gps_time: datetime | None = None
    gps_fix_quality: int | None = None
    gps_satellites: int | None = None
    gps_hdop: float | None = None
    spreading_factor: int | None = None
    tx_power_dbm: float | None = None
    frequency_hz: int | None = None
    notes: str | None = None


@dataclass
class PositionEstimate:
    __table__: ClassVar[str] = "position_estimates"
    estimate_id: str
    uplink_id: str
    solver_name: str
    solver_version: str
    params_hash: str
    params_json: str
    status: EstimateStatus
    n_gateways_available: int
    n_gateways_used: int
    created_at: datetime
    latitude_deg: float | None = None
    longitude_deg: float | None = None
    altitude_m: float | None = None
    sigma_major_m: float | None = None
    sigma_minor_m: float | None = None
    orientation_deg: float | None = None
    hdop: float | None = None
    rms_residual_ns: float | None = None
    reference_gateway_id: str | None = None
    converged: bool | None = None
    ambiguous: bool | None = None


@dataclass
class EstimateGateway:
    __table__: ClassVar[str] = "estimate_gateways"
    estimate_id: str
    gateway_id: str
    used: bool
    residual_ns: float | None = None
    weight: float | None = None


@dataclass
class MockTruth:
    __table__: ClassVar[str] = "mock_truth"
    uplink_id: str
    true_latitude_deg: float
    true_longitude_deg: float
    true_altitude_m: float
    leg: str | None = None


ALL_MODELS = (
    Run, Device, Gateway, GatewayCalibration, GatewayHealth, RawEvent, Uplink, Reception,
    NodeLogEntry, PositionEstimate, EstimateGateway, MockTruth,
)
