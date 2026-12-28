"""HTTP + WebSocket server. Serves the HUD page and streams state to it.

The server never sends anything to a vehicle. It is display only.
"""
from __future__ import annotations

import asyncio
import hmac
import ipaddress
import json
import re
import struct
import threading
from pathlib import Path
from urllib.parse import urlsplit

from aiohttp import WSMsgType, web

from .state import State, StateError, now_ms

HERE = Path(__file__).parent
STATIC = HERE / "static"
LAYOUTS = HERE / "layouts"
SEND_INTERVAL = 1 / 30
HEARTBEAT_MS = 200.0
MAX_MESSAGE = 1 << 20
_NAME = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def is_loopback(host: str | None) -> bool:
    if host is None:
        return False
    if host == "localhost":
        return True
    try:
        ip = ipaddress.ip_address(host.split("%")[0])
    except ValueError:
        return False
    mapped = getattr(ip, "ipv4_mapped", None)
    return (mapped or ip).is_loopback


class Frames:
    """Latest video frame only. Old frames are dropped, never queued."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._frame: tuple[int, float, bytes] | None = None

    def put(self, jpeg: bytes, age_ms: float = 0.0) -> None:
        with self._lock:
            seq = self._frame[0] + 1 if self._frame else 1
            self._frame = (seq, now_ms() - age_ms, jpeg)

    def since(self, seq: int) -> tuple[int, float, bytes] | None:
        with self._lock:
            f = self._frame
            return f if f and f[0] > seq else None


class Server:
    def __init__(
        self,
        state: State,
        frames: Frames,
        host: str = "127.0.0.1",
        port: int = 8080,
        custom_layout: dict | None = None,
        input_token: str | None = None,
    ) -> None:
        self.state = state
        self.frames = frames
        self.host = host
        self.port = port
        self.custom_layout = custom_layout
        self.input_token = input_token
        self._runner: web.AppRunner | None = None

    # -- lifecycle ---------------------------------------------------------
    def app(self) -> web.Application:
        app = web.Application(middlewares=[self._guard])
        app.router.add_get("/", self._index)
        app.router.add_get("/ws", self._ws_view)
        app.router.add_get("/ws/in", self._ws_input)
        app.router.add_get("/layouts/{name}.json", self._layout)
        app.router.add_static("/static/", STATIC)
        return app

    async def start(self) -> None:
        if not (STATIC / "index.html").exists():
            raise RuntimeError(
                "The web files are missing. From a source checkout run: "
                "cd web && npm ci && npm run build"
            )
        self._runner = web.AppRunner(self.app(), access_log=None, shutdown_timeout=1)
        await self._runner.setup()
        site = web.TCPSite(self._runner, self.host, self.port)
        await site.start()
        self.port = self._runner.addresses[0][1]  # real port when 0 was asked for

    async def stop(self) -> None:
        if self._runner:
            await self._runner.cleanup()

    # -- security ----------------------------------------------------------
    @web.middleware
    async def _guard(self, request: web.Request, handler):
        """Stop other websites from talking to a HUD running on this machine."""
        try:
            host = urlsplit(f"//{request.host}").hostname
        except ValueError:
            host = None
        if is_loopback(self.host) and not is_loopback(host):
            raise web.HTTPForbidden(text="Unexpected Host header")  # DNS rebinding
        origin = request.headers.get("Origin")
        if origin and urlsplit(origin).netloc != request.host:
            raise web.HTTPForbidden(text="Cross-origin requests are not allowed")
        return await handler(request)

    # -- pages -------------------------------------------------------------
    async def _index(self, request: web.Request) -> web.StreamResponse:
        return web.FileResponse(
            STATIC / "index.html", headers={"Cache-Control": "no-cache"}
        )

    async def _layout(self, request: web.Request) -> web.StreamResponse:
        name = request.match_info["name"]
        if name == "custom" and self.custom_layout is not None:
            return web.json_response(self.custom_layout)
        path = LAYOUTS / f"{name}.json"
        if not _NAME.match(name) or not path.is_file():
            raise web.HTTPNotFound(text=f"No layout called '{name}'")
        return web.FileResponse(path, headers={"Cache-Control": "no-cache"})

    # -- viewers -----------------------------------------------------------
    async def _ws_view(self, request: web.Request) -> web.WebSocketResponse:
        ws = web.WebSocketResponse(heartbeat=5, max_msg_size=4096)
        await ws.prepare(request)
        sender = asyncio.create_task(self._send_loop(ws))
        try:
            async for msg in ws:
                if msg.type != WSMsgType.TEXT:
                    continue
                try:
                    data = json.loads(msg.data)
                    if data.get("type") == "ping":
                        # Lets the browser map our clock onto its own.
                        await ws.send_json({"type": "pong", "c": data["c"], "t": now_ms()})
                except (ValueError, KeyError, AttributeError):
                    continue
                except ConnectionError:
                    break
        finally:
            sender.cancel()
        return ws

    async def _send_loop(self, ws: web.WebSocketResponse) -> None:
        """Send only the latest values, so a slow link skips updates
        instead of falling further and further behind."""
        seq, values = self.state.since(-1)
        frame_seq = 0
        try:
            await ws.send_json({"type": "snapshot", "v": 1, "t": now_ms(), "values": values})
            last = now_ms()
            while not ws.closed:
                await asyncio.sleep(SEND_INTERVAL)
                seq, values = self.state.since(seq)
                if values or now_ms() - last >= HEARTBEAT_MS:
                    last = now_ms()
                    await ws.send_json({"type": "state", "t": last, "values": values})
                frame = self.frames.since(frame_seq)
                if frame:
                    frame_seq, stamp, jpeg = frame
                    await ws.send_bytes(struct.pack("<d", stamp) + jpeg)
        except (ConnectionError, RuntimeError):
            pass

    # -- JSON input --------------------------------------------------------
    async def _ws_input(self, request: web.Request) -> web.WebSocketResponse:
        if self.input_token is not None:
            given = request.query.get("token", "")
            if not hmac.compare_digest(given.encode(), self.input_token.encode()):
                raise web.HTTPForbidden(text="Missing or wrong input token")
        elif not is_loopback(request.remote):
            raise web.HTTPForbidden(
                text="Input from other machines needs a token. Start with input_token=..."
            )
        ws = web.WebSocketResponse(heartbeat=5, max_msg_size=MAX_MESSAGE)
        await ws.prepare(request)
        async for msg in ws:
            if msg.type != WSMsgType.TEXT:
                continue
            try:
                data = json.loads(msg.data)
                if not isinstance(data, dict):
                    raise StateError("expected a JSON object")
                age = data.pop("age_ms", 0.0)
                self.state.update(data, age_ms=age)
            except ValueError as e:  # bad JSON and StateError
                await ws.send_json({"type": "error", "error": str(e)})
        return ws
