/** Drawing helpers. Everything gets a dark edge so it reads over any video. */
export const COLORS = {
  live: "#b8ffd0",
  accent: "#ffffff",
  stale: "#a9b3ad",
  caution: "#ffc247",
  critical: "#ff5a4d",
  edge: "rgba(0, 12, 8, 0.72)",
};
export const FONT = 'ui-monospace, "SF Mono", "Cascadia Mono", "Roboto Mono", Menlo, Consolas, monospace';

export interface TextStyle { size?: number; align?: CanvasTextAlign; color?: string; bold?: boolean }

export class Pen {
  readonly ctx: CanvasRenderingContext2D;
  readonly s: number;
  readonly color: string;
  readonly stale: boolean;

  constructor(ctx: CanvasRenderingContext2D, scale: number, stale = false) {
    this.ctx = ctx;
    this.s = scale;
    this.stale = stale;
    this.color = stale ? COLORS.stale : COLORS.live;
  }

  /** A stale widget is one flat grey: no colour coding from old data. */
  tint(color: string): string {
    return this.stale ? COLORS.stale : color;
  }

  text(value: string, x: number, y: number, o: TextStyle = {}): void {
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
  stroke(path: Path2D, width = 2, color = this.color, dash: number[] = []): void {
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

  fill(path: Path2D, color = this.color): void {
    this.ctx.fillStyle = color;
    this.ctx.fill(path);
  }

  /** Small solid label, used for STALE / LOST / warnings. */
  tag(value: string, cx: number, cy: number, background: string, size = 15, ink = "#14100a"): void {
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
}
