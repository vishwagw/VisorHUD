"""A small made-up vehicle for the demo. Not a physics model."""
from __future__ import annotations

import math
from typing import Any

LAT0, LON0 = 7.2083, 79.8358
M_PER_DEG = 111_320.0


def sample(kind: str, t: float) -> dict[str, Any]:
    """Telemetry of the simulated vehicle at time t (seconds)."""
    s, c = math.sin, math.cos
    rover = kind == "rover"
    radius, speed = (40.0, 2.4) if rover else (180.0, 14.0)
    w = speed / radius
    a = w * t
    # A clockwise circle seen from above: heading grows with time.
    north, east = radius * s(a), radius * (1 - c(a))
    heading = math.degrees(a) % 360
    if rover:
        roll, pitch = 3 * s(t * 1.7) + 1.5 * s(t * 4.1), 4 * s(t * 0.6)
        alt, climb = 0.0, 0.0
    else:
        roll = math.degrees(math.atan(speed * w / 9.81)) + 9 * s(t * 0.45) + 1.2 * s(t * 2.3)
        pitch = -4 + 5 * s(t * 0.31)
        alt = 62 + 14 * s(t * 0.2)
        climb = 14 * 0.2 * c(t * 0.2)
    battery = max(8.0, 87 - t * 0.12)
    x = 0.42 + 0.16 * s(t * 0.23)
    out: dict[str, Any] = {
        "attitude": {"roll": roll, "pitch": pitch},
        "heading": {"deg": heading},
        "position": {"lat": LAT0 + north / M_PER_DEG,
                     "lon": LON0 + east / (M_PER_DEG * c(math.radians(LAT0))),
                     "alt_msl": alt + 4, "alt_rel": alt},
        "velocity": {"ground": speed + 0.05 * speed * s(t), "climb": climb},
        "battery": {"percent": battery, "voltage": 13.6 + battery / 100 * 3.1,
                    "current": 11 + 2 * s(t * 0.8)},
        "link": {"quality": 88 + 8 * s(t * 0.13), "latency_ms": 38 + 6 * s(t * 0.9)},
        "gps": {"fix": "3D", "sats": 14, "hdop": 0.8},
        "status": {"mode": "AUTO" if rover else "LOITER", "armed": True},
        "home": {"lat": LAT0, "lon": LON0},
        "detections": [{"id": 7, "label": "person" if rover else "vehicle", "confidence": 0.91,
                        "box": [x, 0.62 + 0.03 * s(t * 0.7), 0.07, 0.09], "selected": True}],
        "warnings": [],
        "custom": {"motor_temp": 46 + 5 * s(t * 0.1), "tilt": abs(pitch)},
        # What the demo scenery uses. It keeps moving when the data is frozen.
        "sim": {"roll": roll, "pitch": pitch, "heading": heading, "alt": max(alt, 1.2),
                "north": north, "east": east},
    }
    return out
