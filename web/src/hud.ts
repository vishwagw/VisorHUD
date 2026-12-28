/**
 * Draws a layout over a picture.
 *
 * The stale rule lives here, not in the widgets. A widget is only handed
 * values it may show, so a widget author cannot forget to check:
 *   live   drawn normally
 *   stale  drawn in grey with a "STALE 1.2s" tag
 *   lost   not drawn at all; a crossed red box takes its place
 */
import { DESIGN, parseLayout, place, type Layout, type Rect } from "./layout.ts";
import { COLORS, Pen } from "./pen.ts";
import { Store, type Freshness } from "./store.ts";
import { getWidget, widgetTypes } from "./widgets.ts";

/** Something to draw behind the HUD. */
export interface Picture {
  /** Draw it and return where the picture is on screen. */
  draw(ctx: CanvasRenderingContext2D, width: number, height: number, now: number): Rect;
  /** Age of the visible picture in ms, or null if it cannot freeze. */
  age(now: number): number | null;
}

const ORDER: Freshness[] = ["none", "live", "stale", "lost"];
export const worst = (list: Freshness[]): Freshness =>
  list.reduce<Freshness>((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a), "none");
const seconds = (ms: number): string => (ms < 100_000 ? `${(ms / 1000).toFixed(1)}s` : "99s+");

export class Hud {
  readonly store = new Store();
  readonly canvas: HTMLCanvasElement;
  picture: Picture | null = null;
  /** When the data source was last heard, in performance.now() time. */
  lastHeard: number | null = null;
  /** Name of the data source, shown when it goes quiet. */
  sourceName = "SERVER";
  private ctx: CanvasRenderingContext2D;
  private layout: Layout = { name: "", limits: {}, widgets: [] };
  private memory: Record<string, unknown>[] = [];
  private failed = new Set<string>();
  private raf = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
  }

  setLayout(data: unknown): void {
    this.layout = parseLayout(data, widgetTypes());
    this.store.setLimits(this.layout.limits);
    this.memory = this.layout.widgets.map(() => ({}));
  }

  start(): void {
    const loop = (): void => {
      this.raf = requestAnimationFrame(loop);
      this.render(performance.now());
    };
    this.stop();
    loop();
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
  }

  render(now: number): void {
    const { canvas, ctx, store } = this;
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const full = { x: 0, y: 0, w: W, h: H };
    const video = this.picture?.draw(ctx, W, H, now) ?? full;
    const scale = Math.max(0.36, Math.min(W / DESIGN.w, H / DESIGN.h));

    this.layout.widgets.forEach((spec, i) => {
      const def = getWidget(spec.type)!;
      const box = place(spec, W, H, scale);
      const pen = new Pen(ctx, scale);
      const needs = def.needs(spec.options);
      const states = needs.map((p) => store.freshness(p, now));
      const state = worst(states);
      if (state === "lost") {
        this.flag(pen, box, `${def.label(spec.options)} LOST`);
        return;
      }
      const values: Record<string, unknown> = {};
      for (const p of needs) values[p] = store.raw(p);
      for (const p of def.optional ?? []) values[p] = store.freshness(p, now) === "live" ? store.raw(p) : null;
      ctx.save();
      try {
        def.draw({ pen: new Pen(ctx, scale, state === "stale"), box, video, options: spec.options, values, memory: this.memory[i]! });
      } catch (e) {
        ctx.restore(); ctx.save();
        this.flag(pen, box, `${spec.type.toUpperCase()} ERROR`);
        if (!this.failed.has(spec.type)) console.error(`visorHUD: widget "${spec.type}" failed`, e);
        this.failed.add(spec.type);
      }
      ctx.restore();
      if (state === "stale") {
        const age = Math.max(...needs.filter((_, n) => states[n] === "stale").map((p) => store.age(p, now)));
        // Beside the value, never on top of it.
        const tall = box.h > 150 * scale;
        pen.tag(`STALE ${seconds(age)}`, box.x + box.w / 2, tall ? box.y + box.h / 2 + 46 * scale : box.y + box.h + 12 * scale, COLORS.caution);
      }
    });
    this.drawOwnWarnings(new Pen(ctx, scale), W, H, now);
  }

  private flag(pen: Pen, box: Rect, label: string): void {
    const { s } = pen;
    // Keep the cross small on large widgets so that it does not hide the view.
    const w = Math.min(box.w, 230 * s), h = Math.min(box.h, 84 * s);
    const x = box.x + (box.w - w) / 2, y = box.y + (box.h - h) / 2;
    const p = new Path2D();
    p.rect(x, y, w, h);
    p.moveTo(x, y); p.lineTo(x + w, y + h); p.moveTo(x + w, y); p.lineTo(x, y + h);
    pen.stroke(p, 2, COLORS.critical);
    pen.tag(label, x + w / 2, y + h / 2, COLORS.critical, 15, "#1a0503");
  }

  /** Warnings that no layout can remove. */
  private drawOwnWarnings(pen: Pen, W: number, H: number, now: number): void {
    const lines: string[] = [];
    if (this.lastHeard === null) lines.push(`WAITING FOR ${this.sourceName}`);
    else if (now - this.lastHeard > 1000) lines.push(`NO SIGNAL FROM ${this.sourceName} ${seconds(now - this.lastHeard)}`);
    const age = this.picture?.age(now) ?? null;
    if (age !== null && !(age <= 1000)) lines.push(Number.isFinite(age) ? `VIDEO FROZEN ${seconds(age)}` : "NO VIDEO");
    lines.forEach((t, i) => pen.tag(t, W / 2, H * 0.7 + i * 44 * pen.s, COLORS.critical, 22, "#1a0503"));
    // A turning mark proves that the display itself is still drawing.
    const x = W - 16 * pen.s, y = H - 16 * pen.s, a = (now / 1000) * Math.PI;
    const p = new Path2D();
    p.moveTo(x - Math.cos(a) * 7 * pen.s, y - Math.sin(a) * 7 * pen.s);
    p.lineTo(x + Math.cos(a) * 7 * pen.s, y + Math.sin(a) * 7 * pen.s);
    pen.stroke(p, 2);
  }
}
