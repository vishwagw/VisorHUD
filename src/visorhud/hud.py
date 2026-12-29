"""The public Python API."""
from __future__ import annotations

import asyncio
import json
import threading
import webbrowser
from pathlib import Path
from typing import Any

from .server import LAYOUTS, Frames, Server
from .state import State


class Hud:
    """A running HUD. Create one with :func:`visorhud.start`."""

    def __init__(
        self,
        layout: str | Path | dict = "fpv-drone",
        host: str = "127.0.0.1",
        port: int = 8080,
        input_token: str | None = None,
    ) -> None:
        self.state = State()
        self._frames = Frames()
        self._adapters: list[Any] = []
        self._layout_name, custom = _resolve_layout(layout)
        self._server = Server(self.state, self._frames, host, port, custom, input_token)
        self._loop = asyncio.new_event_loop()
        self._thread = threading.Thread(target=self._run, name="visorhud", daemon=True)
        self._ready = threading.Event()
        self._error: BaseException | None = None
        self._closed = threading.Event()

    # -- lifecycle ---------------------------------------------------------
    def _run(self) -> None:
        asyncio.set_event_loop(self._loop)
        try:
            self._loop.run_until_complete(self._server.start())
        except BaseException as e:  # reported to the caller of start()
            self._error = e
            self._ready.set()
            return
        self._ready.set()
        self._loop.run_forever()
        self._loop.run_until_complete(self._server.stop())
        self._loop.close()

    def start(self) -> "Hud":
        self._thread.start()
        self._ready.wait()
        if self._error:
            raise self._error
        return self

    @property
    def url(self) -> str:
        host = self._server.host
        host = {"0.0.0.0": "localhost", "::": "localhost"}.get(host, host)
        if ":" in host:
            host = f"[{host}]"
        return f"http://{host}:{self._server.port}/?layout={self._layout_name}"

    def close(self) -> None:
        if self._closed.is_set():
            return
        self._closed.set()
        for a in self._adapters:
            a.close()
        if self._thread.is_alive():
            self._loop.call_soon_threadsafe(self._loop.stop)
            self._thread.join(timeout=5)

    def wait(self) -> None:
        """Keep the HUD running until Ctrl+C."""
        try:
            while not self._closed.wait(0.5):
                pass
        except KeyboardInterrupt:
            pass
        finally:
            self.close()

    def __enter__(self) -> "Hud":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    # -- data --------------------------------------------------------------
    def update(self, *, age_ms: float = 0.0, **groups: Any) -> None:
        """Set any part of the state, e.g. ``update(attitude={"roll": 5})``.

        Send a value every time you measure it, even if it has not changed.
        A value that stops arriving is shown as stale, then removed.
        """
        self.state.update(groups, age_ms=age_ms)

    def frame(self, image: Any, *, age_ms: float = 0.0, quality: int = 80) -> None:
        """Show a video frame: JPEG bytes, or a BGR numpy array (OpenCV)."""
        if not isinstance(image, (bytes, bytearray, memoryview)):
            try:
                import cv2
            except ImportError:
                raise RuntimeError(
                    "Array frames need OpenCV: pip install 'visorhud[video]'"
                ) from None
            ok, buf = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, quality])
            if not ok:
                raise ValueError("Could not encode the frame as JPEG")
            image = buf.tobytes()
        self._frames.put(bytes(image), age_ms)

    def connect(self, url: str, **options: Any) -> "Hud":
        """Read telemetry from a MAVLink source, e.g. ``udpin:0.0.0.0:14550``."""
        from .adapters.mavlink import MavlinkAdapter

        return self._add(MavlinkAdapter(self.state, url, **options))

    def connect_ros2(self, *topics: str, **options: Any) -> "Hud":
        """Show a ROS 2 robot. Finds topics by itself, or name them. See docs/ros2.md."""
        from .adapters.ros2 import Ros2Adapter

        return self._add(Ros2Adapter(self.state, self._frames, topics, **options))

    def _add(self, adapter: Any) -> "Hud":
        adapter.start()
        self._adapters.append(adapter)
        return self


def _resolve_layout(layout: str | Path | dict) -> tuple[str, dict | None]:
    if isinstance(layout, dict):
        return "custom", layout
    if isinstance(layout, str) and (LAYOUTS / f"{layout}.json").is_file():
        return layout, None
    path = Path(layout)
    if path.is_file():
        return "custom", json.loads(path.read_text(encoding="utf-8"))
    names = ", ".join(sorted(p.stem for p in LAYOUTS.glob("*.json")))
    raise ValueError(f"No layout '{layout}'. Built in: {names}. Or give a path to a file.")


def start(open_browser: bool = True, **options: Any) -> Hud:
    """Start a HUD and open it in the browser."""
    hud = Hud(**options).start()
    if open_browser:
        webbrowser.open(hud.url)
    return hud
