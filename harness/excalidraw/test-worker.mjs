/**
 * Headless Node.js end-to-end test suite for Excalidraw trusted-worker:
 *  - Manifest schema & tool-name constraints
 *  - Board store CRUD, workspace .excalidraw scanning, path traversal guards
 *  - Semantic summarizer (nodes, bound labels, directed edges, Mermaid source)
 *  - @draw mention provider (search + resolve)
 *  - All 6 controlled AI tools (board_list, board_read, board_open, draw_mermaid, draw_diagram, board_delete)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.resolve(HERE, "..", "..", "excalidraw");
const SCHEMA_PATH = path.resolve(HERE, "..", "..", "schemas", "mcode-plugin.v1.schema.json");
const BUILD = process.env.EXCALI_BUILD_DIR || path.join(os.tmpdir(), "excalidraw-build");
const TEST_ROOT = path.join(BUILD, "worker-test-" + Date.now());
const DATA_DIR = path.join(TEST_ROOT, "private-data");
const PROJ_DIR = path.join(TEST_ROOT, "demo-project");

let passed = 0;
let failed = 0;
function ok(cond, label, extra) {
  if (cond) {
    passed++;
    console.log("  ✓", label);
  } else {
    failed++;
    console.log("  ✗", label, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : "");
  }
}

async function main() {
  fs.mkdirSync(path.join(PROJ_DIR, "docs"), { recursive: true });
  fs.mkdirSync(path.join(PROJ_DIR, "node_modules", "ignored"), { recursive: true });

  // Seed one workspace .excalidraw file (and one in node_modules that must be skipped)
  const wsSample = {
    type: "excalidraw",
    version: 2,
    elements: [
      { id: "r1", type: "rectangle", x: 10, y: 10, width: 160, height: 60, isDeleted: false },
      { id: "t1", type: "text", x: 20, y: 20, width: 100, height: 24, text: "网关服务", containerId: "r1", isDeleted: false },
      { id: "r2", type: "rectangle", x: 260, y: 10, width: 160, height: 60, isDeleted: false },
      { id: "t2", type: "text", x: 270, y: 20, width: 100, height: 24, text: "用户服务", containerId: "r2", isDeleted: false },
      {
        id: "a1",
        type: "arrow",
        x: 170,
        y: 40,
        width: 90,
        height: 0,
        startBinding: { elementId: "r1" },
        endBinding: { elementId: "r2" },
        isDeleted: false,
      },
      { id: "at1", type: "text", x: 190, y: 25, width: 50, height: 20, text: "JWT鉴权", containerId: "a1", isDeleted: false },
    ],
    appState: { viewBackgroundColor: "#ffffff" },
    files: {},
  };
  fs.writeFileSync(path.join(PROJ_DIR, "docs", "system.excalidraw"), JSON.stringify(wsSample, null, 2));
  fs.writeFileSync(path.join(PROJ_DIR, "node_modules", "ignored", "skip.excalidraw"), JSON.stringify(wsSample));

  console.log("\n[worker-test] 1. Manifest schema & MCP tool naming");
  const Ajv2020 =
    require(path.join(BUILD, "node_modules", "ajv", "dist", "2020.js")).default ||
    require(path.join(BUILD, "node_modules", "ajv", "dist", "2020.js"));
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf8"));
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, "mcode-plugin.json"), "utf8"));
  const validate = ajv.compile(schema);
  ok(validate(manifest), "mcode-plugin.json passes JSON Schema validation", validate.errors);
  ok(manifest.execution === "trusted-worker" && manifest.main === "worker.mjs", "manifest configured as trusted-worker");

  // Activate real worker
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
  const emitted = [];
  const reveals = [];
  const tools = new Map();
  let mentionProvider = null;
  let disposeFn = null;

  const bridge = {
    panels: {
      handle: (m, fn) => {
        handlers.set(m, fn);
        return { dispose() {} };
      },
      on: () => ({ dispose() {} }),
      emit: (ev, payload) => emitted.push({ ev, payload }),
      reveal: async (panelId, opts) => reveals.push({ panelId, opts }),
    },
    mentions: {
      register: (id, provider) => {
        if (id === "draw") mentionProvider = provider;
        return { dispose() {} };
      },
    },
    tools: {
      register: (def, fn) => {
        tools.set(def.name, { def, fn });
        return { dispose() {} };
      },
    },
    host: {
      call: async (method, params) => {
        if (method === "settings.get") return { values: settings };
        if (method === "storage.get") return { value: kv.has(params.key) ? kv.get(params.key) : null };
        if (method === "storage.set") {
          kv.set(params.key, params.value);
          return {};
        }
        if (method === "project.list") {
          return { projects: [{ id: "proj1", name: "demo-project", path: PROJ_DIR }] };
        }
        throw new Error("unsupported host method: " + method);
      },
    },
    log: { info: () => {}, warn: (m) => console.log("  [warn]", m), error: (m) => console.log("  [err]", m) },
    onDispose: (fn) => {
      disposeFn = fn;
    },
  };

  const workerMod = await import("file:///" + path.join(PLUGIN_DIR, "worker.mjs").split(path.sep).join("/"));
  await workerMod.activate(bridge);

  ok(Boolean(mentionProvider), "@draw mention provider registered");
  ok(tools.size === 6, `registered 6 AI tools (${[...tools.keys()].join(", ")})`);
  for (const [name, { def }] of tools.entries()) {
    const full = `plugin_excalidraw_${name}`;
    ok(/^[a-z][a-z0-9_]{1,47}$/.test(full), `tool full name valid & <= 48 chars: ${full} (${full.length})`);
    ok(def.riskLevel === "readonly" || def.riskLevel === "write", `tool ${name} has valid riskLevel (${def.riskLevel})`);
  }

  console.log("\n[worker-test] 2. Bootstrap, workspace scan & private board CRUD");
  const boot = await handlers.get("app.bootstrap")();
  ok(typeof boot.bootId === "string" && boot.bootId.startsWith("boot_"), "bootstrap returns WORKER_BOOT_ID");
  ok(boot.boards.some((b) => b.source === "private"), "auto-creates default private board");
  const wsBoard = boot.boards.find((b) => b.source === "workspace");
  ok(Boolean(wsBoard) && wsBoard.relativePath === "docs/system.excalidraw", "scanned workspace docs/system.excalidraw");
  ok(!boot.boards.some((b) => (b.relativePath || "").includes("node_modules")), "skipped node_modules during workspace scan");

  const hb = await handlers.get("ui.heartbeat")();
  ok(hb.ok && hb.bootId === boot.bootId, "ui.heartbeat echoes bootId");

  const created = await handlers.get("boards.create")({ title: "产品架构" });
  ok(created.board.meta.title === "产品架构", "boards.create created private board");
  const renamed = await handlers.get("boards.rename")({ boardId: created.board.meta.id, title: "核心系统架构" });
  ok(renamed.meta.title === "核心系统架构", "boards.rename updated title");

  // Path traversal guard
  let traversalBlocked = false;
  try {
    await handlers.get("boards.create")({ title: "evil", workspacePath: "../../outside.excalidraw", projectId: "proj1" });
  } catch {
    traversalBlocked = true;
  }
  ok(traversalBlocked, "path traversal outside workspace project rejected");

  console.log("\n[worker-test] 3. @draw mention search & semantic resolve");
  const cands = await mentionProvider.search("", { limit: 15 });
  ok(cands.length >= 3 && cands[0].id === "__overview__", "mention search returns overview + private + workspace boards");
  const ov = await mentionProvider.resolve("__overview__");
  ok(ov.contextText.includes("核心系统架构") && ov.suggestedTools.includes("plugin_excalidraw_draw_mermaid"), "overview resolve lists boards & suggestedTools");

  const wsResolved = await mentionProvider.resolve(wsBoard.id);
  ok(wsResolved.contextText.includes("网关服务") && wsResolved.contextText.includes("用户服务"), "workspace board resolve extracts container labels");
  ok(wsResolved.contextText.includes("网关服务 --[JWT鉴权]--> 用户服务"), "workspace board resolve reconstructs labeled directed arrow", wsResolved.contextText);

  console.log("\n[worker-test] 4. AI tools: draw_diagram, board_read, board_list, draw_mermaid, board_open, board_delete");
  const diagRes = await tools.get("draw_diagram").fn({
    title: "订单微服务",
    layout: "LR",
    showHeading: true,
    nodes: [
      { id: "ui", label: "前端 Web", color: "blue" },
      { id: "gw", label: "API 网关", color: "purple" },
      { id: "ord", label: "订单服务", color: "green" },
      { id: "db", label: "MySQL", type: "ellipse", color: "amber" },
    ],
    edges: [
      { from: "ui", to: "gw", label: "HTTPS" },
      { from: "gw", to: "ord", label: "gRPC" },
      { from: "ord", to: "db", label: "SQL", dashed: true },
    ],
  });
  const diagObj = JSON.parse(diagRes.content);
  ok(diagObj.ok && diagObj.nodesCreated === 4 && diagObj.edgesCreated === 3 && diagObj.totalElements >= 12, "draw_diagram generated full Excalidraw scene in pure Node", diagObj);
  ok(reveals.length >= 1, "draw_diagram triggered auto-reveal");

  // Append a node to the same diagram
  const appendRes = await tools.get("draw_diagram").fn({
    boardId: diagObj.board.id,
    mode: "append",
    nodes: [{ id: "mq", label: "Kafka 队列", color: "teal" }],
    edges: [],
  });
  const appendObj = JSON.parse(appendRes.content);
  ok(appendObj.ok && appendObj.totalElements > diagObj.totalElements, "draw_diagram append mode preserved & added elements");

  // Read semantic summary back via board_read
  const readRes = await tools.get("board_read").fn({ board: "订单微服务" });
  const readObj = JSON.parse(readRes.content);
  ok(readObj.summaryMarkdown.includes("前端 Web --[HTTPS]--> API 网关") && readObj.summaryMarkdown.includes("Kafka 队列"), "board_read extracts newly drawn nodes & edges");

  // Export private board to workspace
  const expRes = await handlers.get("boards.exportToWorkspace")({
    boardId: diagObj.board.id,
    projectId: "proj1",
    relativePath: "docs/order-arch.excalidraw",
  });
  ok(fs.existsSync(path.join(PROJ_DIR, "docs", "order-arch.excalidraw")), "boards.exportToWorkspace wrote .excalidraw file to project");

  // board_list with filters
  const wsListRes = JSON.parse((await tools.get("board_list").fn({ source: "workspace" })).content);
  ok(wsListRes.total === 2, `board_list(workspace) found 2 files (${wsListRes.total})`);

  // draw_mermaid with panel closed -> pendingRender
  const mmdClosed = JSON.parse(
    (
      await tools.get("draw_mermaid").fn(
        { title: "登录流程", mermaid: "flowchart LR\n  A[登录] --> B[校验]" },
        { signal: AbortSignal.timeout(800) },
      )
    ).content,
  );
  ok(mmdClosed.ok && mmdClosed.pendingRender === true, "draw_mermaid with closed panel saves pendingMermaid cleanly");
  const pendingDoc = await handlers.get("boards.get")({ boardId: mmdClosed.board.id });
  ok(pendingDoc.meta.pendingMermaid.includes("A[登录] --> B[校验]"), "pendingMermaid persisted on disk for next panel open");

  // draw_mermaid with simulated live panel ack
  const liveAckEmitsBefore = emitted.length;
  const mmdLivePromise = tools.get("draw_mermaid").fn({ title: "实时图", mermaid: "flowchart TD\n  X --> Y" });
  await new Promise((r) => setTimeout(r, 50));
  const renderEv = emitted.slice(liveAckEmitsBefore).find((e) => e.ev === "boards.renderMermaid");
  ok(Boolean(renderEv), "draw_mermaid emitted boards.renderMermaid to panel");
  await handlers.get("boards.mermaidAck")({ requestId: renderEv.payload.requestId, ok: true, elementCount: 7 });
  const mmdLive = JSON.parse((await mmdLivePromise).content);
  ok(mmdLive.ok && mmdLive.renderedInWhiteboard === true, "draw_mermaid resolves synchronously when panel sends mermaidAck");

  // draw_mermaid with syntax error ack -> returns isError: true
  const errEmitsBefore = emitted.length;
  const mmdErrPromise = tools.get("draw_mermaid").fn({ title: "坏语法", mermaid: "not valid mermaid @@" });
  await new Promise((r) => setTimeout(r, 50));
  const errEv = emitted.slice(errEmitsBefore).find((e) => e.ev === "boards.renderMermaid");
  await handlers.get("boards.mermaidAck")({ requestId: errEv.payload.requestId, ok: false, error: "Syntax error in text" });
  const mmdErr = await mmdErrPromise;
  ok(mmdErr.isError === true && mmdErr.content.includes("Syntax error"), "draw_mermaid surfaces Mermaid parse error back to AI");

  // board_open
  const openRes = JSON.parse((await tools.get("board_open").fn({ board: "订单微服务" })).content);
  ok(openRes.ok && openRes.openedBoard.id === diagObj.board.id, "board_open selects board and reveals whiteboard");

  // board_delete: refuses workspace file, allows private board
  const delWs = await tools.get("board_delete").fn({ boardId: wsBoard.id });
  ok(delWs.isError === true, "board_delete refuses to delete workspace .excalidraw file");
  const delPriv = JSON.parse((await tools.get("board_delete").fn({ boardId: created.board.meta.id })).content);
  ok(delPriv.ok && delPriv.deleted.id === created.board.meta.id, "board_delete deletes private board");

  disposeFn?.();
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
  console.log(`\n========== WORKER TEST RESULT: ${passed} passed, ${failed} failed ==========`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("[worker-test] FATAL:", err);
  process.exit(1);
});
