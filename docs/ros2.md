# ROS 2

Tested with Humble and Jazzy. visorHUD only subscribes; it never publishes to a robot topic.

## Install

visorHUD must run in the same Python as ROS. On Ubuntu:

```bash
source /opt/ros/jazzy/setup.bash
python3 -m venv --system-site-packages ~/visorhud-env
~/visorhud-env/bin/pip install ".[video]"      # from this folder; [video] is for raw camera topics
~/visorhud-env/bin/visorhud ros2
```

No robot at hand? Run `python3 examples/fake_ros2_robot.py` in another terminal.

From Python: `visorhud.start(layout="robot").connect_ros2()`. The options below are the same, as arguments.

## What it finds by itself

| Message | Shown as |
|---|---|
| `nav_msgs/Odometry` | track from the start, speed |
| `sensor_msgs/Imu` | roll, pitch (corrected for mounting with `/tf_static`) |
| `sensor_msgs/BatteryState` | charge, voltage, current |
| `sensor_msgs/NavSatFix` | position, fix |
| `sensor_msgs/Image`, `CompressedImage` | the picture (compressed first; depth images are skipped) |
| `vision_msgs/Detection2DArray` | target boxes |
| `diagnostic_msgs/DiagnosticArray` on `/diagnostics` | warnings |
| `mavros_msgs/State`, `VfrHud`, `HomePosition` | mode, armed, speeds, heading, home |

Every field has one source, and the terminal shows which (`attitude.roll <- /imu/data`).
The default layout is `robot`. With GPS try `--layout rover`, for a drone `--layout fpv-drone`.

## What it leaves out on purpose

These would show a number that looks right and is not. Name the topic with `--topic` if you know it is good.

- **Heading from an IMU.** Many have no compass, so their yaw starts at 0 wherever they point. `--topic /imu/data`
- **Roll, pitch, height and climb from odometry.** Wheel odometry always says exactly 0. `--topic /odom`
- **`TwistStamped`.** It may be a command, not a measurement. `--topic /my/velocity`
- **Altitude from `NavSatFix`.** ROS gives height above the WGS 84 ellipsoid, which can differ from sea level by
  100 m. It is never shown as altitude.
- **A GPS position whose status is "no fix" or "unknown".**
- **Two robots at once.** With `/uav1/...` and `/uav2/...` on the network it shows neither until you choose:
  `--namespace /uav1`

## Options

| Option | Use |
|---|---|
| `--topic /name` | use this topic first, and everything in it |
| `--map /topic=field` | show a `std_msgs` number, text or true/false |
| `--map /joint_states:position.1=custom.elbow` | the same for a value inside any message |
| `--namespace /uav1` | only this robot |
| `--no-auto` | only what you named |
| `--sim-time` | for a simulator, or `ros2 bag play --clock` |
| `--arrival-time` | ignore time stamps in messages |
| `--base-frame` | body frame, if it is not `base_link` |
| `--image-size 1280x720` | size of the detector's input, if no camera topic is shown |

A mapped value needs a `readout` widget to be seen; see [Layouts](layouts.md).

## Everything says LOST

The age of a value is counted from the time stamp in the message. If the robot's clock is wrong, all its data looks
old, and the terminal says so. Best: set the clock (chrony or NTP). Otherwise use `--arrival-time`. Data is then
only marked stale when it stops coming, and network delay is no longer noticed.

A robot clock that runs **ahead** hides delay: its data counts as new. The terminal warns from 10 s difference.

## Known limits

- PX4's own ROS 2 messages (`px4_msgs`) are not read. Use `visorhud mavlink` or MAVROS.
- MAVROS status texts are not shown, only `/diagnostics`.
- After the first choice, a field keeps its topic until you restart visorHUD.
- `Detection2DArray` boxes are assumed to belong to the shown picture.
