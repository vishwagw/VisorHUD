"""Command line: visorhud demo | mavlink | serve"""
from __future__ import annotations

import argparse
import logging
import time

from . import __version__
from .hud import start
from .sim import sample


def main(argv: list[str] | None = None) -> None:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--layout", default="fpv-drone", help="built-in name or path to a JSON file")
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
    sub.add_parser("serve", parents=[common], help="wait for JSON on /ws/in")
    args = p.parse_args(argv)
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

    if args.cmd == "mavlink":
        try:
            hud.connect(args.url, baud=args.baud, system_id=args.system_id)
        except (OSError, RuntimeError) as e:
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
