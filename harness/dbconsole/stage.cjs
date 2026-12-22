/** Transpile app.ts with the host's Sucrase and stage a browser-loadable copy of dbconsole (app.js instead of app.ts). */
const fs = require("fs");
const os = require("os");
const path = require("path");

const BUILD = process.env.DBC_BUILD_DIR || path.join(os.tmpdir(), "dbconsole-build");
const SRC = path.resolve(__dirname, "..", "..", "dbconsole");
const OUT = path.join(BUILD, "staged");

// Sucrase comes from the Mcode host repo (pnpm store) or DBC_SUCRASE=<path to sucrase package>
function loadSucrase() {
  if (process.env.DBC_SUCRASE) return require(process.env.DBC_SUCRASE);
  const host = process.env.DBC_HOST_REPO || "D:/00-huangbh-project/my-claude-gui";
  for (const base of [path.join(host, "node_modules", ".pnpm"), path.join(host, "apps", "desktop", "node_modules", ".pnpm")]) {
    if (!fs.existsSync(base)) continue;
    const dir = fs.readdirSync(base).find((d) => d.startsWith("sucrase@"));
    if (dir) return require(path.join(base, dir, "node_modules", "sucrase"));
  }
  throw new Error("sucrase not found; set DBC_SUCRASE=<path>");
}
const sucrase = loadSucrase();
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const f of ["panel.html", "styles.css", "icon.svg"]) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
const ts = fs.readFileSync(path.join(SRC, "app.ts"), "utf8");
const js = sucrase.transform(ts, { transforms: ["typescript"], filePath: "app.ts" }).code;
fs.writeFileSync(path.join(OUT, "app.js"), js);
const html = fs.readFileSync(path.join(OUT, "panel.html"), "utf8").replace('src="./app.ts"', 'src="./app.js"');
fs.writeFileSync(path.join(OUT, "panel.html"), html);
console.log(`staged → ${OUT} (app.js ${(js.length / 1024).toFixed(1)} KB)`);
