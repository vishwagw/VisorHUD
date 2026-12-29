"""A made-up ROS 2 robot, to try `visorhud ros2` without hardware.

Run it in one terminal and `visorhud ros2` in another. Needs numpy, vision_msgs.
"""
import math
import time

import numpy as np
import rclpy
from diagnostic_msgs.msg import DiagnosticArray, DiagnosticStatus
from nav_msgs.msg import Odometry
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import BatteryState, Image, Imu
from std_msgs.msg import Float32
from vision_msgs.msg import Detection2D, Detection2DArray, ObjectHypothesisWithPose

W, H = 640, 360
rclpy.init()
node = rclpy.create_node("fake_robot")
odom = node.create_publisher(Odometry, "/odom", 10)
imu = node.create_publisher(Imu, "/imu/data", qos_profile_sensor_data)
battery = node.create_publisher(BatteryState, "/battery_state", 10)
image = node.create_publisher(Image, "/camera/image_raw", qos_profile_sensor_data)
boxes = node.create_publisher(Detection2DArray, "/detections", 10)
diagnostics = node.create_publisher(DiagnosticArray, "/diagnostics", 10)
force = node.create_publisher(Float32, "/arm/force", 10)
floor = np.zeros((H, W, 3), np.uint8)
floor[: H // 2] = (150, 165, 175)
floor[H // 2:] = (95, 85, 75)
start = time.monotonic()


def stamp(msg, frame="base_link"):
    msg.header.stamp, msg.header.frame_id = node.get_clock().now().to_msg(), frame
    return msg


def tick():
    t = time.monotonic() - start
    a = t * 0.25
    o = stamp(Odometry(), "odom")
    o.pose.pose.position.x, o.pose.pose.position.y = 3 * math.sin(a), 3 * (1 - math.cos(a))
    o.pose.pose.orientation.z, o.pose.pose.orientation.w = math.sin(a / 2), math.cos(a / 2)
    o.twist.twist.linear.x = 0.75
    odom.publish(o)
    i = stamp(Imu())
    half_pitch = math.radians(-6) / 2  # nose up 6 degrees
    i.orientation.y, i.orientation.w = math.sin(half_pitch), math.cos(half_pitch)
    imu.publish(i)
    battery.publish(stamp(BatteryState(percentage=0.24, voltage=22.1, current=-4.2)))
    force.publish(Float32(data=12.5 + math.sin(t)))

    x = int(W * (0.5 + 0.25 * math.sin(t * 0.6)))
    frame = floor.copy()
    frame[150:270, x - 30:x + 30] = (210, 90, 40)
    m = stamp(Image(height=H, width=W, encoding="rgb8", step=W * 3))
    m.data.frombytes(frame.tobytes()) if hasattr(m.data, "frombytes") else setattr(m, "data", frame.tobytes())
    image.publish(m)
    d = Detection2D(id="3")
    d.bbox.center.position.x, d.bbox.center.position.y = float(x), 210.0
    d.bbox.size_x, d.bbox.size_y = 60.0, 120.0
    r = ObjectHypothesisWithPose()
    r.hypothesis.class_id, r.hypothesis.score = "person", 0.93
    d.results = [r]
    boxes.publish(stamp(Detection2DArray(detections=[d])))


def slow():
    s = DiagnosticStatus(name="base/left_motor", level=DiagnosticStatus.WARN, message="Temperature high")
    diagnostics.publish(stamp(DiagnosticArray(status=[s])))


node.create_timer(1 / 20, tick)
node.create_timer(1.0, slow)
try:
    rclpy.spin(node)
except KeyboardInterrupt:
    pass
