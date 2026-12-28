"""MAVLink adapter (PX4, ArduPilot). Listen only: it never sends a message."""
from __future__ import annotations

import logging
import math
import threading
import time
from typing import Any

from ..state import State

log = logging.getLogger("visorhud.mavlink")

GPS_FIX = {0: "NO GPS", 1: "NO FIX", 2: "2D", 3: "3D", 4: "DGPS", 5: "RTK FLOAT", 6: "RTK"}
AUTOPILOT_INVALID = 8  # heartbeat from a ground station, gimbal, radio...
STATUSTEXT_SECONDS = 10.0


def translate(msg: Any) -> dict[str, Any]:
    """Turn one MAVLink message into a state update.

    MAVLink marks "unknown" with special numbers such as 65535 or -1. Each one
    becomes None here, so the HUD shows no data rather than a wrong number.
    """
    kind = msg.get_type()
    if kind == "ATTITUDE":
        return {
            "attitude": {"roll": math.degrees(msg.roll), "pitch": math.degrees(msg.pitch)},
            "heading": {"deg": math.degrees(msg.yaw) % 360.0},
        }
    if kind == "GLOBAL_POSITION_INT":
        if msg.lat == 0 and msg.lon == 0:  # no position estimate yet
            return {"position": {"lat": None, "lon": None, "alt_msl": None,
                                 "alt_rel": msg.relative_alt / 1e3}}
        return {"position": {"lat": msg.lat / 1e7, "lon": msg.lon / 1e7,
                             "alt_msl": msg.alt / 1e3, "alt_rel": msg.relative_alt / 1e3}}
    if kind == "VFR_HUD":
        return {"velocity": {"ground": msg.groundspeed, "air": msg.airspeed,
                             "climb": msg.climb}}
    if kind == "SYS_STATUS":
        return {"battery": {
            "percent": None if msg.battery_remaining < 0 else msg.battery_remaining,
            "voltage": None if msg.voltage_battery == 65535 else msg.voltage_battery / 1e3,
            "current": None if msg.current_battery < 0 else msg.current_battery / 100}}
    if kind == "GPS_RAW_INT":
        return {"gps": {"fix": GPS_FIX.get(msg.fix_type, "3D"),
                        "sats": None if msg.satellites_visible == 255 else msg.satellites_visible,
                        "hdop": None if msg.eph == 65535 else msg.eph / 100}}
    if kind == "RC_CHANNELS":
        return {"link": {"quality": None if msg.rssi == 255 else msg.rssi / 254 * 100}}
    if kind == "HOME_POSITION":
        return {"home": {"lat": msg.latitude / 1e7, "lon": msg.longitude / 1e7}}
    return {}


class MavlinkAdapter:
    def __init__(self, state: State, url: str, baud: int = 57600,
                 system_id: int | None = None) -> None:
        try:
            from pymavlink import mavutil
        except ImportError:
            raise RuntimeError("MAVLink needs: pip install 'visorhud[mavlink]'") from None
        self._mavutil = mavutil
        self._state = state
        self.system_id = system_id
        self._component: int | None = None
        self._texts: list[tuple[float, dict[str, str]]] = []
        self._heard = 0.0  # last message from the vehicle
        self._published = 0.0
        self._stop = threading.Event()
        self._conn = mavutil.mavlink_connection(url, baud=baud, autoreconnect=True)
        self._thread = threading.Thread(target=self._run, name="visorhud-mavlink", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def close(self) -> None:
        self._stop.set()
        if self._thread.is_alive():
            self._thread.join(timeout=2)
        self._conn.close()

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                msg = self._conn.recv_match(blocking=True, timeout=0.2)
                if msg is not None:
                    self.handle(msg)
                self._publish_texts()
            except Exception:  # one bad message must not stop the display
                log.exception("Could not read a MAVLink message")
                time.sleep(0.1)

    def handle(self, msg: Any) -> None:
        kind = msg.get_type()
        if kind == "BAD_DATA":
            return
        sysid, compid = msg.get_srcSystem(), msg.get_srcComponent()
        if kind == "HEARTBEAT":
            if msg.autopilot == AUTOPILOT_INVALID:
                return
            if self.system_id is None:
                self.system_id = sysid  # follow the first vehicle heard
                log.info("Showing vehicle %s", sysid)
            if sysid != self.system_id:
                return
            if self._component is None:
                self._component = compid
            self._heard = time.monotonic()
            armed = bool(msg.base_mode & self._mavutil.mavlink.MAV_MODE_FLAG_SAFETY_ARMED)
            self._state.update({"status": {
                "mode": self._mavutil.mode_string_v10(msg), "armed": armed}})
            return
        # Never mix two vehicles on one display.
        if self.system_id is None or sysid != self.system_id or compid != self._component:
            return
        self._heard = time.monotonic()
        if kind == "STATUSTEXT":
            if msg.severity <= 4:
                level = "critical" if msg.severity <= 2 else "caution"
                text = msg.text.rstrip("\x00").strip()
                self._texts = [t for t in self._texts if t[1]["text"] != text]
                self._texts.append((time.monotonic(), {"text": text, "level": level}))
            return
        update = translate(msg)
        if update:
            self._state.update(update)

    def _publish_texts(self) -> None:
        cutoff = time.monotonic() - STATUSTEXT_SECONDS
        self._texts = [t for t in self._texts if t[0] > cutoff][-4:]
        # Repeat the list while the vehicle is alive, so that "no warnings" is
        # a current fact and not just an old message.
        now = time.monotonic()
        if self._heard and now - self._heard < 2 and now - self._published > 0.5:
            self._published = now
            self._state.update({"warnings": [t[1] for t in self._texts]})
