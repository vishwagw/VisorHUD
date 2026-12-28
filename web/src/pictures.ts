/** Pictures that can go behind the HUD. */
import type { Rect } from "./layout.ts";
import type { Picture } from "./hud.ts";

export function fit(w: number, h: number, W: number, H: number): Rect {
  const k = Math.min(W / w, H / h);
  return { x: (W - w * k) / 2, y: (H - h * k) / 2, w: w * k, h: h * k };
}

/** Camera or video file. Frozen when its playback time stops moving. */
export class VideoPicture implements Picture {
  private video: HTMLVideoElement;
  private lastTime = -1;
  private movedAt = -Infinity;

  constructor(video: HTMLVideoElement) {
    this.video = video;
  }

  draw(ctx: CanvasRenderingContext2D, W: number, H: number, now: number): Rect {
    const v = this.video;
    if (!v.videoWidth) return { x: 0, y: 0, w: W, h: H };
    if (v.currentTime !== this.lastTime) { this.lastTime = v.currentTime; this.movedAt = now; }
    const r = fit(v.videoWidth, v.videoHeight, W, H);
    ctx.drawImage(v, r.x, r.y, r.w, r.h);
    return r;
  }

  age(now: number): number {
    return now - this.movedAt;
  }
}

/** JPEG frames pushed by the server, each with the time it was captured. */
export class FramePicture implements Picture {
  private bitmap: ImageBitmap | null = null;
  private stamp = -Infinity;
  private busy = false;
  private next: ArrayBuffer | null = null;
  private senderNow: (now: number) => number;

  constructor(senderNow: (now: number) => number) {
    this.senderNow = senderNow;
  }

  push(message: ArrayBuffer): void {
    this.next = message; // if decoding is slow, skip to the newest frame
    if (!this.busy) void this.decode();
  }

  private async decode(): Promise<void> {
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
        // A broken frame is dropped; the picture then counts as ageing.
      }
    }
    this.busy = false;
  }

  draw(ctx: CanvasRenderingContext2D, W: number, H: number): Rect {
    const b = this.bitmap;
    if (!b) return { x: 0, y: 0, w: W, h: H };
    const r = fit(b.width, b.height, W, H);
    ctx.drawImage(b, r.x, r.y, r.w, r.h);
    return r;
  }

  age(now: number): number {
    return this.senderNow(now) - this.stamp;
  }
}
