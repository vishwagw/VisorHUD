import asyncio
import json
import struct
import time

import aiohttp
import pytest

from visorhud import Hud


@pytest.fixture
def hud():
    h = Hud(port=0).start()
    yield h
    h.close()


def base(h):
    return f"http://127.0.0.1:{h._server.port}"


def run(coro):
    return asyncio.run(asyncio.wait_for(coro, 10))


async def read_until(ws, test):
    async for m in ws:
        d = json.loads(m.data) if m.type == aiohttp.WSMsgType.TEXT else m.data
        if test(d):
            return d


def test_snapshot_updates_heartbeat_and_pong(hud):
    hud.update(battery={"percent": 80})

    async def go():
        async with aiohttp.ClientSession() as s, s.ws_connect(base(hud) + "/ws") as ws:
            snap = json.loads((await ws.receive()).data)
            assert snap["type"] == "snapshot" and snap["values"]["battery.percent"][0] == 80
            assert 0 <= snap["t"] - snap["values"]["battery.percent"][1] < 2000
            hud.update(battery={"percent": 79}, age_ms=0)
            await read_until(ws, lambda d: d["values"].get("battery.percent", [0])[0] == 79)
            await read_until(ws, lambda d: d["type"] == "state" and not d["values"])  # heartbeat
            await ws.send_json({"type": "ping", "c": 12.5})
            assert (await read_until(ws, lambda d: d["type"] == "pong"))["c"] == 12.5
    run(go())


def test_video_frame_carries_capture_time(hud):
    async def go():
        async with aiohttp.ClientSession() as s, s.ws_connect(base(hud) + "/ws") as ws:
            hud.frame(b"jpegdata", age_ms=250)
            got = await read_until(ws, lambda d: isinstance(d, bytes))
            assert got[8:] == b"jpegdata"
            assert 250 <= time.monotonic() * 1000 - struct.unpack("<d", got[:8])[0] < 3000
    run(go())


def test_json_input_and_errors(hud):
    async def go():
        async with aiohttp.ClientSession() as s, s.ws_connect(base(hud) + "/ws/in") as ws:
            for bad in ["{", "[]", '{"nope": {}}', '{"age_ms": "x"}', '{"attitude": {"roll": "x"}}']:
                await ws.send_str(bad)
                assert (await ws.receive_json())["type"] == "error"
            await ws.send_json({"attitude": {"roll": 7}, "age_ms": 5})
            for _ in range(100):
                if hud.state.get("attitude.roll") == 7:
                    return
                await asyncio.sleep(0.02)
            raise AssertionError("value did not arrive")
    run(go())


@pytest.mark.parametrize("headers", [{"Origin": "https://evil.example"}, {"Host": "evil.example"}])
def test_other_websites_are_refused(hud, headers):
    async def go():
        async with aiohttp.ClientSession() as s:
            for path in ("/ws", "/ws/in"):
                with pytest.raises(aiohttp.WSServerHandshakeError) as e:
                    await s.ws_connect(base(hud) + path, headers=headers)
                assert e.value.status == 403
    run(go())


def test_input_token():
    with Hud(port=0, input_token="s3cret").start() as h:
        async def go():
            async with aiohttp.ClientSession() as s:
                with pytest.raises(aiohttp.WSServerHandshakeError):
                    await s.ws_connect(base(h) + "/ws/in?token=wrong")
                async with s.ws_connect(base(h) + "/ws/in?token=s3cret"):
                    pass
        run(go())


def test_layouts(hud, tmp_path):
    async def status(h, path):
        async with aiohttp.ClientSession() as s, s.get(base(h) + path) as r:
            return r.status
    assert run(status(hud, "/")) == 200
    assert run(status(hud, "/layouts/rover.json")) == 200
    assert run(status(hud, "/layouts/nope.json")) == 404
    assert run(status(hud, "/layouts/..%2f..%2fpyproject.json")) == 404
    f = tmp_path / "mine.json"
    f.write_text('{"visorhud": 1, "widgets": []}')
    with Hud(port=0, layout=f).start() as h:
        assert "layout=custom" in h.url and run(status(h, "/layouts/custom.json")) == 200
    with pytest.raises(ValueError, match="fpv-drone, robot, rover"):
        Hud(layout="nope")


def test_port_in_use_is_reported(hud):
    with pytest.raises(OSError):
        Hud(port=hud._server.port).start()
