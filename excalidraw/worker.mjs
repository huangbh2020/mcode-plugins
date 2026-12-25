/**
 * Mcode Excalidraw AI Whiteboard — Trusted Worker Entry.
 *
 * Manages:
 *  - Private & workspace .excalidraw board library (`boards-store.mjs`)
 *  - Panel RPC (`app.bootstrap`, `boards.*`, `ui.heartbeat`)
 *  - `@draw` chat mention & 6 controlled AI tools (`boards-ai.mjs`)
 */
import { createBoardStore } from "./boards-store.mjs";
import { registerBoardsAi } from "./boards-ai.mjs";

const WORKER_BOOT_ID = `boot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export async function activate(bridge) {
  let cachedSettings = {};
  let activeBoardId = "";
  const pendingMermaidAcks = new Map(); // requestId -> { resolve, timer }

  async function refreshSettings() {
    try {
      const res = await bridge.host.call("settings.get");
      cachedSettings = res?.values || {};
    } catch (err) {
      bridge.log.warn(`settings.get failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return cachedSettings;
  }

  async function listProjects() {
    try {
      const res = await bridge.host.call("project.list");
      return Array.isArray(res?.projects) ? res.projects : [];
    } catch {
      return [];
    }
  }

  await refreshSettings();

  const store = createBoardStore({
    getDataDir: () => cachedSettings.defaultStorageDir || "",
    listProjects,
    shouldScanWorkspace: () => cachedSettings.scanWorkspaceFiles !== false,
    log: bridge.log,
  });

  // Restore last active board id from host KV if available
  try {
    const savedActive = await bridge.host.call("storage.get", { key: "activeBoardId" });
    if (typeof savedActive?.value === "string") {
      activeBoardId = savedActive.value;
    }
  } catch {
    /* optional */
  }

  function setActiveBoardId(id) {
    activeBoardId = String(id || "");
    bridge.host.call("storage.set", { key: "activeBoardId", value: activeBoardId }).catch(() => {});
  }

  function waitForMermaidAck(requestId, timeoutMs = 4000, signal = null) {
    return new Promise((resolve) => {
      const finish = (val) => {
        const entry = pendingMermaidAcks.get(requestId);
        if (entry) {
          clearTimeout(entry.timer);
          pendingMermaidAcks.delete(requestId);
        }
        resolve(val);
      };
      const timer = setTimeout(() => finish(null), timeoutMs);
      pendingMermaidAcks.set(requestId, { resolve: finish, timer });
      if (signal) {
        if (signal.aborted) finish(null);
        else signal.addEventListener("abort", () => finish(null), { once: true });
      }
    });
  }

  async function revealWhiteboard() {
    try {
      await bridge.panels.reveal("whiteboard", { placement: "mainTab" });
    } catch (err) {
      bridge.log.warn(`panels.reveal failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ==================== Panel RPC Handlers ====================

  bridge.panels.handle("app.bootstrap", async () => {
    await refreshSettings();
    const [boards, projects] = await Promise.all([store.listBoards({ rescanWorkspace: true }), listProjects()]);
    if (!activeBoardId || !boards.some((b) => b.id === activeBoardId)) {
      activeBoardId = boards[0]?.id || "";
    }
    let activeBoard = null;
    if (activeBoardId) {
      try {
        activeBoard = await store.getBoard(activeBoardId);
      } catch {
        activeBoardId = boards[0]?.id || "";
        if (activeBoardId) activeBoard = await store.getBoard(activeBoardId);
      }
    }
    return {
      bootId: WORKER_BOOT_ID,
      storageDir: store.resolveBaseDir(),
      settings: cachedSettings,
      projects,
      boards,
      activeBoardId,
      activeBoard,
    };
  });

  bridge.panels.handle("ui.heartbeat", async () => ({
    ok: true,
    bootId: WORKER_BOOT_ID,
    activeBoardId,
  }));

  bridge.panels.handle("ui.setActiveBoard", async (params) => {
    const id = String(params?.boardId || "").trim();
    if (id) setActiveBoardId(id);
    return { ok: true, activeBoardId };
  });

  bridge.panels.handle("boards.list", async (params) => {
    await refreshSettings();
    const rescanWorkspace = params?.rescanWorkspace !== false;
    const boards = await store.listBoards({ rescanWorkspace });
    return { boards, activeBoardId };
  });

  bridge.panels.handle("boards.get", async (params) => {
    const id = String(params?.boardId || "").trim();
    if (!id) throw new Error("boardId is required");
    const board = await store.getBoard(id);
    setActiveBoardId(id);
    return board;
  });

  bridge.panels.handle("boards.create", async (params) => {
    const created = await store.createBoard({
      title: params?.title || "新画板",
      scene: params?.scene || null,
      sourceMermaid: params?.sourceMermaid || "",
      workspacePath: params?.workspacePath || "",
      projectId: params?.projectId || "",
    });
    setActiveBoardId(created.meta.id);
    const boards = await store.listBoards({ rescanWorkspace: false });
    return { board: created, boards };
  });

  bridge.panels.handle("boards.save", async (params) => {
    const id = String(params?.boardId || "").trim();
    if (!id) throw new Error("boardId is required");
    const saved = await store.saveBoard(id, {
      scene: params?.scene,
      title: params?.title,
      sourceMermaid: params?.sourceMermaid,
      pendingMermaid: params?.pendingMermaid,
    });
    const boards = await store.listBoards({ rescanWorkspace: false });
    return { meta: saved.meta, boards };
  });

  bridge.panels.handle("boards.rename", async (params) => {
    const id = String(params?.boardId || "").trim();
    const title = String(params?.title || "").trim();
    const meta = await store.renameBoard(id, title);
    const boards = await store.listBoards({ rescanWorkspace: false });
    bridge.panels.emit("boards.changed", { boards, activeBoardId });
    return { meta, boards };
  });

  bridge.panels.handle("boards.delete", async (params) => {
    const id = String(params?.boardId || "").trim();
    const removed = await store.deleteBoard(id);
    const boards = await store.listBoards({ rescanWorkspace: false });
    if (activeBoardId === id) {
      setActiveBoardId(boards[0]?.id || "");
    }
    bridge.panels.emit("boards.changed", { boards, activeBoardId });
    return { removed, boards, activeBoardId };
  });

  bridge.panels.handle("boards.exportToWorkspace", async (params) => {
    const id = String(params?.boardId || "").trim();
    const exported = await store.exportBoardToWorkspace(id, {
      projectId: params?.projectId || "",
      relativePath: params?.relativePath || "",
    });
    const boards = await store.listBoards({ rescanWorkspace: false });
    bridge.panels.emit("boards.changed", { boards, activeBoardId });
    return { board: exported, boards };
  });

  bridge.panels.handle("boards.mermaidAck", async (params) => {
    const reqId = String(params?.requestId || "");
    const entry = pendingMermaidAcks.get(reqId);
    if (entry) {
      entry.resolve({
        ok: Boolean(params?.ok),
        elementCount: params?.elementCount || 0,
        error: params?.error || "",
      });
    }
    return { ok: true };
  });

  // ==================== @draw Mention & AI Tools ====================
  registerBoardsAi({
    bridge,
    store,
    getSettings: refreshSettings,
    getActiveBoardId: () => activeBoardId,
    setActiveBoardId,
    emitPanel: (ev, payload) => bridge.panels.emit(ev, payload),
    revealWhiteboard,
    waitForMermaidAck,
  });

  bridge.onDispose(() => {
    for (const entry of pendingMermaidAcks.values()) {
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    pendingMermaidAcks.clear();
  });

  bridge.log.info(`Excalidraw worker activated (${WORKER_BOOT_ID}, dir=${store.resolveBaseDir()})`);
}
