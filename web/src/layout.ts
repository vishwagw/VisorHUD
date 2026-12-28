/** Layout files: which widgets, where. See docs/layouts.md. */
import { MAX_LIMIT_MS, type Limits } from "./store.ts";

export const ANCHORS = [
  "top-left", "top", "top-right", "left", "center", "right",
  "bottom-left", "bottom", "bottom-right",
] as const;
export type Anchor = (typeof ANCHORS)[number];
export interface Rect { x: number; y: number; w: number; h: number }
export interface WidgetSpec extends Rect {
  type: string;
  anchor: Anchor;
  options: Record<string, unknown>;
}
export interface Layout { name: string; limits: Limits; widgets: WidgetSpec[] }

/** Layouts are drawn for a 1600 x 900 screen and scaled to fit. */
export const DESIGN = { w: 1600, h: 900 };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function parseLayout(data: unknown, types: Iterable<string>): Layout {
  if (!isObject(data)) throw new Error("Layout: expected a JSON object");
  if (data.visorhud !== 1) throw new Error('Layout: expected "visorhud": 1');
  if (!Array.isArray(data.widgets)) throw new Error('Layout: "widgets" must be a list');
  const known = [...types];

  const widgets = data.widgets.map((w: unknown, i): WidgetSpec => {
    const at = `Layout: widgets[${i}]`;
    if (!isObject(w)) throw new Error(`${at} must be an object`);
    if (typeof w.type !== "string" || !known.includes(w.type))
      throw new Error(`${at}: unknown type "${w.type}". Use one of: ${known.join(", ")}`);
    const anchor = (w.anchor ?? "center") as Anchor;
    if (!ANCHORS.includes(anchor))
      throw new Error(`${at}: unknown anchor "${w.anchor}". Use one of: ${ANCHORS.join(", ")}`);
    const num = (key: string, fallback?: number): number => {
      const v = w[key] ?? fallback;
      if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${at}: "${key}" must be a number`);
      return v;
    };
    const spec = { x: num("x", 0), y: num("y", 0), w: num("w"), h: num("h") };
    if (spec.w <= 0 || spec.h <= 0) throw new Error(`${at}: "w" and "h" must be above zero`);
    if (w.options !== undefined && !isObject(w.options)) throw new Error(`${at}: "options" must be an object`);
    return { type: w.type, anchor, ...spec, options: w.options ?? {} };
  });

  const limits: Record<string, readonly [number, number]> = {};
  if (data.limits !== undefined && !isObject(data.limits)) throw new Error('Layout: "limits" must be an object');
  for (const [group, pair] of Object.entries(data.limits ?? {})) {
    const [stale, lost] = Array.isArray(pair) ? pair.map((s) => Number(s) * 1000) : [];
    if (!(stale! > 0 && lost! >= stale! && lost! <= MAX_LIMIT_MS))
      throw new Error(`Layout: limits.${group} must be [stale, lost] in seconds, up to ${MAX_LIMIT_MS / 1000}`);
    limits[group] = [stale!, lost!];
  }
  return { name: String(data.name ?? "Untitled"), limits, widgets };
}

/** Screen rectangle of a widget. x and y move it inward from its anchor. */
export function place(s: WidgetSpec, width: number, height: number, scale: number): Rect {
  const w = s.w * scale, h = s.h * scale, x = s.x * scale, y = s.y * scale;
  const left = s.anchor.includes("left"), right = s.anchor.includes("right");
  const top = s.anchor.includes("top"), bottom = s.anchor.includes("bottom");
  return {
    x: left ? x : right ? width - w - x : (width - w) / 2 + x,
    y: top ? y : bottom ? height - h - y : (height - h) / 2 + y,
    w, h,
  };
}
