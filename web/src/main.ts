/** The page served by Python. Options come from the address bar:
 *  ?layout=rover  ?video=camera  ?video=<url>  ?bg=transparent  ?scene=1 */
import { connect } from "./client.ts";
import { Hud } from "./hud.ts";
import { VideoPicture } from "./pictures.ts";
import { ScenePicture, type Pose } from "./scene.ts";

const params = new URLSearchParams(location.search);
const problem = document.getElementById("problem")!;
const fail = (e: unknown): void => {
  problem.textContent = e instanceof Error ? e.message : String(e);
  problem.hidden = false;
};

async function main(): Promise<void> {
  const hud = new Hud(document.querySelector("canvas")!);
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
    video.play().catch((e: unknown) => fail(`Could not play the video: ${e}`));
  } else if (params.has("scene")) {
    const get = (k: string): number => Number(hud.store.raw(`sim.${k}`));
    hud.picture = new ScenePicture((): Pose | null =>
      hud.store.raw("sim.roll") === null ? null
        : { roll: get("roll"), pitch: get("pitch"), heading: get("heading"), alt: get("alt"), north: get("north"), east: get("east") });
  }
  connect(hud, `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  hud.start();
}
main().catch(fail);
