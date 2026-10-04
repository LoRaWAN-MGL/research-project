"""Node uplink payload, version 0: the 13-byte layout proposed by the team (2026-10-04).

Layout, big-endian, in this order:

    fix_valid  1 byte   0 or 1
    latitude   4 bytes  signed int32, degrees * LAT_LON_SCALE
    longitude  4 bytes  signed int32, degrees * LAT_LON_SCALE
    altitude   2 bytes  signed int16, metres
    hdop       1 byte   unsigned, HDOP * HDOP_SCALE, saturating at 255
    satellites 1 byte   unsigned

The byte order and the scalings are ASSUMPTIONS (the team has not stated them). If the firmware
differs, change the constants here and nothing else. See docs/payload.md.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass

LAT_LON_SCALE = 10_000_000  # 1e-7 degree steps, about 1.1 cm
HDOP_SCALE = 10  # 0.1 steps, range 0 to 25.5
_FORMAT = ">BiihBB"
PAYLOAD_LENGTH = struct.calcsize(_FORMAT)  # 13


@dataclass(frozen=True)
class UplinkPayload:
    fix_valid: bool
    latitude_deg: float | None
    longitude_deg: float | None
    altitude_m: int | None
    hdop: float | None
    satellites: int


def encode(p: UplinkPayload) -> bytes:
    lat = round((p.latitude_deg or 0.0) * LAT_LON_SCALE)
    lon = round((p.longitude_deg or 0.0) * LAT_LON_SCALE)
    alt = round(p.altitude_m or 0)
    hdop = min(255, round((p.hdop or 0.0) * HDOP_SCALE))
    return struct.pack(_FORMAT, int(p.fix_valid), lat, lon, alt, hdop, p.satellites)


def decode(data: bytes) -> UplinkPayload:
    """Decode a payload. Position fields are None when the node reported no valid fix."""
    if len(data) != PAYLOAD_LENGTH:
        raise ValueError(f"expected {PAYLOAD_LENGTH} bytes, got {len(data)}")
    valid, lat, lon, alt, hdop, sats = struct.unpack(_FORMAT, data)
    if valid not in (0, 1):
        raise ValueError(f"fix_valid must be 0 or 1, got {valid}")
    if not valid:
        return UplinkPayload(False, None, None, None, None, sats)
    return UplinkPayload(True, lat / LAT_LON_SCALE, lon / LAT_LON_SCALE, alt, hdop / HDOP_SCALE, sats)
