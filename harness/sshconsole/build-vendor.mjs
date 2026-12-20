/**
 * Rebuild sshconsole's pre-bundled vendor files and prepare the test harness scratch dir.
 *
 *   node build-vendor.mjs
 *
 * Env:
 *   SSHC_BUILD_DIR   scratch dir for npm install + esbuild + harness state (default: <os.tmpdir>/sshconsole-build)
 *
 * Produces (checked in, deterministic for the pinned versions below):
 *   sshconsole/drivers/ssh2.mjs   ssh2 bundled as a single Node ESM file (esbuild, createRequire banner like dbconsole's drivers)
 *   sshconsole/vendor/xterm.js    @xterm/xterm + addon-fit + addon-search + addon-web-links bundled as browser ESM
 *   sshconsole/vendor/xterm.css   copied from @xterm/xterm
 * Also writes <BUILD>/harness/host_key (ed25519) used by the in-process SSH server of the harnesses.
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateKeyPairSync } from "node:crypto";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.resolve(HERE, "..", "..", "sshconsole");
const BUILD = process.env.SSHC_BUILD_DIR || path.join(os.tmpdir(), "sshconsole-build");
const VERSIONS = {
  ssh2: "2.0.0",
  "@xterm/xterm": "6.0.0",
  "@xterm/addon-fit": "0.11.0",
  "@xterm/addon-search": "0.16.0",
  "@xterm/addon-web-links": "0.12.0",
  esbuild: "0.25.0",
  ajv: "8.17.1",
  typescript: "5.8.2",
};

fs.mkdirSync(path.join(BUILD, "harness"), { recursive: true });
if (!fs.existsSync(path.join(BUILD, "package.json"))) execSync("npm init -y", { cwd: BUILD, stdio: "ignore" });
console.log(`[build-vendor] npm install → ${BUILD}`);
execSync(`npm install --no-audit --no-fund --ignore-scripts ${Object.entries(VERSIONS).map(([n, v]) => `${n}@${v}`).join(" ")}`, { cwd: BUILD, stdio: "inherit" });

fs.writeFileSync(path.join(BUILD, "ssh2-entry.mjs"), 'export { Client, createAgent } from "ssh2";\nexport { parseKey } from "ssh2/lib/protocol/keyParser.js";\n');
fs.writeFileSync(path.join(BUILD, "xterm-entry.js"), 'export { Terminal } from "@xterm/xterm";\nexport { FitAddon } from "@xterm/addon-fit";\nexport { SearchAddon } from "@xterm/addon-search";\nexport { WebLinksAddon } from "@xterm/addon-web-links";\n');

const esbuild = (args) => execSync(`node node_modules/esbuild/bin/esbuild ${args}`, { cwd: BUILD, stdio: "inherit" });
console.log("[build-vendor] esbuild ssh2 (node, esm, minified, native optional deps external)");
esbuild(`ssh2-entry.mjs --bundle --platform=node --format=esm --target=node20 --minify --legal-comments=none --external:cpu-features --external:nan --banner:js="import { createRequire as __mcodeCreateRequire } from 'node:module'; const require = __mcodeCreateRequire(import.meta.url);" --outfile=ssh2.out.mjs`);
console.log("[build-vendor] esbuild xterm + addons (browser, esm, minified)");
esbuild("xterm-entry.js --bundle --format=esm --platform=browser --target=chrome110 --minify --legal-comments=none --outfile=xterm.out.js");

fs.mkdirSync(path.join(PLUGIN_DIR, "drivers"), { recursive: true });
fs.mkdirSync(path.join(PLUGIN_DIR, "vendor"), { recursive: true });
fs.copyFileSync(path.join(BUILD, "ssh2.out.mjs"), path.join(PLUGIN_DIR, "drivers", "ssh2.mjs"));
fs.copyFileSync(path.join(BUILD, "xterm.out.js"), path.join(PLUGIN_DIR, "vendor", "xterm.js"));
fs.copyFileSync(path.join(BUILD, "node_modules", "@xterm", "xterm", "css", "xterm.css"), path.join(PLUGIN_DIR, "vendor", "xterm.css"));
for (const f of ["drivers/ssh2.mjs", "vendor/xterm.js", "vendor/xterm.css"]) console.log(`[build-vendor] wrote sshconsole/${f} (${(fs.statSync(path.join(PLUGIN_DIR, f)).size / 1024).toFixed(1)} KB)`);

if (!fs.existsSync(path.join(BUILD, "harness", "host_key"))) {
  // ssh2 only parses OpenSSH / PKCS#1 / SEC1 PEM (not PKCS#8), so prefer ssh-keygen and fall back to Node's RSA pkcs1.
  let made = false;
  try {
    execSync(`ssh-keygen -q -t ed25519 -N "" -C "sshconsole-harness" -f "${path.join(BUILD, "harness", "host_key")}"`, { stdio: "ignore" });
    made = true;
    console.log("[build-vendor] generated harness host key (ed25519 via ssh-keygen)");
  } catch {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    fs.writeFileSync(path.join(BUILD, "harness", "host_key"), privateKey);
    made = true;
    console.log("[build-vendor] generated harness host key (RSA-3072 pkcs1 via node:crypto)");
  }
  if (!made) throw new Error("could not generate harness host key");
}
console.log("[build-vendor] done");
