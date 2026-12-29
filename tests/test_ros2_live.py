"""Against a real ROS 2. Skipped when ROS is not sourced."""
import math
import os
import time

import pytest

rclpy = pytest.importorskip("rclpy")
# Do not listen to robots on the developer's network.
os.environ.update(ROS_DOMAIN_ID="87", ROS_AUTOMATIC_DISCOVERY_RANGE="LOCALHOST")

from geometry_msgs.msg import TransformStamped  # noqa: E402
from nav_msgs.msg import Odometry  # noqa: E402
from rclpy.qos import DurabilityPolicy, QoSProfile, qos_profile_sensor_data  # noqa: E402
from sensor_msgs.msg import BatteryState, Imu, JointState, NavSatFix  # noqa: E402
from std_msgs.msg import Float32  # noqa: E402
from tf2_msgs.msg import TFMessage  # noqa: E402

from visorhud import State  # noqa: E402
from visorhud.adapters.ros2 import Ros2Adapter  # noqa: E402
from visorhud.server import Frames  # noqa: E402
from visorhud.state import now_ms  # noqa: E402


@pytest.fixture
def ros():
    ctx = rclpy.Context()
    rclpy.init(context=ctx)
    node = rclpy.create_node("fake_robot", context=ctx)
    state, frames, adapters = State(), Frames(), []

    def listen(*topics, **options):
        a = Ros2Adapter(state, frames, topics, **options)
        a.start()
        adapters.append(a)
        return a
    yield node, state, frames, listen
    for a in adapters:
        a.close()
    node.destroy_node()
    ctx.try_shutdown()


def keep(publish, until, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        publish()
        if until():
            return
        time.sleep(0.05)
    raise AssertionError("timed out")


def stamped(node, msg, frame="base_link", ago=0.0):
    msg.header.frame_id = frame
    msg.header.stamp = (node.get_clock().now() - rclpy.duration.Duration(seconds=ago)).to_msg()
    return msg


def tilt(msg, deg):
    msg.x, msg.w = math.sin(math.radians(deg / 2)), math.cos(math.radians(deg / 2))


def test_finds_topics_with_any_qos_and_uses_mounting(ros):
    node, state, _, listen = ros
    static = node.create_publisher(TFMessage, "/tf_static",
                                   QoSProfile(depth=1, durability=DurabilityPolicy.TRANSIENT_LOCAL))
    t = TransformStamped(child_frame_id="imu_link")
    t.header.frame_id = "base_link"
    tilt(t.transform.rotation, 180)  # upside down
    static.publish(TFMessage(transforms=[t]))
    best_effort = node.create_publisher(Imu, "/imu/data", qos_profile_sensor_data)
    reliable = node.create_publisher(BatteryState, "/battery_state", 10)
    odom = node.create_publisher(Odometry, "/odom", 10)
    listen()

    def publish():
        i = stamped(node, Imu(), "imu_link")
        tilt(i.orientation, 192)
        best_effort.publish(i)
        reliable.publish(stamped(node, BatteryState(percentage=0.5, voltage=12.0, current=-2.0)))
        o = stamped(node, Odometry())
        o.twist.twist.linear.x = 1.5
        o.pose.pose.position.x = 4.0
        odom.publish(o)
    keep(publish, lambda: None not in map(state.get, ("attitude.roll", "battery.percent", "local.x")))
    assert state.get("attitude.roll") == pytest.approx(12, abs=1e-3)
    assert state.get("battery.percent") == pytest.approx(50)
    assert state.get("velocity.ground") == pytest.approx(1.5)


def test_header_time_is_the_age(ros):
    node, state, _, listen = ros
    pub = node.create_publisher(NavSatFix, "/fix", 10)
    listen()

    def publish():
        msg = NavSatFix(latitude=7.0, longitude=79.0)
        msg.status.status = 0
        pub.publish(stamped(node, msg, ago=3))
    keep(publish, lambda: state.get("position.lat"))
    assert 2900 < now_ms() - state.since(-1)[1]["position.lat"][1] < 3500


def test_map_and_raw_imu_hands_over(ros):
    node, state, _, listen = ros
    force, joints = node.create_publisher(Float32, "/arm/force", 10), node.create_publisher(JointState, "/joint_states", 10)
    empty, good = node.create_publisher(Imu, "/a/imu", 10), node.create_publisher(Imu, "/long/name/imu", 10)
    a = listen(map={"/arm/force": "custom.grip", "/joint_states:position.1": "custom.elbow"})

    def publish():
        force.publish(Float32(data=4.5))
        joints.publish(stamped(node, JointState(position=[0.1, 0.7])))
        e = stamped(node, Imu())
        e.orientation_covariance[0] = -1.0
        empty.publish(e)
        g = stamped(node, Imu())
        tilt(g.orientation, 7)
        good.publish(g)
    keep(publish, lambda: None not in map(state.get, ("custom.grip", "custom.elbow", "attitude.roll")))
    assert state.get("custom.grip") == 4.5 and state.get("custom.elbow") == 0.7
    assert a.sources["attitude.roll"] == "/long/name/imu"
    assert state.get("attitude.roll") == pytest.approx(7, abs=1e-3)


def test_mavros(ros):
    msgs = pytest.importorskip("mavros_msgs.msg")
    from std_msgs.msg import Float64
    node, state, _, listen = ros
    st, vfr = node.create_publisher(msgs.State, "/mavros/state", 10), node.create_publisher(msgs.VfrHud, "/mavros/vfr_hud", 10)
    alt = node.create_publisher(Float64, "/mavros/global_position/rel_alt", qos_profile_sensor_data)
    listen()

    def publish():
        st.publish(stamped(node, msgs.State(connected=True, armed=True, mode="AUTO.LOITER")))
        vfr.publish(stamped(node, msgs.VfrHud(airspeed=13.0, groundspeed=12.0, heading=270, altitude=50.0, climb=-1.0)))
        alt.publish(Float64(data=42.0))
    keep(publish, lambda: None not in map(state.get, ("status.mode", "velocity.air", "position.alt_rel")))
    assert state.get("status.mode") == "AUTO.LOITER" and state.get("status.armed") is True
    assert state.get("heading.deg") == 270 and state.get("position.alt_rel") == 42


def test_two_robots_are_not_mixed(ros):
    node, state, _, listen = ros
    pubs = [(node.create_publisher(Odometry, f"/r{i}/odom", 10), node.create_publisher(BatteryState, f"/r{i}/battery", 10), i) for i in (1, 2)]

    def publish():
        for o, b, i in pubs:
            m = stamped(node, Odometry())
            m.pose.pose.position.x = float(i)
            o.publish(m)
            b.publish(stamped(node, BatteryState(percentage=i / 10)))
    a = listen()
    end = time.monotonic() + 4
    while time.monotonic() < end:
        publish()
        time.sleep(0.05)
    assert a.sources == {} and state.since(-1)[1] == {}
    a.close()
    listen(namespace="r2")
    keep(publish, lambda: None not in map(state.get, ("local.x", "battery.percent")))
    assert state.get("local.x") == 2 and state.get("battery.percent") == pytest.approx(20)


def test_only_listens(ros):
    node, _, _, listen = ros
    listen()
    time.sleep(1.5)
    names = dict(node.get_publisher_names_and_types_by_node("visorhud", "/"))
    assert set(names) <= {"/parameter_events"}, names
    services = dict(node.get_service_names_and_types_by_node("visorhud", "/"))
    assert set(services) <= {"/visorhud/get_type_description"}, services  # added by ROS, read-only
