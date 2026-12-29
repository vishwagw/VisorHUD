/** Built-in widgets. Add your own with defineWidget(); see docs/widgets.md. */
import type { Rect } from "./layout.ts";
import { COLORS, type Pen } from "./pen.ts";

export interface DrawContext {
  pen: Pen;
  /** Where to draw, in screen pixels. */
  box: Rect;
  /** Where the video picture is on screen. */
  video: Rect;
  options: Record<string, unknown>;
  /** Values of `needs` (null if never sent) and of `optional` (null unless live). */
  values: Record<string, unknown>;
  /** Kept between frames for this widget. */
  memory: Record<string, unknown>;
}
export interface WidgetDef {
  /** Name shown in the red flag when the data is gone. */
  label(options: Record<string, unknown>): string;
  /** Fields this widget shows. If one is stale the whole widget is marked. */
  needs(options: Record<string, unknown>): string[];
  /** Extras that are simply left out unless live. */
  optional?: string[];
  draw(c: DrawContext): void;
}

const registry = new Map<string, WidgetDef>();
export function defineWidget(type: string, def: WidgetDef): void {
  registry.set(type, def);
}
export const getWidget = (type: string): WidgetDef | undefined => registry.get(type);
export const widgetTypes = (): string[] => [...registry.keys()];

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const opt = (o: Record<string, unknown>, key: string, fallback: number): number => num(o[key]) ?? fallback;
const str = (o: Record<string, unknown>, key: string, fallback = ""): string =>
  typeof o[key] === "string" ? (o[key] as string) : fallback;
const RAD = Math.PI / 180;
const NO_DATA = "---";

/** Vertical position of an elevation angle for a camera with this field of view. */
export function project(angleDeg: number, videoHeight: number, fovDeg: number): number {
  return (videoHeight / 2 / Math.tan((fovDeg / 2) * RAD)) * Math.tan(angleDeg * RAD);
}

defineWidget("horizon", {
  label: () => "ATTITUDE",
  needs: () => ["attitude.roll", "attitude.pitch"],
  draw({ pen, box, video, options, values }) {
    const roll = num(values["attitude.roll"]), pitch = num(values["attitude.pitch"]);
    const { ctx, s } = pen;
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    const ref = new Path2D();
    ref.moveTo(cx - 62 * s, cy); ref.lineTo(cx - 24 * s, cy); ref.lineTo(cx - 12 * s, cy + 12 * s);
    ref.lineTo(cx, cy); ref.lineTo(cx + 12 * s, cy + 12 * s); ref.lineTo(cx + 24 * s, cy); ref.lineTo(cx + 62 * s, cy);
    if (roll === null || pitch === null) {
      pen.text(NO_DATA, cx, cy, { align: "center" });
      return;
    }
    const fov = opt(options, "fov", 50), step = opt(options, "step", 10);
    ctx.save();
    ctx.beginPath(); ctx.rect(box.x, box.y, box.w, box.h); ctx.clip();
    ctx.translate(cx, cy);
    ctx.rotate(-roll * RAD); // rolling right tilts the horizon left
    const reach = Math.hypot(box.w, box.h) / 2;
    for (let a = -90; a <= 90; a += step) {
      if (Math.abs(pitch - a) > 60) continue;
      const y = project(pitch - a, video.h, fov);
      if (Math.abs(y) > reach) continue;
      const line = new Path2D();
      if (a === 0) {
        line.moveTo(-box.w * 0.48, y); line.lineTo(-90 * s, y);
        line.moveTo(90 * s, y); line.lineTo(box.w * 0.48, y);
        pen.stroke(line, 3, pen.color, pen.stale ? [10, 10] : []);
        continue;
      }
      // Leave out a line that would be cut by the edge of the widget.
      const drop = Math.abs(Math.sin(roll * RAD)) * 200 * s + Math.abs(y * Math.cos(roll * RAD)) + 10 * s;
      if (drop > box.h / 2) continue;
      const inner = 90 * s, outer = 170 * s, tip = (a > 0 ? 10 : -10) * s;
      for (const k of [-1, 1]) {
        line.moveTo(k * inner, y); line.lineTo(k * outer, y); line.lineTo(k * outer, y + tip);
      }
      pen.stroke(line, 2, pen.color, a < 0 || pen.stale ? [9, 7] : []);
      pen.text(String(Math.abs(a)), -outer - 10 * s, y, { size: 17, align: "right" });
      pen.text(String(Math.abs(a)), outer + 10 * s, y, { size: 17 });
    }
    ctx.restore();
    pen.stroke(ref, 3, pen.tint(COLORS.accent));
  },
});

defineWidget("compass", {
  label: () => "HEADING",
  needs: () => ["heading.deg"],
  draw({ pen, box, options, values }) {
    const deg = num(values["heading.deg"]);
    const { ctx, s } = pen;
    const cx = box.x + box.w / 2, base = box.y + box.h * 0.5;
    if (deg === null) { pen.text(NO_DATA, cx, base, { align: "center", size: 24 }); return; }
    const span = opt(options, "span", 90), px = box.w / span;
    const names: Record<number, string> = { 0: "N", 45: "NE", 90: "E", 135: "SE", 180: "S", 225: "SW", 270: "W", 315: "NW" };
    ctx.save();
    ctx.beginPath(); ctx.rect(box.x, box.y, box.w, box.h); ctx.clip();
    const ticks = new Path2D();
    for (let d = Math.ceil((deg - span / 2) / 5) * 5; d <= deg + span / 2; d += 5) {
      const x = cx + (d - deg) * px, real = ((d % 360) + 360) % 360;
      const major = real % 15 === 0;
      ticks.moveTo(x, base); ticks.lineTo(x, base - (major ? 12 : 6) * s);
      if (major && Math.abs(x - cx) < box.w / 2 - 20 * s)
        pen.text(names[real] ?? String(real).padStart(3, "0"), x, base - 25 * s,
          { size: names[real] ? 21 : 16, align: "center", bold: !!names[real] });
    }
    pen.stroke(ticks, 2);
    ctx.restore();
    const mark = new Path2D();
    mark.moveTo(cx, base + 2 * s); mark.lineTo(cx - 8 * s, base + 13 * s); mark.lineTo(cx + 8 * s, base + 13 * s); mark.closePath();
    pen.fill(mark, pen.tint(COLORS.accent));
    const shown = Math.round(deg) % 360;
    pen.text(String(shown).padStart(3, "0") + "°", cx, base + 30 * s, { size: 26, align: "center", bold: true, color: pen.tint(COLORS.accent) });
  },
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
    const edge = right ? box.x : box.x + box.w; // the side with the ticks
    const dir = right ? 1 : -1;
    const align = right ? "left" : "right";
    pen.text(`${str(options, "label")} ${str(options, "unit")}`.trim(), edge, box.y - 16 * s, { size: 16, align });
    const value = raw === null ? null : raw * opt(options, "scale", 1);
    if (value !== null) {
      const step = Math.max(1e-6, opt(options, "step", 10)), span = Math.max(step, opt(options, "span", 80));
      const px = box.h / span;
      ctx.save();
      ctx.beginPath(); ctx.rect(box.x - 2, box.y, box.w + 4, box.h); ctx.clip();
      const ticks = new Path2D();
      ticks.moveTo(edge, box.y); ticks.lineTo(edge, box.y + box.h);
      const first = Math.ceil((value - span / 2) / step), last = Math.floor((value + span / 2) / step);
      for (let i = first; i <= last; i++) {
        const y = cy - (i * step - value) * px;
        ticks.moveTo(edge, y); ticks.lineTo(edge + dir * 12 * s, y);
        if (Math.abs(y - cy) > 30 * s)
          pen.text(String(Number((i * step).toFixed(3))), edge + dir * 20 * s, y, { size: 17, align });
      }
      pen.stroke(ticks, 2);
      ctx.restore();
    }
    const frame = new Path2D();
    const x0 = edge + dir * 4 * s, x1 = edge + dir * box.w;
    frame.moveTo(x0, cy); frame.lineTo(x0 + dir * 12 * s, cy - 21 * s); frame.lineTo(x1, cy - 21 * s);
    frame.lineTo(x1, cy + 21 * s); frame.lineTo(x0 + dir * 12 * s, cy + 21 * s); frame.closePath();
    pen.fill(frame, "rgba(0, 16, 10, 0.78)");
    pen.stroke(frame, 2);
    pen.text(value === null ? NO_DATA : value.toFixed(opt(options, "decimals", 0)),
      edge + dir * 22 * s, cy + s, { size: 27, align, bold: true, color: pen.tint(COLORS.accent) });
  },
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
    shell.rect(box.x, y, w, h); shell.rect(box.x + w, y + h * 0.28, 5 * s, h * 0.44);
    if (pct !== null) {
      const f = new Path2D();
      f.rect(box.x + 4 * s, y + 4 * s, (w - 8 * s) * Math.min(1, Math.max(0, pct / 100)), h - 8 * s);
      pen.fill(f, color);
    }
    pen.stroke(shell, 2, color);
    // The word matters: colour alone is not readable for everyone.
    const word = level === "critical" ? " CRITICAL" : level === "caution" ? " LOW" : "";
    pen.text(pct === null ? NO_DATA : `${Math.round(pct)}%${word}`, box.x + 72 * s, y + h / 2, { size: 26, bold: true, color });
    const extra = [volts === null ? "" : `${volts.toFixed(1)} V`, amps === null ? "" : `${amps.toFixed(1)} A`].filter(Boolean);
    pen.text(extra.join("  "), box.x, y + h + 20 * s, { size: 18 });
  },
});

defineWidget("status", {
  label: () => "STATUS",
  needs: () => ["status.mode", "status.armed"],
  draw({ pen, box, values }) {
    const mode = values["status.mode"], armed = values["status.armed"];
    pen.text(typeof mode === "string" ? mode : NO_DATA, box.x, box.y + 16 * pen.s, { size: 26, bold: true, color: pen.tint(COLORS.accent) });
    pen.text(armed === true ? "ARMED" : armed === false ? "DISARMED" : NO_DATA, box.x, box.y + 46 * pen.s,
      { size: 18, color: armed === true ? pen.tint(COLORS.caution) : pen.color });
  },
});

defineWidget("gps", {
  label: () => "GPS",
  needs: () => ["gps.fix"],
  optional: ["gps.sats", "gps.hdop"],
  draw({ pen, box, values }) {
    const fix = values["gps.fix"], sats = num(values["gps.sats"]), hdop = num(values["gps.hdop"]);
    const good = typeof fix === "string" && !/^(NO|2D)/.test(fix);
    pen.text(typeof fix === "string" ? (fix.includes("GPS") ? fix : `GPS ${fix}`) : NO_DATA, box.x + box.w, box.y + 14 * pen.s,
      { size: 20, align: "right", bold: true, color: good || fix === null ? pen.color : pen.tint(COLORS.caution) });
    const extra = [sats === null ? "" : `${sats} sats`, hdop === null ? "" : `hdop ${hdop.toFixed(1)}`].filter(Boolean);
    pen.text(extra.join("  "), box.x + box.w, box.y + 40 * pen.s, { size: 17, align: "right" });
  },
});

defineWidget("readout", {
  label: (o) => str(o, "label", str(o, "field")).toUpperCase(),
  needs: (o) => [str(o, "field")],
  draw({ pen, box, options, values }) {
    const v = values[str(options, "field")];
    const n = num(v), scaled = n === null ? null : n * opt(options, "scale", 1);
    const above = num(options.caution_above), below = num(options.caution_below);
    const caution = scaled !== null && ((above !== null && scaled > above) || (below !== null && scaled < below));
    const align = options.align === "right" ? "right" : "left";
    const x = align === "right" ? box.x + box.w : box.x;
    const shown = scaled !== null ? scaled.toFixed(opt(options, "decimals", 0))
      : typeof v === "string" ? v : typeof v === "boolean" ? (v ? "YES" : "NO") : NO_DATA;
    const unit = str(options, "unit");
    pen.text(str(options, "label"), x, box.y + 10 * pen.s, { size: 16, align });
    pen.text(`${caution ? "! " : ""}${shown}${shown === NO_DATA ? "" : unit === "°" ? unit : " " + unit}`.trimEnd(), x, box.y + 36 * pen.s,
      { size: 25, align, bold: true, color: pen.tint(caution ? COLORS.caution : COLORS.accent) });
  },
});

defineWidget("targets", {
  label: () => "TARGETS",
  needs: () => ["detections"],
  draw({ pen, video, values }) {
    const { s } = pen;
    for (const d of (values.detections as { box: number[]; label: string; id?: string; confidence?: number; selected?: boolean }[] | null) ?? []) {
      const [bx, by, bw, bh] = d.box as [number, number, number, number];
      const x = video.x + bx * video.w, y = video.y + by * video.h, w = bw * video.w, h = bh * video.h;
      const c = Math.min(w, h) * 0.3, p = new Path2D();
      p.moveTo(x, y + c); p.lineTo(x, y); p.lineTo(x + c, y);
      p.moveTo(x + w - c, y); p.lineTo(x + w, y); p.lineTo(x + w, y + c);
      p.moveTo(x + w, y + h - c); p.lineTo(x + w, y + h); p.lineTo(x + w - c, y + h);
      p.moveTo(x + c, y + h); p.lineTo(x, y + h); p.lineTo(x, y + h - c);
      const color = pen.tint(d.selected ? COLORS.accent : COLORS.live);
      pen.stroke(p, d.selected ? 3 : 2, color, pen.stale ? [5, 5] : []);
      const conf = num(d.confidence);
      const label = [d.label, d.id ? `#${d.id}` : "", conf === null ? "" : `${Math.round(conf * 100)}%`].filter(Boolean).join(" ");
      pen.text(label, x, y - 14 * s, { size: 17, color });
    }
  },
});

defineWidget("warnings", {
  label: () => "WARNINGS",
  needs: () => ["warnings"],
  draw({ pen, box, values }) {
    const list = (values.warnings as { text: string; level: "info" | "caution" | "critical" }[] | null) ?? [];
    const rank = { critical: 0, caution: 1, info: 2 };
    const size = 20, row = size * 1.6 * pen.s + 6 * pen.s;
    [...list].sort((a, b) => rank[a.level] - rank[b.level]).slice(0, Math.max(1, Math.floor(box.h / row))).forEach((w, i) => {
      const color = w.level === "info" ? COLORS.live : COLORS[w.level];
      pen.tag(w.text.toUpperCase(), box.x + box.w / 2, box.y + row * (i + 0.5), pen.tint(color), size);
    });
  },
});

/** Metres north and east of a reference point. Good for short distances. */
export function toLocal(lat: number, lon: number, lat0: number, lon0: number): [north: number, east: number] {
  const dLon = ((lon - lon0 + 540) % 360) - 180;
  return [(lat - lat0) * 111_320, dLon * 111_320 * Math.cos(lat0 * RAD)];
}

defineWidget("minimap", {
  label: () => "POSITION",
  // "frame": "local" is for robots without GPS: metres from where they started.
  needs: (o) => (o.frame === "local" ? ["local.x", "local.y"] : ["position.lat", "position.lon"]),
  optional: ["heading.deg", "home.lat", "home.lon", "local.yaw"],
  draw({ pen, box, options, values, memory }) {
    const { ctx, s } = pen;
    const local = options.frame === "local";
    const lat = num(values[local ? "local.y" : "position.lat"]), lon = num(values[local ? "local.x" : "position.lon"]);
    const metres = (a: number, b: number, a0: number, b0: number): [number, number] =>
      local ? [a - a0, b - b0] : toLocal(a, b, a0, b0);
    const r = Math.min(box.w, box.h) / 2, cx = box.x + box.w / 2, cy = box.y + r;
    const disc = new Path2D(); disc.arc(cx, cy, r, 0, 7);
    pen.fill(disc, "rgba(0, 16, 10, 0.55)");
    pen.stroke(disc, 2, pen.color, pen.stale ? [6, 6] : []);
    if (!local) pen.text("N", cx, box.y + 14 * s, { size: 16, align: "center", bold: true });
    if (lat === null || lon === null) { pen.text(NO_DATA, cx, cy, { align: "center" }); return; }
    const trail = (memory.trail ??= []) as [number, number, boolean][];
    if (pen.stale) memory.gap = true; // do not draw a line across missing data
    const last = trail.at(-1);
    if (!pen.stale && (!last || Math.hypot(...metres(lat, lon, last[0], last[1])) > (local ? 0.1 : 0.5))) {
      trail.push([lat, lon, !!memory.gap]);
      memory.gap = false;
      if (trail.length > 600) trail.shift();
    }
    const hLat = local ? 0 : num(values["home.lat"]), hLon = local ? 0 : num(values["home.lon"]);
    const home = hLat !== null && hLon !== null ? metres(hLat, hLon, lat, lon) : null;
    const dist = home ? Math.hypot(...home) : null;
    // Zoom in steps so that the picture does not breathe all the time.
    const least = local ? 3 : 15;
    const want = Math.max(least, (dist ?? 0) * 1.15);
    const range = 2 ** Math.ceil(Math.log2(want / least)) * least;
    const k = (r - 6 * s) / range;
    ctx.save(); ctx.clip(disc);
    const path = new Path2D();
    trail.forEach((p, i) => {
      const [n, e] = metres(p[0], p[1], lat, lon);
      if (i && !p[2]) path.lineTo(cx + e * k, cy - n * k); else path.moveTo(cx + e * k, cy - n * k);
    });
    pen.stroke(path, 2, pen.color);
    ctx.restore();
    if (home) {
      const hx = cx + home[1] * k, hy = cy - home[0] * k;
      if (dist! * k > 12 * s) { const l = new Path2D(); l.moveTo(cx, cy); l.lineTo(hx, hy); pen.stroke(l, 1, pen.color, [4, 6]); }
      pen.text(local ? "S" : "H", hx, hy, { size: 18, align: "center", bold: true, color: pen.tint(COLORS.accent) });
    }
    const yaw = num(values["local.yaw"]);
    const deg = local ? (yaw === null ? null : 90 - yaw) : num(values["heading.deg"]), me = new Path2D();
    if (deg === null) me.arc(cx, cy, 5 * s, 0, 7); // position known, direction not
    else {
      const a = deg * RAD, at = (f: number, q: number): [number, number] =>
        [cx + (Math.sin(a) * f + Math.cos(a) * q) * s, cy + (-Math.cos(a) * f + Math.sin(a) * q) * s];
      me.moveTo(...at(13, 0)); me.lineTo(...at(-9, 8)); me.lineTo(...at(-4, 0)); me.lineTo(...at(-9, -8)); me.closePath();
    }
    pen.fill(me, pen.tint(COLORS.accent));
    pen.text(dist === null ? "NO HOME SET" : `${local ? "START" : "HOME"} ${dist < 1000 ? dist.toFixed(local && dist < 10 ? 1 : 0) + " m" : (dist / 1000).toFixed(1) + " km"}`,
      cx, box.y + 2 * r + 18 * s, { size: 18, align: "center" });
  },
});
