"""Command line: visorhud demo | mavlink | ros2 | serve"""
from __future__ import annotations

import argparse
import logging
import time

from . import __version__
from .hud import start
from .sim import sample


def _mapping(text: str) -> tuple[str, str]:
    source, eq, field = text.partition("=")
    if not (source and eq and field):
        raise argparse.ArgumentTypeError("expected /topic=field, e.g. /arm/force=custom.grip_force")
    return source, field


def _size(text: str) -> tuple[int, int]:
    try:
        w, h = (int(v) for v in text.lower().split("x"))
    except ValueError:
        w = h = 0
    if w <= 0 or h <= 0:
        raise argparse.ArgumentTypeError("expected WIDTHxHEIGHT, e.g. 1280x720")
    return w, h


def main(argv: list[str] | None = None) -> None:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--layout", help="built-in name or path to a JSON file")
    common.add_argument("--host", default="127.0.0.1", help="0.0.0.0 lets other devices view")
    common.add_argument("--port", type=int, default=8080)
    common.add_argument("--input-token", help="allow JSON input from other machines with this token")
    common.add_argument("--no-browser", action="store_true")

    p = argparse.ArgumentParser(prog="visorhud", description="A heads-up display for anything that moves.")
    p.add_argument("--version", action="version", version=__version__)
    sub = p.add_subparsers(dest="cmd", required=True)
    demo = sub.add_parser("demo", parents=[common], help="fly a simulated vehicle")
    demo.add_argument("--faults", action="store_true",
                      help="stop the attitude data for 8 of every 20 seconds")
    mav = sub.add_parser("mavlink", parents=[common], help="show a PX4 or ArduPilot vehicle")
    mav.add_argument("url", help="e.g. udpin:0.0.0.0:14550 or /dev/ttyUSB0")
    mav.add_argument("--baud", type=int, default=57600)
    mav.add_argument("--system-id", type=int, help="vehicle to show (default: first one heard)")
    ros = sub.add_parser("ros2", parents=[common], help="show a ROS 2 robot")
    ros.add_argument("--topic", action="append", default=[], metavar="/NAME",
                     help="use this topic first, and everything in it (repeatable)")
    ros.add_argument("--map", action="append", default=[], type=_mapping, metavar="/TOPIC[:PATH]=FIELD",
                     help="show any value, e.g. /arm/force=custom.grip_force (repeatable)")
    ros.add_argument("--namespace", default="", help="only this robot, e.g. /uav1")
    ros.add_argument("--no-auto", action="store_true", help="only use --topic and --map")
    ros.add_argument("--image-size", type=_size, metavar="WxH", help="for detections without a picture")
    ros.add_argument("--base-frame", default="base_link")
    ros.add_argument("--sim-time", action="store_true", help="use /clock (simulator or bag)")
    ros.add_argument("--arrival-time", action="store_true", help="ignore the time stamps in messages")
    sub.add_parser("serve", parents=[common], help="wait for JSON on /ws/in")
    args = p.parse_args(argv)
    args.layout = args.layout or ("robot" if args.cmd == "ros2" else "fpv-drone")
    logging.basicConfig(level=logging.INFO, format="%(message)s")

    try:
        hud = start(open_browser=False, layout=args.layout, host=args.host,
                    port=args.port, input_token=args.input_token)
    except (OSError, ValueError, RuntimeError) as e:
        p.exit(1, f"visorhud: {e}\n")
    url = hud.url + ("&scene=1" if args.cmd == "demo" else "")
    print(f"visorHUD: {url}   (Ctrl+C to stop)", flush=True)
    if not args.no_browser:
        import webbrowser
        webbrowser.open(url)

    if args.cmd in ("mavlink", "ros2"):
        try:
            if args.cmd == "mavlink":
                hud.connect(args.url, baud=args.baud, system_id=args.system_id)
            else:
                hud.connect_ros2(*args.topic, map=dict(args.map), auto=not args.no_auto,
                                 namespace=args.namespace, image_size=args.image_size,
                                 base_frame=args.base_frame, use_sim_time=args.sim_time,
                                 stamps="arrival" if args.arrival_time else "header")
        except (OSError, RuntimeError, ValueError) as e:
            hud.close()
            p.exit(1, f"visorhud: {e}\n")
    if args.cmd != "demo":
        hud.wait()
        return
    kind = "rover" if args.layout == "rover" else "drone"
    t0 = time.monotonic()
    try:
        while True:
            t = time.monotonic() - t0
            data = sample(kind, t)
            if args.faults and t % 20 > 12:
                del data["attitude"]
            hud.state.update(data)
            time.sleep(1 / 30)
    except KeyboardInterrupt:
        pass
    finally:
        hud.close()
