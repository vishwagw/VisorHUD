"""The common state format. See docs/state-format.md.

Every value is stored with the time it was measured. Nothing here decides
whether a value is stale: the browser does, because only the browser knows
how old a value is at the moment it is drawn.
"""
from __future__ import annotations

import math
import threading
import time
from typing import Any, Iterable, Mapping

#: Standard groups and fields. Angles are degrees, distances metres, speeds m/s.
FIELDS: dict[str, frozenset[str]] = {
    "attitude": frozenset({"roll", "pitch"}),
    "heading": frozenset({"deg"}),
    "position": frozenset({"lat", "lon", "alt_msl", "alt_rel"}),
    "velocity": frozenset({"ground", "air", "climb"}),
    "battery": frozenset({"percent", "voltage", "current"}),
    "link": frozenset({"quality", "latency_ms"}),
    "gps": frozenset({"fix", "sats", "hdop"}),
    "status": frozenset({"mode", "armed"}),
    "home": frozenset({"lat", "lon"}),
    "local": frozenset({"x", "y", "yaw"}),
}
#: Groups whose field names are up to the user.
FREE_GROUPS = frozenset({"custom", "sim"})
#: Keys that hold a list and are replaced as a whole.
LIST_KEYS = frozenset({"detections", "warnings"})
TEXT_FIELDS = frozenset({"gps.fix", "status.mode"})
WARNING_LEVELS = ("info", "caution", "critical")


class StateError(ValueError):
    """The update does not match the state format."""


def now_ms() -> float:
    """Monotonic clock used to stamp every value, in milliseconds."""
    return time.monotonic() * 1000.0


def _clean(path: str, value: Any) -> Any:
    """Return a JSON-safe value. NaN and infinity become None ("no data")."""
    if hasattr(value, "item") and getattr(value, "ndim", 1) == 0:
        value = value.item()  # numpy scalar
    if value is None:
        return None
    group = path.split(".", 1)[0]
    if group in FREE_GROUPS:
        if not isinstance(value, (bool, int, float, str)):
            raise StateError(f"{path}: expected a number, text or true/false")
    elif path in TEXT_FIELDS:
        return str(value)
    elif path == "status.armed":
        if not isinstance(value, bool):
            raise StateError(f"{path}: expected true or false, got {value!r}")
    elif isinstance(value, bool) or not isinstance(value, (int, float)):
        raise StateError(f"{path}: expected a number, got {value!r}")
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def _clean_detection(i: int, d: Any) -> dict[str, Any]:
    where = f"detections[{i}]"
    if not isinstance(d, Mapping):
        raise StateError(f"{where}: expected an object")
    box = d.get("box")
    try:
        box = [float(v) for v in box]  # type: ignore[union-attr]
    except (TypeError, ValueError):
        box = []
    if len(box) != 4 or not all(math.isfinite(v) for v in box):
        raise StateError(f"{where}.box: expected [x, y, width, height]")
    if any(abs(v) > 2 for v in box):
        raise StateError(
            f"{where}.box: values are fractions of the video frame (0 to 1), not pixels"
        )
    out: dict[str, Any] = {"box": box, "label": str(d.get("label", ""))}
    if d.get("id") is not None:
        out["id"] = str(d["id"])
    if d.get("confidence") is not None:
        conf = float(d["confidence"])
        out["confidence"] = conf if math.isfinite(conf) else None
    if d.get("selected"):
        out["selected"] = True
    return out


def _clean_warning(i: int, w: Any) -> dict[str, str]:
    if isinstance(w, str):
        w = {"text": w}
    if not isinstance(w, Mapping) or not w.get("text"):
        raise StateError(f"warnings[{i}]: expected text, or an object with 'text'")
    level = w.get("level", "caution")
    if level not in WARNING_LEVELS:
        raise StateError(f"warnings[{i}].level: use one of {', '.join(WARNING_LEVELS)}")
    return {"text": str(w["text"]), "level": level}


def flatten(update: Mapping[str, Any]) -> dict[str, Any]:
    """Validate a nested update and flatten it to {"group.field": value}."""
    out: dict[str, Any] = {}
    for group, value in update.items():
        if group in LIST_KEYS:
            if value is None:
                out[group] = None
                continue
            if isinstance(value, (str, bytes, Mapping)) or not isinstance(value, Iterable):
                raise StateError(f"{group}: expected a list")
            clean = _clean_detection if group == "detections" else _clean_warning
            out[group] = [clean(i, v) for i, v in enumerate(value)]
            continue
        known = FIELDS.get(group)
        if known is None and group not in FREE_GROUPS:
            names = ", ".join(sorted([*FIELDS, *FREE_GROUPS, *LIST_KEYS]))
            raise StateError(
                f"unknown group '{group}'. Use one of: {names}. "
                "Put your own values under 'custom'."
            )
        if group == "heading" and not isinstance(value, Mapping):
            value = {"deg": value}  # heading=90 is the natural way to write it
        if not isinstance(value, Mapping):
            raise StateError(f"{group}: expected an object, e.g. {{'{group}': {{...}}}}")
        for field, v in value.items():
            if known is not None and field not in known:
                raise StateError(
                    f"unknown field '{group}.{field}'. Use one of: {', '.join(sorted(known))}"
                )
            path = f"{group}.{field}"
            out[path] = _clean(path, v)
    return out


class State:
    """Latest value and measurement time for every field. Thread-safe."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._values: dict[str, tuple[Any, float, int]] = {}
        self._seq = 0

    def update(self, update: Mapping[str, Any], age_ms: float = 0.0) -> None:
        """Merge an update. ``age_ms`` is how old the data already is."""
        try:
            age = float(age_ms)
        except (TypeError, ValueError):
            raise StateError("age_ms: expected a number") from None
        if not math.isfinite(age) or age < 0:
            raise StateError("age_ms: expected zero or a positive number")
        flat = flatten(update)
        stamp = now_ms() - age
        with self._lock:
            self._seq += 1
            for path, value in flat.items():
                old = self._values.get(path)
                if old and old[1] > stamp:
                    continue  # late data never replaces newer data
                self._values[path] = (value, stamp, self._seq)

    def since(self, seq: int) -> tuple[int, dict[str, list[Any]]]:
        """Values changed after ``seq``, as {path: [value, stamp_ms]}."""
        with self._lock:
            changed = {
                p: [v, round(t, 1)] for p, (v, t, s) in self._values.items() if s > seq
            }
            return self._seq, changed

    def get(self, path: str) -> Any:
        with self._lock:
            entry = self._values.get(path)
            return entry[0] if entry else None
