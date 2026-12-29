# visorHUD

A heads-up display for anything that moves: drones, rovers, boats, robot arms.
It draws over live video in the browser, so there is nothing to install on the viewing device.

**Status: 0.2, alpha.** Tested with simulated data, generated MAVLink packets and a made-up ROS 2 robot. Not yet used on real hardware.
visorHUD is an aid, not a certified instrument. Do not rely on it for safety.

## Start

visorHUD is not on PyPI yet. From a copy of this folder:

```bash
pip install ".[mavlink]"
visorhud demo              # a simulated drone
visorhud demo --faults     # the same, with attitude data that keeps failing
```

No Python? Open `docs/demo/index.html` in a browser.

### PX4 or ArduPilot

```python
import visorhud
hud = visorhud.start().connect("udpin:0.0.0.0:14550")
hud.wait()
```

or `visorhud mavlink udpin:0.0.0.0:14550`, or `visorhud mavlink /dev/ttyUSB0 --baud 57600`.

visorHUD only listens. It never sends anything to the vehicle, so it cannot ask for data either:
over a serial link the autopilot must already be streaming (ArduPilot: the `SRx_` or `MAVx_` rate parameters).
Only one program can listen on port 14550. Close QGroundControl or forward to a second port.

### ROS 2

```bash
source /opt/ros/jazzy/setup.bash
visorhud ros2
```

It finds the common topics by itself (odometry, IMU, battery, GPS, camera, detections, diagnostics, MAVROS) and prints
which topic feeds which field. Add your own with `--map /arm/force=custom.grip_force`.
[How to install it next to ROS, and all options](docs/ros2.md).

### Your own robot

```python
import time
import visorhud

hud = visorhud.start(layout="rover")
while True:
    hud.update(heading=read_compass(), battery={"percent": read_battery()},
               custom={"motor_temp": read_temperature()})
    time.sleep(0.05)
```

From any other language, send the same thing as JSON to `ws://localhost:8080/ws/in`:

```json
{"attitude": {"roll": 4.2, "pitch": -1.0}, "battery": {"percent": 81}}
```

### Video

| Source | How |
|---|---|
| OpenCV frames | `hud.frame(image)` (needs `pip install ".[video]"`) |
| Webcam or capture card on the viewing computer | add `&video=camera` to the address |
| Video file or stream the browser can play | add `&video=<url>` |
| OBS or another mixer | browser source with `&bg=transparent` |

Browsers cannot play RTSP. Read it with OpenCV and pass the frames to `hud.frame()`.

## Old data never looks live

A frozen horizon that looks real is worse than no horizon. So every value carries the time it was measured, and:

| State | What you see |
|---|---|
| Live | Normal colours |
| Stale | Grey, with a `STALE 1.2s` tag |
| Lost | The value is gone. A crossed red box says what is missing |

This is done by the renderer, not by each widget, so a new widget cannot forget it. A layout can change the
time limits (up to 60 s) but cannot turn them off. Delay counts too: data that arrives late is stale on arrival.
Frozen video and a lost connection have their own warnings, which no layout can remove.

What it cannot detect: a sensor that keeps sending the same wrong value.

## More

- [State format](docs/state-format.md): every field, its unit and its time limit
- [ROS 2](docs/ros2.md): topics, options, and what is left out on purpose
- [Layouts](docs/layouts.md): move things around, make your own
- [Widgets](docs/widgets.md): add a new kind of display
- [Contributing](CONTRIBUTING.md)

## Security

By default only your own computer can see or feed the HUD. `--host 0.0.0.0` lets everyone on your network **view** it
(there is no viewer password and no encryption). Sending data from another machine also needs `--input-token`.

## License

[Apache-2.0](LICENSE)
