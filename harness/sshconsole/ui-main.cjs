/**
 * UI end-to-end harness: Electron + staged panel + mock window.mcode → REAL worker.mjs → REAL ssh2 server.
 * Run: env -u ELECTRON_RUN_AS_NODE electron.exe ui-main.cjs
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0, failed = 0;
const ok = (cond, label, extra) => { if (cond) { passed++; console.log("  ✓", label); } else { failed++; console.log("  ✗", label, extra !== undefined ? String(typeof extra === "string" ? extra : JSON.stringify(extra)).slice(0, 400) : ""); } };

(async () => {
  try {
    await app.whenReady();
    setTimeout(() => { console.log("[ui] WATCHDOG TIMEOUT — dumping state"); try { console.log(JSON.stringify(emitCounts)); } catch {} app.exit(2); }, 240000).unref?.();
    /* fresh sandbox */
    fs.rmSync(SANDBOX, { recursive: true, force: true });
    fs.mkdirSync(SANDBOX + "/home/tester", { recursive: true });
    fs.mkdirSync(SANDBOX + "/var/www/app/logs", { recursive: true });
    fs.writeFileSync(SANDBOX + "/home/tester/a.txt", "hello line1\nhello line2\n");
    fs.writeFileSync(SANDBOX + "/var/www/app/config.json", '{"name":"demo"}\n');
    fs.writeFileSync(SANDBOX + "/var/www/app/.env", "secret=1\n");

    const { startSshd } = await import("file:///" + path.join(__dirname, "sshd.mjs").split(path.sep).join("/"));
    const sshd = await startSshd({ port: 2222, sandbox: SANDBOX, buildDir: BUILD });
    console.log("[ui] sshd on 2222");

    /* real worker + mock bridge backed by the main-process KV */
    const kv = new Map();
    const settings = { connectionSecrets: "{}", aiMaskHost: true, confirmDangerousCommand: true, scrollbackLines: 5000, copyOnSelect: false, keepaliveSec: 15, maxDownloadMiB: 512 };
    const handlers = new Map(), postHandlers = new Map();
    const tools = {}; let mention = null;
    let win = null;
    const bridge = {
      panels: {
        handle: (m, fn) => handlers.set(m, fn),
        on: (ev, fn) => { if (!postHandlers.has(ev)) postHandlers.set(ev, []); postHandlers.get(ev).push(fn); return { dispose() {} }; },
        emit: (ev, payload) => { if (win && !win.isDestroyed()) win.webContents.send("mcode:event", ev, payload); },
        reveal: async () => {},
      },
      mentions: { register: (id, p) => { mention = p; return { dispose() {} }; } },
      tools: { register: (def, fn) => { tools[def.name] = { def, fn }; return { dispose() {} }; } },
      host: {
        call: async (method, params) => {
          if (method === "storage.get") return { value: kv.has(params.key) ? kv.get(params.key) : null };
          if (method === "storage.set") { kv.set(params.key, params.value); return {}; }
          if (method === "settings.get") return { values: settings };
          throw new Error("unsupported " + method);
        },
      },
      log: { info: (m) => console.log("[worker]", m), warn: (m) => console.log("[worker:warn]", m), error: (m) => console.log("[worker:err]", m) },
      onDispose: () => {},
    };
    await (await import("file:///" + path.join(PLUGIN_DIR, "worker.mjs").split(path.sep).join("/"))).activate(bridge);
    const emitCounts = {};
    const origEmit = bridge.panels.emit;
    bridge.panels.emit = (ev, payload) => { emitCounts[ev] = (emitCounts[ev] || 0) + 1; if (false) console.log(`[emit] ${ev}`, JSON.stringify(payload).slice(0, 200)); return origEmit(ev, payload); };

    ipcMain.handle("mcode:host", (_e, method, params) => {
      if (method === "app.readContext") return { appVersion: "0.1.0", pluginApi: { major: 1, minor: 1 }, locale: "zh", colorScheme: "dark", placement: "mainTab" };
      if (method === "storage.get") return { value: kv.has(params.key) ? kv.get(params.key) : null };
      if (method === "storage.set") { kv.set(params.key, params.value); return {}; }
      if (method === "storage.delete") { kv.delete(params.key); return {}; }
      if (method === "settings.get") return { values: settings };
      if (method === "settings.set") { Object.assign(settings, params); return { values: settings }; }
      throw new Error("unsupported host method " + method);
    });
    ipcMain.handle("mcode:req", (_e, method, params) => { const h = handlers.get(method); if (!h) return Promise.reject(new Error("no handler " + method)); return Promise.resolve().then(() => h(params)); });
    ipcMain.on("mcode:post", (_e, ev, payload) => { if (false) console.log(`[post] ${ev} seq=${payload && payload.seq} lastSeq=${payload && payload.lastSeq} b64len=${payload && payload.b64 ? payload.b64.length : "-"}`); for (const f of postHandlers.get(ev) || []) { try { f(payload); } catch (err) { console.log("[post err]", ev, err.message); } } });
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
    const pageErrors = [];
    const open = () => new Promise((resolve) => {
      win = new BrowserWindow({ width: 1400, height: 900, x: -4000, y: 100, show: true, skipTaskbar: true, focusable: false, webPreferences: { preload: path.join(__dirname, "ui-preload.cjs"), partition: "persist:pluginapps-test-sshconsole", contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
      win.webContents.on("console-message", (_e, _level, msg, line, id) => { if (/\[page:|Uncaught|Error/.test(msg)) pageErrors.push(msg); console.log("[page]", msg.slice(0, 300)); });
      win.webContents.on("did-fail-load", (_e, code, desc, url) => { pageErrors.push(`load fail ${code} ${desc} ${url}`); console.log("[page:loadfail]", code, desc, url); });
      win.webContents.on("did-finish-load", () => resolve(win));
      win.loadURL(`http://127.0.0.1:${port}/panel.html`);
    });
    const js = (code) => win.webContents.executeJavaScript(code, true);
    const waitFor = async (expr, ms = 20000, label = expr) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await js(expr); if (v) return v; } catch { /* retry */ } await sleep(120); } throw new Error("timeout waiting: " + label); };
    const termText = () => js(`(document.querySelector('.term-page:not([style*="none"]) .xterm-rows')?.textContent || "").replace(/\\s+/g, " ")`);
    const waitForTerm = (re, ms = 10000, label = String(re)) => { const t0 = Date.now(); return (async () => { while (Date.now() - t0 < ms) { if (re.test(await termText())) return true; await sleep(150); } throw new Error("timeout waiting terminal: " + label); })(); };
    const setVal = (sel, v) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return el.value; })()`);
    const click = (sel) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return "missing"; el.click(); return "clicked"; })()`);
    const typeIntoTerm = async (text) => { await js(`document.querySelector('.term-page:not([style*="none"]) .xterm-helper-textarea')?.focus()`); win.webContents.insertText(text); await sleep(150); };
    const pressEnter = async () => { win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Return" }); win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Return" }); };

    await open();
    console.log("\n[ui] 1. empty state");
    await waitFor(`document.querySelectorAll('#srvList .nav-item').length === 0 && document.documentElement.dataset.state === "empty"`, 15000, "empty state");
    ok(true, "empty state rendered (no servers)");
    ok((await js(`!!document.querySelector('#emptyState .empty-card')`)), "empty card visible");

    console.log("\n[ui] 2. create profile via modal (password auth, dangerous-confirm on)");
    await click("#btnEmptyNew");
    await waitFor(`document.querySelector('#profileModal').classList.contains('open')`);
    await setVal("#pfName", "UI测试机"); await setVal("#pfHost", "127.0.0.1"); await setVal("#pfPort", "2222"); await setVal("#pfUser", "tester");
    await js(`document.querySelector('#pfConfirmDangerous').click()`);
    await setVal("#pfPassword", "secret");
    await click("#btnPfTest");
    await waitFor(`document.querySelector('#hostKeyModal').classList.contains('open')`, 15000, "host key modal");
    ok(/SHA256:[A-Za-z0-9+/]{20,}/.test(await js(`document.querySelector('#hkFingerprint').textContent`)), "TOFU modal shows fingerprint");
    await click("#btnHkTrust");
    await sleep(4000);
    console.log("   debug test-result:", await js(`document.querySelector('#pfTestResult').textContent`), "| modal open:", await js(`document.querySelector('#profileModal').classList.contains('open')`), "| hostkey modal:", await js(`document.querySelector('#hostKeyModal').classList.contains('open')`), "| toasts:", await js(`[...document.querySelectorAll('.toast span')].map(e => e.textContent).join(' | ')`));
    const tr = await waitFor(`document.querySelector('#pfTestResult').classList.contains('show') && /ms · password/.test(document.querySelector('#pfTestResult').textContent)`, 15000, "test success");
    ok(tr, "test connection succeeds after trusting host key");
    await click("#btnPfSave");
    await waitFor(`document.querySelectorAll('#srvList .nav-item').length === 1 && document.documentElement.dataset.state === "connected"`, 15000, "profile saved + main view");
    ok(true, "profile saved, main workbench shown");
    await waitFor(`/已连接/.test(document.querySelector('#sbState').textContent)`, 20000, "connected");
    ok(true, "status bar shows connected");
    await waitFor(`document.querySelectorAll('.term-page .xterm').length >= 1`, 20000, "xterm mounted");
    ok(true, "auto terminal tab opened (xterm mounted)");
    await waitForTerm(/UI测试机|tester/, 20000, "shell banner");
    ok(true, "shell banner / prompt visible in terminal");
    await sleep(1200);
    const t0 = await termText();
    ok(/bash: no job control|MINGW|\\$/.test(t0), "remote shell startup output rendered", t0.slice(-160));

    console.log("\n[ui] 3. files pane + typing in terminal");
    await waitFor(`!!document.querySelector('.file-row[data-name="a.txt"]') || !!document.querySelector('.file-row[data-name="logs"]')`, 20000, "file list").catch(async (e) => {
      console.log("   debug files:", await js(`JSON.stringify({ crumb: document.querySelector('#pathCrumb').textContent, list: document.querySelector('#fileList').innerHTML.slice(0, 300), toasts: [...document.querySelectorAll('.toast span')].map(e => e.textContent), dock: document.documentElement.dataset.dock, filesHidden: document.documentElement.className, fileColDisplay: getComputedStyle(document.querySelector('#fileCol')).display })`));
      const img = await win.webContents.capturePage(); fs.writeFileSync(BUILD + "/harness/shot2.png", img.toPNG());
      throw e;
    });
    ok(true, "remote file list rendered");
    await typeIntoTerm("echo UI-OK-$((1+1))"); await pressEnter();
    await sleep(1500);
    await waitForTerm(/UI-OK-2/, 10000, "echo roundtrip");
    ok(true, "typed command echoed back through PTY shell");
    const filesBefore = await js(`[...document.querySelectorAll('.file-row .nm')].map(e => e.textContent)`);
    console.log("   files:", filesBefore.join(", "));

    console.log("\n[ui] 4. new dir via prompt modal");
    await click("#btnNewDir");
    await waitFor(`document.querySelector('#promptModal').classList.contains('open')`);
    await setVal("#pmValue", "ui-dir"); await click("#pmOk");
    await waitFor(`!!document.querySelector('.file-row[data-name="ui-dir"]')`, 15000, "new dir row");
    ok(fs.existsSync(SANDBOX + "/home/tester/ui-dir"), "ui-dir exists on disk before rm");
    ok(true, "new directory created and listed");

    console.log("\n[ui] 5. drag & drop upload (synthetic DataTransfer) → progress → done");
    const dropMode = await js(`(() => { const bytes = new Uint8Array(200 * 1024 + 5); for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 13) & 255; const file = new File([bytes], "ui-up.bin"); const dt = new DataTransfer(); dt.items.add(file); const col = document.querySelector("#fileCol"); col.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt })); col.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt })); return dt.items[0].webkitGetAsEntry ? "entry" : "files"; })()`);
    console.log("   drop mode:", dropMode);
    const doneRow = await waitFor(`(() => { const r = document.querySelector('#dockXfer .xfer-row[data-xid]'); return r && /已完成/.test(r.textContent) ? r.textContent : ""; })()`, 30000, "upload done").catch(async (e) => {
      console.log("   debug xfer:", await js(`JSON.stringify({ dock: document.querySelector('#dockXfer').innerHTML.slice(0, 600), toasts: [...document.querySelectorAll('.toast span')].map(e => e.textContent), dockState: document.documentElement.dataset.dock })`));
      console.log("   worker transfers:", JSON.stringify(await handlers.get("xfer.list")({})));
      throw e;
    });
    ok(/ui-up.bin/.test(doneRow), "upload completes in transfer dock", doneRow);
    const uploaded = fs.existsSync(SANDBOX + "/home/tester/ui-up.bin") ? fs.readFileSync(SANDBOX + "/home/tester/ui-up.bin") : null;
    let same = false; if (uploaded) { same = uploaded.length === 200 * 1024 + 5; for (let i = 0; same && i < uploaded.length; i += 997) same = uploaded[i] === ((i * 13) & 255); }
    ok(same, "uploaded bytes match on disk (spot-checked)");
    await waitFor(`!!document.querySelector('.file-row[data-name="ui-up.bin"]')`, 15000, "file list refreshed");
    ok(true, "file list refreshed after upload");

    console.log("\n[ui] 6. AI activity mirrored into terminal + history dock");
    const profileId = (await js(`document.querySelector('#srvList .nav-item').dataset.srv`));
    const r1 = await tools.exec_safe.fn({ profileId, cmd: "ls -la" }, { sessionId: "s1", signal: new AbortController().signal });
    ok(!r1.isError && /exit 0/.test(r1.content), "tool exec_safe runs (main-process bridge)", r1.content.slice(0, 120));
    await waitForTerm(/AI exec_safe.*?ls -la/, 10000, "AI block in terminal");
    ok(true, "AI block mirrored into active terminal");
    await click("#tabHist");
    await waitFor(`document.querySelectorAll('#dockHist table.hist tbody tr').length >= 1`, 10000, "history rows");
    await waitFor(`/exec_safe/.test(document.querySelector('#dockHist').textContent || '')`, 10000, "AI row in history");
    ok(true, "history dock lists AI call");
    await click("#tabHist");

    console.log("\n[ui] 7. dangerous command confirmation via line sniffer");
    await typeIntoTerm("rm -rf ui-dir"); await pressEnter();
    await waitFor(`document.querySelector('#dangerModal').classList.contains('open')`, 5000, "danger modal");
    ok(/rm -rf/.test(await js(`document.querySelector('#dgCmd').textContent`)), "danger modal shows highlighted command");
    const heldText = await termText();
    ok(/rm -rf ui-dir/.test(heldText), "typed line echoed before modal (Enter held)");
    await setVal("#dgUnlock", "r"); ok(await js(`document.querySelector('#dgConfirm').disabled`), "confirm disabled until verb typed");
    await setVal("#dgUnlock", "rm"); ok(!(await js(`document.querySelector('#dgConfirm').disabled`)), "confirm enabled after typing verb");
    await click("#dgConfirm");
    await waitFor(`!document.querySelector('.file-row[data-name="ui-dir"]')`, 15000, "dir removed");
    ok(!fs.existsSync(SANDBOX + "/home/tester/ui-dir"), "rm -rf executed after confirmation (dir gone on disk)");
    ok(true, "file list refreshed after terminal rm");
    await click("#tabHist");
    ok(/你 · shell-1/.test(await js(`document.querySelector('#dockHist').textContent`)), "user command recorded in audit");
    await click("#tabHist");

    console.log("\n[ui] 8. host key changed protection");
    // Corrupt the trusted fingerprint through the worker API (updates its in-memory cache too) → connect must be blocked
    await handlers.get("hostkey.trust")({ host: "127.0.0.1", port: 2222, fingerprint: "SHA256:WRONGWRONGWRONGWRONGWRONGWRONGWRONGWRONGWRONGWR", keyType: "ssh-ed25519", keyTypeName: "ED25519" });
    await click("#btnDisconnect");
    await waitFor(`/未连接/.test(document.querySelector('#sbState').textContent)`, 10000, "disconnected");
    await click("#btnConnectNow");
    await waitFor(`document.querySelector('#hostKeyChangedModal').classList.contains('open')`, 15000, "changed modal");
    ok(true, "fingerprint change blocks connection with modal");
    ok(/SHA256:/.test(await js(`document.querySelector('#hkcNew').textContent`)), "modal shows new fingerprint");
    ok(/SHA256:WRONG/.test(await js(`document.querySelector('#hkcOld').textContent`)), "modal shows previously trusted fingerprint");
    ok((await js(`document.querySelector('#btnHkcTrust').disabled`)) === true, "trust button disabled until host typed");
    await setVal("#hkcUnlock", "127.0.0.1");
    ok((await js(`document.querySelector('#btnHkcTrust').disabled`)) === false, "trust button enabled after typing host");
    await click("#btnHkcTrust");
    await waitFor(`/已连接/.test(document.querySelector('#sbState').textContent)`, 15000, "reconnected");
    ok(true, "reconnect works after trusting the new fingerprint through the UI");
    await waitFor(`document.querySelectorAll(".term-page .xterm").length >= 2`, 15000, "second shell tab after reconnect");
    await waitForTerm(/$ *$|MINGW/, 10000, "prompt in new shell");
    await typeIntoTerm("echo LIVE-MARK-77"); await pressEnter();
    await waitForTerm(/LIVE-MARK-77/, 10000, "marker typed into live shell");
    ok(true, "marker typed into the live (post-reconnect) shell");

    console.log("\n[ui] 9. remount (host tab switch / sidebar ↔ mainTab webview rebuild) keeps terminal & UI state");
    ok(await js(`document.querySelector('#btnForward') !== null`), "forward navigation button #btnForward exists in DOM");
    await js(`(() => { const s = document.querySelector('#fileSearch'); s.value = 'readme'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(300);
    const before = await termText();
    win.destroy(); await sleep(300);
    await open();
    await waitFor(`document.querySelectorAll('.term-page .xterm').length >= 1`, 20000, "restored terminal");
    await waitForTerm(/LIVE-MARK-77/, 20000, "restored terminal content");
    ok(true, "terminal content restored from worker ring buffer after remount");
    ok(/已连接/.test(await js(`document.querySelector('#sbState').textContent`)), "session still connected after remount");
    ok((await js(`document.querySelectorAll('#srvList .nav-item').length`)) === 1, "profile list restored from host KV");
    ok((await js(`document.querySelector('#fileSearch').value`)) === "readme", "file pane filter preserved across remount");
    const before2 = await termText();
    await typeIntoTerm("echo AFTER-REMOUNT"); await pressEnter();
    await waitForTerm(/AFTER-REMOUNT/, 10000, "post-remount typing");
    ok(true, "re-attached shell still accepts input after remount");

    console.log("\n[ui] 10. light theme + narrow layout sanity");
    await js(`document.documentElement.dataset.theme = "light"; document.documentElement.dataset.layout = "narrow";`);
    await sleep(200);
    ok((await js(`getComputedStyle(document.querySelector('.srv-picker')).display`)) !== "none", "narrow layout shows server picker");
    ok((await js(`getComputedStyle(document.querySelector('.nav-col')).display`)) === "none", "narrow layout hides nav rail");
    await js(`document.documentElement.dataset.theme = "dark"; document.documentElement.dataset.layout = "wide";`);

    ok(pageErrors.filter((m) => !/\[page:log\]/.test(m)).length === 0, "no page errors", pageErrors.slice(0, 5));
  } catch (err) {
    failed++;
    console.error("[ui] CRASH", err);
  } finally {
    console.log(`\n[ui] ${passed} passed, ${failed} failed`);
    app.exit(failed ? 1 : 0);
  }
})();
