// Builds three things:
//   ../src/visorhud/static/  the page the Python server serves
//   dist/visorhud.js         the npm library
//   ../docs/demo/index.html  a self-contained demo page (no server)
import { build } from "esbuild";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";

const common = { bundle: true, format: "esm", target: "es2022", charset: "utf8" };
const out = "../src/visorhud/static";
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({ ...common, entryPoints: ["src/main.ts"], outfile: `${out}/main.js` });
await cp("public/index.html", `${out}/index.html`);
await build({ ...common, entryPoints: ["src/index.ts"], outfile: "dist/visorhud.js" });

const layouts = {};
const dir = "../src/visorhud/layouts";
for (const f of (await readdir(dir)).sort())
  layouts[f.replace(".json", "")] = JSON.parse(await readFile(`${dir}/${f}`, "utf8"));
const demo = await build({
  ...common, entryPoints: ["src/demo.ts"], write: false,
  define: { __LAYOUTS__: JSON.stringify(layouts) },
});
const js = demo.outputFiles[0].text.replaceAll("</script", "<\\/script");
const html = await readFile("public/demo.html", "utf8");
await mkdir("../docs/demo", { recursive: true });
await writeFile("../docs/demo/index.html", html.replace("/*DEMO_JS*/", () => js));
