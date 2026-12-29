"""ROS 2 adapter. Subscribes only: it never publishes to a robot topic."""
from __future__ import annotations

import importlib
import logging
import threading
import time
from collections import defaultdict
from typing import Any, Callable, Iterable, Mapping

from ..server import Frames as VideoFrames
from ..state import FIELDS, FREE_GROUPS, State, StateError
from . import ros2_messages as m

log = logging.getLogger("visorhud.ros2")

ATTITUDE = ("attitude.roll", "attitude.pitch")
VIDEO = "video"
IMU, ODOM = "sensor_msgs/msg/Imu", "nav_msgs/msg/Odometry"
IMAGE, JPEG = "sensor_msgs/msg/Image", "sensor_msgs/msg/CompressedImage"
FLOAT = "std_msgs/msg/Float64"

#: What each message type can give, best source first.
PROVIDES: dict[str, tuple[str, ...]] = {
    "mavros_msgs/msg/State": ("status.mode", "status.armed"),
    "mavros_msgs/msg/VfrHud": ("velocity.ground", "velocity.air", "velocity.climb",
                               "heading.deg", "position.alt_msl"),
    "mavros_msgs/msg/HomePosition": ("home.lat", "home.lon"),
    IMU: (*ATTITUDE, "heading.deg"),
    "sensor_msgs/msg/NavSatFix": ("position.lat", "position.lon", "gps.fix"),
    "sensor_msgs/msg/BatteryState": ("battery.percent", "battery.voltage", "battery.current"),
    ODOM: ("local.x", "local.y", "local.yaw", "velocity.ground", *ATTITUDE,
           "velocity.climb", "position.alt_rel"),
    "geometry_msgs/msg/TwistStamped": ("velocity.ground", "velocity.climb"),
    "vision_msgs/msg/Detection2DArray": ("detections",),
    "diagnostic_msgs/msg/DiagnosticArray": ("warnings",),
    JPEG: (VIDEO,),
    IMAGE: (VIDEO,),
}
#: Left out unless the user names the topic, because a wrong value would look right.
ONLY_IF_NAMED: dict[str, tuple[str, ...]] = {
    # Many IMUs have no compass; their yaw starts at zero wherever they point.
    IMU: ("heading.deg",),
    # Wheel odometry is flat: roll, pitch and height are always exactly 0.
    ODOM: (*ATTITUDE, "velocity.climb", "position.alt_rel"),
    # Can be a command and not a measurement.
    "geometry_msgs/msg/TwistStamped": ("velocity.ground", "velocity.climb"),
}
#: Plain numbers that MAVROS publishes under a fixed name.
BY_NAME = {"/global_position/compass_hdg": "heading.deg", "/global_position/rel_alt": "position.alt_rel"}
COMMAND_WORDS = ("cmd", "command", "setpoint", "goal", "target", "desired", "reference")


def rank(name: str) -> tuple:
    """Sort key: the most useful of several topics of one type comes first."""
    low = name.lower()
    return ("raw" in low, not ("filtered" in low or "fused" in low), len(name), name)


def usable(name: str, kind: str) -> bool:
    low = name.lower()
    if any(w in low for w in COMMAND_WORDS):
        return False
    if kind in (IMAGE, JPEG):
        return not any(w in low for w in ("depth", "mask", "disparity", "theora"))
    if kind.endswith("DiagnosticArray"):
        return low.endswith("/diagnostics")
    return True


def several_robots(topics: Mapping[str, str]) -> list[str]:
    """Namespaces that look like copies of one robot, e.g. /uav1 and /uav2."""
    by_ns: dict[str, set[tuple[str, str]]] = defaultdict(set)
    for name, kind in topics.items():
        ns, _, rest = name.lstrip("/").partition("/")
        if rest and kind in PROVIDES and kind not in (IMAGE, JPEG):
            by_ns["/" + ns].add((rest, kind))
    names = sorted(by_ns)
    return sorted({n for a in names for b in names if a != b
                   and len(by_ns[a] & by_ns[b]) >= 2 for n in (a, b)})


def plan(topics: Mapping[str, str], named: Iterable[str] = (), auto: bool = True,
         taken: Mapping[str, str] = {}, refused: Iterable[tuple[str, str]] = ()) -> dict[str, str]:
    """Decide which topic feeds which field: {field: topic}.

    Each field has exactly one source, so two sensors never fight over it.
    """
    out = dict(taken)
    refused = set(refused)
    named = [n for n in named if n in topics]

    def claim(name: str, fields: Iterable[str]) -> None:
        for f in fields:
            if f not in out and (name, f) not in refused:
                out[f] = name

    for name in named:
        claim(name, PROVIDES.get(topics[name], ()))
    if auto:
        for kind, fields in PROVIDES.items():
            safe = [f for f in fields if f not in ONLY_IF_NAMED.get(kind, ())]
            for name in sorted((n for n, k in topics.items() if k == kind and usable(n, kind)), key=rank):
                claim(name, safe)
        for name in sorted(topics):
            for ending, field in BY_NAME.items():
                if topics[name] == FLOAT and name.endswith(ending):
                    claim(name, [field])
    return out


def check_field(field: str) -> None:
    group, _, name = field.partition(".")
    if not name or not (group in FREE_GROUPS or name in FIELDS.get(group, ())):
        raise StateError(f"cannot map to '{field}'. Use a field from docs/state-format.md, "
                         "or custom.<any name>")


class Ros2Adapter:
    """
    topics      topics to use first, and in full (see docs/ros2.md)
    map         {"/topic": "custom.name"} or {"/topic:path.in.message": "custom.name"}
    auto        look for well-known message types
    namespace   only look at topics under this name, e.g. "/uav1"
    image_size  (width, height) in pixels, for detections without a picture
    base_frame  frame of the vehicle body, used to correct for IMU mounting
    stamps      "header": age from the message time. "arrival": from when it came in
    """

    SCAN_SECONDS = 1.0

    def __init__(self, state: State, frames: VideoFrames, topics: Iterable[str] = (),
                 map: Mapping[str, str] | None = None, auto: bool = True, namespace: str = "",
                 image_size: tuple[int, int] | None = None, base_frame: str = "base_link",
                 stamps: str = "header", use_sim_time: bool = False) -> None:
        if stamps not in ("header", "arrival"):
            raise ValueError("stamps: use 'header' or 'arrival'")
        self._map: dict[str, list[tuple[str, str]]] = defaultdict(list)
        for source, field in (map or {}).items():
            check_field(field)
            name, _, path = source.partition(":")
            self._map["/" + name.lstrip("/")].append((path or "data", field))
        try:
            import rclpy
            from rclpy.executors import SingleThreadedExecutor
            from rclpy.parameter import Parameter
            from rclpy.signals import SignalHandlerOptions
        except ImportError as e:
            raise RuntimeError(
                "ROS 2 was not found. Run 'source /opt/ros/<distro>/setup.bash' first, and use "
                f"the same Python as ROS (see docs/ros2.md). [{e}]") from None
        self._state, self._frames = state, frames
        self._named = ["/" + t.lstrip("/") for t in topics]
        self._auto, self._base, self._stamps = auto, base_frame, stamps
        self._namespace = "/" + namespace.strip("/") if namespace.strip("/") else ""
        self._fixed_size = image_size
        self._seen_size: tuple[int, int] | None = None
        self._sources: dict[str, str] = {f: t for t, l in self._map.items() for _, f in l}
        self._refused: set[tuple[str, str]] = set()
        self._subs: dict[str, Any] = {}
        self._kinds: dict[str, str] = {}
        self._tf = m.Frames()
        self._diag = m.Diagnostics()
        self._batteries: dict[str, m.Battery] = defaultdict(m.Battery)
        self._told: set[str] = set()
        self._scans = 0

        # Our own context, so that a program which already uses rclpy is not disturbed.
        self._context = rclpy.Context()
        rclpy.init(context=self._context, signal_handler_options=SignalHandlerOptions.NO)
        self._node = rclpy.create_node(
            "visorhud", context=self._context, enable_rosout=False, start_parameter_services=False,
            parameter_overrides=[Parameter("use_sim_time", Parameter.Type.BOOL, use_sim_time)])
        self._executor = SingleThreadedExecutor(context=self._context)
        self._executor.add_node(self._node)
        from rclpy.clock import Clock, ClockType
        steady = Clock(clock_type=ClockType.STEADY_TIME)  # keep going when sim time is paused
        self._node.create_timer(self.SCAN_SECONDS, self._guard(self._scan), clock=steady)
        self._node.create_timer(0.5, self._guard(self._send_warnings), clock=steady)
        self._subscribe("/tf_static", "tf2_msgs/msg/TFMessage",
                        lambda msg: self._tf.add(msg.transforms), latched=True)
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="visorhud-ros2", daemon=True)

    # -- lifecycle ---------------------------------------------------------
    def start(self) -> None:
        self._thread.start()

    def _run(self) -> None:
        while not self._stop.is_set() and self._context.ok():
            self._executor.spin_once(timeout_sec=0.2)

    def close(self) -> None:
        self._stop.set()
        if self._thread.is_alive():
            self._thread.join(timeout=2)
        self._executor.shutdown(timeout_sec=1)
        self._node.destroy_node()
        self._context.try_shutdown()

    @property
    def sources(self) -> dict[str, str]:
        """Which topic feeds which field right now."""
        return dict(self._sources)

    def _tell(self, text: str, level: int = logging.WARNING) -> None:
        if text not in self._told:  # once is enough
            self._told.add(text)
            log.log(level, text)

    def _guard(self, fn: Callable, name: str = "") -> Callable:
        """One bad message must not stop the display."""
        def run(*args: Any) -> None:
            try:
                fn(*args)
            except Exception as e:
                self._tell(f"{name or 'ROS 2'}: {type(e).__name__}: {e}")
        return run

    # -- finding topics ----------------------------------------------------
    def _scan(self) -> None:
        self._scans += 1
        topics = {}
        for name, kinds in self._node.get_topic_names_and_types():
            if self._node.count_publishers(name) == 0:
                continue  # somebody listens, nobody talks
            if len(kinds) == 1:
                topics[name] = kinds[0]
        for name in [*self._named, *self._map]:
            if name in topics:
                if name in self._named and topics[name] not in PROVIDES:
                    self._tell(f"{name}: {topics[name]} is not a known type. Use a map, e.g. "
                               f"--map {name}=custom.my_value")
            elif self._scans == 5:
                self._tell(f"Waiting for {name}: nobody publishes it yet")
        if self._scans < 2:
            return  # discovery needs a moment, or we would choose from half a list

        visible = {n: k for n, k in topics.items()
                   if not self._namespace or n.startswith(self._namespace + "/") or n in self._named}
        auto = self._auto
        if auto and not self._namespace:
            robots = several_robots(visible)
            if robots:
                auto = False  # never mix two vehicles on one display
                self._tell(f"Several robots found: {', '.join(robots)}. "
                           f"Choose one, e.g. --namespace {robots[0]}")
        before = dict(self._sources)
        self._sources = plan(visible, self._named, auto, self._sources, self._refused)
        for field, name in self._sources.items():
            if before.get(field) != name:
                log.info("%-18s <- %s", field, name)
        for name in set(self._sources.values()):
            if name in topics and name not in self._subs:
                self._listen(name, topics[name])
        if self._scans == 6 and not self._subs.keys() - {"/tf_static"}:
            self._tell("No usable topics yet. Check ROS_DOMAIN_ID, or name them with --topic / --map")

    def _listen(self, name: str, kind: str) -> None:
        self._kinds[name] = kind
        latched = any(i.qos_profile.durability.name == "TRANSIENT_LOCAL"
                      for i in self._node.get_publishers_info_by_topic(name))
        self._subscribe(name, kind, lambda msg, n=name: self._receive(n, msg), latched)

    def _subscribe(self, name: str, kind: str, callback: Callable, latched: bool = False) -> None:
        from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy
        # Best effort and volatile match every publisher. The defaults do not:
        # they silently receive nothing from most sensor drivers.
        qos = QoSProfile(depth=100 if latched else 1 if kind in (IMAGE, JPEG) else 10,
                         reliability=ReliabilityPolicy.RELIABLE if latched else ReliabilityPolicy.BEST_EFFORT,
                         durability=DurabilityPolicy.TRANSIENT_LOCAL if latched else DurabilityPolicy.VOLATILE)
        package, _, type_name = kind.split("/")
        try:
            cls = getattr(importlib.import_module(f"{package}.msg"), type_name)
        except (ImportError, AttributeError):
            self._tell(f"{name}: message type {kind} is not installed here")
            self._subs[name] = None
            return
        self._subs[name] = self._node.create_subscription(cls, name, self._guard(callback, name), qos)

    # -- receiving ---------------------------------------------------------
    def _age_ms(self, name: str, msg: Any) -> float:
        stamp = getattr(getattr(msg, "header", None), "stamp", None)
        if self._stamps == "arrival" or stamp is None or (stamp.sec == 0 and stamp.nanosec == 0):
            return 0.0
        now = self._node.get_clock().now().nanoseconds
        age = (now - stamp.sec * 1_000_000_000 - stamp.nanosec) / 1e6
        if abs(age) > 10_000:
            self._tell(f"{name}: its time stamps are {abs(age) / 1000:.0f} s "
                       f"{'old' if age > 0 else 'in the future'}. Is the robot's clock set? "
                       "For a simulator or a bag use --sim-time. If you cannot fix the clock, "
                       "--arrival-time ignores the stamps (and hides network delay)")
        return max(0.0, age)

    def _receive(self, name: str, msg: Any) -> None:
        age = self._age_ms(name, msg)
        flat: dict[str, Any] = {}
        for path, field in self._map.get(name, ()):
            flat[field] = m.pick(msg, path)
        owned = [f for f, t in self._sources.items() if t == name and f not in flat]
        if VIDEO in owned:
            self._video(name, msg, age)
            owned.remove(VIDEO)
        if "warnings" in owned:
            self._diag.add(msg, time.monotonic())
            owned.remove("warnings")
        if owned:
            values = self._convert(name, msg)
            for f in owned:
                if f in values:
                    flat[f] = values[f]
                else:  # e.g. an IMU without orientation: let another topic have it
                    self._refused.add((name, f))
                    del self._sources[f]
        update: dict[str, Any] = {}
        for f, v in flat.items():
            group, _, key = f.partition(".")
            if key:
                update.setdefault(group, {})[key] = v
            else:
                update[group] = v
        if update:
            self._state.update(update, age_ms=age)

    def _convert(self, name: str, msg: Any) -> dict[str, Any]:
        kind = self._kinds[name]
        if kind == IMU:
            mount = self._tf.between(self._base, msg.header.frame_id)
            if mount is None:
                self._tell(f"{name}: no /tf_static between '{self._base}' and "
                           f"'{msg.header.frame_id}'. Assuming the IMU is mounted level, facing forward")
            return m.imu(msg, mount or m.IDENTITY)
        if kind.endswith("/BatteryState"):
            b = self._batteries[name]
            out = b(msg)
            if b.wrong_scale:
                self._tell(f"{name}: percentage is 0-100, ROS says 0-1. Reading it as 0-100")
            return out
        if kind.endswith("/Detection2DArray"):
            size = self._fixed_size or self._seen_size
            if not size and VIDEO not in self._sources:
                self._tell(f"{name}: boxes are in pixels and there is no picture. Give --image-size")
            return m.detections(msg, size)
        if kind == FLOAT:
            return {f: msg.data for e, f in BY_NAME.items() if name.endswith(e)}
        return {ODOM: m.odometry, "sensor_msgs/msg/NavSatFix": m.navsatfix,
                "geometry_msgs/msg/TwistStamped": m.twist_stamped,
                "mavros_msgs/msg/State": m.mavros_state, "mavros_msgs/msg/VfrHud": m.mavros_vfr_hud,
                "mavros_msgs/msg/HomePosition": m.mavros_home}[kind](msg)

    def _video(self, name: str, msg: Any, age: float) -> None:
        if self._kinds[name] == JPEG and "jp" in msg.format.lower():
            data = bytes(msg.data)
            self._seen_size = m.jpeg_size(data)
        else:
            try:
                import cv2
                import numpy as np
            except ImportError:
                self._tell(f"{name}: this picture format needs OpenCV: pip install 'visorhud[video]'")
                return
            if self._kinds[name] == JPEG:
                img = cv2.imdecode(np.frombuffer(msg.data, np.uint8), cv2.IMREAD_COLOR)
                if img is None:
                    raise ValueError(f"cannot read picture format '{msg.format}'")
            else:
                img = m.image_to_bgr(msg)
            self._seen_size = (img.shape[1], img.shape[0])
            data = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tobytes()
        self._frames.put(data, age)

    def _send_warnings(self) -> None:
        now = time.monotonic()
        if now - self._diag.heard < 3:
            self._state.update({"warnings": self._diag.warnings(now)})
