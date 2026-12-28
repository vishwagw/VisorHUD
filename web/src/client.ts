/** Connects a Hud to the visorHUD server and keeps it connected. */
import type { Hud } from "./hud.ts";
import { FramePicture } from "./pictures.ts";
import type { Entries } from "./store.ts";

export function connect(hud: Hud, url: string): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry = 250;
  let timer = 0;
  const frames = new FramePicture((now) => hud.store.clock.senderNow(now));
  const ping = (): void => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping", c: performance.now() }));
  };

  const open = (): void => {
    const socket = (ws = new WebSocket(url));
    socket.binaryType = "arraybuffer";
    socket.onopen = () => { retry = 250; for (let i = 0; i < 4; i++) setTimeout(ping, i * 60); };
    socket.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      const now = performance.now();
      if (typeof e.data !== "string") {
        hud.picture ??= frames;
        frames.push(e.data);
        return;
      }
      const m = JSON.parse(e.data) as { type: string; t: number; c?: number; values?: Entries };
      if (m.type === "pong") { hud.store.clock.pong(m.c!, m.t, now); return; }
      if (m.type === "snapshot") {
        hud.store.clock.reset(); // the server may have restarted with a new clock
        hud.store.clock.hint(m.t, now);
        hud.store.replace(m.values ?? {});
      } else if (m.type === "state") {
        hud.store.clock.hint(m.t, now);
        hud.store.apply(m.values ?? {});
      } else return;
      hud.lastHeard = now;
    };
    // Values on screen are kept, and keep ageing, while we reconnect.
    socket.onclose = () => {
      if (closed) return;
      timer = window.setTimeout(open, retry);
      retry = Math.min(3000, retry * 1.6);
    };
  };
  open();
  const pinger = window.setInterval(ping, 2000);
  // performance.now() may stand still while a laptop sleeps, which would make
  // old data look new. If the two clocks disagree, start again.
  let gap = Date.now() - performance.now();
  const watch = window.setInterval(() => {
    const g = Date.now() - performance.now();
    if (Math.abs(g - gap) > 1000) { hud.store.replace({}); ws?.close(); }
    gap = g;
  }, 250);
  return () => { closed = true; clearTimeout(timer); clearInterval(pinger); clearInterval(watch); ws?.close(); };
}
