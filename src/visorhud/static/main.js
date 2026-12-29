// src/pictures.ts
function fit(w, h, W, H) {
  const k = Math.min(W / w, H / h);
  return { x: (W - w * k) / 2, y: (H - h * k) / 2, w: w * k, h: h * k };
}
var VideoPicture = class {
  video;
  lastTime = -1;
  movedAt = -Infinity;
  constructor(video) {
    this.video = video;
  }
  draw(ctx, W, H, now) {
    const v = this.video;
    if (!v.videoWidth) return { x: 0, y: 0, w: W, h: H };
    if (v.currentTime !== this.lastTime) {
      this.lastTime = v.currentTime;
      this.movedAt = now;
    }
    const r = fit(v.videoWidth, v.videoHeight, W, H);
    ctx.drawImage(v, r.x, r.y, r.w, r.h);
    return r;
  }
  age(now) {
    return now - this.movedAt;
  }
};
var FramePicture = class {
  bitmap = null;
  stamp = -Infinity;
  busy = false;
  next = null;
  senderNow;
  constructor(senderNow) {
    this.senderNow = senderNow;
  }
  push(message) {
    this.next = message;
    if (!this.busy) void this.decode();
  }
  async decode() {
    this.busy = true;
    while (this.next) {
      const m = this.next;
      this.next = null;
      try {
        const bitmap = await createImageBitmap(new Blob([new Uint8Array(m, 8)], { type: "image/jpeg" }));
        this.bitmap?.close();
        this.bitmap = bitmap;
        this.stamp = new DataView(m).getFloat64(0, true);
      } catch {
      }
    }
    this.busy = false;
  }
  draw(ctx, W, H) {
    const b = this.bitmap;
    if (!b) return { x: 0, y: 0, w: W, h: H };
    const r = fit(b.width, b.height, W, H);
    ctx.drawImage(b, r.x, r.y, r.w, r.h);
    return r;
  }
  age(now) {
    return this.senderNow(now) - this.stamp;
  }
};

// src/client.ts
function connect(hud, url) {
  let ws = null;
  let closed = false;
  let retry = 250;
  let timer = 0;
  const frames = new FramePicture((now) => hud.store.clock.senderNow(now));
  const ping = () => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping", c: performance.now() }));
  };
  const open = () => {
    const socket = ws = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    socket.onopen = () => {
      retry = 250;
      for (let i = 0; i < 4; i++) setTimeout(ping, i * 60);
    };
    socket.onmessage = (e) => {
      const now = performance.now();
      if (typeof e.data !== "string") {
        hud.picture ??= frames;
        frames.push(e.data);
        return;
      }
      const m = JSON.parse(e.data);
      if (m.type === "pong") {
        hud.store.clock.pong(m.c, m.t, now);
        return;
      }
      if (m.type === "snapshot") {
        hud.store.clock.reset();
        hud.store.clock.hint(m.t, now);
        hud.store.replace(m.values ?? {});
      } else if (m.type === "state") {
        hud.store.clock.hint(m.t, now);
        hud.store.apply(m.values ?? {});
      } else return;
      hud.lastHeard = now;
    };
    socket.onclose = () => {
      if (closed) return;
      timer = window.setTimeout(open, retry);
      retry = Math.min(3e3, retry * 1.6);
    };
  };
  open();
  const pinger = window.setInterval(ping, 2e3);
  let gap = Date.now() - performance.now();
  const watch = window.setInterval(() => {
    const g = Date.now() - performance.now();
    if (Math.abs(g - gap) > 1e3) {
      hud.store.replace({});
      ws?.close();
    }
    gap = g;
  }, 250);
  return () => {
    closed = true;
    clearTimeout(timer);
    clearInterval(pinger);
    clearInterval(watch);
    ws?.close();
  };
}

// src/store.ts
var DEFAULT_LIMITS = {
  attitude: [500, 2e3],
  heading: [500, 2e3],
  local: [1e3, 4e3],
  position: [2e3, 6e3],
  velocity: [1e3, 4e3],
  battery: [5e3, 15e3],
  link: [3e3, 1e4],
  gps: [3e3, 1e4],
  status: [3e3, 1e4],
  detections: [500, 1500],
  warnings: [3e3, 1e4],
  custom: [2e3, 6e3]
};
var FALLBACK = [1e3, 4e3];
var MAX_LIMIT_MS = 6e4;
var Clock = class {
  samples = [];
  fallback = null;
  pong(sentAt, senderTime, now) {
    const rtt = now - sentAt;
    if (!(rtt >= 0) || !Number.isFinite(senderTime)) return;
    this.samples.push({ rtt, offset: senderTime - (sentAt + now) / 2 });
    if (this.samples.length > 15) this.samples.shift();
  }
  /** Rough estimate from a message's send time, used until the first pong. */
  hint(senderTime, now) {
    const offset = senderTime - now;
    if (this.fallback === null || offset > this.fallback) this.fallback = offset;
  }
  senderNow(now) {
    let best;
    for (const s of this.samples) if (!best || s.rtt < best.rtt) best = s;
    return now + (best?.offset ?? this.fallback ?? 0);
  }
  reset() {
    this.samples = [];
    this.fallback = null;
  }
};
var Store = class {
  clock = new Clock();
  values = /* @__PURE__ */ new Map();
  limits = DEFAULT_LIMITS;
  setLimits(overrides = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...overrides };
  }
  apply(entries) {
    for (const [path, [value, stamp]] of Object.entries(entries))
      this.values.set(path, { value, stamp });
  }
  /** Replace everything: the sender told us its complete state. */
  replace(entries) {
    this.values.clear();
    this.apply(entries);
  }
  /** Value regardless of age. Widgets never get this; see hud.ts. */
  raw(path) {
    return this.values.get(path)?.value ?? null;
  }
  age(path, now) {
    const e = this.values.get(path);
    return e ? Math.max(0, this.clock.senderNow(now) - e.stamp) : Infinity;
  }
  freshness(path, now) {
    const e = this.values.get(path);
    if (!e || e.value === null || e.value === void 0) return "none";
    const group = path.split(".", 1)[0];
    if (group === "home") return "live";
    const [stale, lost] = this.limits[group] ?? FALLBACK;
    const age = this.age(path, now);
    if (age <= stale) return "live";
    return age <= lost ? "stale" : "lost";
  }
};

// src/layout.ts
var ANCHORS = [
  "top-left",
  "top",
  "top-right",
  "left",
  "center",
  "right",
  "bottom-left",
  "bottom",
  "bottom-right"
];
var DESIGN = { w: 1600, h: 900 };
var isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function parseLayout(data, types) {
  if (!isObject(data)) throw new Error("Layout: expected a JSON object");
  if (data.visorhud !== 1) throw new Error('Layout: expected "visorhud": 1');
  if (!Array.isArray(data.widgets)) throw new Error('Layout: "widgets" must be a list');
  const known = [...types];
  const widgets = data.widgets.map((w, i) => {
    const at = `Layout: widgets[${i}]`;
    if (!isObject(w)) throw new Error(`${at} must be an object`);
    if (typeof w.type !== "string" || !known.includes(w.type))
      throw new Error(`${at}: unknown type "${w.type}". Use one of: ${known.join(", ")}`);
    const anchor = w.anchor ?? "center";
    if (!ANCHORS.includes(anchor))
      throw new Error(`${at}: unknown anchor "${w.anchor}". Use one of: ${ANCHORS.join(", ")}`);
    const num2 = (key, fallback) => {
      const v = w[key] ?? fallback;
      if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${at}: "${key}" must be a number`);
      return v;
    };
    const spec = { x: num2("x", 0), y: num2("y", 0), w: num2("w"), h: num2("h") };
    if (spec.w <= 0 || spec.h <= 0) throw new Error(`${at}: "w" and "h" must be above zero`);
    if (w.options !== void 0 && !isObject(w.options)) throw new Error(`${at}: "options" must be an object`);
    return { type: w.type, anchor, ...spec, options: w.options ?? {} };
  });
  const limits = {};
  if (data.limits !== void 0 && !isObject(data.limits)) throw new Error('Layout: "limits" must be an object');
  for (const [group, pair] of Object.entries(data.limits ?? {})) {
    const [stale, lost] = Array.isArray(pair) ? pair.map((s) => Number(s) * 1e3) : [];
    if (!(stale > 0 && lost >= stale && lost <= MAX_LIMIT_MS))
      throw new Error(`Layout: limits.${group} must be [stale, lost] in seconds, up to ${MAX_LIMIT_MS / 1e3}`);
    limits[group] = [stale, lost];
  }
  return { name: String(data.name ?? "Untitled"), limits, widgets };
}
function place(s, width, height, scale) {
  const w = s.w * scale, h = s.h * scale, x = s.x * scale, y = s.y * scale;
  const left = s.anchor.includes("left"), right = s.anchor.includes("right");
  const top = s.anchor.includes("top"), bottom = s.anchor.includes("bottom");
  return {
    x: left ? x : right ? width - w - x : (width - w) / 2 + x,
    y: top ? y : bottom ? height - h - y : (height - h) / 2 + y,
    w,
    h
  };
}

// src/pen.ts
var COLORS = {
  live: "#b8ffd0",
  accent: "#ffffff",
  stale: "#a9b3ad",
  caution: "#ffc247",
  critical: "#ff5a4d",
  edge: "rgba(0, 12, 8, 0.72)"
};
var FONT = 'ui-monospace, "SF Mono", "Cascadia Mono", "Roboto Mono", Menlo, Consolas, monospace';
var Pen = class {
  ctx;
  s;
  color;
  stale;
  constructor(ctx, scale, stale = false) {
    this.ctx = ctx;
    this.s = scale;
    this.stale = stale;
    this.color = stale ? COLORS.stale : COLORS.live;
  }
  /** A stale widget is one flat grey: no colour coding from old data. */
  tint(color) {
    return this.stale ? COLORS.stale : color;
  }
  text(value, x, y, o = {}) {
    const { ctx } = this;
    const size = (o.size ?? 20) * this.s;
    ctx.font = `${o.bold ? 700 : 500} ${size}px ${FONT}`;
    ctx.textAlign = o.align ?? "left";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.setLineDash([]);
    ctx.lineWidth = Math.max(2.5, size * 0.2);
    ctx.strokeStyle = COLORS.edge;
    ctx.strokeText(value, x, y);
    ctx.fillStyle = o.color ?? this.color;
    ctx.fillText(value, x, y);
  }
  /** Stroke a path twice: dark edge first, then the colour. */
  stroke(path, width = 2, color = this.color, dash = []) {
    const { ctx, s } = this;
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    ctx.setLineDash(dash.map((d) => d * s));
    ctx.strokeStyle = COLORS.edge;
    ctx.lineWidth = width * s + 2;
    ctx.stroke(path);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, width * s);
    ctx.stroke(path);
    ctx.setLineDash([]);
  }
  fill(path, color = this.color) {
    this.ctx.fillStyle = color;
    this.ctx.fill(path);
  }
  /** Small solid label, used for STALE / LOST / warnings. */
  tag(value, cx, cy, background, size = 15, ink = "#14100a") {
    const { ctx, s } = this;
    ctx.font = `700 ${size * s}px ${FONT}`;
    const w = ctx.measureText(value).width + size * s;
    const h = size * s * 1.6;
    ctx.fillStyle = background;
    ctx.fillRect(cx - w / 2, cy - h / 2, w, h);
    ctx.fillStyle = ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(value, cx, cy + size * s * 0.05);
  }
};

// src/widgets.ts
var registry = /* @__PURE__ */ new Map();
function defineWidget(type, def) {
  registry.set(type, def);
}
var getWidget = (type) => registry.get(type);
var widgetTypes = () => [...registry.keys()];
var num = (v) => typeof v === "number" && Number.isFinite(v) ? v : null;
var opt = (o, key, fallback) => num(o[key]) ?? fallback;
var str = (o, key, fallback = "") => typeof o[key] === "string" ? o[key] : fallback;
var RAD = Math.PI / 180;
var NO_DATA = "---";
function project(angleDeg, videoHeight, fovDeg) {
  return videoHeight / 2 / Math.tan(fovDeg / 2 * RAD) * Math.tan(angleDeg * RAD);
}
defineWidget("horizon", {
  label: () => "ATTITUDE",
  needs: () => ["attitude.roll", "attitude.pitch"],
  draw({ pen, box, video, options, values }) {
    const roll = num(values["attitude.roll"]), pitch = num(values["attitude.pitch"]);
    const { ctx, s } = pen;
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    const ref = new Path2D();
    ref.moveTo(cx - 62 * s, cy);
    ref.lineTo(cx - 24 * s, cy);
    ref.lineTo(cx - 12 * s, cy + 12 * s);
    ref.lineTo(cx, cy);
    ref.lineTo(cx + 12 * s, cy + 12 * s);
    ref.lineTo(cx + 24 * s, cy);
    ref.lineTo(cx + 62 * s, cy);
    if (roll === null || pitch === null) {
      pen.text(NO_DATA, cx, cy, { align: "center" });
      return;
    }
    const fov = opt(options, "fov", 50), step = opt(options, "step", 10);
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();
    ctx.translate(cx, cy);
    ctx.rotate(-roll * RAD);
    const reach = Math.hypot(box.w, box.h) / 2;
    for (let a = -90; a <= 90; a += step) {
      if (Math.abs(pitch - a) > 60) continue;
      const y = project(pitch - a, video.h, fov);
      if (Math.abs(y) > reach) continue;
      const line = new Path2D();
      if (a === 0) {
        line.moveTo(-box.w * 0.48, y);
        line.lineTo(-90 * s, y);
        line.moveTo(90 * s, y);
        line.lineTo(box.w * 0.48, y);
        pen.stroke(line, 3, pen.color, pen.stale ? [10, 10] : []);
        continue;
      }
      const drop = Math.abs(Math.sin(roll * RAD)) * 200 * s + Math.abs(y * Math.cos(roll * RAD)) + 10 * s;
      if (drop > box.h / 2) continue;
      const inner = 90 * s, outer = 170 * s, tip = (a > 0 ? 10 : -10) * s;
      for (const k of [-1, 1]) {
        line.moveTo(k * inner, y);
        line.lineTo(k * outer, y);
        line.lineTo(k * outer, y + tip);
      }
      pen.stroke(line, 2, pen.color, a < 0 || pen.stale ? [9, 7] : []);
      pen.text(String(Math.abs(a)), -outer - 10 * s, y, { size: 17, align: "right" });
      pen.text(String(Math.abs(a)), outer + 10 * s, y, { size: 17 });
    }
    ctx.restore();
    pen.stroke(ref, 3, pen.tint(COLORS.accent));
  }
});
defineWidget("compass", {
  label: () => "HEADING",
  needs: () => ["heading.deg"],
  draw({ pen, box, options, values }) {
    const deg = num(values["heading.deg"]);
    const { ctx, s } = pen;
    const cx = box.x + box.w / 2, base = box.y + box.h * 0.5;
    if (deg === null) {
      pen.text(NO_DATA, cx, base, { align: "center", size: 24 });
      return;
    }
    const span = opt(options, "span", 90), px = box.w / span;
    const names = { 0: "N", 45: "NE", 90: "E", 135: "SE", 180: "S", 225: "SW", 270: "W", 315: "NW" };
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();
    const ticks = new Path2D();
    for (let d = Math.ceil((deg - span / 2) / 5) * 5; d <= deg + span / 2; d += 5) {
      const x = cx + (d - deg) * px, real = (d % 360 + 360) % 360;
      const major = real % 15 === 0;
      ticks.moveTo(x, base);
      ticks.lineTo(x, base - (major ? 12 : 6) * s);
      if (major && Math.abs(x - cx) < box.w / 2 - 20 * s)
        pen.text(
          names[real] ?? String(real).padStart(3, "0"),
          x,
          base - 25 * s,
          { size: names[real] ? 21 : 16, align: "center", bold: !!names[real] }
        );
    }
    pen.stroke(ticks, 2);
    ctx.restore();
    const mark = new Path2D();
    mark.moveTo(cx, base + 2 * s);
    mark.lineTo(cx - 8 * s, base + 13 * s);
    mark.lineTo(cx + 8 * s, base + 13 * s);
    mark.closePath();
    pen.fill(mark, pen.tint(COLORS.accent));
    const shown = Math.round(deg) % 360;
    pen.text(String(shown).padStart(3, "0") + "°", cx, base + 30 * s, { size: 26, align: "center", bold: true, color: pen.tint(COLORS.accent) });
  }
});
defineWidget("tape", {
  label: (o) => str(o, "label", str(o, "field")).toUpperCase(),
  needs: (o) => [str(o, "field", "position.alt_rel")],
  draw({ pen, box, options, values }) {
    const field = str(options, "field", "position.alt_rel");
    const raw = num(values[field]);
    const { ctx, s } = pen;
    const right = options.side === "right";
    const cy = box.y + box.h / 2;
    const edge = right ? box.x : box.x + box.w;
    const dir = right ? 1 : -1;
    const align = right ? "left" : "right";
    pen.text(`${str(options, "label")} ${str(options, "unit")}`.trim(), edge, box.y - 16 * s, { size: 16, align });
    const value = raw === null ? null : raw * opt(options, "scale", 1);
    if (value !== null) {
      const step = Math.max(1e-6, opt(options, "step", 10)), span = Math.max(step, opt(options, "span", 80));
      const px = box.h / span;
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x - 2, box.y, box.w + 4, box.h);
      ctx.clip();
      const ticks = new Path2D();
      ticks.moveTo(edge, box.y);
      ticks.lineTo(edge, box.y + box.h);
      const first = Math.ceil((value - span / 2) / step), last = Math.floor((value + span / 2) / step);
      for (let i = first; i <= last; i++) {
        const y = cy - (i * step - value) * px;
        ticks.moveTo(edge, y);
        ticks.lineTo(edge + dir * 12 * s, y);
        if (Math.abs(y - cy) > 30 * s)
          pen.text(String(Number((i * step).toFixed(3))), edge + dir * 20 * s, y, { size: 17, align });
      }
      pen.stroke(ticks, 2);
      ctx.restore();
    }
    const frame = new Path2D();
    const x0 = edge + dir * 4 * s, x1 = edge + dir * box.w;
    frame.moveTo(x0, cy);
    frame.lineTo(x0 + dir * 12 * s, cy - 21 * s);
    frame.lineTo(x1, cy - 21 * s);
    frame.lineTo(x1, cy + 21 * s);
    frame.lineTo(x0 + dir * 12 * s, cy + 21 * s);
    frame.closePath();
    pen.fill(frame, "rgba(0, 16, 10, 0.78)");
    pen.stroke(frame, 2);
    pen.text(
      value === null ? NO_DATA : value.toFixed(opt(options, "decimals", 0)),
      edge + dir * 22 * s,
      cy + s,
      { size: 27, align, bold: true, color: pen.tint(COLORS.accent) }
    );
  }
});
defineWidget("battery", {
  label: () => "BATTERY",
  needs: () => ["battery.percent"],
  optional: ["battery.voltage", "battery.current"],
  draw({ pen, box, options, values }) {
    const pct = num(values["battery.percent"]), volts = num(values["battery.voltage"]), amps = num(values["battery.current"]);
    const { s } = pen;
    const low = opt(options, "low", 30), critical = opt(options, "critical", 15);
    const level = pct === null ? null : pct <= critical ? "critical" : pct <= low ? "caution" : null;
    const color = level ? pen.tint(COLORS[level]) : pen.color;
    const w = 54 * s, h = 24 * s, y = box.y + 4 * s;
    const shell = new Path2D();
    shell.rect(box.x, y, w, h);
    shell.rect(box.x + w, y + h * 0.28, 5 * s, h * 0.44);
    if (pct !== null) {
      const f = new Path2D();
      f.rect(box.x + 4 * s, y + 4 * s, (w - 8 * s) * Math.min(1, Math.max(0, pct / 100)), h - 8 * s);
      pen.fill(f, color);
    }
    pen.stroke(shell, 2, color);
    const word = level === "critical" ? " CRITICAL" : level === "caution" ? " LOW" : "";
    pen.text(pct === null ? NO_DATA : `${Math.round(pct)}%${word}`, box.x + 72 * s, y + h / 2, { size: 26, bold: true, color });
    const extra = [volts === null ? "" : `${volts.toFixed(1)} V`, amps === null ? "" : `${amps.toFixed(1)} A`].filter(Boolean);
    pen.text(extra.join("  "), box.x, y + h + 20 * s, { size: 18 });
  }
});
defineWidget("status", {
  label: () => "STATUS",
  needs: () => ["status.mode", "status.armed"],
  draw({ pen, box, values }) {
    const mode = values["status.mode"], armed = values["status.armed"];
    pen.text(typeof mode === "string" ? mode : NO_DATA, box.x, box.y + 16 * pen.s, { size: 26, bold: true, color: pen.tint(COLORS.accent) });
    pen.text(
      armed === true ? "ARMED" : armed === false ? "DISARMED" : NO_DATA,
      box.x,
      box.y + 46 * pen.s,
      { size: 18, color: armed === true ? pen.tint(COLORS.caution) : pen.color }
    );
  }
});
defineWidget("gps", {
  label: () => "GPS",
  needs: () => ["gps.fix"],
  optional: ["gps.sats", "gps.hdop"],
  draw({ pen, box, values }) {
    const fix = values["gps.fix"], sats = num(values["gps.sats"]), hdop = num(values["gps.hdop"]);
    const good = typeof fix === "string" && !/^(NO|2D)/.test(fix);
    pen.text(
      typeof fix === "string" ? fix.includes("GPS") ? fix : `GPS ${fix}` : NO_DATA,
      box.x + box.w,
      box.y + 14 * pen.s,
      { size: 20, align: "right", bold: true, color: good || fix === null ? pen.color : pen.tint(COLORS.caution) }
    );
    const extra = [sats === null ? "" : `${sats} sats`, hdop === null ? "" : `hdop ${hdop.toFixed(1)}`].filter(Boolean);
    pen.text(extra.join("  "), box.x + box.w, box.y + 40 * pen.s, { size: 17, align: "right" });
  }
});
defineWidget("readout", {
  label: (o) => str(o, "label", str(o, "field")).toUpperCase(),
  needs: (o) => [str(o, "field")],
  draw({ pen, box, options, values }) {
    const v = values[str(options, "field")];
    const n = num(v), scaled = n === null ? null : n * opt(options, "scale", 1);
    const above = num(options.caution_above), below = num(options.caution_below);
    const caution = scaled !== null && (above !== null && scaled > above || below !== null && scaled < below);
    const align = options.align === "right" ? "right" : "left";
    const x = align === "right" ? box.x + box.w : box.x;
    const shown = scaled !== null ? scaled.toFixed(opt(options, "decimals", 0)) : typeof v === "string" ? v : typeof v === "boolean" ? v ? "YES" : "NO" : NO_DATA;
    const unit = str(options, "unit");
    pen.text(str(options, "label"), x, box.y + 10 * pen.s, { size: 16, align });
    pen.text(
      `${caution ? "! " : ""}${shown}${shown === NO_DATA ? "" : unit === "°" ? unit : " " + unit}`.trimEnd(),
      x,
      box.y + 36 * pen.s,
      { size: 25, align, bold: true, color: pen.tint(caution ? COLORS.caution : COLORS.accent) }
    );
  }
});
defineWidget("targets", {
  label: () => "TARGETS",
  needs: () => ["detections"],
  draw({ pen, video, values }) {
    const { s } = pen;
    for (const d of values.detections ?? []) {
      const [bx, by, bw, bh] = d.box;
      const x = video.x + bx * video.w, y = video.y + by * video.h, w = bw * video.w, h = bh * video.h;
      const c = Math.min(w, h) * 0.3, p = new Path2D();
      p.moveTo(x, y + c);
      p.lineTo(x, y);
      p.lineTo(x + c, y);
      p.moveTo(x + w - c, y);
      p.lineTo(x + w, y);
      p.lineTo(x + w, y + c);
      p.moveTo(x + w, y + h - c);
      p.lineTo(x + w, y + h);
      p.lineTo(x + w - c, y + h);
      p.moveTo(x + c, y + h);
      p.lineTo(x, y + h);
      p.lineTo(x, y + h - c);
      const color = pen.tint(d.selected ? COLORS.accent : COLORS.live);
      pen.stroke(p, d.selected ? 3 : 2, color, pen.stale ? [5, 5] : []);
      const conf = num(d.confidence);
      const label = [d.label, d.id ? `#${d.id}` : "", conf === null ? "" : `${Math.round(conf * 100)}%`].filter(Boolean).join(" ");
      pen.text(label, x, y - 14 * s, { size: 17, color });
    }
  }
});
defineWidget("warnings", {
  label: () => "WARNINGS",
  needs: () => ["warnings"],
  draw({ pen, box, values }) {
    const list = values.warnings ?? [];
    const rank = { critical: 0, caution: 1, info: 2 };
    const size = 20, row = size * 1.6 * pen.s + 6 * pen.s;
    [...list].sort((a, b) => rank[a.level] - rank[b.level]).slice(0, Math.max(1, Math.floor(box.h / row))).forEach((w, i) => {
      const color = w.level === "info" ? COLORS.live : COLORS[w.level];
      pen.tag(w.text.toUpperCase(), box.x + box.w / 2, box.y + row * (i + 0.5), pen.tint(color), size);
    });
  }
});
function toLocal(lat, lon, lat0, lon0) {
  const dLon = (lon - lon0 + 540) % 360 - 180;
  return [(lat - lat0) * 111320, dLon * 111320 * Math.cos(lat0 * RAD)];
}
defineWidget("minimap", {
  label: () => "POSITION",
  // "frame": "local" is for robots without GPS: metres from where they started.
  needs: (o) => o.frame === "local" ? ["local.x", "local.y"] : ["position.lat", "position.lon"],
  optional: ["heading.deg", "home.lat", "home.lon", "local.yaw"],
  draw({ pen, box, options, values, memory }) {
    const { ctx, s } = pen;
    const local = options.frame === "local";
    const lat = num(values[local ? "local.y" : "position.lat"]), lon = num(values[local ? "local.x" : "position.lon"]);
    const metres = (a, b, a0, b0) => local ? [a - a0, b - b0] : toLocal(a, b, a0, b0);
    const r = Math.min(box.w, box.h) / 2, cx = box.x + box.w / 2, cy = box.y + r;
    const disc = new Path2D();
    disc.arc(cx, cy, r, 0, 7);
    pen.fill(disc, "rgba(0, 16, 10, 0.55)");
    pen.stroke(disc, 2, pen.color, pen.stale ? [6, 6] : []);
    if (!local) pen.text("N", cx, box.y + 14 * s, { size: 16, align: "center", bold: true });
    if (lat === null || lon === null) {
      pen.text(NO_DATA, cx, cy, { align: "center" });
      return;
    }
    const trail = memory.trail ??= [];
    if (pen.stale) memory.gap = true;
    const last = trail.at(-1);
    if (!pen.stale && (!last || Math.hypot(...metres(lat, lon, last[0], last[1])) > (local ? 0.1 : 0.5))) {
      trail.push([lat, lon, !!memory.gap]);
      memory.gap = false;
      if (trail.length > 600) trail.shift();
    }
    const hLat = local ? 0 : num(values["home.lat"]), hLon = local ? 0 : num(values["home.lon"]);
    const home = hLat !== null && hLon !== null ? metres(hLat, hLon, lat, lon) : null;
    const dist = home ? Math.hypot(...home) : null;
    const least = local ? 3 : 15;
    const want = Math.max(least, (dist ?? 0) * 1.15);
    const range = 2 ** Math.ceil(Math.log2(want / least)) * least;
    const k = (r - 6 * s) / range;
    ctx.save();
    ctx.clip(disc);
    const path = new Path2D();
    trail.forEach((p, i) => {
      const [n, e] = metres(p[0], p[1], lat, lon);
      if (i && !p[2]) path.lineTo(cx + e * k, cy - n * k);
      else path.moveTo(cx + e * k, cy - n * k);
    });
    pen.stroke(path, 2, pen.color);
    ctx.restore();
    if (home) {
      const hx = cx + home[1] * k, hy = cy - home[0] * k;
      if (dist * k > 12 * s) {
        const l = new Path2D();
        l.moveTo(cx, cy);
        l.lineTo(hx, hy);
        pen.stroke(l, 1, pen.color, [4, 6]);
      }
      pen.text(local ? "S" : "H", hx, hy, { size: 18, align: "center", bold: true, color: pen.tint(COLORS.accent) });
    }
    const yaw = num(values["local.yaw"]);
    const deg = local ? yaw === null ? null : 90 - yaw : num(values["heading.deg"]), me = new Path2D();
    if (deg === null) me.arc(cx, cy, 5 * s, 0, 7);
    else {
      const a = deg * RAD, at = (f, q) => [cx + (Math.sin(a) * f + Math.cos(a) * q) * s, cy + (-Math.cos(a) * f + Math.sin(a) * q) * s];
      me.moveTo(...at(13, 0));
      me.lineTo(...at(-9, 8));
      me.lineTo(...at(-4, 0));
      me.lineTo(...at(-9, -8));
      me.closePath();
    }
    pen.fill(me, pen.tint(COLORS.accent));
    pen.text(
      dist === null ? "NO HOME SET" : `${local ? "START" : "HOME"} ${dist < 1e3 ? dist.toFixed(local && dist < 10 ? 1 : 0) + " m" : (dist / 1e3).toFixed(1) + " km"}`,
      cx,
      box.y + 2 * r + 18 * s,
      { size: 18, align: "center" }
    );
  }
});

// src/hud.ts
var ORDER = ["none", "live", "stale", "lost"];
var worst = (list) => list.reduce((a, b) => ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a, "none");
var seconds = (ms) => ms < 1e5 ? `${(ms / 1e3).toFixed(1)}s` : "99s+";
var Hud = class {
  store = new Store();
  canvas;
  picture = null;
  /** When the data source was last heard, in performance.now() time. */
  lastHeard = null;
  /** Name of the data source, shown when it goes quiet. */
  sourceName = "SERVER";
  ctx;
  layout = { name: "", limits: {}, widgets: [] };
  memory = [];
  failed = /* @__PURE__ */ new Set();
  raf = 0;
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
  }
  setLayout(data) {
    this.layout = parseLayout(data, widgetTypes());
    this.store.setLimits(this.layout.limits);
    this.memory = this.layout.widgets.map(() => ({}));
  }
  start() {
    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      this.render(performance.now());
    };
    this.stop();
    loop();
  }
  stop() {
    cancelAnimationFrame(this.raf);
  }
  render(now) {
    const { canvas, ctx, store } = this;
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const full = { x: 0, y: 0, w: W, h: H };
    const video = this.picture?.draw(ctx, W, H, now) ?? full;
    const scale = Math.max(0.36, Math.min(W / DESIGN.w, H / DESIGN.h));
    this.layout.widgets.forEach((spec, i) => {
      const def = getWidget(spec.type);
      const box = place(spec, W, H, scale);
      const pen = new Pen(ctx, scale);
      const needs = def.needs(spec.options);
      const states = needs.map((p) => store.freshness(p, now));
      const state = worst(states);
      if (state === "lost") {
        this.flag(pen, box, `${def.label(spec.options)} LOST`);
        return;
      }
      const values = {};
      for (const p of needs) values[p] = store.raw(p);
      for (const p of def.optional ?? []) values[p] = store.freshness(p, now) === "live" ? store.raw(p) : null;
      ctx.save();
      try {
        def.draw({ pen: new Pen(ctx, scale, state === "stale"), box, video, options: spec.options, values, memory: this.memory[i] });
      } catch (e) {
        ctx.restore();
        ctx.save();
        this.flag(pen, box, `${spec.type.toUpperCase()} ERROR`);
        if (!this.failed.has(spec.type)) console.error(`visorHUD: widget "${spec.type}" failed`, e);
        this.failed.add(spec.type);
      }
      ctx.restore();
      if (state === "stale") {
        const age = Math.max(...needs.filter((_, n) => states[n] === "stale").map((p) => store.age(p, now)));
        const tall = box.h > 150 * scale;
        pen.tag(`STALE ${seconds(age)}`, box.x + box.w / 2, tall ? box.y + box.h / 2 + 46 * scale : box.y + box.h + 12 * scale, COLORS.caution);
      }
    });
    this.drawOwnWarnings(new Pen(ctx, scale), W, H, now);
  }
  flag(pen, box, label) {
    const { s } = pen;
    const w = Math.min(box.w, 230 * s), h = Math.min(box.h, 84 * s);
    const x = box.x + (box.w - w) / 2, y = box.y + (box.h - h) / 2;
    const p = new Path2D();
    p.rect(x, y, w, h);
    p.moveTo(x, y);
    p.lineTo(x + w, y + h);
    p.moveTo(x + w, y);
    p.lineTo(x, y + h);
    pen.stroke(p, 2, COLORS.critical);
    pen.tag(label, x + w / 2, y + h / 2, COLORS.critical, 15, "#1a0503");
  }
  /** Warnings that no layout can remove. */
  drawOwnWarnings(pen, W, H, now) {
    const lines = [];
    if (this.lastHeard === null) lines.push(`WAITING FOR ${this.sourceName}`);
    else if (now - this.lastHeard > 1e3) lines.push(`NO SIGNAL FROM ${this.sourceName} ${seconds(now - this.lastHeard)}`);
    const age = this.picture?.age(now) ?? null;
    if (age !== null && !(age <= 1e3)) lines.push(Number.isFinite(age) ? `VIDEO FROZEN ${seconds(age)}` : "NO VIDEO");
    lines.forEach((t, i) => pen.tag(t, W / 2, H * 0.7 + i * 44 * pen.s, COLORS.critical, 22, "#1a0503"));
    const x = W - 16 * pen.s, y = H - 16 * pen.s, a = now / 1e3 * Math.PI;
    const p = new Path2D();
    p.moveTo(x - Math.cos(a) * 7 * pen.s, y - Math.sin(a) * 7 * pen.s);
    p.lineTo(x + Math.cos(a) * 7 * pen.s, y + Math.sin(a) * 7 * pen.s);
    pen.stroke(p, 2);
  }
};

// src/scene.ts
var RAD2 = Math.PI / 180;
var noise = (a, b) => {
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return v - Math.floor(v);
};
var FIELDS = ["#5d8a45", "#6f9a4c", "#4b7a42", "#87a052", "#a59a58", "#547f3c"];
var ScenePicture = class {
  frozen = false;
  fov = 50;
  getPose;
  pose = null;
  seenAt = -Infinity;
  constructor(getPose) {
    this.getPose = getPose;
  }
  age(now) {
    return now - this.seenAt;
  }
  draw(ctx, W, H, now) {
    const rect = { x: 0, y: 0, w: W, h: H };
    if (!this.frozen) {
      this.pose = this.getPose();
      if (this.pose) this.seenAt = now;
    }
    const p = this.pose;
    if (!p) return rect;
    const F = H / 2 / Math.tan(this.fov / 2 * RAD2);
    const ch = Math.cos(p.heading * RAD2), sh = Math.sin(p.heading * RAD2);
    const cp = Math.cos(p.pitch * RAD2), sp = Math.sin(p.pitch * RAD2);
    const R = Math.hypot(W, H);
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-p.roll * RAD2);
    const hy = project(p.pitch, H, this.fov);
    const sky = ctx.createLinearGradient(0, hy - H * 0.9, 0, hy);
    sky.addColorStop(0, "#2f6ea8");
    sky.addColorStop(0.7, "#8db9d6");
    sky.addColorStop(1, "#dfe6df");
    ctx.fillStyle = sky;
    ctx.fillRect(-R, -R * 2, R * 2, R * 2 + hy);
    const land = ctx.createLinearGradient(0, hy, 0, hy + H * 0.5);
    land.addColorStop(0, "#b9c4b0");
    land.addColorStop(0.12, "#7f9a6c");
    land.addColorStop(1, "#547f3c");
    ctx.fillStyle = land;
    ctx.fillRect(-R, hy, R * 2, R * 2);
    const cam = (n, e, h) => {
      const dn = n - p.north, de = e - p.east, u = h - p.alt;
      const fwd = dn * ch + de * sh;
      return [fwd * cp + u * sp, de * ch - dn * sh, u * cp - fwd * sp];
    };
    const size = p.alt < 5 ? 9 : 42, reach = 13, near = 0.4;
    const gn = Math.floor(p.north / size), ge = Math.floor(p.east / size);
    for (let i = gn - reach; i <= gn + reach; i++)
      for (let j = ge - reach; j <= ge + reach; j++) {
        const pts = [cam(i * size, j * size, 0), cam((i + 1) * size, j * size, 0), cam((i + 1) * size, (j + 1) * size, 0), cam(i * size, (j + 1) * size, 0)];
        if (pts.every((q) => q[0] < near)) continue;
        const d = Math.hypot((i + 0.5) * size - p.north, (j + 0.5) * size - p.east) / (reach * size);
        if (d > 1) continue;
        ctx.beginPath();
        pts.forEach((a, k) => {
          const b = pts[(k + 1) % 4];
          if (a[0] >= near) ctx.lineTo(F * a[1] / a[0], -F * a[2] / a[0]);
          if (a[0] >= near !== b[0] >= near) {
            const t = (near - a[0]) / (b[0] - a[0]);
            ctx.lineTo(F * (a[1] + (b[1] - a[1]) * t) / near, -F * (a[2] + (b[2] - a[2]) * t) / near);
          }
        });
        ctx.globalAlpha = Math.min(1, (1 - d) * 1.6);
        ctx.fillStyle = FIELDS[Math.floor(noise(i, j) * FIELDS.length)];
        ctx.fill();
      }
    const trees = [];
    for (let i = gn - reach; i <= gn + reach; i++)
      for (let j = ge - reach; j <= ge + reach; j++) {
        if (noise(i + 9, j) < 0.45) continue;
        const n = (i + noise(i, j + 5)) * size, e = (j + noise(i + 3, j)) * size;
        const q = cam(n, e, 0), d = Math.hypot(n - p.north, e - p.east) / (reach * size);
        if (q[0] > 2 && d < 1) trees.push([q[0], q[1], q[2], d]);
      }
    trees.sort((a, b) => b[0] - a[0]);
    const tall = p.alt < 5 ? 2.2 : 9;
    for (const [f, r, u, d] of trees) {
      const x = F * r / f, y = -F * u / f, h = F * tall / f;
      if (Math.abs(x) > R || y - h > R) continue;
      ctx.globalAlpha = Math.min(1, (1 - d) * 2);
      ctx.fillStyle = "#274d2b";
      ctx.beginPath();
      ctx.moveTo(x, y - h);
      ctx.lineTo(x + h * 0.33, y);
      ctx.lineTo(x - h * 0.33, y);
      ctx.fill();
      ctx.fillStyle = "#3a6a38";
      ctx.beginPath();
      ctx.moveTo(x, y - h);
      ctx.lineTo(x + h * 0.33, y);
      ctx.lineTo(x + h * 0.02, y);
      ctx.fill();
    }
    ctx.restore();
    return rect;
  }
};

// src/main.ts
var params = new URLSearchParams(location.search);
var problem = document.getElementById("problem");
var fail = (e) => {
  problem.textContent = e instanceof Error ? e.message : String(e);
  problem.hidden = false;
};
async function main() {
  const hud = new Hud(document.querySelector("canvas"));
  if (params.get("bg") === "transparent") document.body.style.background = "transparent";
  const name = params.get("layout") ?? "fpv-drone";
  const res = await fetch(`/layouts/${encodeURIComponent(name)}.json`);
  if (!res.ok) throw new Error(await res.text());
  hud.setLayout(await res.json());
  const source = params.get("video");
  if (source) {
    const video = document.createElement("video");
    video.muted = video.playsInline = video.loop = true;
    hud.picture = new VideoPicture(video);
    if (source === "camera") video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 } } });
    else video.src = source;
    video.play().catch((e) => fail(`Could not play the video: ${e}`));
  } else if (params.has("scene")) {
    const get = (k) => Number(hud.store.raw(`sim.${k}`));
    hud.picture = new ScenePicture(() => hud.store.raw("sim.roll") === null ? null : { roll: get("roll"), pitch: get("pitch"), heading: get("heading"), alt: get("alt"), north: get("north"), east: get("east") });
  }
  connect(hud, `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  hud.start();
}
main().catch(fail);
