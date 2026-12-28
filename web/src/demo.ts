/** Self-contained demo: simulated vehicle, and switches to break its data. */
import { Hud } from "./hud.ts";
import { ScenePicture, type Pose } from "./scene.ts";
import { sample } from "./sim.ts";
import type { Entries } from "./store.ts";

declare const __LAYOUTS__: Record<string, unknown>;
const hud = new Hud(document.querySelector("canvas")!);
hud.sourceName = "VEHICLE";
let kind: "drone" | "rover" = "drone";
let started = performance.now();
let pose: Pose | null = null;
const broken = new Set<string>();
const queue: { due: number; at: number; values: Entries }[] = [];
const scene = new ScenePicture(() => pose);
hud.picture = scene;

const reset = (): void => {
  hud.setLayout(__LAYOUTS__[kind === "rover" ? "rover" : "fpv-drone"]);
  hud.store.replace({});
  queue.length = 0;
  started = performance.now() - 20_000;
};
const tick = (): void => {
  const now = performance.now();
  const { sim, ...data } = sample(kind, (now - started) / 1000);
  pose = sim as Pose;
  scene.frozen = broken.has("video");
  if (!broken.has("link")) {
    const values: Entries = {};
    for (const [group, v] of Object.entries(data)) {
      if (broken.has("attitude") && group === "attitude") continue;
      if (broken.has("gps") && group === "position") continue;
      if (Array.isArray(v)) values[group] = [v, now];
      else for (const [f, x] of Object.entries(v as object)) values[`${group}.${f}`] = [x, now];
    }
    queue.push({ due: now + (broken.has("delay") ? 1200 : 0), at: now, values });
  }
  while (queue[0] && queue[0].due <= now) {
    const q = queue.shift()!;
    hud.store.apply(q.values);
    hud.lastHeard = now;
  }
};
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-break]"))
  b.onclick = () => {
    const on = !broken.has(b.dataset.break!);
    if (on) broken.add(b.dataset.break!); else broken.delete(b.dataset.break!);
    b.setAttribute("aria-pressed", String(on));
  };
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-kind]"))
  b.onclick = () => {
    kind = b.dataset.kind as typeof kind;
    for (const o of document.querySelectorAll("[data-kind]")) o.setAttribute("aria-pressed", String(o === b));
    reset();
  };
reset();
tick();
setInterval(tick, 1000 / 50);
hud.start();
