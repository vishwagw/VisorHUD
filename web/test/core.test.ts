import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { worst } from "../src/hud.ts";
import { parseLayout, place } from "../src/layout.ts";
import { Clock, Store } from "../src/store.ts";
import { getWidget, project, toLocal, widgetTypes } from "../src/widgets.ts";

test("a value goes live, stale, lost as it ages", () => {
  const s = new Store();
  s.apply({ "attitude.roll": [5, 1000] });
  assert.equal(s.freshness("attitude.roll", 1400), "live");
  assert.equal(s.freshness("attitude.roll", 1600), "stale");
  assert.equal(s.freshness("attitude.roll", 3100), "lost");
  assert.equal(s.freshness("attitude.pitch", 1000), "none");
});
test("data that arrives late is stale on arrival", () => {
  const s = new Store();
  s.clock.pong(0, 5010, 20); // sender clock is 5000 ahead
  s.apply({ "attitude.roll": [5, 5000] });
  assert.equal(s.freshness("attitude.roll", 1500), "stale");
});
test("a broken timestamp counts as lost, never live", () => {
  const s = new Store();
  s.apply({ "attitude.roll": [5, NaN] });
  assert.equal(s.freshness("attitude.roll", 0), "lost");
});
test("null means no data, home does not age", () => {
  const s = new Store();
  s.apply({ "battery.percent": [null, 0], "home.lat": [7, 0] });
  assert.equal(s.freshness("battery.percent", 0), "none");
  assert.equal(s.freshness("home.lat", 1e9), "live");
});
test("the clock trusts the fastest round trip", () => {
  const c = new Clock();
  c.pong(0, 1500, 800); // slow and one-sided: wrong by 400
  c.pong(1000, 2010, 1020);
  assert.equal(c.senderNow(2000), 3000);
});
test("worst state wins", () => {
  assert.equal(worst(["live", "stale", "none"]), "stale");
  assert.equal(worst(["stale", "lost"]), "lost");
  assert.equal(worst([]), "none");
});
test("built-in layouts are valid", () => {
  const dir = new URL("../../src/visorhud/layouts/", import.meta.url);
  for (const f of readdirSync(dir))
    assert.ok(parseLayout(JSON.parse(readFileSync(new URL(f, dir), "utf8")), widgetTypes()).widgets.length > 5);
});
test("bad layouts are refused with a reason", () => {
  const w = (o: object) => ({ visorhud: 1, widgets: [{ type: "horizon", w: 1, h: 1, ...o }] });
  const bad = (d: unknown, why: RegExp) => assert.throws(() => parseLayout(d, widgetTypes()), why);
  bad(w({ type: "horizn" }), /unknown type "horizn"/);
  bad(w({ anchor: "middle" }), /unknown anchor/);
  bad(w({ w: "10" }), /"w" must be a number/);
  bad({ widgets: [] }, /"visorhud": 1/);
});
test("a layout cannot switch the stale state off", () => {
  const l = (pair: unknown) => () => parseLayout({ visorhud: 1, widgets: [], limits: { attitude: pair } }, []);
  for (const p of [[0, 0], [5, 1], [1, 9999], [1, null], "never", null, [1, Infinity], [NaN, 2]]) assert.throws(l(p), /limits.attitude/);
  assert.deepEqual(l([1, 3])().limits.attitude, [1000, 3000]);
});
test("anchors move widgets inward", () => {
  const s = { type: "x", x: 10, y: 20, w: 100, h: 50, options: {} };
  assert.deepEqual(place({ ...s, anchor: "bottom-right" }, 1000, 500, 1), { x: 890, y: 430, w: 100, h: 50 });
  assert.deepEqual(place({ ...s, anchor: "top" }, 1000, 500, 1), { x: 460, y: 20, w: 100, h: 50 });
});
test("horizon geometry: edge of view and sign", () => {
  assert.ok(Math.abs(project(25, 900, 50) - 450) < 1e-9);
  assert.ok(project(5, 900, 50) > 0); // nose up: horizon below centre
});
test("local metres, also across the date line", () => {
  const [n, e] = toLocal(0.001, -179.9995, 0, 179.9995);
  assert.ok(Math.abs(n - 111.32) < 0.01 && Math.abs(e - 111.32) < 0.01);
});
test("every widget names what it needs", () => {
  for (const t of widgetTypes()) assert.ok(getWidget(t)!.needs({ field: "custom.x" }).length > 0);
});
