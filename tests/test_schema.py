import sqlite3
from dataclasses import fields
from datetime import datetime

import pytest

from lora_tdoa import db
from lora_tdoa.models import (
    ALL_MODELS, Device, Gateway, NodeLogEntry, Reception, Run, Uplink,
)

GPS_NS_2026 = 1_470_000_000_000_000_123  # about 2026 on the GPS timescale, in ns


@pytest.fixture()
def conn():
    c = db.connect()
    db.create_schema(c)
    yield c
    c.close()


def _columns(conn, table):
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}


def test_every_table_has_a_model_and_columns_match(conn):
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert tables == {m.__table__ for m in ALL_MODELS}
    for model in ALL_MODELS:
        assert {f.name for f in fields(model)} == _columns(conn, model.__table__), model.__name__


def _seed(conn):
    db.insert(conn, Run(run_id="r1", name="mock", data_source="mock"))
    db.insert(conn, Device(dev_eui="0102030405060708"))
    for gid in ("gw1", "gw2", "gw3"):
        db.insert(conn, Gateway(gateway_id=gid, latitude_deg=55.7, longitude_deg=12.6,
                                height_m=30.0, position_source="placeholder"))


def test_nanosecond_timestamp_round_trips_exactly(conn):
    _seed(conn)
    db.insert(conn, Uplink(uplink_id="u1", run_id="r1", dev_eui="0102030405060708", f_cnt=1))
    db.insert(conn, Reception(uplink_id="u1", gateway_id="gw1", fine_time_ns=GPS_NS_2026))
    (value,) = conn.execute("SELECT fine_time_ns FROM receptions").fetchone()
    assert value == GPS_NS_2026 and isinstance(value, int)


def test_float64_cannot_hold_gps_nanoseconds():
    # Why the DDL forbids REAL for these columns: near 1.4e18 to 1.8e18 neighbouring doubles are 256 ns apart.
    base = 2**60
    assert float(base + 100) - float(base) == 0.0
    assert (base + 100) - base == 100


def test_foreign_keys_are_enforced(conn):
    with pytest.raises(sqlite3.IntegrityError):
        db.insert(conn, Uplink(uplink_id="u1", run_id="missing", dev_eui="x", f_cnt=1))


def test_frame_counter_unique_per_session(conn):
    _seed(conn)
    db.insert(conn, Uplink(uplink_id="u1", run_id="r1", dev_eui="0102030405060708", f_cnt=5))
    with pytest.raises(sqlite3.IntegrityError):
        db.insert(conn, Uplink(uplink_id="u2", run_id="r1", dev_eui="0102030405060708", f_cnt=5))
    # same counter after a reboot is a different session and must be allowed
    db.insert(conn, Uplink(uplink_id="u3", run_id="r1", dev_eui="0102030405060708", f_cnt=5, session=1))


def test_delivery_view_counts_lost_and_received_frames(conn):
    _seed(conn)
    dev = "0102030405060708"
    for f in (1, 2):
        db.insert(conn, NodeLogEntry(run_id="r1", dev_eui=dev, f_cnt=f,
                                     logged_at_node=datetime(2026, 1, 1)))
    db.insert(conn, Uplink(uplink_id="u1", run_id="r1", dev_eui=dev, f_cnt=1))
    db.insert(conn, Reception(uplink_id="u1", gateway_id="gw1", fine_time_ns=GPS_NS_2026))
    db.insert(conn, Reception(uplink_id="u1", gateway_id="gw2"))
    rows = {r[0]: r for r in conn.execute(
        "SELECT f_cnt, uplink_id, n_receptions, n_fine_timestamps FROM v_delivery")}
    assert rows[1] == (1, "u1", 2, 1)
    assert rows[2] == (2, None, 0, 0)  # logged by the node, never reached the server


def test_gateway_must_use_known_position_source(conn):
    with pytest.raises(sqlite3.IntegrityError):
        db.insert(conn, Gateway(gateway_id="g", latitude_deg=0, longitude_deg=0,
                                height_m=0, position_source="guess"))  # type: ignore[arg-type]
