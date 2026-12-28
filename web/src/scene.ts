/** Demo scenery: a view from the simulated vehicle, drawn from its pose. */
import type { Rect } from "./layout.ts";
import type { Picture } from "./hud.ts";
import { project } from "./widgets.ts";

export interface Pose { roll: number; pitch: number; heading: number; alt: number; north: number; east: number }
const RAD = Math.PI / 180;
const noise = (a: number, b: number): number => {
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return v - Math.floor(v);
};
const FIELDS = ["#5d8a45", "#6f9a4c", "#4b7a42", "#87a052", "#a59a58", "#547f3c"];

export class ScenePicture implements Picture {
  frozen = false;
  fov = 50;
  private getPose: () => Pose | null;
  private pose: Pose | null = null;
  private seenAt = -Infinity;

  constructor(getPose: () => Pose | null) {
    this.getPose = getPose;
  }

  age(now: number): number {
    return now - this.seenAt;
  }

  draw(ctx: CanvasRenderingContext2D, W: number, H: number, now: number): Rect {
    const rect = { x: 0, y: 0, w: W, h: H };
    if (!this.frozen) { this.pose = this.getPose(); if (this.pose) this.seenAt = now; }
    const p = this.pose;
    if (!p) return rect;
    const F = H / 2 / Math.tan((this.fov / 2) * RAD);
    const ch = Math.cos(p.heading * RAD), sh = Math.sin(p.heading * RAD);
    const cp = Math.cos(p.pitch * RAD), sp = Math.sin(p.pitch * RAD);
    const R = Math.hypot(W, H);
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-p.roll * RAD);
    const hy = project(p.pitch, H, this.fov);
    const sky = ctx.createLinearGradient(0, hy - H * 0.9, 0, hy);
    sky.addColorStop(0, "#2f6ea8"); sky.addColorStop(0.7, "#8db9d6"); sky.addColorStop(1, "#dfe6df");
    ctx.fillStyle = sky; ctx.fillRect(-R, -R * 2, R * 2, R * 2 + hy);
    const land = ctx.createLinearGradient(0, hy, 0, hy + H * 0.5);
    land.addColorStop(0, "#b9c4b0"); land.addColorStop(0.12, "#7f9a6c"); land.addColorStop(1, "#547f3c");
    ctx.fillStyle = land; ctx.fillRect(-R, hy, R * 2, R * 2);

    // World point (north, east, height) to forward / right / up of the camera.
    const cam = (n: number, e: number, h: number): [number, number, number] => {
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
        pts.forEach((a, k) => { // clip against the near plane
          const b = pts[(k + 1) % 4]!;
          if (a[0] >= near) ctx.lineTo((F * a[1]) / a[0], (-F * a[2]) / a[0]);
          if (a[0] >= near !== b[0] >= near) {
            const t = (near - a[0]) / (b[0] - a[0]);
            ctx.lineTo((F * (a[1] + (b[1] - a[1]) * t)) / near, (-F * (a[2] + (b[2] - a[2]) * t)) / near);
          }
        });
        ctx.globalAlpha = Math.min(1, (1 - d) * 1.6);
        ctx.fillStyle = FIELDS[Math.floor(noise(i, j) * FIELDS.length)]!;
        ctx.fill();
      }
    const trees: [number, number, number, number][] = [];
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
      const x = (F * r) / f, y = (-F * u) / f, h = (F * tall) / f;
      if (Math.abs(x) > R || y - h > R) continue;
      ctx.globalAlpha = Math.min(1, (1 - d) * 2);
      ctx.fillStyle = "#274d2b";
      ctx.beginPath(); ctx.moveTo(x, y - h); ctx.lineTo(x + h * 0.33, y); ctx.lineTo(x - h * 0.33, y); ctx.fill();
      ctx.fillStyle = "#3a6a38";
      ctx.beginPath(); ctx.moveTo(x, y - h); ctx.lineTo(x + h * 0.33, y); ctx.lineTo(x + h * 0.02, y); ctx.fill();
    }
    ctx.restore();
    return rect;
  }
}
