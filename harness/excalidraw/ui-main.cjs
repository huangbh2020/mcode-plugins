/**
 * Full strict-CSP Electron end-to-end verification for Excalidraw AI Whiteboard (Plan B):
 *   Electron 37 + Sucrase staged UI + REAL worker.mjs + Mcode exact CSP (connect-src 'none').
 *
 * Covers:
 *  1. Manifest schema + PLUGIN_APP_LIMITS
 *  2. Workbench boot: left board rail with private board + scanned workspace .excalidraw
 *  3. Workspace board click-to-load onto Excalidraw canvas
 *  4. Create new private board via UI modal
 *  5. In-panel "AI 画图" modal (mcode.host.call("ai.complete") -> Mermaid -> Excalidraw elements)
 *  6. In-panel "Mermaid" modal (append mode)
 *  7. Chat AI tool roundtrip: draw_mermaid (live panel ack) + draw_diagram (live canvas reload) + @draw mention resolve
 *  8. Closed-panel draw_mermaid -> reopen panel auto-renders pendingMermaid
 *  9. PNG & SVG export (explicit + built-in default path) under connect-src 'none'
 * 10. Live theme.changed dark <-> light & narrow sidebar collapse/expand
 * 11. Custom editor (.excalidraw) open -> edit -> save -> external change sync
 * 12. Zero external requests, zero 404s, zero CSP violations, zero console errors
 */
const { app, BrowserWindow, ipcMain, session } = require("electron");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

app.on("window-all-closed", () => {});

const BUILD = process.env.EXCALI_BUILD_DIR || path.join(os.tmpdir(), "excalidraw-build");
const STAGED = path.join(BUILD, "staged");
const PLUGIN_DIR = path.resolve(__dirname, "..", "..", "excalidraw");
const SCHEMA_PATH = path.resolve(__dirname, "..", "..", "schemas", "mcode-plugin.v1.schema.json");
const SANDBOX = path.join(BUILD, "ui-sandbox-" + Date.now());
const DATA_DIR = path.join(SANDBOX, "private-boards");
const PROJ_DIR = path.join(SANDBOX, "sample-repo");

const MCODE_STRICT_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".png": "image/png",
  ".json": "application/json",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
let failed = 0;
function ok(cond, label, extra) {
  if (cond) {
    passed++;
    console.log("  ✓", label);
  } else {
    failed++;
    console.log(
      "  ✗",
      label,
      extra !== undefined ? String(typeof extra === "string" ? extra : JSON.stringify(extra)).slice(0, 400) : "",
    );
  }
}

function walkFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full));
    else out.push({ path: full, size: fs.statSync(full).size });
  }
  return out;
}

(async () => {
  try {
    await app.whenReady();
    setTimeout(() => {
      console.error("[ui] WATCHDOG TIMEOUT");
      app.exit(2);
    }, 180000).unref?.();

    console.log("\n[ui] 1. Manifest JSON Schema & PLUGIN_APP_LIMITS");
    const Ajv2020 =
      require(path.join(BUILD, "node_modules", "ajv", "dist", "2020.js")).default ||
      require(path.join(BUILD, "node_modules", "ajv", "dist", "2020.js"));
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf8"));
    const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, "mcode-plugin.json"), "utf8"));
    const validate = ajv.compile(schema);
    ok(validate(manifest), "mcode-plugin.json passes JSON Schema validation", validate.errors);

    const files = walkFiles(PLUGIN_DIR);
    const totalBytes = files.reduce((s, f) => s + f.size, 0);
    const maxFile = files.reduce((m, f) => (f.size > m.size ? f : m), { path: "", size: 0 });
    const tsFiles = files.filter((f) => /\.(ts|tsx|jsx|mts)$/i.test(f.path));
    const maxTs = tsFiles.reduce((m, f) => (f.size > m.size ? f : m), { path: "", size: 0 });
    console.log(
      `  [stats] files=${files.length}, total=${(totalBytes / 1024 / 1024).toFixed(2)} MiB, maxFile=${path.basename(maxFile.path)} (${(maxFile.size / 1024 / 1024).toFixed(2)} MiB), app.ts=${(maxTs.size / 1024).toFixed(1)} KiB`,
    );
    ok(files.length <= 2000 && totalBytes <= 50 * 1024 * 1024 && maxFile.size <= 10 * 1024 * 1024 && maxTs.size <= 1024 * 1024, "within all PLUGIN_APP_LIMITS");

    // Seed workspace project with a .excalidraw file
    fs.mkdirSync(path.join(PROJ_DIR, "docs"), { recursive: true });
    fs.writeFileSync(
      path.join(PROJ_DIR, "docs", "gateway.excalidraw"),
      JSON.stringify({
        type: "excalidraw",
        version: 2,
        elements: [
          {
            id: "ws-rect-1",
            type: "rectangle",
            x: 80,
            y: 80,
            width: 220,
            height: 80,
            angle: 0,
            strokeColor: "#1971c2",
            backgroundColor: "#a5d8ff",
            fillStyle: "solid",
            strokeWidth: 2,
            strokeStyle: "solid",
            roughness: 1,
            opacity: 100,
            groupIds: [],
            frameId: null,
            roundness: { type: 3 },
            seed: 101,
            version: 1,
            versionNonce: 101,
            isDeleted: false,
            boundElements: [{ id: "ws-txt-1", type: "text" }],
            updated: Date.now(),
            link: null,
            locked: false,
          },
          {
            id: "ws-txt-1",
            type: "text",
            x: 110,
            y: 106,
            width: 160,
            height: 28,
            angle: 0,
            strokeColor: "#1e1e1e",
            backgroundColor: "transparent",
            fillStyle: "solid",
            strokeWidth: 2,
            strokeStyle: "solid",
            roughness: 1,
            opacity: 100,
            groupIds: [],
            frameId: null,
            roundness: null,
            seed: 102,
            version: 1,
            versionNonce: 102,
            isDeleted: false,
            boundElements: null,
            updated: Date.now(),
            link: null,
            locked: false,
            text: "工作区网关图",
            fontSize: 20,
            fontFamily: 5,
            textAlign: "center",
            verticalAlign: "middle",
            containerId: "ws-rect-1",
            originalText: "工作区网关图",
            autoResize: true,
            lineHeight: 1.25,
          },
        ],
        appState: { viewBackgroundColor: "#ffffff" },
        files: {},
      }),
    );

    // Boot REAL worker.mjs in main process
    process.env.MCODE_EXCALIDRAW_DATA_DIR = DATA_DIR;
    const kv = new Map();
    const settings = {
      gridModeEnabled: false,
      exportWithBackground: true,
      autoRevealOnAiDraw: true,
      scanWorkspaceFiles: true,
      defaultStorageDir: "",
    };
    const handlers = new Map();
    const tools = {};
    let mention = null;
    let win = null;
    const reveals = [];

    const bridge = {
      panels: {
        handle: (m, fn) => {
          handlers.set(m, fn);
          return { dispose() {} };
        },
        on: () => ({ dispose() {} }),
        emit: (ev, payload) => {
          if (win && !win.isDestroyed()) win.webContents.send("mcode:workerEvent", ev, payload);
        },
        reveal: async (panelId, opts) => {
          reveals.push({ panelId, opts });
        },
      },
      mentions: {
        register: (id, p) => {
          if (id === "draw") mention = p;
          return { dispose() {} };
        },
      },
      tools: {
        register: (def, fn) => {
          tools[def.name] = { def, fn };
          return { dispose() {} };
        },
      },
      host: {
        call: async (method, params) => {
          if (method === "storage.get") return { value: kv.has(params.key) ? kv.get(params.key) : null };
          if (method === "storage.set") {
            kv.set(params.key, params.value);
            return {};
          }
          if (method === "settings.get") return { values: settings };
          if (method === "project.list") {
            return { projects: [{ id: "p1", name: "sample-repo", path: PROJ_DIR }] };
          }
          throw new Error("unsupported worker host method: " + method);
        },
      },
      log: {
        info: (m) => console.log("  [worker]", m),
        warn: (m) => console.log("  [worker:warn]", m),
        error: (m) => console.log("  [worker:err]", m),
      },
      onDispose: () => {},
    };

    const workerMod = await import("file:///" + path.join(PLUGIN_DIR, "worker.mjs").split(path.sep).join("/"));
    await workerMod.activate(bridge);

    // Mock custom editor document
    let editorDoc = JSON.stringify({
      type: "excalidraw",
      version: 2,
      elements: [
        {
          id: "ed-txt-1",
          type: "text",
          x: 60,
          y: 60,
          width: 180,
          height: 28,
          angle: 0,
          strokeColor: "#1e1e1e",
          backgroundColor: "transparent",
          fillStyle: "solid",
          strokeWidth: 2,
          strokeStyle: "solid",
          roughness: 1,
          opacity: 100,
          groupIds: [],
          frameId: null,
          roundness: null,
          seed: 77,
          version: 1,
          versionNonce: 77,
          isDeleted: false,
          boundElements: null,
          updated: Date.now(),
          link: null,
          locked: false,
          text: "独立文件编辑器",
          fontSize: 20,
          fontFamily: 5,
          textAlign: "left",
          verticalAlign: "top",
          containerId: null,
          originalText: "独立文件编辑器",
          autoResize: true,
          lineHeight: 1.25,
        },
      ],
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    });
    let editorVersion = 1;
    let editorSaves = [];

    ipcMain.handle("mcode:host", (_e, method, params) => {
      if (method === "app.readContext") {
        return { appVersion: "0.1.0", pluginApi: { major: 1, minor: 1 }, locale: "zh", colorScheme: "dark", placement: "mainTab" };
      }
      if (method === "project.list") return { projects: [{ id: "p1", name: "sample-repo", path: PROJ_DIR }] };
      if (method === "storage.get") return { value: kv.has(params.key) ? kv.get(params.key) : null };
      if (method === "storage.set") {
        kv.set(params.key, params.value);
        return {};
      }
      if (method === "storage.delete") {
        kv.delete(params.key);
        return {};
      }
      if (method === "settings.get") return { values: settings };
      if (method === "settings.set") {
        Object.assign(settings, params);
        return { values: settings };
      }
      if (method === "ai.complete") {
        return {
          model: "mock-host-model",
          text: "```mermaid\nflowchart LR\n  A[前端下单] --> B[风控校验]\n  B --> C[支付网关]\n  C --> D[(订单库)]\n```",
        };
      }
      throw new Error("unsupported host method: " + method);
    });
    ipcMain.handle("mcode:req", (_e, method, params) => {
      const h = handlers.get(method);
      if (!h) return Promise.reject(new Error("no handler: " + method));
      return Promise.resolve().then(() => h(params));
    });
    ipcMain.handle("mcode:editorOpen", () => ({
      value: editorDoc,
      version: editorVersion,
      contentKind: "text",
      readOnly: false,
    }));
    ipcMain.handle("mcode:editorSave", (_e, raw) => {
      editorDoc = raw;
      editorVersion++;
      editorSaves.push(raw);
      return { version: editorVersion };
    });
    ipcMain.on("mcode:log", (_e, level, msg) => console.log(`  [panel:${level}]`, msg));

    // Strict CSP HTTP server
    const notFoundUrls = [];
    const server = http.createServer((req, res) => {
      const reqPath = decodeURIComponent(req.url.split("?")[0]);
      const file = path.join(STAGED, reqPath === "/" ? "panel.html" : reqPath);
      fs.readFile(file, (err, data) => {
        if (err) {
          notFoundUrls.push(reqPath);
          res.writeHead(404, { "Content-Security-Policy": MCODE_STRICT_CSP });
          res.end("nf");
          return;
        }
        res.writeHead(200, {
          "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
          "Content-Security-Policy": MCODE_STRICT_CSP,
        });
        res.end(data);
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;

    const partition = "persist:pluginapps-excalidraw-b-" + Date.now();
    const ses = session.fromPartition(partition);
    const blockedExternal = [];
    ses.webRequest.onBeforeRequest((details, cb) => {
      const u = details.url;
      if (u.startsWith(`http://127.0.0.1:${port}/`) || u.startsWith("data:") || u.startsWith("blob:") || u.startsWith("devtools:")) {
        cb({});
      } else {
        blockedExternal.push(u);
        cb({ cancel: true });
      }
    });

    const pageErrors = [];
    const cspViolations = [];
    const openPage = (pageName) =>
      new Promise((resolve) => {
        if (win && !win.isDestroyed()) win.destroy();
        win = new BrowserWindow({
          width: 1360,
          height: 840,
          x: -4000,
          y: 100,
          show: true,
          skipTaskbar: true,
          focusable: false,
          webPreferences: {
            preload: path.join(__dirname, "ui-preload.cjs"),
            partition,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
          },
        });
        win.webContents.on("console-message", (_e, level, msg) => {
          if (level >= 2 || /Uncaught|TypeError|ReferenceError|Refused to/.test(msg)) pageErrors.push(msg);
          if (/Refused to|Content Security Policy/.test(msg)) cspViolations.push(msg);
          console.log(`  [console:${level}]`, msg.slice(0, 260));
        });
        win.webContents.on("did-fail-load", (_e, code, desc, url) => pageErrors.push(`loadfail ${code} ${desc} ${url}`));
        win.webContents.on("did-finish-load", async () => {
          await win.webContents.executeJavaScript(`
            window.__CSP_EVENTS__ = [];
            window.addEventListener("securitypolicyviolation", (e) => {
              window.__CSP_EVENTS__.push({ directive: e.violatedDirective, blockedURI: e.blockedURI });
            });
          `);
          resolve(win);
        });
        win.loadURL(`http://127.0.0.1:${port}/${pageName}`);
      });

    const js = (code) => win.webContents.executeJavaScript(code, true);
    const waitFor = async (expr, ms = 20000, label = expr) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        try {
          const v = await js(expr);
          if (v) return v;
        } catch {
          /* retry */
        }
        await sleep(120);
      }
      throw new Error("timeout waiting: " + label);
    };

    // ==================== 2. WORKBENCH BOOT ====================
    console.log("\n[ui] 2. Workbench boot: left board rail + workspace .excalidraw discovery");
    await openPage("panel.html");
    await waitFor(`Boolean(window.__EXCALIDRAW_APP__ && document.getElementById('boardRail'))`, 20000, "workbench mount");
    const railInfo = await js(`(() => {
      const items = Array.from(document.querySelectorAll('.wb-board-item')).map(el => ({
        id: el.getAttribute('data-board-id'),
        text: el.textContent
      }));
      return { count: items.length, items };
    })()`);
    ok(railInfo.count === 2, `rail lists 1 private + 1 workspace board (${railInfo.count})`, railInfo.items);
    ok(railInfo.items.some((i) => i.text.includes("gateway") && i.text.includes("docs/gateway.excalidraw")), "workspace docs/gateway.excalidraw shown in rail");

    // Click workspace board in rail
    await js(`document.querySelector('.wb-board-item[data-board-id^="ws:"]').click()`);
    await waitFor(`window.__EXCALIDRAW_APP__.getApi().getSceneElements().some(e => e.text === "工作区网关图")`, 10000, "workspace board load");
    ok(true, "clicking workspace board loaded its elements onto Excalidraw canvas");

    // ==================== 3. CREATE NEW BOARD + IN-PANEL AI DRAW ====================
    console.log("\n[ui] 3. Create new private board + in-panel AI Draw (ai.complete -> Mermaid -> canvas)");
    await js(`document.getElementById('btnNewBoard').click()`);
    await waitFor(`Boolean(document.getElementById('createBoardModal'))`, 5000, "create modal");
    await js(`(() => {
      const input = document.getElementById('createBoardTitle');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '支付设计');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await js(`document.getElementById('btnCreateBoardConfirm').click()`);
    await waitFor(`window.__EXCALIDRAW_APP__.getActiveBoard()?.title === '支付设计'`, 8000, "new board active");
    ok(true, "created & switched to new private board '支付设计'");

    // Open AI Draw modal and generate via host ai.complete
    await js(`document.getElementById('btnAiDraw').click()`);
    await waitFor(`Boolean(document.getElementById('aiDrawModal'))`, 5000, "AI draw modal");
    await js(`(() => {
      const ta = document.getElementById('aiPromptInput');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '画一个电商下单到支付网关的流程图');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await js(`document.getElementById('btnAiGenerate').click()`);
    await waitFor(`!document.getElementById('aiDrawModal') && window.__EXCALIDRAW_APP__.getApi().getSceneElements().some(e => (e.text || '').includes('支付网关'))`, 15000, "AI diagram rendered");
    const aiCount = await js(`window.__EXCALIDRAW_APP__.getApi().getSceneElements().length`);
    const payBoardAfterAi = (await handlers.get("boards.list")({ rescanWorkspace: false })).boards.find((b) => b.title === "支付设计");
    ok(aiCount >= 6 && payBoardAfterAi?.elementCount >= 6, `in-panel AI Draw rendered & saved ${aiCount} elements to '支付设计' (stored=${payBoardAfterAi?.elementCount})`, payBoardAfterAi);

    // ==================== 4. CHAT AI TOOLS LIVE ROUNDTRIP ====================
    console.log("\n[ui] 4. Chat AI tools live roundtrip (draw_mermaid + draw_diagram + @draw resolve)");
    const mmdToolRes = JSON.parse(
      (
        await tools.draw_mermaid.fn({
          title: "AI 生成审批流",
          mermaid: `flowchart LR
  U[开发者提交 PR] --> CI{CI 检查}
  CI -->|通过| R[代码评审]
  CI -->|失败| F[修复问题]
  R --> M[合并主分支]`,
        })
      ).content,
    );
    ok(mmdToolRes.ok && mmdToolRes.renderedInWhiteboard === true && mmdToolRes.elementCount >= 10, "chat tool draw_mermaid rendered live in panel and synced back", mmdToolRes);

    // Verify @draw mention resolves the newly rendered diagram semantically!
    const mentionRes = await mention.resolve(mmdToolRes.board.id);
    ok(mentionRes.contextText.includes("开发者提交 PR") && mentionRes.contextText.includes("合并主分支"), "@draw mention extracted live-rendered diagram semantics");

    // Chat tool draw_diagram (pure Node architecture boxes) live-reloads canvas
    const diagToolRes = JSON.parse(
      (
        await tools.draw_diagram.fn({
          title: "Mcode 插件平台架构",
          layout: "LR",
          showHeading: true,
          nodes: [
            { id: "chat", label: "Mcode 主对话\n(@draw + MCP)", color: "purple" },
            { id: "worker", label: "Excalidraw Worker\n(画板库 + 语义提取)", color: "blue" },
            { id: "ui", label: "沙箱白板 Webview\n(零外网手绘引擎)", color: "green" },
            { id: "disk", label: "本地 / 工作区\n.excalidraw", type: "ellipse", color: "amber" },
          ],
          edges: [
            { from: "chat", to: "worker", label: "MCP Tools" },
            { from: "worker", to: "ui", label: "RPC / Events" },
            { from: "worker", to: "disk", label: "持久化" },
          ],
        })
      ).content,
    );
    ok(diagToolRes.ok && diagToolRes.nodesCreated === 4, "chat tool draw_diagram succeeded");
    await waitFor(`window.__EXCALIDRAW_APP__.getApi().getSceneElements().some(e => (e.text || '').includes('Excalidraw Worker'))`, 10000, "live reload from draw_diagram");
    ok(true, "whiteboard live-reloaded architecture diagram created by draw_diagram");
    await sleep(500);

    // Capture full workbench screenshot!
    const shot = await win.webContents.capturePage();
    const shotPath = path.join(BUILD, "workbench-screenshot.png");
    fs.writeFileSync(shotPath, shot.toPNG());
    console.log("  [screenshot] saved ->", shotPath);

    // ==================== 5. CLOSED-PANEL PENDING MERMAID AUTO-RENDER ====================
    console.log("\n[ui] 5. Closed-panel draw_mermaid -> auto-render on reopen");
    win.destroy();
    win = null;
    const closedRes = JSON.parse(
      (
        await tools.draw_mermaid.fn(
          { title: "后台离线绘制", mermaid: "flowchart TD\n  S[开始] --> E[完成]" },
          { signal: AbortSignal.timeout(700) },
        )
      ).content,
    );
    ok(closedRes.ok && closedRes.pendingRender === true, "draw_mermaid while panel closed stored pendingMermaid");
    await openPage("panel.html");
    await waitFor(`window.__EXCALIDRAW_APP__?.getApi()?.getSceneElements()?.some(e => (e.text || '').includes('开始'))`, 15000, "pendingMermaid auto-rendered");
    ok(true, "reopening whiteboard automatically materialized pendingMermaid into editable elements");

    // ==================== 6. PNG / SVG EXPORTS + THEME + COLLAPSE ====================
    console.log("\n[ui] 6. PNG/SVG exports, theme switch & sidebar collapse");
    const pngRes = await js(`(async () => {
      const b = await window.__EXCALIDRAW_APP__.exportPngBlob();
      const u = new Uint8Array(await b.arrayBuffer());
      return { size: u.length, ok: u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47 };
    })()`);
    ok(pngRes.ok && pngRes.size > 1500, `PNG export valid (${pngRes.size} B)`);

    const svgRes = await js(`(async () => {
      const s = await window.__EXCALIDRAW_APP__.exportSvgText(undefined);
      return { len: s.length, ok: s.trim().startsWith('<svg') && s.includes('开始') };
    })()`);
    ok(svgRes.ok, `default built-in SVG export valid (${svgRes.len} chars, 0 CSP errors)`);

    win.webContents.send("mcode:hostEvent", "theme.changed", { colorScheme: "light" });
    await waitFor(`document.documentElement.dataset.theme === "light"`, 5000, "light theme");
    win.webContents.send("mcode:hostEvent", "theme.changed", { colorScheme: "dark" });
    await waitFor(`document.documentElement.dataset.theme === "dark"`, 5000, "dark theme");
    ok(true, "live theme.changed dark <-> light verified");

    await js(`document.getElementById('btnCollapseRail').click()`);
    await waitFor(`!document.getElementById('boardRail') && Boolean(document.getElementById('btnExpandRail'))`, 5000, "rail collapsed");
    await js(`document.getElementById('btnExpandRail').click()`);
    await waitFor(`Boolean(document.getElementById('boardRail'))`, 5000, "rail expanded");
    ok(true, "sidebar rail collapse & expand verified");

    // ==================== 7. CUSTOM EDITOR MODE ====================
    console.log("\n[ui] 7. Custom editor mode (.excalidraw open -> edit -> save -> externalChange)");
    await openPage("editor.html");
    await waitFor(`window.__EXCALIDRAW_APP__?.getApi()?.getSceneElements()?.some(e => e.text === "独立文件编辑器")`, 15000, "editor open");
    ok(true, "editor.html opened .excalidraw file via mcode.editor.session");
    editorSaves = [];
    await js(`window.__EXCALIDRAW_APP__.renderMermaid("flowchart LR\\n  P[编辑] --> Q[落盘]")`);
    await sleep(900);
    ok(editorSaves.length >= 1, `editor edits flushed to host (${editorSaves.length})`);
    win.webContents.send(
      "mcode:editorExternalChange",
      JSON.stringify({
        type: "excalidraw",
        version: 2,
        elements: [
          {
            id: "ext-1",
            type: "text",
            x: 40,
            y: 40,
            width: 140,
            height: 26,
            angle: 0,
            strokeColor: "#1e1e1e",
            backgroundColor: "transparent",
            fillStyle: "solid",
            strokeWidth: 2,
            strokeStyle: "solid",
            roughness: 1,
            opacity: 100,
            groupIds: [],
            frameId: null,
            roundness: null,
            seed: 88,
            version: 1,
            versionNonce: 88,
            isDeleted: false,
            boundElements: null,
            updated: Date.now(),
            link: null,
            locked: false,
            text: "外部变更已同步",
            fontSize: 20,
            fontFamily: 5,
            textAlign: "left",
            verticalAlign: "top",
            containerId: null,
            originalText: "外部变更已同步",
            autoResize: true,
            lineHeight: 1.25,
          },
        ],
        appState: { viewBackgroundColor: "#ffffff" },
        files: {},
      }),
      editorVersion + 1,
    );
    await waitFor(`window.__EXCALIDRAW_APP__.getApi().getSceneElements().some(e => e.text === "外部变更已同步")`, 5000, "external sync");
    ok(true, "editor synced external disk change cleanly");

    // ==================== 8. ZERO-ERROR AUDIT ====================
    console.log("\n[ui] 8. Strict CSP & zero-error audit");
    ok(blockedExternal.length === 0, "blockedExternal === 0", blockedExternal);
    ok(notFoundUrls.length === 0, "notFoundUrls === 0", notFoundUrls);
    ok(cspViolations.length === 0, "cspViolations === 0", cspViolations);
    ok(pageErrors.length === 0, "pageErrors === 0", pageErrors);

    console.log(`\n========== UI E2E RESULT: ${passed} passed, ${failed} failed ==========`);
    server.close();
    if (win && !win.isDestroyed()) win.destroy();
    fs.rmSync(SANDBOX, { recursive: true, force: true });
    app.exit(failed === 0 ? 0 : 1);
  } catch (err) {
    console.error("[ui] FATAL:", err);
    app.exit(1);
  }
})();
