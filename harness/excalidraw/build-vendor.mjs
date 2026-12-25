/**
 * Build excalidraw plugin's pre-bundled vendor files (React 18 + @excalidraw/excalidraw).
 *
 *   node build-vendor.mjs
 *
 * Env:
 *   EXCALI_BUILD_DIR    scratch dir for npm install + esbuild (default: <os.tmpdir>/excalidraw-build)
 *   EXCALI_INCLUDE_CJK  "1" to also copy Xiaolai CJK hand-drawn font slices (~12.4 MB); default off to keep POC lean
 *
 * Produces (deterministic for pinned versions):
 *   excalidraw/vendor/excalidraw.js    React + ReactDOM + @excalidraw/excalidraw bundled as browser ESM
 *   excalidraw/vendor/excalidraw.css   @excalidraw/excalidraw prod stylesheet
 *   excalidraw/vendor/fonts/           self-hosted woff2 font files (no CDN requests)
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.resolve(HERE, "..", "..", "excalidraw");
const VENDOR_DIR = path.join(PLUGIN_DIR, "vendor");
const BUILD = process.env.EXCALI_BUILD_DIR || path.join(os.tmpdir(), "excalidraw-build");
const INCLUDE_CJK = process.env.EXCALI_INCLUDE_CJK === "1";

const VERSIONS = {
  "@excalidraw/excalidraw": "0.18.1",
  react: "18.3.1",
  "react-dom": "18.3.1",
  esbuild: "0.25.0",
  ajv: "8.17.1",
};

const KEEP_LOCALES = new Set(["zh-CN", "zh-TW", "zh-HK", "en"]);
const CORE_FONTS = [
  "Assistant",
  "Cascadia",
  "ComicShanns",
  "Excalifont",
  "Liberation",
  "Lilita",
  "Nunito",
  "Virgil",
];

fs.mkdirSync(BUILD, { recursive: true });
if (!fs.existsSync(path.join(BUILD, "package.json"))) {
  execSync("npm init -y", { cwd: BUILD, stdio: "ignore" });
}

const needInstall = Object.keys(VERSIONS).some(
  (pkg) => !fs.existsSync(path.join(BUILD, "node_modules", ...pkg.split("/"), "package.json")),
);
if (needInstall) {
  console.log(`[build-vendor] npm install -> ${BUILD}`);
  execSync(
    `npm install --no-audit --no-fund --ignore-scripts ${Object.entries(VERSIONS)
      .map(([n, v]) => `${n}@${v}`)
      .join(" ")}`,
    { cwd: BUILD, stdio: "inherit" },
  );
} else {
  console.log(`[build-vendor] reusing installed packages in ${BUILD}`);
}

const entryCode = `
// Point Excalidraw's self-hosted asset resolver to this vendor directory before any font initialization.
if (typeof window !== "undefined") {
  window.EXCALIDRAW_ASSET_PATH = new URL("./", import.meta.url).href;
}
import React from "react";
import { createRoot } from "react-dom/client";
import {
  Excalidraw,
  MainMenu,
  WelcomeScreen,
  exportToBlob,
  exportToSvg,
  exportToCanvas,
  serializeAsJSON,
  restore,
  convertToExcalidrawElements,
  FONT_FAMILY,
  THEME,
} from "@excalidraw/excalidraw";
import { parseMermaidToExcalidraw } from "@excalidraw/mermaid-to-excalidraw";

export {
  React,
  createRoot,
  Excalidraw,
  MainMenu,
  WelcomeScreen,
  exportToBlob,
  exportToSvg,
  exportToCanvas,
  serializeAsJSON,
  restore,
  convertToExcalidrawElements,
  parseMermaidToExcalidraw,
  FONT_FAMILY,
  THEME,
};
`;

const entryPath = path.join(BUILD, "excalidraw-entry.js");
fs.writeFileSync(entryPath, entryCode, "utf8");

// Dynamically load esbuild from the scratch dir to run a custom plugin that trims unused locales
// and strips external CDN fallback URLs so strict CSP never sees outbound attempts.
const esbuildMod = await import("file:///" + path.join(BUILD, "node_modules", "esbuild", "lib", "main.js").split(path.sep).join("/"));
const esbuild = esbuildMod.default || esbuildMod;

const trimLocalesAndSanitizePlugin = {
  name: "mcode-excalidraw-offline",
  setup(build) {
    // 1. Stub out unused locale chunks (keep zh-CN, zh-TW, zh-HK, en)
    build.onLoad({ filter: /[\\/]@excalidraw[\\/]excalidraw[\\/]dist[\\/]prod[\\/]locales[\\/].*\.js$/ }, async (args) => {
      const base = path.basename(args.path);
      const keep = [...KEEP_LOCALES].some((loc) => base.startsWith(loc + "-"));
      if (keep) return null;
      return { contents: "export default {};", loader: "js" };
    });

    // 2. Patch chunk-K2UTITRG.js for Mcode's strict offline CSP (font-src 'self' data:; connect-src 'none'):
    //    a) Skip external CDN ASSETS_FALLBACK_URL when local EXCALIDRAW_ASSET_PATH is configured.
    //    b) Default exportToSvg's skipInliningFonts to true so Excalidraw's built-in "Export SVG" dialog
    //       does not call fetch() on .woff2 under connect-src 'none'.
    //    c) When Xiaolai CJK slices aren't bundled (INCLUDE_CJK=false), mark Xiaolai local:true so
    //       browser falls back cleanly to system CJK fonts with zero 404s.
    build.onLoad({ filter: /[\\/]@excalidraw[\\/]excalidraw[\\/]dist[\\/]prod[\\/]chunk-K2UTITRG\.js$/ }, async (args) => {
      let contents = await fs.promises.readFile(args.path, "utf8");
      const cdnFallbackPattern = "return r.push(new URL(n,jn.ASSETS_FALLBACK_URL)),r";
      if (contents.includes(cdnFallbackPattern)) {
        contents = contents.replace(cdnFallbackPattern, "return r.length?r:[new URL(n,jn.ASSETS_FALLBACK_URL)]");
        console.log("[build-vendor] patched FontFace URL resolver (no CDN fallback)");
      }
      const svgInlinePattern = "let S=r?.skipInliningFonts?[]:await Nn.generateFontFaceDeclarations(e)";
      if (contents.includes(svgInlinePattern)) {
        contents = contents.replace(svgInlinePattern, "let S=(r?.skipInliningFonts??!0)?[]:await Nn.generateFontFaceDeclarations(e)");
        console.log("[build-vendor] patched exportToSvg default skipInliningFonts=true (connect-src 'none' safe)");
      }
      if (!INCLUDE_CJK) {
        const xiaolaiPattern = "[Un.Xiaolai]:{metrics:{unitsPerEm:1e3,ascender:880,descender:-144,lineHeight:1.15},fallback:!0}";
        if (contents.includes(xiaolaiPattern)) {
          contents = contents.replace(
            xiaolaiPattern,
            "[Un.Xiaolai]:{metrics:{unitsPerEm:1e3,ascender:880,descender:-144,lineHeight:1.15},local:!0,fallback:!0}",
          );
          console.log("[build-vendor] marked Xiaolai fallback local:true (zero 404s when CJK font slices omitted)");
        }
      }
      return { contents, loader: "js" };
    });
  },
};

console.log("[build-vendor] esbuild react + react-dom + @excalidraw/excalidraw (browser, esm, minified)");
const outJs = path.join(BUILD, "excalidraw.out.js");
await esbuild.build({
  entryPoints: [entryPath],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome110"],
  minify: true,
  legalComments: "none",
  define: {
    "process.env.NODE_ENV": '"production"',
    "process.env.IS_PREACT": '"false"',
  },
  plugins: [trimLocalesAndSanitizePlugin],
  outfile: outJs,
});

// Copy bundle, CSS, and fonts into excalidraw/vendor/
fs.rmSync(VENDOR_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(VENDOR_DIR, "fonts"), { recursive: true });

const prodDir = path.join(BUILD, "node_modules", "@excalidraw", "excalidraw", "dist", "prod");
fs.copyFileSync(outJs, path.join(VENDOR_DIR, "excalidraw.js"));
fs.copyFileSync(path.join(prodDir, "index.css"), path.join(VENDOR_DIR, "excalidraw.css"));

const fontsToCopy = INCLUDE_CJK ? [...CORE_FONTS, "Xiaolai"] : CORE_FONTS;
let fontFiles = 0;
let fontBytes = 0;
for (const family of fontsToCopy) {
  const srcDir = path.join(prodDir, "fonts", family);
  if (!fs.existsSync(srcDir)) continue;
  const dstDir = path.join(VENDOR_DIR, "fonts", family);
  fs.mkdirSync(dstDir, { recursive: true });
  for (const file of fs.readdirSync(srcDir)) {
    const s = path.join(srcDir, file);
    const d = path.join(dstDir, file);
    fs.copyFileSync(s, d);
    fontFiles++;
    fontBytes += fs.statSync(d).size;
  }
}

const jsSize = fs.statSync(path.join(VENDOR_DIR, "excalidraw.js")).size;
const cssSize = fs.statSync(path.join(VENDOR_DIR, "excalidraw.css")).size;
console.log(`[build-vendor] wrote excalidraw/vendor/excalidraw.js  (${(jsSize / 1024 / 1024).toFixed(2)} MiB)`);
console.log(`[build-vendor] wrote excalidraw/vendor/excalidraw.css (${(cssSize / 1024).toFixed(1)} KiB)`);
console.log(`[build-vendor] copied ${fontFiles} font files (${(fontBytes / 1024).toFixed(1)} KiB, CJK=${INCLUDE_CJK})`);
console.log("[build-vendor] done");
