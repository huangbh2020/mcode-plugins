/** Transpile app.ts with the host's Sucrase and stage a browser-loadable copy of the plugin (app.js instead of app.ts). */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createRequire } = require("module");

const BUILD = process.env.SSHC_BUILD_DIR || path.join(os.tmpdir(), "sshconsole-build");
const SRC = path.resolve(__dirname, "..", "..", "sshconsole");
const OUT = path.join(BUILD, "staged");

// Sucrase comes from the Mcode host repo (pnpm store) or SSHC_SUCRASE=<path to sucrase package>
function loadSucrase() {
  if (process.env.SSHC_SUCRASE) return require(process.env.SSHC_SUCRASE);
  const host = process.env.SSHC_HOST_REPO || "D:/00-huangbh-project/my-claude-gui";
  const pnpm = path.join(host, "node_modules", ".pnpm");
  const dir = fs.existsSync(pnpm) ? fs.readdirSync(pnpm).find((d) => d.startsWith("sucrase@")) : null;
  if (!dir) throw new Error("sucrase not found; set SSHC_SUCRASE=<path>");
  return require(path.join(pnpm, dir, "node_modules", "sucrase"));
}
const sucrase = loadSucrase();
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const f of ["panel.html", "styles.css", "icon.svg", "mcode-plugin.json"]) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
fs.cpSync(path.join(SRC, "vendor"), path.join(OUT, "vendor"), { recursive: true, filter: (p) => !p.endsWith(".d.ts") });
const ts = fs.readFileSync(path.join(SRC, "app.ts"), "utf8");
const js = sucrase.transform(ts, { transforms: ["typescript"], filePath: "app.ts" }).code;
fs.writeFileSync(path.join(OUT, "app.js"), js);
const html = fs.readFileSync(path.join(OUT, "panel.html"), "utf8").replace('src="./app.ts"', 'src="./app.js"');
fs.writeFileSync(path.join(OUT, "panel.html"), html);
console.log(`staged → ${OUT} (app.js ${(js.length / 1024).toFixed(1)} KB)`);
