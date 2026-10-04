import pytest

from lora_tdoa.payload import PAYLOAD_LENGTH, UplinkPayload, decode, encode


def test_layout_is_13_bytes():
    assert PAYLOAD_LENGTH == 1 + 4 + 4 + 2 + 1 + 1 == 13


def test_round_trip_in_the_oresund():
    p = UplinkPayload(True, 55.696123, 12.612345, 7, 1.2, 9)
    raw = encode(p)
    assert len(raw) == 13
    q = decode(raw)
    assert q.fix_valid and q.satellites == 9 and q.altitude_m == 7
    assert q.latitude_deg == pytest.approx(55.696123, abs=1e-7)
    assert q.longitude_deg == pytest.approx(12.612345, abs=1e-7)
    assert q.hdop == pytest.approx(1.2)


def test_south_and_west_are_negative():
    q = decode(encode(UplinkPayload(True, -33.5, -70.25, -12, 0.9, 7)))
    assert q.latitude_deg == pytest.approx(-33.5) and q.longitude_deg == pytest.approx(-70.25)
    assert q.altitude_m == -12


def test_no_fix_gives_no_position():
    q = decode(encode(UplinkPayload(False, None, None, None, None, 2)))
    assert not q.fix_valid and q.latitude_deg is None and q.satellites == 2


def test_hdop_saturates_at_one_byte():
    assert decode(encode(UplinkPayload(True, 55.0, 12.0, 0, 99.0, 4))).hdop == 25.5


def test_wrong_length_is_rejected():
    with pytest.raises(ValueError):
        decode(b"\x01" * 12)
