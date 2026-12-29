"""Message conversion. Runs without ROS."""
import math
from types import SimpleNamespace as N

import pytest

from visorhud.adapters import ros2_messages as m
from visorhud.adapters.ros2 import IMAGE, IMU, ODOM, check_field, plan, several_robots

BAT = "sensor_msgs/msg/BatteryState"


def q(axis, deg):
    s, c = math.sin(math.radians(deg / 2)), math.cos(math.radians(deg / 2))
    return tuple(s * a for a in axis) + (c,)


X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)
msg_q = lambda t: N(x=t[0], y=t[1], z=t[2], w=t[3])  # noqa: E731


def imu(t, cov=0.0):
    return N(orientation=msg_q(t), orientation_covariance=[cov] * 9)


def test_signs_from_first_principles():
    # Nose up: forward axis points above the horizon.
    nose_up = q(Y, -20)
    assert m.rotate(nose_up, (1, 0, 0))[2] > 0
    assert m.imu(imu(nose_up))["attitude.pitch"] == pytest.approx(20)
    # Right side down: the left axis points up.
    right_down = q(X, 30)
    assert m.rotate(right_down, (0, 1, 0))[2] > 0
    assert m.imu(imu(right_down))["attitude.roll"] == pytest.approx(30)


@pytest.mark.parametrize("yaw,compass", [(0, 90), (90, 0), (180, 270), (-90, 180), (45, 45)])
def test_heading_is_a_compass(yaw, compass):
    d = m.imu(imu(q(Z, yaw)))["heading.deg"]
    assert (d - compass + 180) % 360 - 180 == pytest.approx(0, abs=1e-6)


def test_imu_without_orientation():
    assert m.imu(imu((0, 0, 0, 0))) == {}
    assert m.imu(imu(q(X, 5), cov=-1)) == {}


def tf(parent, child, rot):
    return N(header=N(frame_id=parent), child_frame_id=child, transform=N(rotation=msg_q(rot)))


def test_imu_mounted_sideways_and_upside_down():
    f = m.Frames()
    f.add([tf("base_footprint", "base_link", m.IDENTITY), tf("base_link", "plate", q(Z, 90)),
           tf("plate", "imu_link", q(X, 180))])
    mount = f.between("base_link", "imu_link")
    body = m.mul(q(Z, 40), m.mul(q(Y, -10), q(X, 25)))  # yaw 40, nose up 10, right down 25
    got = m.imu(imu(m.mul(body, mount)), mount)
    assert got["attitude.roll"] == pytest.approx(25)
    assert got["attitude.pitch"] == pytest.approx(10)
    assert got["heading.deg"] == pytest.approx(50)
    assert f.between("base_link", "elsewhere") is None
    f.add([tf("b", "a", m.IDENTITY), tf("a", "b", m.IDENTITY)])
    f.between("a", "b")  # a loop must not hang


def odom(rot, v):
    return N(pose=N(pose=N(position=N(x=1.0, y=2.0, z=3.0), orientation=msg_q(rot))),
             twist=N(twist=N(linear=N(x=v[0], y=v[1], z=v[2]))))


def test_odometry_speed_is_turned_into_the_world_frame():
    d = m.odometry(odom(q(Y, -30), (10, 0, 0)))  # driving up a 30 degree slope
    assert d["velocity.climb"] == pytest.approx(5)
    assert d["velocity.ground"] == pytest.approx(10 * math.cos(math.radians(30)))
    bad = m.odometry(odom((0, 0, 0, 0), (3, 4, 0)))
    assert bad["velocity.ground"] == 5 and bad["attitude.roll"] is None


def test_gps():
    ok = m.navsatfix(N(status=N(status=0), latitude=7.2, longitude=79.8, altitude=-90.0))
    assert ok == {"position.lat": 7.2, "position.lon": 79.8, "gps.fix": "FIX"}
    for s, text in ((-1, "NO FIX"), (-2, None)):
        no = m.navsatfix(N(status=N(status=s), latitude=0.0, longitude=0.0, altitude=0.0))
        assert no["position.lat"] is None and no["gps.fix"] == text


def test_battery_scales_and_unknown():
    b = m.Battery()
    bat = lambda p: N(percentage=p, voltage=12.0, current=-3.0)  # noqa: E731
    assert b(bat(0.8))["battery.percent"] == 80 and b(bat(0.8))["battery.current"] == 3
    assert b(bat(math.nan))["battery.percent"] is None
    assert b(bat(55.0))["battery.percent"] == 55
    assert b(bat(1.0))["battery.percent"] == 1  # now known to be 1 %, not 100 %


def test_detections():
    d = N(bbox=N(center=N(position=N(x=320.0, y=240.0)), size_x=64.0, size_y=48.0), id="7",
          results=[N(hypothesis=N(class_id="cat", score=0.2)), N(hypothesis=N(class_id="dog", score=0.9))])
    got = m.detections(N(detections=[d]), (640, 480))["detections"][0]
    assert got["box"] == pytest.approx([0.45, 0.45, 0.1, 0.1]) and got["label"] == "dog"
    d.bbox.center = N(x=320.0, y=240.0)  # older vision_msgs
    assert m.detections(N(detections=[d]), (640, 480))["detections"][0]["box"][0] == pytest.approx(0.45)
    assert m.detections(N(detections=[d]), None) == {"detections": None}


def test_diagnostics_from_many_nodes():
    d = m.Diagnostics()
    d.add(N(status=[N(name="/a/motor", level=b"\x02", message="Hot"), N(name="ok", level=b"\x00", message="fine")]), 0)
    d.add(N(status=[N(name="lidar", level=1, message="Dirty")]), 1)
    assert [(w["text"], w["level"]) for w in d.warnings(2)] == [("motor: Hot", "critical"), ("lidar: Dirty", "caution")]
    assert [w["text"] for w in d.warnings(5.5)] == ["lidar: Dirty"]


def test_images():
    np = pytest.importorskip("numpy")
    cv2 = pytest.importorskip("cv2")
    row = bytes([255, 0, 0] * 2) + b"PAD"
    img = m.image_to_bgr(N(encoding="rgb8", width=2, height=2, step=9, data=row * 2))
    assert img.shape == (2, 2, 3) and img[1, 1].tolist() == [0, 0, 255]
    with pytest.raises(ValueError, match="16UC1"):
        m.image_to_bgr(N(encoding="16UC1", width=1, height=1, step=2, data=b"  "))
    assert m.jpeg_size(cv2.imencode(".jpg", np.zeros((48, 64, 3), np.uint8))[1].tobytes()) == (64, 48)
    assert m.jpeg_size(b"not a jpeg") is None


def test_pick():
    assert m.pick(N(pose=N(x=[1, 5])), "pose.x.1") == 5


def test_plan_avoids_lookalikes():
    t = {"/odom": ODOM, "/odometry/filtered": ODOM, "/imu/data_raw": IMU, "/imu/data": IMU,
         "/cmd_vel_odom": ODOM, "/cam/depth/image": IMAGE, "/cam/image_raw": IMAGE}
    p = plan(t)
    assert p["local.x"] == "/odometry/filtered" and p["attitude.roll"] == "/imu/data"
    assert p["video"] == "/cam/image_raw"
    assert "heading.deg" not in p and "position.alt_rel" not in p
    assert plan(t, named=["/imu/data"])["heading.deg"] == "/imu/data"
    flat = plan({"/odom": ODOM})
    assert "attitude.roll" not in flat  # wheel odometry must not show a false 0
    assert plan({"/odom": ODOM}, named=["/odom"])["attitude.roll"] == "/odom"
    assert plan(t, auto=False) == {}
    assert plan(t, refused=[("/imu/data", "attitude.roll")])["attitude.roll"] == "/imu/data_raw"


def test_several_robots():
    two = {f"/uav{i}/{n}": k for i in (1, 2) for n, k in (("odom", ODOM), ("battery", BAT))}
    assert several_robots(two) == ["/uav1", "/uav2"]
    assert several_robots({"/wheel/odom": ODOM, "/visual/odom": ODOM, "/base/battery": BAT}) == []


def test_map_target_is_checked():
    check_field("custom.anything")
    check_field("battery.percent")
    for bad in ("custom", "batery.percent", "battery.percnt", "detections"):
        with pytest.raises(ValueError):
            check_field(bad)
