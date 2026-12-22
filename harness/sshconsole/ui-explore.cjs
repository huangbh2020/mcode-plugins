/**
 * EXPLORATORY (scratch, not a regression test): drive the staged panel with REAL mouse / keyboard
 * events and dump screenshots + state, to review the UI the way a user sees it.
 * Run: env -u ELECTRON_RUN_AS_NODE electron.exe ui-explore.cjs [wide|narrow|light]
 */
const { app, BrowserWindow, ipcMain } = require("electron");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

app.on("window-all-closed", () => {});
const BUILD = process.env.SSHC_BUILD_DIR || path.join(os.tmpdir(), "sshconsole-build");
const STAGED = path.join(BUILD, "staged");
const SANDBOX = path.join(BUILD, "sandbox");
const PLUGIN_DIR = path.resolve(__dirname, "..", "..", "sshconsole");
const OUT = path.join(BUILD, "explore");
const MODE = process.argv[2] || "wide";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  try {
    await app.whenReady();
    setTimeout(() => app.exit(2), 200000).unref?.();
    fs.rmSync(SANDBOX, { recursive: true, force: true });
    fs.mkdirSync(SANDBOX + "/home/tester/projects/api", { recursive: true });
    fs.mkdirSync(SANDBOX + "/home/tester/projects/web/dist/assets", { recursive: true });
    fs.mkdirSync(SANDBOX + "/home/tester/.config/app", { recursive: true });
    fs.mkdirSync(SANDBOX + "/var/www/app/logs", { recursive: true });
    fs.writeFileSync(SANDBOX + "/home/tester/a.txt", "hello line1\nhello line2\n");
    fs.writeFileSync(SANDBOX + "/home/tester/notes.md", "# notes\n");
    fs.writeFileSync(SANDBOX + "/home/tester/deploy.sh", "#!/bin/bash\necho deploy\n");
    fs.writeFileSync(SANDBOX + "/home/tester/.bashrc", "export EDITOR=vim\n");
    fs.writeFileSync(SANDBOX + "/var/www/app/config.json", '{"name":"demo"}\n');
    fs.writeFileSync(SANDBOX + "/var/www/app/.env", "secret=1\n");
    fs.writeFileSync(SANDBOX + "/var/www/app/logs/app.log", "x\n");
    fs.writeFileSync(SANDBOX + "/var/www/app/app.jar", Buffer.alloc(2048, 7));
    try { fs.symlinkSync(SANDBOX + "/home/tester/projects/web", SANDBOX + "/home/tester/current", "junction"); } catch (e) { console.log("symlink failed", e.message); }

    const { startSshd } = await import("file:///" + path.join(__dirname, "sshd.mjs").split(path.sep).join("/"));
    const sshd = await startSshd({ port: 2222, sandbox: SANDBOX, buildDir: BUILD });
    console.log("[explore] sshd on 2222");

    const kv = new Map();
    const settings = { connectionSecrets: "{}", aiMaskHost: true, confirmDangerousCommand: true, scrollbackLines: 5000, copyOnSelect: false, keepaliveSec: 15, maxDownloadMiB: 512 };
    const handlers = new Map(), postHandlers = new Map();
    let win = null;
    const bridge = {
      panels: { handle: (m, fn) => handlers.set(m, fn), on: (ev, fn) => { if (!postHandlers.has(ev)) postHandlers.set(ev, []); postHandlers.get(ev).push(fn); return { dispose() {} }; }, emit: (ev, payload) => { if (win && !win.isDestroyed()) win.webContents.send("mcode:event", ev, payload); }, reveal: async () => {} },
      mentions: { register: () => ({ dispose() {} }) },
      tools: { register: () => ({ dispose() {} }) },
      host: { call: async (method, params) => { if (method === "storage.get") return { value: kv.has(params.key) ? kv.get(params.key) : null }; if (method === "storage.set") { kv.set(params.key, params.value); return {}; } if (method === "settings.get") return { values: settings }; throw new Error("unsupported " + method); } },
      log: { info: () => {}, warn: (m) => console.log("[worker:warn]", m), error: (m) => console.log("[worker:err]", m) },
      onDispose: () => {},
    };
    await (await import("file:///" + path.join(PLUGIN_DIR, "worker.mjs").split(path.sep).join("/"))).activate(bridge);

    /* seed: two saved servers (password saved), host key already trusted */
    const test = await handlers.get("ssh.test")({ profile: { name: "probe", host: "127.0.0.1", port: 2222, username: "tester", env: "test", auth: { type: "password" } }, password: "secret" });
    await handlers.get("hostkey.trust")({ host: "127.0.0.1", port: 2222, fingerprint: test.hostKey.fingerprint, keyType: test.hostKey.keyType, keyTypeName: test.hostKey.keyTypeName });
    const p1 = await handlers.get("ssh.saveProfile")({ profile: { name: "测试机", host: "127.0.0.1", port: 2222, username: "tester", env: "test", auth: { type: "password" }, saveSecrets: true } });
    const p2 = await handlers.get("ssh.saveProfile")({ profile: { name: "生产 web-01", host: "127.0.0.1", port: 2222, username: "tester", env: "prod", auth: { type: "password" }, saveSecrets: true } });
    settings.connectionSecrets = JSON.stringify({ [p1.id]: { password: "secret" }, [p2.id]: { password: "secret" } });
    console.log("[explore] seeded", p1.id, p2.id);

    /* count panel → worker RPCs per method */
    const rpcCount = {};
    ipcMain.handle("mcode:host", (_e, method, params) => {
      if (method === "app.readContext") return { appVersion: "0.1.0", pluginApi: { major: 1, minor: 1 }, locale: "zh", colorScheme: MODE === "light" ? "light" : "dark", placement: MODE === "narrow" ? "sidebar" : "mainTab" };
      if (method === "storage.get") return { value: kv.has(params.key) ? kv.get(params.key) : null };
      if (method === "storage.set") { kv.set(params.key, params.value); return {}; }
      if (method === "storage.delete") { kv.delete(params.key); return {}; }
      if (method === "settings.get") return { values: settings };
      if (method === "settings.set") { Object.assign(settings, params); return { values: settings }; }
      throw new Error("unsupported host method " + method);
    });
    ipcMain.handle("mcode:req", (_e, method, params) => { rpcCount[method] = (rpcCount[method] || 0) + 1; const h = handlers.get(method); if (!h) return Promise.reject(new Error("no handler " + method)); return Promise.resolve().then(() => h(params)); });
    ipcMain.on("mcode:post", (_e, ev, payload) => { rpcCount["post:" + ev] = (rpcCount["post:" + ev] || 0) + 1; for (const f of postHandlers.get(ev) || []) { try { f(payload); } catch (err) { console.log("[post err]", ev, err.message); } } });
    ipcMain.on("mcode:log", (_e, level, msg) => console.log(`[panel:${level}]`, msg));

    const server = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split("?")[0]);
      const file = path.join(STAGED, url === "/" ? "panel.html" : url);
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); res.end("nf"); return; }
        res.writeHead(200, { "Content-Type": { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" }[path.extname(file)] || "application/octet-stream" });
        res.end(data);
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });

    const open = async (w, h) => {
      win = new BrowserWindow({ width: w, height: h, x: -4000, y: 100, show: true, skipTaskbar: true, focusable: false, webPreferences: { preload: path.join(__dirname, "ui-preload.cjs"), partition: "persist:pluginapps-explore-sshconsole", contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
      win.webContents.on("console-message", (_e, _level, msg) => { if (!/^\[page:log\]/.test(msg)) console.log("[page]", msg.slice(0, 300)); });
      win.webContents.on("did-fail-load", (_e, code, desc, url) => console.log("[page:loadfail]", code, desc, url));
      const done = new Promise((resolve) => win.webContents.once("did-finish-load", resolve));
      win.loadURL(`http://127.0.0.1:${port}/panel.html`);
      await done;
      return win;
    };
    let js = () => {};
    const waitFor = async (expr, ms = 15000, label = expr) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await js(expr); if (v) return v; } catch { /* retry */ } await sleep(100); } throw new Error("timeout waiting: " + label); };
    const shot = async (name) => { await sleep(350); const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(OUT, `${MODE}-${name}.png`), img.toPNG()); };
    const rectOf = (sel) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, r: r.right, l: r.left }; })()`);
    const mouse = async (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), ...extra });
    const hover = async (sel) => { const r = await rectOf(sel); if (!r) throw new Error("missing " + sel); await mouse("mouseMove", r.x, r.y); await sleep(250); return r; };
    const clickAt = async (x, y, clickCount = 1) => { await mouse("mouseMove", x, y); await mouse("mouseDown", x, y, { button: "left", clickCount }); await sleep(40); await mouse("mouseUp", x, y, { button: "left", clickCount }); await sleep(500); };
    const click = async (sel, clickCount = 1) => { const r = await rectOf(sel); if (!r) throw new Error("missing " + sel); await clickAt(r.x, r.y, clickCount); return r; };
    const dblclick = async (sel) => { const r = await rectOf(sel); if (!r) throw new Error("missing " + sel); await mouse("mouseMove", r.x, r.y); await mouse("mouseDown", r.x, r.y, { button: "left", clickCount: 1 }); await mouse("mouseUp", r.x, r.y, { button: "left", clickCount: 1 }); await sleep(80); await mouse("mouseDown", r.x, r.y, { button: "left", clickCount: 2 }); await mouse("mouseUp", r.x, r.y, { button: "left", clickCount: 2 }); await sleep(600); return r; };
    const st = () => js(`JSON.stringify({ state: document.documentElement.dataset.state, layout: document.documentElement.dataset.layout, sb: document.querySelector('#sbState').textContent, srv: document.querySelector('#srvName').textContent, overlay: document.querySelector('#termOverlay').classList.contains('show') ? document.querySelector('#termOverlayText').textContent : '', tabs: [...document.querySelectorAll('.term-tab .tt-label')].map(e => e.textContent), cwd: document.querySelector('#pathCrumb').title, files: [...document.querySelectorAll('.file-row')].map(e => (e.dataset.type[0] + ':' + e.dataset.name)), modal: [...document.querySelectorAll('.modal-backdrop.open')].map(e => e.id), toasts: [...document.querySelectorAll('.toast span')].map(e => e.textContent) })`);
    const log = async (label) => console.log(`\n== ${label}\n   ` + await st());
    const connects = () => rpcCount["ssh.connect"] || 0;

    await open(MODE === "narrow" ? 420 : 1400, MODE === "narrow" ? 820 : 900);
    js = (code) => win.webContents.executeJavaScript(code, true);
    await waitFor(`document.querySelectorAll('#srvList .nav-item').length === 2`, 15000, "2 servers");
    await sleep(800);
    await log("1. fresh open (2 saved servers, nothing connected)"); await shot("01-fresh-open");
    console.log("   connects on open:", connects(), "rpcs:", JSON.stringify(rpcCount));

    const S1 = `#srvList .nav-item[data-srv="${p1.id}"]`;
    await hover(S1); await log("2. hover server row"); await shot("02-hover-server");
    await click(S1, 1); await log("3. SINGLE click server row"); await shot("03-single-click-server");
    console.log("   connects after single click:", connects());
    await sleep(2500);
    await log("3b. 2.5 s later"); await shot("03b-single-click-after");
    console.log("   connects:", connects());
    await click(S1, 1); await log("3c. second single click"); await shot("03c-second-click");

    await waitFor(`document.querySelectorAll('.file-row').length > 0`, 20000, "file list");
    const DIR = `.file-row[data-name="projects"]`;
    await hover(DIR); await log("4. hover folder row in file pane"); await shot("04-hover-folder");
    await click(DIR, 1); await log("5. SINGLE click folder row"); await shot("05-single-click-folder");
    await dblclick(DIR); await log("6. DOUBLE click folder row (center of row)"); await shot("06-dblclick-folder");
    const SUB = `.file-row[data-name="api"]`;
    if (await js(`!!document.querySelector('${SUB}')`)) { await dblclick(SUB); await log("7. DOUBLE click sub folder"); await shot("07-dblclick-subfolder"); }
    // double click on the row NAME (left part) vs right part
    await js(`document.querySelector('#btnUp').click()`); await sleep(600); await js(`document.querySelector('#btnUp').click()`); await sleep(800);
    await log("8. back at home via 上级 x2"); await shot("08-home-again");
    const r = await rectOf(DIR);
    await clickAt(r.r - 30, r.y, 2); await log("9. DOUBLE click on RIGHT side of folder row (hover actions area)"); await shot("09-dblclick-right-side");

    console.log("\n[explore] rpc counts:", JSON.stringify(rpcCount));
  } catch (err) {
    console.error("[explore] CRASH", err);
  } finally {
    console.log("[explore] screenshots →", OUT);
    await sleep(300);
    app.exit(0);
  }
})();
