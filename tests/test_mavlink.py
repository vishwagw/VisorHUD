import math
import socket
import time

import pytest

pytest.importorskip("pymavlink")
from pymavlink import mavutil  # noqa: E402

from visorhud import State  # noqa: E402
from visorhud.adapters.mavlink import MavlinkAdapter  # noqa: E402

M = mavutil.mavlink


@pytest.fixture
def link():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    state = State()
    a = MavlinkAdapter(state, f"udpin:127.0.0.1:{port}")
    a.start()
    senders = []

    def vehicle(sysid):
        v = mavutil.mavlink_connection(f"udpout:127.0.0.1:{port}", source_system=sysid, source_component=1)
        senders.append(v)
        return v
    yield state, vehicle, a
    a.close()
    for v in senders:
        v.close()


def wait(test):
    end = time.monotonic() + 5
    while time.monotonic() < end:
        if test():
            return
        time.sleep(0.02)
    raise AssertionError("timed out")


def beat(v, armed=True, autopilot=M.MAV_AUTOPILOT_ARDUPILOTMEGA):
    v.mav.heartbeat_send(M.MAV_TYPE_QUADROTOR, autopilot,
                         M.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED | (128 if armed else 0), 5, 4)


def test_real_packets(link):
    state, vehicle, _ = link
    v = vehicle(1)
    beat(v)
    v.mav.attitude_send(0, math.radians(10), math.radians(-5), math.radians(-90), 0, 0, 0)
    v.mav.global_position_int_send(0, 72083000, 798358000, 66000, 62000, 0, 0, 0, 0)
    v.mav.vfr_hud_send(13, 14, 270, 50, 66, -1.5)
    v.mav.sys_status_send(0, 0, 0, 0, 15800, 1250, 77, 0, 0, 0, 0, 0, 0)
    v.mav.gps_raw_int_send(0, 3, 0, 0, 0, 80, 0, 0, 0, 14)
    v.mav.statustext_send(M.MAV_SEVERITY_CRITICAL, b"Battery failsafe")
    wait(lambda: state.get("warnings"))
    g = state.get
    assert g("status.mode") == "LOITER" and g("status.armed") is True
    assert g("attitude.roll") == pytest.approx(10, abs=1e-4)
    assert g("attitude.pitch") == pytest.approx(-5, abs=1e-4)
    assert g("heading.deg") == pytest.approx(270, abs=1e-3)
    assert g("position.lat") == pytest.approx(7.2083) and g("position.alt_rel") == 62
    assert g("velocity.ground") == 14 and g("velocity.climb") == -1.5
    assert g("battery.percent") == 77 and g("battery.voltage") == 15.8 and g("battery.current") == 12.5
    assert g("gps.fix") == "3D" and g("gps.sats") == 14 and g("gps.hdop") == 0.8
    assert g("warnings") == [{"text": "Battery failsafe", "level": "critical"}]


def test_unknown_values_are_not_shown_as_numbers(link):
    state, vehicle, _ = link
    v = vehicle(1)
    beat(v)
    v.mav.global_position_int_send(0, 0, 0, 0, 0, 0, 0, 0, 65535)
    v.mav.rc_channels_send(0, 0, *[0] * 18, 255)
    v.mav.sys_status_send(0, 0, 0, 0, 65535, -1, -1, 0, 0, 0, 0, 0, 0)
    v.mav.gps_raw_int_send(0, 0, 0, 0, 0, 65535, 0, 0, 0, 255)
    wait(lambda: state.get("gps.fix") == "NO GPS")
    for p in ("position.lat", "link.quality", "battery.percent", "battery.voltage",
              "battery.current", "gps.sats", "gps.hdop"):
        assert p in state.since(-1)[1] and state.get(p) is None, p


def test_one_vehicle_only_and_ground_stations_ignored(link):
    state, vehicle, a = link
    beat(vehicle(255), autopilot=M.MAV_AUTOPILOT_INVALID)
    one, two = vehicle(1), vehicle(2)
    beat(one)
    wait(lambda: a.system_id == 1)
    beat(two, armed=False)
    two.mav.attitude_send(0, 1, 1, 1, 0, 0, 0)
    one.mav.gps_raw_int_send(0, 3, 0, 0, 0, 80, 0, 0, 0, 9)
    wait(lambda: state.get("gps.sats") == 9)
    assert state.get("attitude.roll") is None and state.get("status.armed") is True


def test_adapter_never_transmits(link):
    state, vehicle, _ = link
    v = vehicle(1)
    for _ in range(10):
        beat(v)
        time.sleep(0.05)
    assert v.recv_match(blocking=True, timeout=0.5) is None
