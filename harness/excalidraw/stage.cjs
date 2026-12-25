/**
 * Transpile excalidraw/app.ts with the host's Sucrase and stage a browser-loadable copy of the plugin.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const BUILD = process.env.EXCALI_BUILD_DIR || path.join(os.tmpdir(), "excalidraw-build");
const SRC = path.resolve(__dirname, "..", "..", "excalidraw");
const OUT = path.join(BUILD, "staged");

function loadSucrase() {
  if (process.env.EXCALI_SUCRASE) return require(process.env.EXCALI_SUCRASE);
  const host = process.env.EXCALI_HOST_REPO || "D:/00-huangbh-project/my-claude-gui";
  const pnpm = path.join(host, "node_modules", ".pnpm");
  const dir = fs.existsSync(pnpm) ? fs.readdirSync(pnpm).find((d) => d.startsWith("sucrase@")) : null;
  if (!dir) throw new Error("sucrase not found; set EXCALI_SUCRASE=<path>");
  return require(path.join(pnpm, dir, "node_modules", "sucrase"));
}

const sucrase = loadSucrase();
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

for (const f of ["panel.html", "editor.html", "styles.css", "icon.svg", "mcode-plugin.json"]) {
  fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
}
fs.cpSync(path.join(SRC, "vendor"), path.join(OUT, "vendor"), { recursive: true });

const ts = fs.readFileSync(path.join(SRC, "app.ts"), "utf8");
const js = sucrase.transform(ts, { transforms: ["typescript"], filePath: "app.ts" }).code;
fs.writeFileSync(path.join(OUT, "app.js"), js, "utf8");

for (const htmlFile of ["panel.html", "editor.html"]) {
  const html = fs.readFileSync(path.join(OUT, htmlFile), "utf8").replace('src="./app.ts"', 'src="./app.js"');
  fs.writeFileSync(path.join(OUT, htmlFile), html, "utf8");
}

console.log(`[stage] staged -> ${OUT} (app.js ${(js.length / 1024).toFixed(1)} KiB)`);
