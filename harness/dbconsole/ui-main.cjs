/**
 * UI end-to-end harness: Electron + staged panel + mock window.mcode → REAL worker.mjs → REAL SQLite files.
 * Run: node stage.cjs && env -u ELECTRON_RUN_AS_NODE electron.exe ui-main.cjs
 *   DBC_ONLY=bug   run only the checks that reproduce defects of the pre-1.5 code (the same assertions must pass after the fix)
 *   DBC_ONLY=feat  run only the checks for 1.5 features
 */
const { app, BrowserWindow, ipcMain } = require("electron");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

app.on("window-all-closed", () => {});
const BUILD = process.env.DBC_BUILD_DIR || path.join(os.tmpdir(), "dbconsole-build");
const STAGED = path.join(BUILD, "staged");
const SANDBOX = path.join(BUILD, "sandbox");
const PLUGIN_DIR = path.resolve(__dirname, "..", "..", "dbconsole");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0, failed = 0;
const ok = (cond, label, extra) => {
  if (cond) { passed++; console.log("  ✓", label); }
  else { failed++; console.log("  ✗", label, extra !== undefined ? " → " + String(typeof extra === "string" ? extra : JSON.stringify(extra)).slice(0, 400) : ""); }
};
const scenarios = [];
const test = (tag, title, fn) => scenarios.push({ tag, title, fn });

(async () => {
  try {
    await app.whenReady();
    setTimeout(() => { console.log("[ui] WATCHDOG TIMEOUT"); app.exit(2); }, 420000).unref?.();
    const sqlite = require("node:sqlite");

    /* ── sandbox: two real SQLite databases that both contain tables named `users` / `orders` ── */
    const DB_A = path.join(SANDBOX, "a.db"), DB_B = path.join(SANDBOX, "b.db");
    const seed = () => {
      fs.rmSync(SANDBOX, { recursive: true, force: true });
      fs.mkdirSync(SANDBOX, { recursive: true });
      for (const [file, tag] of [[DB_A, "A"], [DB_B, "B"]]) {
        const d = new sqlite.DatabaseSync(file);
        d.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT)");
        d.exec("CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER, amount INTEGER)");
        d.exec(`INSERT INTO users (id, name, note) VALUES (1, 'alice-${tag}', 'n1'), (2, 'bob-${tag}', 'n2')`);
        d.exec(`INSERT INTO orders (id, user_id, amount) VALUES (1, 1, 10), (2, 2, 20)`);
        d.close();
      }
    };
    const dump = (file, sql = "SELECT id, name, note FROM users ORDER BY id") => {
      const d = new sqlite.DatabaseSync(file, { readOnly: true });
      try { return d.prepare(sql).all(); } finally { d.close(); }
    };

    /* ── real worker + mock bridge backed by a main-process KV ── */
    const kv = new Map();
    kv.set("connections.meta", [
      { id: "conn_a", name: "库A", type: "sqlite", env: "local", filePath: DB_A },
      { id: "conn_b", name: "库B", type: "sqlite", env: "local", filePath: DB_B },
    ]);
    const settings = { defaultPageSize: 100, autoLimit: true, confirmDangerousSql: true, queryTimeoutSec: 30, aiDataPolicy: "auto", connectionSecrets: "{}" };
    const handlers = new Map(), postHandlers = new Map(), emitted = [];
    const tools = {}; let mention = null; let win = null; let nextPlacement = "mainTab";
    const bridge = {
      panels: {
        handle: (m, fn) => handlers.set(m, fn),
        on: (ev, fn) => { if (!postHandlers.has(ev)) postHandlers.set(ev, []); postHandlers.get(ev).push(fn); return { dispose() {} }; },
        emit: (ev, payload) => { emitted.push({ ev, payload }); if (win && !win.isDestroyed()) win.webContents.send("mcode:event", ev, payload); },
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
      log: { info: () => {}, warn: (m) => console.log("[worker:warn]", m), error: (m) => console.log("[worker:err]", m) },
      onDispose: () => {},
    };
    await (await import("file:///" + path.join(PLUGIN_DIR, "worker.mjs").split(path.sep).join("/"))).activate(bridge);

    ipcMain.handle("mcode:host", (_e, method, params) => {
      if (method === "app.readContext") return { appVersion: "0.1.0", pluginApi: { major: 1, minor: 1 }, locale: "zh", colorScheme: "dark", placement: nextPlacement };
      if (method === "storage.get") return { value: kv.has(params.key) ? kv.get(params.key) : null };
      if (method === "storage.set") { kv.set(params.key, params.value); return {}; }
      if (method === "storage.delete") { kv.delete(params.key); return {}; }
      if (method === "settings.get") return { values: settings };
      if (method === "settings.set") { Object.assign(settings, params); return { values: settings }; }
      throw new Error("unsupported host method " + method);
    });
    ipcMain.handle("mcode:req", (_e, method, params) => { const h = handlers.get(method); if (!h) return Promise.reject(new Error("no handler " + method)); return Promise.resolve().then(() => h(params)); });
    ipcMain.on("mcode:post", (_e, ev, payload) => { for (const f of postHandlers.get(ev) || []) { try { f(payload); } catch (err) { console.log("[post err]", ev, err.message); } } });
    ipcMain.on("mcode:log", (_e, level, msg) => console.log(`[panel:${level}]`, String(msg).slice(0, 300)));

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
    const open = (placement = "mainTab") => new Promise((resolve) => {
      nextPlacement = placement;
      // The plugin lays itself out from placement + width: a "sidebar" panel is only narrow in practice.
      const width = placement === "sidebar" ? 520 : 1500;
      win = new BrowserWindow({ width, height: 950, x: -4000, y: 100, show: true, skipTaskbar: true, focusable: false, webPreferences: { preload: path.join(__dirname, "ui-preload.cjs"), partition: "persist:pluginapps-test-dbconsole", contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
      win.webContents.on("console-message", (_e, _level, msg) => { if (/Uncaught|Error/.test(msg)) { pageErrors.push(msg); console.log("[page]", msg.slice(0, 300)); } });
      win.webContents.on("did-fail-load", (_e, code, desc, url) => { pageErrors.push(`load fail ${code} ${desc} ${url}`); });
      win.webContents.on("did-finish-load", () => resolve(win));
      win.loadURL(`http://127.0.0.1:${port}/panel.html`);
    });
    const closePanel = async () => { if (win && !win.isDestroyed()) win.destroy(); win = null; await sleep(350); };
    const js = (code) => (win && !win.isDestroyed() ? win.webContents.executeJavaScript(code, true) : Promise.resolve(null));
    const waitFor = async (expr, ms = 20000, label = expr) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { try { const v = await js(expr); if (v) return v; } catch {} await sleep(120); }
      throw new Error("timeout waiting: " + label);
    };
    const click = (sel) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return "missing"; el.click(); return "clicked"; })()`);
    const dbl = (sel) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return "missing"; el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); return "dbl"; })()`);
    const setSql = (text) => js(`(() => { const el = document.querySelector('#sqlInput'); el.focus(); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event("input", { bubbles: true })); return el.value; })()`);
    const activeTitle = () => js(`document.querySelector('.qtab.active .qt-title')?.textContent || ""`);
    const tabCount = () => js(`document.querySelectorAll('#qtabsStrip .qtab').length`);
    const gridText = () => js(`[...document.querySelectorAll('#gridScroll table.grid tbody tr')].map(tr => [...tr.querySelectorAll('td[data-col]')].map(td => td.textContent.trim()).join('|')).join(' / ')`);
    const runClick = () => click("#runBtn");
    const waitIdle = () => waitFor(`!document.querySelector('#runBtn.running')`, 30000, "run button idle");
    const liveIds = async () => (await handlers.get("db.getActiveSessions")({})).sessions.map((s) => s.connId);
    const bootFresh = async (placement) => {
      // every scenario starts from pristine databases, no worker session, an empty localStorage and a brand-new frame
      await handlers.get("db.disconnect")({ connId: "conn_a" }).catch(() => {});
      await handlers.get("db.disconnect")({ connId: "conn_b" }).catch(() => {});
      // The plugin mirrors host-KV reads into localStorage and falls back to that mirror when the KV
      // key is missing, so BOTH stores have to be reset — and the old frame must be gone before the
      // KV is cleared, or it flushes a debounced tabs draft on its way out.
      if (win && !win.isDestroyed()) await js(`localStorage.clear()`).catch(() => {});
      await closePanel();
      for (const k of ["tabs.draft", "history.v1", "snippets.v1", "ui.layout"]) kv.delete(k);
      kv.set("connections.meta", [
        { id: "conn_a", name: "库A", type: "sqlite", env: "local", filePath: DB_A },
        { id: "conn_b", name: "库B", type: "sqlite", env: "local", filePath: DB_B },
      ]);
      seed();
      await open(placement);
      await waitFor(`document.querySelectorAll('.empty-conn-card').length === 2`, 15000, "hero");
      await sleep(700);
    };
    const connect = async (id) => {
      const r = await click(`.empty-conn-card[data-econn-id="${id}"], #connList [data-conn-id="${id}"]`);
      if (r === "missing") throw new Error("no connect affordance for " + id);
      await waitFor(`document.querySelector('#connList [data-conn-id="${id}"] .conn-state.on') !== null`, 20000, "connected " + id);
    };
    const openUsersGrid = async () => {
      await dbl('.tree-node[data-tbl="users"] > .tree-row');
      await waitFor(`document.querySelectorAll('#gridScroll td[data-col="name"]').length >= 2`, 15000, "users grid");
    };
    // Calibrate the "slow" query on this machine so it reliably outlasts the harness's in-page timing (≥ 1.2 s).
    const SLOW_N = (() => {
      const d = new sqlite.DatabaseSync(":memory:");
      const t0 = Date.now();
      d.prepare("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 1000000) SELECT count(*) FROM c").get();
      const ms = Math.max(20, Date.now() - t0);
      d.close();
      return Math.max(1500000, Math.ceil((1250 / ms) * 1000000 / 100000) * 100000);
    })();
    const SLOW_SQL = `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ${SLOW_N}) SELECT count(*) AS n FROM c`;
    console.log(`[ui] slow query calibrated: ${SLOW_N} iterations`);

    /* ═════════════ defect reproductions: fail on 1.4, must pass on 1.5 ═════════════ */

    test("bug", "B1 标签绑定数据库：在库A 标签里写的 SQL 不会跑到库B", async () => {
      await connect("conn_a");
      await setSql("INSERT INTO users (id, name) VALUES (101, 'written-under-A')");
      await click('#connList [data-conn-id="conn_b"]');
      await sleep(1500);
      await runClick(); await waitIdle();
      const b = dump(DB_B, "SELECT id FROM users WHERE id = 101");
      ok(b.length === 0, "INSERT typed in the 库A tab did not land in 库B", b);
    });

    test("bug", "B2 结果网格可追溯：库A 的网格不会改到库B 的同名表", async () => {
      await connect("conn_a");
      await openUsersGrid();
      await click('#connList [data-conn-id="conn_b"]');
      await sleep(1500);
      await dbl('#gridScroll td[data-ridx="0"][data-col="name"]');
      const editing = await waitFor(`!!document.querySelector('#gridScroll .inline-cell-editor')`, 4000, "inline editor").catch(() => false);
      if (editing) {
        await js(`(() => { const ed = document.querySelector('#gridScroll .inline-cell-editor'); ed.value = 'EDITED-FROM-A-GRID'; ed.dispatchEvent(new Event("input", { bubbles: true })); ed.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`);
        await sleep(200);
        await click("#saveEditsBtn"); await sleep(900);
      }
      const b = dump(DB_B, "SELECT name FROM users WHERE id = 1");
      ok(b[0]?.name !== "EDITED-FROM-A-GRID", "editing a cell shown while on 库A did not UPDATE 库B.users", { editing, b });
    });

    test("bug", "B3 冷启动打开面板不自动连接：必须由用户点击连接", async () => {
      // Simulate a fresh worker start where saved drafts exist from a previous run, but no live sessions exist.
      await connect("conn_a");
      await setSql("SELECT id, name FROM users");
      await sleep(700);
      await handlers.get("db.releaseUiSessions")({});
      await js(`localStorage.removeItem("mcode.dbconsole.session.v1")`);
      await closePanel(); await sleep(400); await open(); await sleep(1200);
      const st = await js(`({ state: document.body.dataset.state, pill: document.querySelector('#connPillText')?.textContent })`);
      ok(st && st.state !== "connected", "freshly opened panel is NOT connected until the user clicks", st);
      ok(!(await liveIds()).includes("conn_a"), "no connection was opened behind the user's back");
    });

    test("bug", "B3b 切换其他宿主标签页或侧边栏 ↔ 主区互切（webview 重建）保持已连接会话与完整页面状态", async () => {
      await connect("conn_a");
      await openUsersGrid();
      await click("#toggleFilterBtn");
      await js(`(() => { const f = document.querySelector('#filterVal'); f.value = 'alice'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await click('#gridScroll td[data-ridx="0"][data-col="name"]');
      await js(`document.querySelector('.tree-node[data-tbl="users"] > .tree-row > .tree-chev-btn').click()`);
      await js(`(() => { const s = document.querySelector('#treeSearchInput'); s.value = 'user'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await click('.tree-node[data-tbl="users"] [data-inspect="users"]');
      await waitFor(`document.querySelector('#appShell').classList.contains('detail-open')`, 5000, "detail open");
      await click('[data-dpanel="ddl"]');
      await sleep(400);

      // 1) Switch away to another host mainTab for > 4.5s, then switch back to DB Console (same placement "mainTab")
      await closePanel(); await sleep(4600); await open("mainTab");
      await waitFor(`document.querySelector('#connList [data-conn-id="conn_a"] .conn-state.on') !== null`, 15000, "still connected after tab switch");
      await waitFor(`document.querySelectorAll('#gridScroll table.grid tbody tr').length === 2`, 10000, "restored rows after tab switch");
      const samePlacement = await js(`({
        state: document.body.dataset.state,
        sql: document.querySelector('#sqlInput').value,
        filterVisible: !document.querySelector('#filterBar').classList.contains('hidden'),
        filterVal: document.querySelector('#filterVal').value,
        previewVisible: !document.querySelector('#cellPreviewBar').classList.contains('hidden'),
        previewVal: document.querySelector('#cpVal').textContent,
        treeSearch: document.querySelector('#treeSearchInput').value,
        usersExpanded: document.querySelector('.tree-node[data-tbl="users"]')?.classList.contains('open') || false,
        detailOpen: document.querySelector('#appShell').classList.contains('detail-open'),
        ddlVisible: !document.querySelector('#dpanelDDL').classList.contains('hidden'),
      })`);
      ok(samePlacement.state === "connected" && samePlacement.sql.includes("users"), "same-placement tab switch kept connection, SQL, and grid", samePlacement);
      ok(samePlacement.filterVisible && samePlacement.filterVal === "alice", "filter bar visibility and input preserved across tab switch", samePlacement);
      ok(samePlacement.previewVisible && samePlacement.previewVal === "alice-A", "selected cell and preview bar preserved across tab switch", samePlacement);
      ok(samePlacement.treeSearch === "user" && samePlacement.usersExpanded, "object tree search and expanded nodes preserved across tab switch", samePlacement);
      ok(samePlacement.detailOpen && samePlacement.ddlVisible, "right detail drawer and active DDL sub-tab preserved across tab switch", samePlacement);

      // 2) Move to sidebar placement as well — still preserves everything
      await closePanel(); await open("sidebar");
      await waitFor(`document.querySelector('#connList [data-conn-id="conn_a"] .conn-state.on') !== null`, 15000, "re-attached in sidebar");
      await waitFor(`document.querySelectorAll('#gridScroll table.grid tbody tr').length === 2`, 10000, "restored rows in sidebar");
      ok((await js(`document.querySelector('#sqlInput').value`)).includes("users"), "restored SQL text + result grid after sidebar move");
    });

    test("bug", "B4 显式断开后，点「运行」不会静默重连", async () => {
      await connect("conn_a");
      await click("#disconnectBtn");
      await waitFor(`document.querySelector('#connList [data-conn-id="conn_a"] .conn-state.on') === null`, 5000, "disconnected");
      await setSql("SELECT 1 AS x"); await runClick(); await sleep(1200);
      ok(!(await liveIds()).includes("conn_a"), "Run after an explicit disconnect did not reopen the connection", await liveIds());
    });

    test("bug", "B5 查询期间切到别的标签：结果落回发起查询的标签", async () => {
      await connect("conn_a");
      await setSql(SLOW_SQL);
      // The tab switch must happen while the query is in flight, without going through the main process
      // (node:sqlite is synchronous, so a harness-driven click would queue behind the query).
      await js(`(() => { setTimeout(() => document.querySelector('#newTabBtn').click(), 150); document.querySelector('#runBtn').click(); return 1; })()`);
      await waitFor(`document.querySelectorAll('#qtabsStrip .qtab').length >= 2`, 5000, "second tab");
      const title2 = await activeTitle();
      await waitFor(`document.querySelector('#msgList').textContent.includes('行结果')`, 40000, "slow query done");
      const st = await js(`({ active: document.querySelector('.qtab.active .qt-title')?.textContent, activeRows: document.querySelectorAll('#gridScroll table.grid tbody tr').length, runText: document.querySelector('#runBtnText').textContent })`);
      ok(st.active === title2 && st.activeRows === 0, "slow query result did not land in the tab opened while it was running", st);
      ok(st.runText !== "停止", "Run button no longer stuck in 停止 after the query finished", st);
    });

    test("bug", "B6 不同库的同名表各自打开独立标签", async () => {
      await connect("conn_a");
      await openUsersGrid();
      await click('#connList [data-conn-id="conn_b"]');
      await sleep(1500);
      await openUsersGrid();
      const bRow = await js(`document.querySelector('#gridScroll td[data-ridx="0"][data-col="name"]')?.textContent`);
      ok(bRow === "alice-B", "the users tab opened on 库B shows 库B's rows", bRow);
      const tableTabs = await js(`document.querySelectorAll('#qtabsStrip .qtab .q-tag').length`);
      ok(tableTabs === 2, `users now exists as two separate table tabs (one per database)`, tableTabs);
      await js(`[...document.querySelectorAll('#qtabsStrip .qtab')].find((t) => t.querySelector('.q-tag')).click()`);
      await sleep(500);
      const aRow = await js(`document.querySelector('#gridScroll td[data-ridx="0"][data-col="name"]')?.textContent`);
      const aTitle = await js(`document.querySelector('#mainTitlePath').textContent`);
      ok(aRow === "alice-A" && aTitle.includes("库A"), "the first users tab still shows 库A's rows and its context follows the tab", { aRow, aTitle });
    });

    /* ═════════════ feature checks (new in 1.5) ═════════════ */
    const bindingText = () => js(`(document.querySelector('.qtab.active .q-bind')?.getAttribute('title') || '')`);
    const stateNow = () => js(`document.body.dataset.state`);
    const msgText = () => js(`document.querySelector('#msgList').textContent`);
    const firstCell = (col = "name") => js(`document.querySelector('#gridScroll td[data-ridx="0"][data-col="${col}"]')?.textContent`);
    const clickTab = async (pred) => { await js(`(() => { const t = ${pred}; if (t) t.click(); return !!t; })()`); await sleep(450); };
    const runAndWait = async () => { await runClick(); await waitIdle(); await sleep(250); };
    const confirmDanger = async () => {
      await click("#confirmOkBtn"); await sleep(700);
    };
    /** Close the frame, reset snapshot/sessions, change the saved connections, open again (scenario-specific connection setups). */
    const rebootWithConns = async (mutate) => {
      await handlers.get("db.releaseUiSessions")({}).catch(() => {});
      if (win && !win.isDestroyed()) await js(`localStorage.removeItem("mcode.dbconsole.session.v1")`).catch(() => {});
      await closePanel();
      const list = kv.get("connections.meta");
      mutate(list);
      kv.set("connections.meta", list);
      await open(); await sleep(900);
    };

    test("feat", "F1 标签显示自己绑定的数据库，运行结果与绑定一致", async () => {
      ok((await bindingText()).includes("未绑定数据库") && (await js(`document.querySelector('.qtab.active .q-bind.none') !== null`)), "a fresh tab is visibly unbound");
      await connect("conn_a");
      ok((await bindingText()).includes("库A") && (await bindingText()).includes("a.db"), "connecting binds the active tab: picker shows 库A / a.db", await bindingText());
      ok((await js(`document.querySelector('.qtab.active .q-bind.sqlite') !== null`)), "tab strip shows the database type badge");
      await setSql("SELECT id, name FROM users ORDER BY id"); await runAndWait();
      ok((await firstCell()) === "alice-A", "query ran on the bound database", await firstCell());
      ok((await bindingText()).includes("库A"), "binding badge title stable");
    });

    test("feat", "F2 点击另一个数据源：新开绑定它的标签，原标签不被改写", async () => {
      await connect("conn_a");
      await setSql("SELECT 'written-for-A' AS tag"); await runAndWait();
      await click('#connList [data-conn-id="conn_b"]'); await sleep(1500);
      const st = await js(`({ tabs: document.querySelectorAll('#qtabsStrip .qtab').length, activeBind: document.querySelector('.qtab.active .q-bind')?.className, sql: document.querySelector('#sqlInput').value, title: document.querySelector('#mainTitlePath').textContent })`);
      ok(st.tabs === 2 && String(st.activeBind).includes("sqlite") && st.sql === "" && st.title.includes("库B"), "a new, empty tab bound to 库B was opened and activated", st);
      await clickTab(`[...document.querySelectorAll('#qtabsStrip .qtab')][0]`);
      const back = await js(`({ sql: document.querySelector('#sqlInput').value, bind: (document.querySelector('.qtab.active .q-bind')?.getAttribute('title') || ''), title: document.querySelector('#mainTitlePath').textContent })`);
      ok(back.sql.includes("written-for-A") && back.bind.includes("库A") && back.title.includes("库A"), "the original tab kept its SQL and still targets 库A (tree follows the tab)", back);
    });

    test("feat", "F3 改绑：通过断开提示栏的选择器把当前标签改到另一个数据库（工具栏左侧按钮已移除）", async () => {
      await connect("conn_a");
      await setSql("SELECT name FROM users WHERE id = 1"); await runAndWait();
      ok((await firstCell()) === "alice-A", "precondition: result from 库A");
      ok(await js(`document.querySelector('#tabBindingBtn') === null`), "toolbar binding switcher left of Run is removed");
      await click("#disconnectBtn");
      await waitFor(`!document.querySelector('#connPrompt').classList.contains('hidden')`, 5000, "prompt visible");
      await click("#connPromptPickBtn");
      await waitFor(`document.querySelector('#bindingPop.open .bp-conn[data-bp-conn="conn_b"]') !== null`, 5000, "binding popover");
      await click('#bindingPop .bp-conn[data-bp-conn="conn_b"]'); await sleep(1500);
      ok((await bindingText()).includes("库B"), "tab badge now shows 库B (connected on demand by the explicit pick)", await bindingText());
      ok((await js(`document.querySelector('#mainTitlePath').textContent`)).includes("库B"), "object tree switched to 库B");
      ok((await js(`document.querySelectorAll('#gridScroll table.grid tbody tr').length`)) === 0, "old result (from 库A) was dropped with the old binding");
      await runAndWait();
      ok((await firstCell()) === "alice-B", "same SQL now runs on 库B", await firstCell());
      ok((await tabCount()) === 1, "rebinding kept it a single tab");
    });

    test("feat", "F4 断开后点运行：不静默连接；点「连接并执行」才连接并执行", async () => {
      await connect("conn_a");
      await setSql("SELECT * FROM users"); await runAndWait();
      ok((await js(`document.querySelector('#resultModeTag').textContent`)).startsWith("单表可编辑"), "precondition: grid is editable while connected");
      await setSql("SELECT count(*) AS n FROM users");
      await click("#disconnectBtn");
      await waitFor(`document.querySelector('#connList [data-conn-id="conn_a"] .conn-state.on') === null`, 5000, "disconnected");
      ok((await stateNow()) === "idle", "disconnected tab keeps the workbench visible (idle, not the empty hero)", await stateNow());
      const gridSt = await js(`({ tag: document.querySelector('#resultModeTag').textContent, addHidden: document.querySelector('#addRowBtn').classList.contains('hidden'), rows: document.querySelectorAll('#gridScroll table.grid tbody tr').length, picker: document.querySelector('#currentDbName').textContent })`);
      ok(gridSt.tag.includes("未连接") && gridSt.addHidden && gridSt.rows === 2, "stale grid stays readable but is no longer presented as editable", gridSt);
      ok(gridSt.picker === "a.db", "disabled db picker still names the tab's database", gridSt);
      ok(await js(`!document.querySelector('#connPrompt').classList.contains('hidden')`), "connect prompt is shown above the editor");
      await runClick(); await sleep(900);
      ok(!(await liveIds()).includes("conn_a"), "Run did NOT connect");
      ok((await js(`document.querySelector('#connPromptBtn').textContent`)) === "连接并执行", "prompt offers 连接并执行 for the parked statement");
      await click("#connPromptBtn");
      await waitFor(`document.querySelector('#gridScroll td[data-col="n"]') !== null`, 15000, "result after connect+run");
      ok((await firstCell("n")) === "2", "statement ran right after the user's click", await firstCell("n"));
      ok(await js(`document.querySelector('#connPrompt').classList.contains('hidden')`), "prompt disappears once connected");
    });

    test("feat", "F5 冷重启打开面板：草稿标签和绑定都在，但处于未连接状态；切回原标签保留连接与每标签状态", async () => {
      await connect("conn_a");
      await setSql("SELECT id, name FROM users");
      await sleep(700);
      // 1) Simulate a cold restart (worker recycled -> sessions released & old bootId snapshot invalid)
      await handlers.get("db.releaseUiSessions")({});
      await js(`localStorage.removeItem("mcode.dbconsole.session.v1")`);
      await closePanel(); await sleep(400); await open(); await sleep(1200);
      const st = await js(`({ state: document.body.dataset.state, bind: (document.querySelector('.qtab.active .q-bind')?.getAttribute('title') || ''), sql: document.querySelector('#sqlInput').value, prompt: !document.querySelector('#connPrompt').classList.contains('hidden'), heroVisible: getComputedStyle(document.querySelector('#emptyHero')).display !== 'none' })`);
      ok(st.state === "idle" && st.bind.includes("库A"), "reopened after cold restart: tab keeps its binding and is NOT connected", st);
      ok(st.sql.includes("FROM users") && !st.heroVisible, "SQL draft restored, editor visible (no hero covering it)");
      ok(st.prompt, "connect prompt offered");
      await click("#connPromptBtn");
      await waitFor(`document.querySelector('#connList [data-conn-id="conn_a"] .conn-state.on') !== null`, 15000, "reconnected");
      ok((await stateNow()) === "connected", "one click reconnects the bound database");

      // 2) Internal query-tab switch keeps per-tab filterBar & cellPreview state isolated
      await openUsersGrid();
      await click("#toggleFilterBtn");
      await click('#gridScroll td[data-ridx="0"][data-col="name"]');
      await click("#newTabBtn"); await sleep(300);
      const onNewTab = await js(`({ filterHidden: document.querySelector('#filterBar').classList.contains('hidden'), previewHidden: document.querySelector('#cellPreviewBar').classList.contains('hidden') })`);
      ok(onNewTab.filterHidden && onNewTab.previewHidden, "new query tab does not inherit previous tab's filter bar or cell preview", onNewTab);
      await clickTab(`[...document.querySelectorAll('#qtabsStrip .qtab')].find((t) => t.querySelector('.q-tag'))`);
      const backToTable = await js(`({ filterVisible: !document.querySelector('#filterBar').classList.contains('hidden'), previewVisible: !document.querySelector('#cellPreviewBar').classList.contains('hidden'), previewVal: document.querySelector('#cpVal').textContent })`);
      ok(backToTable.filterVisible && backToTable.previewVisible && backToTable.previewVal === "alice-A", "switching back to table tab restored its filter bar and cell preview", backToTable);
    });

    test("feat", "F6 两个连接可并行执行，结果各归各的标签", async () => {
      await connect("conn_a");
      await setSql(SLOW_SQL + " /* a */");
      await click('#connList [data-conn-id="conn_b"]'); await sleep(1500);
      // Drive both runs from inside the page: node:sqlite is synchronous in this harness's main process.
      await js(`(async () => {
        const tabs = () => [...document.querySelectorAll('#qtabsStrip .qtab')];
        const sleepP = (ms) => new Promise((r) => setTimeout(r, ms));
        tabs()[0].click(); await sleepP(150);
        document.querySelector('#runBtn').click();
        window.__spinA = !!tabs()[0].querySelector('.q-spin'); // captured synchronously: the spinner must be there before any await
        await sleepP(250);
        tabs()[1].click(); await sleepP(150);
        const ed = document.querySelector('#sqlInput'); ed.value = ${JSON.stringify(SLOW_SQL + " /* b */")}; ed.dispatchEvent(new Event("input", { bubbles: true }));
        document.querySelector('#runBtn').click();
        window.__runB = document.querySelector('#runBtnText').textContent;
      })()`);
      await waitFor(`!document.querySelector('#runBtn.running') && !document.querySelector('.q-spin')`, 60000, "both queries finished");
      const mid = await js(`({ spinA: window.__spinA, runB: window.__runB })`);
      ok(mid.spinA === true && mid.runB === "停止", "tab A showed its own spinner while tab B started its own run", mid);
      await clickTab(`[...document.querySelectorAll('#qtabsStrip .qtab')][0]`);
      const a = await firstCell("n");
      await clickTab(`[...document.querySelectorAll('#qtabsStrip .qtab')][1]`);
      const b = await firstCell("n");
      ok(a && b && a === b && String(a).length > 5, "both tabs hold the slow query's result", { a, b });
      const bindB = await js(`(document.querySelector('.qtab.active .q-bind')?.getAttribute('title') || '')`);
      ok(bindB.includes("库B"), "tab B is bound to 库B", bindB);
    });

    test("feat", "F7 同一连接上第二个标签不能并发执行（避免停止时误杀）", async () => {
      await connect("conn_a");
      await setSql(SLOW_SQL + " /* first */");
      await click("#newTabBtn"); await sleep(300);
      await setSql("SELECT 1 AS x");
      await js(`(async () => {
        const tabs = () => [...document.querySelectorAll('#qtabsStrip .qtab')];
        const sleepP = (ms) => new Promise((r) => setTimeout(r, ms));
        tabs()[0].click(); await sleepP(150);
        document.querySelector('#runBtn').click(); await sleepP(200);
        tabs()[1].click(); await sleepP(150);
        document.querySelector('#runBtn').click();
      })()`);
      await waitFor(`!document.querySelector('#runBtn.running') && !document.querySelector('.qspin')`, 60000, "first query finished");
      await clickTab(`[...document.querySelectorAll('#qtabsStrip .qtab')][1]`);
      ok((await js(`document.querySelector('#toast').textContent`)).includes("已有查询正在执行"), "second run on the same connection was refused with an explanation", await js(`document.querySelector('#toast').textContent`));
      ok((await js(`document.querySelector('#sqlInput').value`)) === "SELECT 1 AS x", "the refused statement stayed in its tab, unexecuted");
    });

    test("feat", "F8 历史回填回到它执行过的数据库", async () => {
      await connect("conn_a");
      await setSql("SELECT 'from-A' AS tag"); await runAndWait();
      await click('#connList [data-conn-id="conn_b"]'); await sleep(1500);
      await waitFor(`document.querySelector('[data-hfill]') !== null`, 5000, "history entries");
      await click("[data-hfill]"); await sleep(500);
      const st = await js(`({ sql: document.querySelector('#sqlInput').value, bind: (document.querySelector('.qtab.active .q-bind')?.getAttribute('title') || '') })`);
      ok(st.sql.includes("from-A") && st.bind.includes("库A"), "refilled into a tab bound to 库A, not into the 库B tab", st);
    });

    test("feat", "F9 只读连接：WITH 开头的写语句也被拦截", async () => {
      await rebootWithConns((list) => { Object.assign(list[1], { readonly: true }); });
      await waitFor(`document.querySelectorAll('.empty-conn-card').length === 2`, 15000, "hero");
      await connect("conn_b");
      await setSql("WITH src AS (SELECT 501 AS id, 'cte' AS name) INSERT INTO users (id, name) SELECT id, name FROM src");
      await runAndWait();
      ok((await msgText()).includes("只读保护已拦截写操作"), "read-only guard recognised the data-modifying CTE", await msgText());
      ok(dump(DB_B, "SELECT id FROM users WHERE id = 501").length === 0, "nothing was written");
      await setSql("UPDATE users SET name = 'x' WHERE id = 1"); await runAndWait();
      ok(dump(DB_B, "SELECT name FROM users WHERE id = 1")[0].name === "alice-B", "plain UPDATE is blocked as well");
      await rebootWithConns((list) => { Object.assign(list[1], { readonly: false }); });
      await sleep(600);
    });

    test("feat", "F10 全部运行：遇到失败的语句即停止", async () => {
      await connect("conn_a");
      await setSql("INSERT INTO no_such_table (id) VALUES (1);\nINSERT INTO users (id, name) VALUES (601, 'after-failure');");
      await click("#runAllBtn");
      await waitFor(`!document.querySelector('#runBtn.running') && document.querySelector('#msgList').textContent.includes('执行失败')`, 15000, "first statement failed");
      await sleep(500);
      ok(dump(DB_A, "SELECT id FROM users WHERE id = 601").length === 0, "the statement after the failing one was not executed");
    });

    test("feat", "F11 删除连接：相关标签解除绑定而不是指向别处", async () => {
      await connect("conn_a");
      await js(`(() => { document.querySelector('#connList [data-conn-id="conn_a"] .nav-mini-btn.del').click(); return 1; })()`);
      await sleep(900);
      const st = await js(`({ bind: (document.querySelector('.qtab.active .q-bind')?.getAttribute('title') || ''), unbound: !!document.querySelector('.qtab.active .q-bind.none'), conns: document.querySelectorAll('#connList [data-conn-id]').length })`);
      ok(st.conns === 1 && st.unbound && st.bind.includes("未绑定数据库"), "tab keeps its text but is unbound after its connection was deleted", st);
      await setSql("SELECT 1"); await runClick(); await sleep(500);
      ok(await js(`document.querySelector('#bindingPop').classList.contains('open')`), "Run on an unbound tab opens the database picker instead of guessing");
      await rebootWithConns((list) => { if (!list.some((c) => c.id === "conn_a")) list.unshift({ id: "conn_a", name: "库A", type: "sqlite", env: "local", filePath: DB_A }); });
      await sleep(400);
    });

    test("feat", "F12 AI 查询结果：按数据库分标签，不打断正在编辑的标签", async () => {
      await connect("conn_a");
      const ctx = { sessionId: "s1", signal: new AbortController().signal };
      const r1 = await tools.db_query.fn({ connId: "conn_a", sql: "SELECT name FROM users WHERE id = 2" }, ctx);
      ok(!r1.isError, "AI db_query succeeded", r1.content);
      await sleep(500);
      ok((await js(`document.querySelector('.qtab.active .qt-title').textContent`)).startsWith("AI"), "AI result opened its own tab (user was idle)");
      const r2 = await tools.db_query.fn({ connId: "conn_b", sql: "SELECT name FROM users WHERE id = 2" }, ctx);
      ok(!r2.isError && r2.content.includes("bob-B"), "AI query on 库B returned 库B's data");
      await sleep(500);
      const st = await js(`({ tabs: [...document.querySelectorAll('#qtabsStrip .qtab')].map((t) => t.querySelector('.qt-title').textContent), active: document.querySelector('#qtabsStrip .qtab.active .qt-title').textContent, bind: (document.querySelector('.qtab.active .q-bind')?.getAttribute('title') || '') })`);
      ok(st.tabs.filter((t) => t.startsWith("AI")).length === 2 && st.bind.includes("库B"), "one AI tab per database; the 库B result has its own tab bound to 库B", st);
      // user is typing in another tab → the next AI result must not steal the active tab
      await clickTab(`[...document.querySelectorAll('#qtabsStrip .qtab')].find((t) => !t.querySelector('.qt-title').textContent.startsWith('AI'))`);
      await js(`document.querySelector('#sqlInput').focus()`);
      const before = await activeTitle();
      await tools.db_query.fn({ connId: "conn_a", sql: "SELECT 1 AS ping" }, ctx);
      await sleep(400);
      ok((await activeTitle()) === before, "AI result did not steal the active tab while the user is in the editor", { before, now: await activeTitle() });
    });

    test("feat", "F13 AI 写操作提案：确认后在提案指定的数据库执行（必要时先连接）", async () => {
      const ctx = { sessionId: "s1", signal: new AbortController().signal };
      const r = await tools.db_insert_rows.fn({ connId: "conn_b", table: "users", rows: [{ id: 700, name: "ai-insert" }], reason: "harness" }, ctx);
      ok(!r.isError && r.content.includes("尚未执行"), "AI tool only proposed the write", r.content);
      await waitFor(`document.querySelector('#confirmModal').classList.contains('open')`, 5000, "confirm modal");
      ok(dump(DB_B, "SELECT id FROM users WHERE id = 700").length === 0, "nothing written before confirmation");
      const target = await js(`({ label: document.querySelector('#confirmTargetLabel').textContent, bind: (document.querySelector('.qtab.active .q-bind')?.getAttribute('title') || '') })`);
      ok(target.label.includes("库B") && target.bind.includes("库B"), "dialog and its tab name 库B as the target", target);
      // The proposal's database goes away before the user confirms: confirming must reconnect it first.
      await handlers.get("db.disconnect")({ connId: "conn_b" });
      await waitFor(`document.querySelector('#connList [data-conn-id="conn_b"] .conn-state.on') === null`, 5000, "conn_b off");
      await confirmDanger();
      await waitFor(`document.querySelector('#confirmModal').classList.contains('open') === false`, 5000, "modal closed");
      await sleep(900);
      ok(dump(DB_B, "SELECT name FROM users WHERE id = 700")[0]?.name === "ai-insert", "after confirming the row landed in 库B (reconnected on confirm)");
      ok(dump(DB_A, "SELECT id FROM users WHERE id = 700").length === 0, "…and not in 库A");
    });

    test("feat", "F14 连接在面板不知情时失效：提示重新连接，而不是静默重连", async () => {
      await connect("conn_a");
      await setSql("SELECT 7 AS seven");
      await handlers.get("db.disconnect")({ connId: "conn_a" }); // e.g. the host recycled the worker's session
      await runClick(); await sleep(1000);
      const st = await js(`({ prompt: !document.querySelector('#connPrompt').classList.contains('hidden'), btn: document.querySelector('#connPromptBtn').textContent })`);
      ok(!(await liveIds()).includes("conn_a") && st.prompt, "no silent reconnect; the prompt appeared", st);
      ok(st.btn === "连接并执行", "the failed statement is parked behind 连接并执行", st);
      await click("#connPromptBtn");
      await waitFor(`document.querySelector('#gridScroll td[data-col="seven"]') !== null`, 15000, "rerun after reconnect");
      ok((await firstCell("seven")) === "7", "clicking 连接并执行 reconnected and ran the statement");
    });

    test("feat", "F15 db.releaseUiSessions 释放面板会话；AI 的会话不受影响", async () => {
      await connect("conn_a");
      await tools.db_query.fn({ connId: "conn_b", sql: "SELECT 1 AS x" }, { sessionId: "s1", signal: new AbortController().signal });
      await sleep(300);
      const l1 = (await liveIds()).sort();
      ok(l1.join() === "conn_a,conn_b", "precondition: one panel session + one AI session", l1);
      await clickTab(`[...document.querySelectorAll('#qtabsStrip .qtab')][0]`);
      await handlers.get("db.releaseUiSessions")({});
      const l2 = (await liveIds()).sort();
      ok(l2.join() === "conn_b", "db.releaseUiSessions released the panel-owned session and left the AI session", l2);
      await sleep(400);
      const st = await js(`({ state: document.body.dataset.state, onA: !!document.querySelector('#connList [data-conn-id="conn_a"] .conn-state.on'), onB: !!document.querySelector('#connList [data-conn-id="conn_b"] .conn-state.on') })`);
      ok(st.state !== "connected" && !st.onA && st.onB, "panel reflects the released UI session while the AI session stays live in the list", st);
    });

    test("feat", "F16 heartbeat：面板存活期间向 worker 报活", async () => {
      await closePanel();
      let beats = 0;
      const orig = handlers.get("ui.heartbeat");
      handlers.set("ui.heartbeat", (p) => { beats += 1; return orig(p); });
      await open(); await sleep(1500);
      ok(beats >= 1, "a freshly opened frame pinged the worker", beats);
      await connect("conn_a");
      ok(await js(`(document.querySelector('.qtab.active .q-bind')?.getAttribute('title') || '')`).then((t) => t.includes("库A")), "binding intact after the extra boot");
    });

    test("feat", "F17 侧栏窄屏布局下绑定与提示仍可用", async () => {
      await closePanel(); await open("sidebar");
      await sleep(900);
      await connect("conn_a");
      const st = await js(`({ layout: document.documentElement.dataset.layout, noToolbarBtn: !document.querySelector('#tabBindingBtn'), badgeW: document.querySelector('.qtab.active .q-bind')?.getBoundingClientRect().width || 0 })`);
      ok(st.layout === "sidebar" && st.noToolbarBtn && st.badgeW > 10, "tab binding badge is visible in sidebar layout without toolbar switcher", st);
      await closePanel(); await open(); await sleep(900);
    });


    test("feat", "F18 旧版本草稿（无绑定信息）：点击数据源即被当前标签接纳", async () => {
      await rebootWithConns(() => {});
      await js(`localStorage.removeItem("mcode.dbconsole.session.v1")`);
      kv.set("tabs.draft", { activeTabId: "legacy1", tabs: [{ id: "legacy1", title: "查询 1", sql: "SELECT 9 AS nine", mode: "query", tableName: null, dirty: true }] });
      await closePanel(); await open(); await sleep(1200);
      const st = await js(`({ state: document.body.dataset.state, sql: document.querySelector('#sqlInput').value, unbound: !!document.querySelector('.qtab.active .q-bind.none'), hero: getComputedStyle(document.querySelector('#emptyHero')).display !== 'none' })`);
      ok(st.sql.includes("SELECT 9") && st.unbound && !st.hero, "legacy draft restored as an unbound tab with its SQL, editor visible", st);
      await click('#connList [data-conn-id="conn_a"]'); await sleep(1500);
      const after = await js(`({ tabs: document.querySelectorAll('#qtabsStrip .qtab').length, bind: (document.querySelector('.qtab.active .q-bind')?.getAttribute('title') || ''), sql: document.querySelector('#sqlInput').value })`);
      ok(after.tabs === 1 && after.bind.includes("库A") && after.sql.includes("SELECT 9"), "clicking a data source bound the legacy tab itself (no extra empty tab)", after);
      await runAndWait();
      ok((await firstCell("nine")) === "9", "legacy SQL now runs on the chosen database");
    });

    test("feat", "F19 写语句执行途中连接中断：不提供自动重跑，避免重复写入", async () => {
      await connect("conn_a");
      const origQuery = handlers.get("db.query");
      handlers.set("db.query", async (p) => {
        if (/^\s*INSERT/i.test(String(p.sql || ""))) throw new Error("数据库连接已中断"); // lost after the statement was sent
        return origQuery(p);
      });
      try {
        await setSql("INSERT INTO users (id, name) VALUES (801, 'maybe-applied')");
        await runClick(); await sleep(900);
        const st = await js(`({ prompt: !document.querySelector('#connPrompt').classList.contains('hidden'), btn: document.querySelector('#connPromptBtn').textContent })`);
        ok(st.prompt && st.btn === "连接", "prompt offers a plain 连接 — the write is not parked for an automatic re-run", st);
        await click("#connPromptBtn");
        await waitFor(`document.querySelector('#connList [data-conn-id="conn_a"] .conn-state.on') !== null`, 15000, "reconnected");
        await sleep(400);
        ok((await liveIds()).includes("conn_a") && dump(DB_A, "SELECT id FROM users WHERE id = 801").length === 0, "reconnected without re-sending the interrupted write");
      } finally {
        handlers.set("db.query", origQuery);
      }
    });

    test("feat", "F20 优化项：按库名+数字命名查询标签、另存为 .sql 文件、移除运行左侧切库按钮", async () => {
      ok(await js(`document.querySelector('#tabBindingBtn') === null`), "toolbar database switcher left of Run is removed");
      await connect("conn_a");
      ok((await activeTitle()) === "a.db 1", "initial empty tab renamed to a.db 1 on connect", await activeTitle());
      await click("#newTabBtn"); await sleep(250);
      ok((await activeTitle()) === "a.db 2", "new tab on a.db is named a.db 2", await activeTitle());
      await setSql("SELECT 1;");
      await click('#connList [data-conn-id="conn_b"]'); await sleep(1500);
      ok((await activeTitle()) === "b.db 1", "new tab on b.db is named b.db 1", await activeTitle());
      // Adopting an empty auto-titled tab into another db updates its title too
      await click('#connList [data-conn-id="conn_a"]'); await sleep(1200);
      ok((await activeTitle()) === "a.db 3", "empty b.db 1 adopted into a.db renamed to a.db 3", await activeTitle());
      await clickTab(`[...document.querySelectorAll('#qtabsStrip .qtab')].find((t) => t.querySelector('.qt-title').textContent === 'a.db 1')`);
      await click('.qtab.active .q-close'); await sleep(250);
      await clickTab(`[...document.querySelectorAll('#qtabsStrip .qtab')].find((t) => t.querySelector('.qt-title').textContent === 'a.db 3')`);
      await click("#newTabBtn"); await sleep(250);
      ok((await activeTitle()) === "a.db 4", "counter for a.db stayed monotonic after closing a.db 1", await activeTitle());

      await click("#saveSqlFileBtn"); await sleep(250);
      ok((await js(`document.querySelector('#toast').textContent`)).includes("没有可保存的 SQL"), "empty tab save warns user");

      await setSql("SELECT id, name FROM users WHERE id = 1;");
      const saved = await js(`(async () => {
        const origPicker = window.showSaveFilePicker;
        window.showSaveFilePicker = undefined;
        let captured = null;
        const origClick = HTMLAnchorElement.prototype.click;
        const origCreateObj = URL.createObjectURL;
        let lastBlob = null;
        URL.createObjectURL = (b) => { lastBlob = b; return origCreateObj.call(URL, b); };
        HTMLAnchorElement.prototype.click = function() { captured = { download: this.download, text: "" }; };
        document.querySelector('#saveSqlFileBtn').click();
        await new Promise((r) => setTimeout(r, 150));
        if (captured && lastBlob) captured.text = await lastBlob.text();
        HTMLAnchorElement.prototype.click = origClick;
        URL.createObjectURL = origCreateObj;
        window.showSaveFilePicker = origPicker;
        return captured;
      })()`);
      ok(saved && saved.download === "a.db_4.sql" && saved.text.includes("FROM users"), "toolbar save produces expected .sql file name and content", saved);

      const ctxSaved = await js(`(async () => {
        const origPicker = window.showSaveFilePicker;
        window.showSaveFilePicker = undefined;
        let captured = null;
        const origClick = HTMLAnchorElement.prototype.click;
        const origCreateObj = URL.createObjectURL;
        let lastBlob = null;
        URL.createObjectURL = (b) => { lastBlob = b; return origCreateObj.call(URL, b); };
        HTMLAnchorElement.prototype.click = function() { captured = { download: this.download, text: "" }; };
        const tabEl = document.querySelector('#qtabsStrip .qtab.active');
        tabEl.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 120 }));
        const menuOpen = document.querySelector('#qtabCtxMenu').classList.contains("open");
        document.querySelector('#qtabCtxMenu [data-qtctx="save-sql"]').click();
        await new Promise((r) => setTimeout(r, 150));
        if (captured && lastBlob) captured.text = await lastBlob.text();
        HTMLAnchorElement.prototype.click = origClick;
        URL.createObjectURL = origCreateObj;
        window.showSaveFilePicker = origPicker;
        return { menuOpen, captured };
      })()`);
      ok(ctxSaved.menuOpen && ctxSaved.captured?.download === "a.db_4.sql" && ctxSaved.captured?.text.includes("FROM users"), "tab right-click menu saves SQL file", ctxSaved);
    });

    const shot = async (name) => {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(BUILD, `shot-${name}.png`), img.toPNG());
    };
    test("shot", "screenshots (DBC_ONLY=shot)", async () => {
      await connect("conn_a");
      await setSql("SELECT id, name, note FROM users ORDER BY id;"); await runAndWait();
      await sleep(300);
      await shot("01-connected-A");
      await click("#newTabBtn"); await sleep(300);
      await setSql("SELECT * FROM orders LIMIT 20;");
      await shot("02-new-tab-and-toolbar");
      await click('#connList [data-conn-id="conn_b"]'); await sleep(1500);
      await setSql("SELECT count(*) AS orders FROM orders"); await runAndWait();
      await clickTab(`[...document.querySelectorAll('#qtabsStrip .qtab')][0]`); await sleep(300);
      await shot("03-two-databases");
      await click("#disconnectBtn"); await sleep(500);
      await setSql("SELECT 'typed while disconnected' AS note");
      await runClick(); await sleep(500);
      await shot("04-idle-connect-and-run");
      await closePanel(); await open("sidebar"); await sleep(1000);
      await connect("conn_b");
      await setSql("SELECT id, name FROM users"); await runAndWait(); await sleep(300);
      await shot("05-sidebar-layout");
      await closePanel(); await open(); await sleep(900);
      await connect("conn_a");
      await dbl('.tree-node[data-tbl="users"] > .tree-row');
      await waitFor(`document.querySelectorAll('#gridScroll td[data-col="name"]').length >= 2`, 15000, "grid");
      await click('#connList [data-conn-id="conn_b"]'); await sleep(1500);
      await dbl('.tree-node[data-tbl="users"] > .tree-row');
      await waitFor(`document.querySelector('#gridScroll td[data-ridx="0"][data-col="name"]')?.textContent === 'alice-B'`, 15000, "grid B");
      await js(`document.querySelector('.tree-node[data-tbl="users"] > .tree-row > .tree-chev-btn').click()`); await sleep(300);
      await shot("06-table-tabs");
      ok(true, "screenshots written to " + BUILD);
    });

    const only = process.env.DBC_ONLY || "all";
    for (const s of scenarios) {
      if (only === "all" && s.tag === "shot") continue; // screenshots only on request: DBC_ONLY=shot
      if (only !== "all" && s.tag !== only) continue;
      if (process.env.DBC_TEST && !s.title.includes(process.env.DBC_TEST)) continue;
      console.log(`\n[ui] ${s.title}`);
      try { await bootFresh(); await s.fn(); } catch (err) { failed++; console.log("  ✗ scenario crashed:", err?.message || err); }
    }
    console.log(`\n[ui] ${passed} passed, ${failed} failed, pageErrors=${pageErrors.length}`);
    if (pageErrors.length) console.log(pageErrors.slice(0, 8).join("\n"));
    app.exit(failed === 0 && pageErrors.length === 0 ? 0 : 1);
  } catch (err) {
    console.log("[ui] FATAL", err?.stack || err);
    app.exit(2);
  }
})();
