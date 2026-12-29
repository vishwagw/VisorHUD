"""Turn ROS 2 messages into visorHUD state. No ROS import, so easy to test.

ROS and aviation disagree on signs (REP 103):
  ROS body axes are x forward, y left, z up, so a positive pitch is nose DOWN.
  ROS yaw is 0 at east and grows counter-clockwise; a compass is 0 at north and
  grows clockwise.
"""
from __future__ import annotations

import math
from typing import Any, Iterable

Quat = tuple[float, float, float, float]  # x, y, z, w
IDENTITY: Quat = (0.0, 0.0, 0.0, 1.0)


# -- rotations -------------------------------------------------------------
def quat(q: Any) -> Quat | None:
    """Unit quaternion, or None if the message does not hold a real one."""
    v = (float(q.x), float(q.y), float(q.z), float(q.w))
    n = math.sqrt(sum(c * c for c in v))
    if not math.isfinite(n) or abs(n - 1) > 0.1:  # all zeros means "not filled in"
        return None
    return tuple(c / n for c in v)  # type: ignore[return-value]


def mul(a: Quat, b: Quat) -> Quat:
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (aw * bx + ax * bw + ay * bz - az * by,
            aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw,
            aw * bw - ax * bx - ay * by - az * bz)


def inverse(q: Quat) -> Quat:
    return (-q[0], -q[1], -q[2], q[3])


def rotate(q: Quat, v: tuple[float, float, float]) -> tuple[float, float, float]:
    x, y, z, _ = mul(mul(q, (*v, 0.0)), inverse(q))
    return x, y, z


def euler(q: Quat) -> tuple[float, float, float]:
    """(roll, pitch, yaw) in degrees: right side down +, nose up +, yaw as in ROS."""
    x, y, z, w = q
    roll = math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))
    pitch = math.asin(max(-1.0, min(1.0, 2 * (w * y - z * x))))
    yaw = math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
    return math.degrees(roll), -math.degrees(pitch), math.degrees(yaw)


class Frames:
    """Fixed mounting angles from /tf_static."""

    def __init__(self) -> None:
        self._parent: dict[str, tuple[str, Quat]] = {}

    def add(self, transforms: Iterable[Any]) -> None:
        for t in transforms:
            q = quat(t.transform.rotation)
            if q:
                self._parent[t.child_frame_id.lstrip("/")] = (t.header.frame_id.lstrip("/"), q)

    def _to_root(self, frame: str) -> tuple[str, Quat]:
        q, seen = IDENTITY, set()
        while frame in self._parent and frame not in seen:
            seen.add(frame)
            frame, step = self._parent[frame]
            q = mul(step, q)
        return frame, q

    def between(self, base: str, sensor: str) -> Quat | None:
        """Rotation of the sensor as seen from the base, or None if not known."""
        base, sensor = base.lstrip("/"), sensor.lstrip("/")
        if base == sensor:
            return IDENTITY
        (root_b, qb), (root_s, qs) = self._to_root(base), self._to_root(sensor)
        return mul(inverse(qb), qs) if root_b == root_s else None


# -- messages --------------------------------------------------------------
# A field that is missing from the result means "this topic can never give it".
# None means "it should, but does not know right now".

def imu(msg: Any, mount: Quat = IDENTITY) -> dict[str, Any]:
    q = quat(msg.orientation)
    if q is None or msg.orientation_covariance[0] == -1:
        return {}  # raw IMU without an orientation estimate
    roll, pitch, yaw = euler(mul(q, inverse(mount)))
    return {"attitude.roll": roll, "attitude.pitch": pitch, "heading.deg": (90 - yaw) % 360}


def odometry(msg: Any) -> dict[str, Any]:
    p, q = msg.pose.pose.position, quat(msg.pose.pose.orientation)
    v = msg.twist.twist.linear  # in the body frame
    out: dict[str, Any] = {"local.x": p.x, "local.y": p.y, "local.yaw": None,
                           "position.alt_rel": p.z, "velocity.climb": None,
                           "velocity.ground": math.hypot(v.x, v.y),
                           "attitude.roll": None, "attitude.pitch": None}
    if q:
        roll, pitch, yaw = euler(q)
        vx, vy, vz = rotate(q, (v.x, v.y, v.z))
        out.update({"local.yaw": yaw, "attitude.roll": roll, "attitude.pitch": pitch,
                    "velocity.ground": math.hypot(vx, vy), "velocity.climb": vz})
    return out


def navsatfix(msg: Any) -> dict[str, Any]:
    # msg.altitude is left out on purpose: it is height above the WGS 84
    # ellipsoid, which can be 100 m away from height above sea level.
    ok = msg.status.status >= 0 and math.isfinite(msg.latitude) and math.isfinite(msg.longitude)
    fix = {0: "FIX", 1: "SBAS", 2: "GBAS"}.get(msg.status.status, "FIX") if ok else "NO FIX"
    if msg.status.status == -2:  # STATUS_UNKNOWN: the driver did not say
        fix = None
    return {"position.lat": msg.latitude if ok else None,
            "position.lon": msg.longitude if ok else None, "gps.fix": fix}


class Battery:
    """BatteryState. Remembers whether a driver uses 0-1 (correct) or 0-100."""

    def __init__(self) -> None:
        self.wrong_scale = False

    def __call__(self, msg: Any) -> dict[str, Any]:
        p = msg.percentage
        if p > 1.01:
            self.wrong_scale = True
        if not self.wrong_scale:
            p *= 100
        return {"battery.percent": p if 0 <= p <= 101 else None,
                "battery.voltage": msg.voltage,
                "battery.current": -msg.current}  # ROS: negative is discharging


def twist_stamped(msg: Any) -> dict[str, Any]:
    v = msg.twist.linear
    return {"velocity.ground": math.hypot(v.x, v.y), "velocity.climb": v.z}


def mavros_state(msg: Any) -> dict[str, Any]:
    ok = msg.connected  # when false, mode and armed are leftovers
    return {"status.mode": msg.mode if ok else None, "status.armed": bool(msg.armed) if ok else None}


def mavros_vfr_hud(msg: Any) -> dict[str, Any]:
    return {"velocity.ground": msg.groundspeed, "velocity.air": msg.airspeed,
            "velocity.climb": msg.climb, "heading.deg": msg.heading % 360,
            "position.alt_msl": msg.altitude}


def mavros_home(msg: Any) -> dict[str, Any]:
    return {"home.lat": msg.geo.latitude, "home.lon": msg.geo.longitude}


def detections(msg: Any, size: tuple[int, int] | None) -> dict[str, Any]:
    """vision_msgs boxes are in pixels, so the picture size is needed."""
    if not size:
        return {"detections": None}
    w, h = size
    out = []
    for i, d in enumerate(msg.detections):
        c = d.bbox.center
        c = getattr(c, "position", c)  # older vision_msgs have center.x
        sx, sy = d.bbox.size_x, d.bbox.size_y
        box = [(c.x - sx / 2) / w, (c.y - sy / 2) / h, sx / w, sy / h]
        if not all(math.isfinite(v) and abs(v) <= 2 for v in box):
            continue
        item: dict[str, Any] = {"box": box}
        if d.results:
            best = max(d.results, key=lambda r: r.hypothesis.score)
            item.update(label=str(best.hypothesis.class_id), confidence=best.hypothesis.score)
        if getattr(d, "id", ""):
            item["id"] = d.id
        out.append(item)
    return {"detections": out}


class Diagnostics:
    """/diagnostics arrives in pieces from many nodes. Keep the latest of each."""

    KEEP_SECONDS = 5.0

    def __init__(self) -> None:
        self._items: dict[str, tuple[float, int, str]] = {}
        self.heard = -math.inf

    def add(self, msg: Any, now: float) -> None:
        self.heard = now
        for s in msg.status:
            level = s.level[0] if isinstance(s.level, (bytes, bytearray)) else int(s.level)
            self._items[s.name] = (now, level, f"{s.name.split('/')[-1]}: {s.message}".strip(": "))

    def warnings(self, now: float) -> list[dict[str, str]]:
        self._items = {k: v for k, v in self._items.items() if now - v[0] < self.KEEP_SECONDS}
        bad = sorted((v for v in self._items.values() if v[1] > 0 and v[2]),
                     key=lambda v: (v[1] == 1, v[2]))
        return [{"text": t, "level": "caution" if level == 1 else "critical"} for _, level, t in bad]


def pick(msg: Any, path: str) -> Any:
    """Read "position.0" or "pose.position.x" from any message."""
    for part in path.split("."):
        msg = msg[int(part)] if part.isdigit() else getattr(msg, part)
    if hasattr(msg, "item"):
        msg = msg.item()
    return msg


# -- pictures --------------------------------------------------------------
def jpeg_size(data: bytes) -> tuple[int, int] | None:
    """(width, height) from a JPEG header, without decoding the picture."""
    i = 2
    while i + 9 < len(data) and data[i] == 0xFF:
        marker, length = data[i + 1], int.from_bytes(data[i + 2:i + 4], "big")
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            return int.from_bytes(data[i + 7:i + 9], "big"), int.from_bytes(data[i + 5:i + 7], "big")
        i += 2 + length
    return None


def image_to_bgr(msg: Any) -> Any:
    """sensor_msgs/Image to an OpenCV picture. Raises ValueError if not supported."""
    import cv2
    import numpy as np

    kinds = {"bgr8": (3, None), "rgb8": (3, cv2.COLOR_RGB2BGR), "mono8": (1, cv2.COLOR_GRAY2BGR),
             "8UC3": (3, None), "8UC1": (1, cv2.COLOR_GRAY2BGR),
             "bgra8": (4, cv2.COLOR_BGRA2BGR), "rgba8": (4, cv2.COLOR_RGBA2BGR),
             "yuv422_yuy2": (2, cv2.COLOR_YUV2BGR_YUY2), "yuyv": (2, cv2.COLOR_YUV2BGR_YUY2),
             "yuv422": (2, cv2.COLOR_YUV2BGR_UYVY), "uyvy": (2, cv2.COLOR_YUV2BGR_UYVY)}
    if msg.encoding not in kinds:
        raise ValueError(f"image encoding '{msg.encoding}' is not supported")
    channels, convert = kinds[msg.encoding]
    # Rows can be padded, so go by step and not by width.
    rows = np.frombuffer(msg.data, np.uint8)[: msg.height * msg.step].reshape(msg.height, msg.step)
    img = rows[:, : msg.width * channels].reshape(msg.height, msg.width, channels)
    return img.copy() if convert is None else cv2.cvtColor(img, convert)
