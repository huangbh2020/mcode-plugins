/// <reference path="../schemas/plugin-types.d.ts" />
import {
  React,
  createRoot,
  Excalidraw,
  MainMenu,
  WelcomeScreen,
  exportToBlob,
  exportToSvg,
  serializeAsJSON,
  restore,
  convertToExcalidrawElements,
  parseMermaidToExcalidraw,
} from "./vendor/excalidraw.js";

const UI_STATE_KEY = "mcode.excalidraw.uiState.v1";

interface BoardSummary {
  id: string;
  title: string;
  source: "private" | "workspace";
  projectId?: string;
  projectName?: string;
  relativePath?: string;
  filePath?: string;
  createdAt?: number;
  updatedAt?: number;
  elementCount?: number | null;
  sourceMermaid?: string;
  pendingMermaid?: string;
  hasMermaid?: boolean;
  hasPendingMermaid?: boolean;
}

interface BoardDocument {
  meta: BoardSummary;
  scene: SavedScene;
}

interface SavedScene {
  type?: string;
  version?: number;
  elements?: any[];
  appState?: Record<string, any>;
  files?: Record<string, any>;
  customData?: Record<string, any>;
}

interface ProjectInfo {
  id: string;
  name: string;
  path: string;
}

const mode = document.documentElement.dataset.mode === "editor" ? "editor" : "panel";

const MERMAID_TEMPLATES: { id: string; labelZh: string; labelEn: string; code: string }[] = [
  {
    id: "flow",
    labelZh: "流程图",
    labelEn: "Flowchart",
    code: `flowchart LR
  A[用户输入需求] --> B{Mcode AI 规划}
  B -->|生成 Mermaid| C[Excalidraw 画布]
  C --> D[手动微调布局]
  D --> E[导出 PNG / SVG]`,
  },
  {
    id: "seq",
    labelZh: "时序图",
    labelEn: "Sequence",
    code: `sequenceDiagram
  participant U as 用户
  participant C as Web 客户端
  participant S as API 网关
  participant D as 数据库
  U->>C: 提交订单
  C->>S: POST /orders
  S->>D: 写入订单记录
  D-->>S: 返回订单号
  S-->>C: 201 Created`,
  },
  {
    id: "arch",
    labelZh: "分层架构",
    labelEn: "Architecture",
    code: `flowchart TD
  subgraph 接入层
    GW[API 网关]
  end
  subgraph 服务层
    Auth[认证服务]
    Order[订单服务]
    Pay[支付服务]
  end
  subgraph 存储层
    PG[(PostgreSQL)]
    RD[(Redis)]
  end
  GW --> Auth & Order
  Order --> Pay
  Order --> PG
  Auth --> RD`,
  },
  {
    id: "class",
    labelZh: "类图",
    labelEn: "Class",
    code: `classDiagram
  class User {
    +String id
    +String name
    +login()
  }
  class Order {
    +String orderId
    +Decimal amount
    +pay()
  }
  User "1" --> "*" Order : creates`,
  },
];

let toastTimer: ReturnType<typeof setTimeout> | null = null;
function showToast(msg: string): void {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

function normalizeSceneForCanvas(raw: SavedScene | null | undefined, gridDefault: boolean): SavedScene {
  const base = raw && typeof raw === "object" ? raw : {};
  try {
    const restored = restore(
      {
        elements: Array.isArray(base.elements) ? base.elements : [],
        appState: base.appState && typeof base.appState === "object" ? base.appState : {},
        files: base.files && typeof base.files === "object" ? base.files : {},
      },
      null,
      null,
    );
    const cleanAppState: Record<string, any> = { ...(restored.appState || {}) };
    delete cleanAppState.collaborators;
    delete cleanAppState.theme;
    if (cleanAppState.gridModeEnabled === undefined) {
      cleanAppState.gridModeEnabled = gridDefault;
    }
    return {
      elements: restored.elements || [],
      appState: cleanAppState,
      files: restored.files || {},
      ...(base.customData ? { customData: base.customData } : {}),
    };
  } catch {
    return { elements: [], appState: { gridModeEnabled: gridDefault }, files: {} };
  }
}

function parseSceneJson(raw: string | null | undefined, gridDefault: boolean): SavedScene {
  if (!raw || !raw.trim()) return { elements: [], appState: { gridModeEnabled: gridDefault }, files: {} };
  try {
    return normalizeSceneForCanvas(JSON.parse(raw), gridDefault);
  } catch (err) {
    window.mcode?.log?.warn?.(`Failed to parse scene JSON: ${err instanceof Error ? err.message : String(err)}`);
    return { elements: [], appState: { gridModeEnabled: gridDefault }, files: {} };
  }
}

function extractMermaidCode(raw: string): string {
  const s = String(raw || "").trim();
  const fenced = /```(?:mermaid)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(s);
  if (fenced) return fenced[1].trim();
  return s.replace(/^```(?:mermaid)?\s*/i, "").replace(/```\s*$/, "").trim();
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatShortTime(ts?: number, isZh = true): string {
  if (!ts) return "";
  const diff = Date.now() - ts;
  if (diff < 60_000) return isZh ? "刚刚" : "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}${isZh ? "分钟前" : "m ago"}`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}${isZh ? "小时前" : "h ago"}`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function offsetElementsForAppend(existing: readonly any[], incoming: any[]): any[] {
  const live = existing.filter((e) => e && !e.isDeleted);
  if (live.length === 0 || incoming.length === 0) return [...live, ...incoming];
  let maxY = -Infinity;
  for (const el of live) {
    const b = (el.y || 0) + Math.abs(el.height || 0);
    if (b > maxY) maxY = b;
  }
  let minY = Infinity;
  for (const el of incoming) {
    if ((el.y || 0) < minY) minY = el.y || 0;
  }
  const dy = (Number.isFinite(maxY) ? maxY + 120 : 120) - (Number.isFinite(minY) ? minY : 0);
  const shifted = incoming.map((el) => ({ ...el, y: (el.y || 0) + dy }));
  return [...live, ...shifted];
}

function loadUiState(): { sidebarOpen?: boolean; search?: string } {
  try {
    const raw = localStorage.getItem(UI_STATE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

function saveUiState(next: { sidebarOpen: boolean; search: string }): void {
  try {
    localStorage.setItem(UI_STATE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

async function boot(): Promise<void> {
  const mcode = window.mcode;
  let colorScheme: "light" | "dark" = "dark";
  let locale: "zh" | "en" = "zh";
  let placement: "sidebar" | "mainTab" = "mainTab";
  let gridModeEnabled = false;
  let exportWithBackground = true;

  try {
    const ctx = await mcode.host.call<{
      colorScheme?: "light" | "dark";
      locale?: "zh" | "en";
      placement?: "sidebar" | "mainTab";
    }>("app.readContext");
    if (ctx?.colorScheme === "light" || ctx?.colorScheme === "dark") colorScheme = ctx.colorScheme;
    if (ctx?.locale === "zh" || ctx?.locale === "en") locale = ctx.locale;
    if (ctx?.placement === "sidebar" || ctx?.placement === "mainTab") placement = ctx.placement;
  } catch (err) {
    mcode?.log?.warn?.(`app.readContext failed: ${String(err)}`);
  }

  try {
    const settings = await mcode.settings.get();
    if (typeof settings?.gridModeEnabled === "boolean") gridModeEnabled = settings.gridModeEnabled;
    if (typeof settings?.exportWithBackground === "boolean") exportWithBackground = settings.exportWithBackground;
  } catch {
    /* optional */
  }

  document.documentElement.dataset.theme = colorScheme;
  document.documentElement.lang = locale;
  const isZh = locale === "zh";

  // Bootstrap real state before first render (zero empty-state flash per PLUGIN_SPEC.md #6)
  let initBoards: BoardSummary[] = [];
  let initProjects: ProjectInfo[] = [];
  let initActiveBoard: BoardDocument | null = null;
  let initScene: SavedScene = { elements: [], appState: { gridModeEnabled }, files: {} };
  let readOnly = false;
  let editorSession: ReturnType<typeof window.mcode.editor.session<string>> | null = null;
  let onExternalEditorChange: ((raw: string) => void) | null = null;

  if (mode === "editor" && mcode?.editor?.session) {
    editorSession = mcode.editor.session<string>({
      debounceMs: 300,
      onExternalChange: (raw) => onExternalEditorChange?.(raw),
    });
    const opened = await editorSession.open();
    readOnly = Boolean(opened.readOnly);
    initScene = parseSceneJson(opened.value, gridModeEnabled);
  } else if (mcode?.plugin?.request) {
    const bootData = await mcode.plugin.request<{
      bootId: string;
      boards: BoardSummary[];
      projects: ProjectInfo[];
      activeBoardId: string;
      activeBoard: BoardDocument | null;
      settings?: Record<string, any>;
    }>("app.bootstrap");
    initBoards = bootData?.boards || [];
    initProjects = bootData?.projects || [];
    initActiveBoard = bootData?.activeBoard || null;
    if (initActiveBoard?.scene) {
      initScene = normalizeSceneForCanvas(initActiveBoard.scene, gridModeEnabled);
    }
  }

  const savedUi = loadUiState();
  const initialNarrow = placement === "sidebar" || window.innerWidth < 760;
  const initialSidebarOpen =
    mode === "panel" ? (typeof savedUi.sidebarOpen === "boolean" ? savedUi.sidebarOpen : !initialNarrow) : false;

  function WorkbenchApp() {
    const [theme, setTheme] = React.useState<"light" | "dark">(colorScheme);
    const [api, setApi] = React.useState<any>(null);
    const [boards, setBoards] = React.useState<BoardSummary[]>(initBoards);
    const [projects, setProjects] = React.useState<ProjectInfo[]>(initProjects);
    const [activeMeta, setActiveMeta] = React.useState<BoardSummary | null>(initActiveBoard?.meta || null);
    const [sidebarOpen, setSidebarOpen] = React.useState<boolean>(initialSidebarOpen);
    const [narrow, setNarrow] = React.useState<boolean>(initialNarrow);
    const [search, setSearch] = React.useState<string>(savedUi.search || "");

    // Modals
    const [modal, setModal] = React.useState<
      | null
      | { kind: "mermaid"; code: string; applyMode: "replace" | "append"; error: string }
      | { kind: "ai"; prompt: string; applyMode: "replace" | "append"; generatedMermaid: string; busy: boolean; error: string }
      | { kind: "create"; title: string; target: "private" | "workspace"; projectId: string; relPath: string; error: string }
      | { kind: "rename"; boardId: string; title: string; error: string }
      | { kind: "exportWs"; boardId: string; projectId: string; relPath: string; error: string }
    >(null);

    const apiRef = React.useRef<any>(null);
    const activeMetaRef = React.useRef<BoardSummary | null>(activeMeta);
    activeMetaRef.current = activeMeta;

    const suppressChangeRef = React.useRef<boolean>(false);
    const suppressTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastSavedJsonRef = React.useRef<string>("");
    const saveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const uiRestoringRef = React.useRef<boolean>(true);
    const pendingMermaidHandledRef = React.useRef<string>("");

    const cancelPendingDebounceSave = React.useCallback(() => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    }, []);

    const suppressChangesBriefly = React.useCallback((ms = 180) => {
      suppressChangeRef.current = true;
      if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = setTimeout(() => {
        suppressTimerRef.current = null;
        suppressChangeRef.current = false;
      }, ms);
    }, []);

    // Responsive narrow detection
    React.useEffect(() => {
      const onResize = () => setNarrow(placement === "sidebar" || window.innerWidth < 760);
      window.addEventListener("resize", onResize);
      return () => window.removeEventListener("resize", onResize);
    }, []);

    // Persist UI state (guarded during initial restore)
    React.useEffect(() => {
      if (uiRestoringRef.current) {
        uiRestoringRef.current = false;
        return;
      }
      if (mode === "panel") {
        saveUiState({ sidebarOpen, search });
      }
    }, [sidebarOpen, search]);

    // Theme subscription
    React.useEffect(() => {
      const sub = mcode?.on?.("theme.changed", ({ colorScheme: next }: { colorScheme: "light" | "dark" }) => {
        if (next === "light" || next === "dark") {
          document.documentElement.dataset.theme = next;
          setTheme(next);
        }
      });
      return () => sub?.dispose?.();
    }, []);

    // Project list live updates
    React.useEffect(() => {
      if (mode !== "panel") return;
      const sub = mcode?.on?.("project.changed", ({ projects: nextProjects }: { projects: ProjectInfo[] }) => {
        if (Array.isArray(nextProjects)) setProjects(nextProjects);
        mcode.plugin
          .request<{ boards: BoardSummary[] }>("boards.list", { rescanWorkspace: true })
          .then((res) => {
            if (res?.boards) setBoards(res.boards);
          })
          .catch(() => {});
      });
      return () => sub?.dispose?.();
    }, []);

    // Lightweight 30s heartbeat per PLUGIN_SPEC.md #6
    React.useEffect(() => {
      if (mode !== "panel" || !mcode?.plugin?.request) return;
      const id = setInterval(() => {
        mcode.plugin.request("ui.heartbeat").catch(() => {});
      }, 30_000);
      return () => clearInterval(id);
    }, []);

    // Apply a scene onto Excalidraw without echoing back an immediate save loop
    const applySceneToCanvas = React.useCallback(
      (scene: SavedScene, fit = true) => {
        const inst = apiRef.current;
        if (!inst) return;
        cancelPendingDebounceSave();
        const norm = normalizeSceneForCanvas(scene, gridModeEnabled);
        suppressChangesBriefly(180);
        inst.updateScene({
          elements: norm.elements || [],
          appState: norm.appState || {},
        });
        if (norm.files && Object.keys(norm.files).length > 0) {
          inst.addFiles(Object.values(norm.files));
        }
        lastSavedJsonRef.current = serializeAsJSON(norm.elements || [], norm.appState || {}, norm.files || {}, "local");
        if (fit && norm.elements && norm.elements.length > 0) {
          requestAnimationFrame(() => {
            try {
              inst.scrollToContent(norm.elements, { fitToContent: true });
            } catch {
              /* ignore */
            }
          });
        }
      },
      [cancelPendingDebounceSave, suppressChangesBriefly],
    );

    // Save current canvas state to worker (panel mode) or editor session (editor mode)
    const persistSceneNow = React.useCallback(
      async (
        elements: readonly any[],
        appState: Record<string, any>,
        files: Record<string, any>,
        extra?: { sourceMermaid?: string; pendingMermaid?: string; boardIdOverride?: string },
      ) => {
        if (readOnly) return;
        cancelPendingDebounceSave();
        const json = serializeAsJSON(elements, appState, files, "local");
        const hasMetaOverride = extra && (typeof extra.sourceMermaid === "string" || typeof extra.pendingMermaid === "string");
        if (!hasMetaOverride && json === lastSavedJsonRef.current) return;
        lastSavedJsonRef.current = json;

        if (mode === "editor" && editorSession) {
          editorSession.edit(json);
          return;
        }
        const targetId = extra?.boardIdOverride || activeMetaRef.current?.id;
        if (!targetId || !mcode?.plugin?.request) return;
        try {
          const sceneObj = JSON.parse(json);
          if (extra?.sourceMermaid) {
            sceneObj.customData = { ...(sceneObj.customData || {}), mermaid: extra.sourceMermaid };
          } else if (activeMetaRef.current?.sourceMermaid) {
            sceneObj.customData = { ...(sceneObj.customData || {}), mermaid: activeMetaRef.current.sourceMermaid };
          }
          const res = await mcode.plugin.request<{ meta: BoardSummary; boards: BoardSummary[] }>("boards.save", {
            boardId: targetId,
            scene: sceneObj,
            ...(typeof extra?.sourceMermaid === "string" ? { sourceMermaid: extra.sourceMermaid } : {}),
            ...(typeof extra?.pendingMermaid === "string" ? { pendingMermaid: extra.pendingMermaid } : {}),
          });
          if (res?.boards) setBoards(res.boards);
          if (res?.meta && activeMetaRef.current?.id === res.meta.id) {
            setActiveMeta(res.meta);
          }
        } catch (err) {
          mcode?.log?.warn?.(`boards.save failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
      [],
    );

    const schedulePersist = React.useCallback(
      (elements: readonly any[], appState: Record<string, any>, files: Record<string, any>) => {
        if (suppressChangeRef.current || readOnly) return;
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        saveTimerRef.current = setTimeout(() => {
          saveTimerRef.current = null;
          persistSceneNow(elements, appState, files).catch(() => {});
        }, 220);
      },
      [persistSceneNow],
    );

    const flushPendingSave = React.useCallback(async () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const inst = apiRef.current;
      if (!inst || readOnly) return;
      try {
        await persistSceneNow(inst.getSceneElements(), inst.getAppState(), inst.getFiles());
        await editorSession?.flush?.();
      } catch {
        /* ignore */
      }
    }, [persistSceneNow]);

    // Flush on visibility change / blur / pagehide (PLUGIN_SPEC.md #6)
    React.useEffect(() => {
      const onHide = () => {
        flushPendingSave().catch(() => {});
      };
      const onVis = () => {
        if (document.visibilityState === "hidden") onHide();
      };
      window.addEventListener("visibilitychange", onVis);
      window.addEventListener("pagehide", onHide);
      window.addEventListener("blur", onHide);
      return () => {
        window.removeEventListener("visibilitychange", onVis);
        window.removeEventListener("pagehide", onHide);
        window.removeEventListener("blur", onHide);
      };
    }, [flushPendingSave]);

    // Convert Mermaid code into real Excalidraw elements, render on canvas, and persist
    const renderMermaidIntoCanvas = React.useCallback(
      async (
        mermaidCode: string,
        applyMode: "replace" | "append" = "replace",
        opts?: { boardIdOverride?: string; silent?: boolean },
      ): Promise<number> => {
        const inst = apiRef.current;
        if (!inst) throw new Error("Excalidraw canvas not ready");
        const clean = extractMermaidCode(mermaidCode);
        if (!clean) throw new Error(isZh ? "Mermaid 代码不能为空" : "Mermaid code is empty");
        const { elements: skeletons, files } = await parseMermaidToExcalidraw(clean);
        const converted = convertToExcalidrawElements(skeletons);
        const nextElements =
          applyMode === "append" ? offsetElementsForAppend(inst.getSceneElements(), converted) : converted;

        cancelPendingDebounceSave();
        suppressChangesBriefly(220);
        inst.updateScene({ elements: nextElements });
        if (files && Object.keys(files).length > 0) {
          inst.addFiles(Object.values(files));
        }
        requestAnimationFrame(() => {
          try {
            inst.scrollToContent(nextElements, { fitToContent: true });
          } catch {
            /* ignore */
          }
        });

        await persistSceneNow(nextElements, inst.getAppState(), inst.getFiles(), {
          sourceMermaid: clean,
          pendingMermaid: "",
          boardIdOverride: opts?.boardIdOverride,
        });
        if (!opts?.silent) {
          showToast(isZh ? `已生成 ${converted.length} 个可编辑元素` : `Rendered ${converted.length} editable elements`);
        }
        return nextElements.length;
      },
      [persistSceneNow],
    );

    // Load a board by id from worker
    const openBoard = React.useCallback(
      async (boardId: string, opts?: { skipFlush?: boolean }) => {
        if (mode !== "panel" || !boardId || !mcode?.plugin?.request) return;
        if (!opts?.skipFlush && activeMetaRef.current?.id && activeMetaRef.current.id !== boardId) {
          await flushPendingSave();
        }
        try {
          const doc = await mcode.plugin.request<BoardDocument>("boards.get", { boardId });
          if (!doc) return;
          setActiveMeta(doc.meta);
          applySceneToCanvas(doc.scene, true);
          if (narrow) setSidebarOpen(false);

          // Auto-materialize pendingMermaid created while panel was closed
          if (doc.meta.pendingMermaid && apiRef.current) {
            const key = `${doc.meta.id}:${doc.meta.updatedAt}:${doc.meta.pendingMermaid.length}`;
            if (pendingMermaidHandledRef.current !== key) {
              pendingMermaidHandledRef.current = key;
              try {
                await renderMermaidIntoCanvas(doc.meta.pendingMermaid, "replace", {
                  boardIdOverride: doc.meta.id,
                  silent: true,
                });
                showToast(isZh ? `已自动渲染 AI 图表：${doc.meta.title}` : `Rendered AI diagram: ${doc.meta.title}`);
              } catch (err) {
                mcode?.log?.warn?.(`pendingMermaid render failed: ${String(err)}`);
              }
            }
          }
        } catch (err) {
          showToast((isZh ? "打开画板失败: " : "Failed to open board: ") + (err instanceof Error ? err.message : String(err)));
        }
      },
      [flushPendingSave, applySceneToCanvas, renderMermaidIntoCanvas, narrow],
    );

    // If initial boot board had pendingMermaid, materialize it as soon as Excalidraw API mounts
    React.useEffect(() => {
      if (mode !== "panel" || !api || !initActiveBoard?.meta?.pendingMermaid) return;
      const meta = initActiveBoard.meta;
      const key = `${meta.id}:${meta.updatedAt}:${meta.pendingMermaid.length}`;
      if (pendingMermaidHandledRef.current === key) return;
      pendingMermaidHandledRef.current = key;
      renderMermaidIntoCanvas(meta.pendingMermaid, "replace", { boardIdOverride: meta.id, silent: true })
        .then(() => showToast(isZh ? `已自动渲染 AI 图表：${meta.title}` : `Rendered AI diagram: ${meta.title}`))
        .catch((err) => mcode?.log?.warn?.(`Initial pendingMermaid render failed: ${String(err)}`));
    }, [api, renderMermaidIntoCanvas]);

    // Subscribe to worker events (AI draw_mermaid / draw_diagram / board_open / board list updates)
    React.useEffect(() => {
      if (mode !== "panel" || !mcode?.on) return;
      const sub = mcode.on("worker.event", async ({ event, payload }: { event: string; payload: any }) => {
        if (event === "boards.changed") {
          if (Array.isArray(payload?.boards)) setBoards(payload.boards);
          if (payload?.reloadBoardId) {
            await openBoard(payload.reloadBoardId, { skipFlush: true });
            showToast(isZh ? "AI 已更新白板画布" : "AI updated the whiteboard");
          } else if (payload?.activeBoardId && payload.activeBoardId !== activeMetaRef.current?.id) {
            await openBoard(payload.activeBoardId, { skipFlush: true });
          }
        } else if (event === "boards.select" && payload?.boardId) {
          await openBoard(payload.boardId);
        } else if (event === "boards.renderMermaid" && payload?.boardId && payload?.mermaid) {
          const reqId = String(payload.requestId || "");
          try {
            // Switch to target board first without clobbering
            const doc = await mcode.plugin.request<BoardDocument>("boards.get", { boardId: payload.boardId });
            if (doc) {
              setActiveMeta(doc.meta);
              if (payload.mode === "append") {
                applySceneToCanvas(doc.scene, false);
              }
            }
            const count = await renderMermaidIntoCanvas(payload.mermaid, payload.mode === "append" ? "append" : "replace", {
              boardIdOverride: payload.boardId,
              silent: true,
            });
            if (reqId) {
              await mcode.plugin.request("boards.mermaidAck", { requestId: reqId, ok: true, elementCount: count });
            }
            showToast(isZh ? `AI 已绘制：${payload.title || "新图表"}` : `AI drew: ${payload.title || "Diagram"}`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (reqId) {
              await mcode.plugin.request("boards.mermaidAck", { requestId: reqId, ok: false, error: msg }).catch(() => {});
            }
            showToast((isZh ? "AI Mermaid 渲染失败: " : "AI Mermaid failed: ") + msg);
          }
        }
      });
      return () => sub?.dispose?.();
    }, [openBoard, applySceneToCanvas, renderMermaidIntoCanvas]);

    // Editor external change hook (custom editor mode, guarded via applySceneToCanvas)
    React.useEffect(() => {
      if (mode !== "editor") return;
      onExternalEditorChange = (raw: string) => {
        if (raw === lastSavedJsonRef.current) return;
        applySceneToCanvas(parseSceneJson(raw, gridModeEnabled), false);
      };
      return () => {
        onExternalEditorChange = null;
      };
    }, [applySceneToCanvas]);

    // Export handlers
    const handleExportPng = React.useCallback(async () => {
      const inst = apiRef.current;
      if (!inst) return;
      const elements = inst.getSceneElements();
      if (!elements || elements.length === 0) {
        showToast(isZh ? "画布为空，请先绘制内容" : "Canvas is empty");
        return;
      }
      const blob = await exportToBlob({
        elements,
        appState: { ...inst.getAppState(), exportWithDarkMode: theme === "dark", exportBackground: exportWithBackground },
        files: inst.getFiles(),
        mimeType: "image/png",
      });
      const base = (activeMetaRef.current?.title || "excalidraw").replace(/[<>:"/\\|?*]+/g, "-");
      triggerDownload(blob, `${base}.png`);
      showToast(isZh ? "已导出 PNG" : "Exported PNG");
    }, [theme]);

    const handleExportSvg = React.useCallback(async () => {
      const inst = apiRef.current;
      if (!inst) return;
      const elements = inst.getSceneElements();
      if (!elements || elements.length === 0) {
        showToast(isZh ? "画布为空，请先绘制内容" : "Canvas is empty");
        return;
      }
      const svgEl = await exportToSvg({
        elements,
        appState: { ...inst.getAppState(), exportWithDarkMode: theme === "dark", exportBackground: exportWithBackground },
        files: inst.getFiles(),
        skipInliningFonts: true,
      });
      const serialized = new XMLSerializer().serializeToString(svgEl);
      const blob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
      const base = (activeMetaRef.current?.title || "excalidraw").replace(/[<>:"/\\|?*]+/g, "-");
      triggerDownload(blob, `${base}.svg`);
      showToast(isZh ? "已导出 SVG" : "Exported SVG");
    }, [theme]);

    // In-panel AI diagram generator using mcode.host.call("ai.complete")
    const handleRunAiGenerate = React.useCallback(async () => {
      if (!modal || modal.kind !== "ai") return;
      const promptText = modal.prompt.trim();
      if (!promptText) {
        setModal({ ...modal, error: isZh ? "请先输入你想绘制的图表描述" : "Please describe the diagram to generate" });
        return;
      }
      setModal({ ...modal, busy: true, error: "" });
      try {
        const res = await mcode.host.call<{ text: string; model?: string }>("ai.complete", {
          purpose: "excalidraw-mermaid",
          maxTokens: 2048,
          system:
            "You are a diagram architect. Output ONLY valid Mermaid diagram syntax (flowchart, sequenceDiagram, classDiagram, erDiagram, or stateDiagram-v2) inside a ```mermaid fenced block. Keep node labels concise and clear, use the same language as the user prompt, and avoid invalid Mermaid syntax.",
          prompt: `请为以下需求生成标准 Mermaid 图表代码（仅返回 Mermaid 代码，不要附带额外解释）：\n\n${promptText}`,
        });
        const mermaidCode = extractMermaidCode(res?.text || "");
        if (!mermaidCode) throw new Error(isZh ? "模型未返回有效的 Mermaid 代码" : "Model returned empty Mermaid code");
        await renderMermaidIntoCanvas(mermaidCode, modal.applyMode);
        setModal(null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setModal((prev) => (prev && prev.kind === "ai" ? { ...prev, busy: false, error: msg } : prev));
      }
    }, [modal, renderMermaidIntoCanvas]);

    const handleRefreshWorkspace = React.useCallback(async () => {
      if (!mcode?.plugin?.request) return;
      try {
        const res = await mcode.plugin.request<{ boards: BoardSummary[] }>("boards.list", { rescanWorkspace: true });
        if (res?.boards) setBoards(res.boards);
        showToast(isZh ? "已刷新工作区图纸列表" : "Refreshed workspace diagrams");
      } catch (err) {
        showToast(String(err));
      }
    }, []);

    const handleCreateBoardSubmit = React.useCallback(async () => {
      if (!modal || modal.kind !== "create") return;
      const title = modal.title.trim();
      if (!title) {
        setModal({ ...modal, error: isZh ? "请输入画板标题" : "Title is required" });
        return;
      }
      try {
        await flushPendingSave();
        const params: Record<string, any> = { title };
        if (modal.target === "workspace") {
          params.projectId = modal.projectId || projects[0]?.id || "";
          params.workspacePath = modal.relPath.trim() || `docs/${title}.excalidraw`;
        }
        const res = await mcode.plugin.request<{ board: BoardDocument; boards: BoardSummary[] }>("boards.create", params);
        if (res?.boards) setBoards(res.boards);
        if (res?.board) {
          activeMetaRef.current = res.board.meta;
          setActiveMeta(res.board.meta);
          applySceneToCanvas(res.board.scene, false);
        }
        setModal(null);
        showToast(isZh ? `已创建画板：${title}` : `Created board: ${title}`);
      } catch (err) {
        setModal({ ...modal, error: err instanceof Error ? err.message : String(err) });
      }
    }, [modal, projects, flushPendingSave, applySceneToCanvas]);

    const handleRenameSubmit = React.useCallback(async () => {
      if (!modal || modal.kind !== "rename") return;
      const title = modal.title.trim();
      if (!title) {
        setModal({ ...modal, error: isZh ? "标题不能为空" : "Title cannot be empty" });
        return;
      }
      try {
        const res = await mcode.plugin.request<{ meta: BoardSummary; boards: BoardSummary[] }>("boards.rename", {
          boardId: modal.boardId,
          title,
        });
        if (res?.boards) setBoards(res.boards);
        if (res?.meta && activeMetaRef.current?.id === res.meta.id) setActiveMeta(res.meta);
        setModal(null);
        showToast(isZh ? "已重命名" : "Renamed");
      } catch (err) {
        setModal({ ...modal, error: err instanceof Error ? err.message : String(err) });
      }
    }, [modal]);

    const handleDeleteBoard = React.useCallback(
      async (board: BoardSummary) => {
        if (board.source === "workspace") return;
        try {
          const res = await mcode.plugin.request<{ boards: BoardSummary[]; activeBoardId: string }>("boards.delete", {
            boardId: board.id,
          });
          if (res?.boards) setBoards(res.boards);
          if (res?.activeBoardId && res.activeBoardId !== activeMetaRef.current?.id) {
            await openBoard(res.activeBoardId, { skipFlush: true });
          } else if (activeMetaRef.current?.id === board.id && res?.boards?.[0]) {
            await openBoard(res.boards[0].id, { skipFlush: true });
          }
          showToast(isZh ? `已删除画板：${board.title}` : `Deleted board: ${board.title}`);
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err));
        }
      },
      [openBoard],
    );

    const handleExportWsSubmit = React.useCallback(async () => {
      if (!modal || modal.kind !== "exportWs") return;
      try {
        await flushPendingSave();
        const res = await mcode.plugin.request<{ board: BoardDocument; boards: BoardSummary[] }>("boards.exportToWorkspace", {
          boardId: modal.boardId,
          projectId: modal.projectId,
          relativePath: modal.relPath.trim(),
        });
        if (res?.boards) setBoards(res.boards);
        setModal(null);
        showToast(
          isZh
            ? `已保存到工作区：${res?.board?.meta?.relativePath || modal.relPath}`
            : `Saved to workspace: ${res?.board?.meta?.relativePath || modal.relPath}`,
        );
      } catch (err) {
        setModal({ ...modal, error: err instanceof Error ? err.message : String(err) });
      }
    }, [modal, flushPendingSave]);

    // Expose test & inspection hooks for automated Electron E2E harness
    React.useEffect(() => {
      if (!api) return;
      (window as any).__EXCALIDRAW_APP__ = {
        getApi: () => api,
        getTheme: () => theme,
        getActiveBoard: () => activeMetaRef.current,
        getBoards: () => boards,
        openBoard,
        flushPendingSave,
        renderMermaid: (code: string, applyMode: "replace" | "append" = "replace") =>
          renderMermaidIntoCanvas(code, applyMode, { silent: true }),
        exportPngBlob: async () =>
          exportToBlob({
            elements: api.getSceneElements(),
            appState: { ...api.getAppState(), exportWithDarkMode: theme === "dark", exportBackground: exportWithBackground },
            files: api.getFiles(),
            mimeType: "image/png",
          }),
        exportSvgText: async (skipInliningFonts?: boolean) => {
          const opts: Record<string, any> = {
            elements: api.getSceneElements(),
            appState: { ...api.getAppState(), exportWithDarkMode: theme === "dark", exportBackground: exportWithBackground },
            files: api.getFiles(),
          };
          if (typeof skipInliningFonts === "boolean") opts.skipInliningFonts = skipInliningFonts;
          const svgEl = await exportToSvg(opts);
          return new XMLSerializer().serializeToString(svgEl);
        },
      };
    }, [api, theme, boards, openBoard, flushPendingSave, renderMermaidIntoCanvas]);

    const initialData = React.useMemo(
      () => ({
        elements: initScene.elements || [],
        appState: initScene.appState || { gridModeEnabled },
        files: initScene.files || {},
        scrollToContent: Boolean(initScene.elements && initScene.elements.length > 0),
      }),
      [],
    );

    const q = search.trim().toLowerCase();
    const filteredBoards = q
      ? boards.filter(
          (b) =>
            b.title.toLowerCase().includes(q) ||
            (b.relativePath && b.relativePath.toLowerCase().includes(q)) ||
            (b.projectName && b.projectName.toLowerCase().includes(q)),
        )
      : boards;
    const privateBoards = filteredBoards.filter((b) => b.source === "private");
    const workspaceBoards = filteredBoards.filter((b) => b.source === "workspace");

    // Sidebar Rail (panel mode only)
    const railNode =
      mode === "panel" && sidebarOpen
        ? React.createElement(
            "aside",
            { className: "wb-rail", id: "boardRail" },
            React.createElement(
              "div",
              { className: "wb-rail-head" },
              React.createElement("div", { className: "wb-rail-title" }, isZh ? "白板工作台" : "Whiteboards"),
              React.createElement(
                "button",
                {
                  id: "btnNewBoard",
                  type: "button",
                  className: "wb-icon-btn",
                  title: isZh ? "新建画板" : "New Board",
                  onClick: () =>
                    setModal({
                      kind: "create",
                      title: isZh ? `画板 ${boards.length + 1}` : `Board ${boards.length + 1}`,
                      target: "private",
                      projectId: projects[0]?.id || "",
                      relPath: "docs/diagram.excalidraw",
                      error: "",
                    }),
                },
                "+",
              ),
              React.createElement(
                "button",
                {
                  id: "btnRefreshWs",
                  type: "button",
                  className: "wb-icon-btn",
                  title: isZh ? "重新扫描工作区 .excalidraw" : "Rescan workspace .excalidraw",
                  onClick: handleRefreshWorkspace,
                },
                "↻",
              ),
              React.createElement(
                "button",
                {
                  id: "btnCollapseRail",
                  type: "button",
                  className: "wb-icon-btn",
                  title: isZh ? "收起画板栏" : "Collapse sidebar",
                  onClick: () => setSidebarOpen(false),
                },
                "«",
              ),
            ),
            React.createElement(
              "div",
              { className: "wb-search-wrap" },
              React.createElement("input", {
                id: "boardSearch",
                type: "text",
                className: "wb-search",
                value: search,
                placeholder: isZh ? "搜索画板或文件名..." : "Filter boards...",
                onChange: (e: any) => setSearch(e.target.value),
              }),
            ),
            React.createElement(
              "div",
              { className: "wb-rail-scroll" },
              React.createElement(
                "div",
                { className: "wb-group-title" },
                React.createElement("span", null, isZh ? "私有画板" : "Private Boards"),
                React.createElement("span", null, String(privateBoards.length)),
              ),
              privateBoards.length === 0
                ? React.createElement("div", { className: "wb-empty-hint" }, isZh ? "无匹配画板" : "No matching boards")
                : privateBoards.map((b) =>
                    React.createElement(
                      "div",
                      {
                        key: b.id,
                        className: `wb-board-item${activeMeta?.id === b.id ? " active" : ""}`,
                        "data-board-id": b.id,
                        onClick: () => openBoard(b.id),
                      },
                      React.createElement(
                        "div",
                        { className: "wb-board-main" },
                        React.createElement("div", { className: "wb-board-name" }, b.title),
                        React.createElement(
                          "div",
                          { className: "wb-board-meta" },
                          `${b.elementCount ?? 0} ${isZh ? "元素" : "els"} · ${formatShortTime(b.updatedAt, isZh)}`,
                        ),
                      ),
                      React.createElement(
                        "div",
                        { className: "wb-board-actions", onClick: (e: any) => e.stopPropagation() },
                        React.createElement(
                          "button",
                          {
                            type: "button",
                            className: "wb-mini-btn",
                            title: isZh ? "重命名" : "Rename",
                            onClick: () => setModal({ kind: "rename", boardId: b.id, title: b.title, error: "" }),
                          },
                          "✎",
                        ),
                        projects.length > 0
                          ? React.createElement(
                              "button",
                              {
                                type: "button",
                                className: "wb-mini-btn",
                                title: isZh ? "另存到工作区 .excalidraw" : "Save to workspace",
                                onClick: () =>
                                  setModal({
                                    kind: "exportWs",
                                    boardId: b.id,
                                    projectId: projects[0]?.id || "",
                                    relPath: `docs/diagrams/${b.title.replace(/[<>:"/\\|?*]+/g, "-")}.excalidraw`,
                                    error: "",
                                  }),
                              },
                              "↗",
                            )
                          : null,
                        React.createElement(
                          "button",
                          {
                            type: "button",
                            className: "wb-mini-btn danger",
                            title: isZh ? "删除画板" : "Delete",
                            onClick: () => handleDeleteBoard(b),
                          },
                          "×",
                        ),
                      ),
                    ),
                  ),
              React.createElement(
                "div",
                { className: "wb-group-title" },
                React.createElement("span", null, isZh ? "工作区 .excalidraw" : "Workspace Files"),
                React.createElement("span", null, String(workspaceBoards.length)),
              ),
              workspaceBoards.length === 0
                ? React.createElement(
                    "div",
                    { className: "wb-empty-hint" },
                    isZh ? "工作区暂无 .excalidraw 文件" : "No .excalidraw files in workspace",
                  )
                : workspaceBoards.map((b) =>
                    React.createElement(
                      "div",
                      {
                        key: b.id,
                        className: `wb-board-item${activeMeta?.id === b.id ? " active" : ""}`,
                        "data-board-id": b.id,
                        onClick: () => openBoard(b.id),
                      },
                      React.createElement(
                        "div",
                        { className: "wb-board-main" },
                        React.createElement("div", { className: "wb-board-name" }, b.title),
                        React.createElement(
                          "div",
                          { className: "wb-board-meta", title: b.filePath || "" },
                          `${b.projectName || ""}/${b.relativePath || ""}`,
                        ),
                      ),
                    ),
                  ),
            ),
            React.createElement(
              "div",
              { className: "wb-rail-foot" },
              isZh
                ? React.createElement(
                    React.Fragment,
                    null,
                    "在主对话输入 ",
                    React.createElement("code", null, "@draw"),
                    " 可引用当前图纸结构或让 AI 直接绘制可编辑架构图。",
                  )
                : React.createElement(
                    React.Fragment,
                    null,
                    "Type ",
                    React.createElement("code", null, "@draw"),
                    " in chat to reference diagrams or ask AI to draw editable boards.",
                  ),
            ),
          )
        : null;

    // Modals renderer
    let modalNode: any = null;
    if (modal?.kind === "mermaid") {
      modalNode = React.createElement(
        "div",
        { className: "wb-modal-backdrop", onClick: () => setModal(null) },
        React.createElement(
          "div",
          { className: "wb-modal", id: "mermaidModal", onClick: (e: any) => e.stopPropagation() },
          React.createElement(
            "div",
            { className: "wb-modal-head" },
            React.createElement("span", null, isZh ? "Mermaid 转可编辑 Excalidraw 矢量图" : "Mermaid to Excalidraw"),
            React.createElement("button", { type: "button", className: "wb-icon-btn", onClick: () => setModal(null) }, "×"),
          ),
          React.createElement(
            "div",
            { className: "wb-modal-body" },
            React.createElement(
              "div",
              { className: "wb-chips" },
              MERMAID_TEMPLATES.map((tpl) =>
                React.createElement(
                  "button",
                  {
                    key: tpl.id,
                    type: "button",
                    className: "wb-chip",
                    onClick: () => setModal({ ...modal, code: tpl.code, error: "" }),
                  },
                  isZh ? tpl.labelZh : tpl.labelEn,
                ),
              ),
            ),
            React.createElement("textarea", {
              id: "mermaidInput",
              className: "wb-textarea mono",
              value: modal.code,
              placeholder: "flowchart LR\n  A[Start] --> B[End]",
              onChange: (e: any) => setModal({ ...modal, code: e.target.value, error: "" }),
            }),
            React.createElement(
              "div",
              { className: "wb-row" },
              React.createElement(
                "label",
                { className: "wb-radio" },
                React.createElement("input", {
                  type: "radio",
                  name: "mmdMode",
                  checked: modal.applyMode === "replace",
                  onChange: () => setModal({ ...modal, applyMode: "replace" }),
                }),
                isZh ? "替换当前画布" : "Replace canvas",
              ),
              React.createElement(
                "label",
                { className: "wb-radio" },
                React.createElement("input", {
                  type: "radio",
                  name: "mmdMode",
                  checked: modal.applyMode === "append",
                  onChange: () => setModal({ ...modal, applyMode: "append" }),
                }),
                isZh ? "追加到画布下方" : "Append below",
              ),
            ),
            modal.error ? React.createElement("div", { className: "wb-error" }, modal.error) : null,
          ),
          React.createElement(
            "div",
            { className: "wb-modal-foot" },
            React.createElement("button", { type: "button", className: "mcode-btn", onClick: () => setModal(null) }, isZh ? "取消" : "Cancel"),
            React.createElement(
              "button",
              {
                id: "btnMermaidApply",
                type: "button",
                className: "mcode-btn primary",
                onClick: async () => {
                  try {
                    await renderMermaidIntoCanvas(modal.code, modal.applyMode);
                    setModal(null);
                  } catch (err) {
                    setModal({ ...modal, error: err instanceof Error ? err.message : String(err) });
                  }
                },
              },
              isZh ? "渲染到画布" : "Render to Canvas",
            ),
          ),
        ),
      );
    } else if (modal?.kind === "ai") {
      modalNode = React.createElement(
        "div",
        { className: "wb-modal-backdrop", onClick: () => !modal.busy && setModal(null) },
        React.createElement(
          "div",
          { className: "wb-modal", id: "aiDrawModal", onClick: (e: any) => e.stopPropagation() },
          React.createElement(
            "div",
            { className: "wb-modal-head" },
            React.createElement("span", null, isZh ? "AI 一句话画图（复用宿主模型）" : "AI Diagram Generator"),
            React.createElement(
              "button",
              { type: "button", className: "wb-icon-btn", disabled: modal.busy, onClick: () => setModal(null) },
              "×",
            ),
          ),
          React.createElement(
            "div",
            { className: "wb-modal-body" },
            React.createElement("div", { className: "wb-label" }, isZh ? "描述你想画的架构图、流程图、时序图或 ER 图：" : "Describe the diagram you want:"),
            React.createElement("textarea", {
              id: "aiPromptInput",
              className: "wb-textarea",
              value: modal.prompt,
              disabled: modal.busy,
              placeholder: isZh
                ? "例如：画一个电商下单到支付回调的时序图，包含前端、订单服务、风控、支付网关、消息队列和数据库"
                : "e.g. Draw a checkout sequence diagram with Web UI, Order Service, Payment Gateway, and DB",
              onChange: (e: any) => setModal({ ...modal, prompt: e.target.value, error: "" }),
            }),
            React.createElement(
              "div",
              { className: "wb-row" },
              React.createElement(
                "label",
                { className: "wb-radio" },
                React.createElement("input", {
                  type: "radio",
                  name: "aiMode",
                  checked: modal.applyMode === "replace",
                  onChange: () => setModal({ ...modal, applyMode: "replace" }),
                }),
                isZh ? "替换当前画布" : "Replace canvas",
              ),
              React.createElement(
                "label",
                { className: "wb-radio" },
                React.createElement("input", {
                  type: "radio",
                  name: "aiMode",
                  checked: modal.applyMode === "append",
                  onChange: () => setModal({ ...modal, applyMode: "append" }),
                }),
                isZh ? "追加到画布下方" : "Append below",
              ),
            ),
            modal.error ? React.createElement("div", { className: "wb-error" }, modal.error) : null,
          ),
          React.createElement(
            "div",
            { className: "wb-modal-foot" },
            React.createElement(
              "button",
              { type: "button", className: "mcode-btn", disabled: modal.busy, onClick: () => setModal(null) },
              isZh ? "取消" : "Cancel",
            ),
            React.createElement(
              "button",
              {
                id: "btnAiGenerate",
                type: "button",
                className: "mcode-btn primary",
                disabled: modal.busy,
                onClick: handleRunAiGenerate,
              },
              modal.busy ? (isZh ? "AI 生成中..." : "Generating...") : isZh ? "生成可编辑图形" : "Generate Diagram",
            ),
          ),
        ),
      );
    } else if (modal?.kind === "create") {
      modalNode = React.createElement(
        "div",
        { className: "wb-modal-backdrop", onClick: () => setModal(null) },
        React.createElement(
          "div",
          { className: "wb-modal", id: "createBoardModal", onClick: (e: any) => e.stopPropagation() },
          React.createElement(
            "div",
            { className: "wb-modal-head" },
            React.createElement("span", null, isZh ? "新建画板" : "New Board"),
            React.createElement("button", { type: "button", className: "wb-icon-btn", onClick: () => setModal(null) }, "×"),
          ),
          React.createElement(
            "div",
            { className: "wb-modal-body" },
            React.createElement("div", { className: "wb-label" }, isZh ? "画板名称" : "Title"),
            React.createElement("input", {
              id: "createBoardTitle",
              className: "wb-input",
              value: modal.title,
              onChange: (e: any) => setModal({ ...modal, title: e.target.value, error: "" }),
            }),
            projects.length > 0
              ? React.createElement(
                  "div",
                  { className: "wb-row" },
                  React.createElement(
                    "label",
                    { className: "wb-radio" },
                    React.createElement("input", {
                      type: "radio",
                      name: "createTarget",
                      checked: modal.target === "private",
                      onChange: () => setModal({ ...modal, target: "private" }),
                    }),
                    isZh ? "私有画板库" : "Private library",
                  ),
                  React.createElement(
                    "label",
                    { className: "wb-radio" },
                    React.createElement("input", {
                      type: "radio",
                      name: "createTarget",
                      checked: modal.target === "workspace",
                      onChange: () => setModal({ ...modal, target: "workspace" }),
                    }),
                    isZh ? "工作区 .excalidraw 文件" : "Workspace .excalidraw file",
                  ),
                )
              : null,
            modal.target === "workspace" && projects.length > 0
              ? React.createElement(
                  React.Fragment,
                  null,
                  React.createElement("div", { className: "wb-label" }, isZh ? "目标项目" : "Project"),
                  React.createElement(
                    "select",
                    {
                      className: "wb-select",
                      value: modal.projectId,
                      onChange: (e: any) => setModal({ ...modal, projectId: e.target.value }),
                    },
                    projects.map((p) => React.createElement("option", { key: p.id, value: p.id }, `${p.name} (${p.path})`)),
                  ),
                  React.createElement("div", { className: "wb-label" }, isZh ? "相对路径（.excalidraw）" : "Relative path"),
                  React.createElement("input", {
                    className: "wb-input",
                    value: modal.relPath,
                    onChange: (e: any) => setModal({ ...modal, relPath: e.target.value, error: "" }),
                  }),
                )
              : null,
            modal.error ? React.createElement("div", { className: "wb-error" }, modal.error) : null,
          ),
          React.createElement(
            "div",
            { className: "wb-modal-foot" },
            React.createElement("button", { type: "button", className: "mcode-btn", onClick: () => setModal(null) }, isZh ? "取消" : "Cancel"),
            React.createElement(
              "button",
              { id: "btnCreateBoardConfirm", type: "button", className: "mcode-btn primary", onClick: handleCreateBoardSubmit },
              isZh ? "创建" : "Create",
            ),
          ),
        ),
      );
    } else if (modal?.kind === "rename") {
      modalNode = React.createElement(
        "div",
        { className: "wb-modal-backdrop", onClick: () => setModal(null) },
        React.createElement(
          "div",
          { className: "wb-modal", onClick: (e: any) => e.stopPropagation() },
          React.createElement(
            "div",
            { className: "wb-modal-head" },
            React.createElement("span", null, isZh ? "重命名画板" : "Rename Board"),
            React.createElement("button", { type: "button", className: "wb-icon-btn", onClick: () => setModal(null) }, "×"),
          ),
          React.createElement(
            "div",
            { className: "wb-modal-body" },
            React.createElement("input", {
              className: "wb-input",
              value: modal.title,
              onChange: (e: any) => setModal({ ...modal, title: e.target.value, error: "" }),
            }),
            modal.error ? React.createElement("div", { className: "wb-error" }, modal.error) : null,
          ),
          React.createElement(
            "div",
            { className: "wb-modal-foot" },
            React.createElement("button", { type: "button", className: "mcode-btn", onClick: () => setModal(null) }, isZh ? "取消" : "Cancel"),
            React.createElement(
              "button",
              { type: "button", className: "mcode-btn primary", onClick: handleRenameSubmit },
              isZh ? "保存" : "Save",
            ),
          ),
        ),
      );
    } else if (modal?.kind === "exportWs") {
      modalNode = React.createElement(
        "div",
        { className: "wb-modal-backdrop", onClick: () => setModal(null) },
        React.createElement(
          "div",
          { className: "wb-modal", onClick: (e: any) => e.stopPropagation() },
          React.createElement(
            "div",
            { className: "wb-modal-head" },
            React.createElement("span", null, isZh ? "另存为工作区 .excalidraw 文件" : "Save to Workspace"),
            React.createElement("button", { type: "button", className: "wb-icon-btn", onClick: () => setModal(null) }, "×"),
          ),
          React.createElement(
            "div",
            { className: "wb-modal-body" },
            React.createElement("div", { className: "wb-label" }, isZh ? "目标项目" : "Project"),
            React.createElement(
              "select",
              {
                className: "wb-select",
                value: modal.projectId,
                onChange: (e: any) => setModal({ ...modal, projectId: e.target.value }),
              },
              projects.map((p) => React.createElement("option", { key: p.id, value: p.id }, `${p.name} (${p.path})`)),
            ),
            React.createElement("div", { className: "wb-label" }, isZh ? "相对路径" : "Relative path"),
            React.createElement("input", {
              className: "wb-input",
              value: modal.relPath,
              onChange: (e: any) => setModal({ ...modal, relPath: e.target.value, error: "" }),
            }),
            modal.error ? React.createElement("div", { className: "wb-error" }, modal.error) : null,
          ),
          React.createElement(
            "div",
            { className: "wb-modal-foot" },
            React.createElement("button", { type: "button", className: "mcode-btn", onClick: () => setModal(null) }, isZh ? "取消" : "Cancel"),
            React.createElement(
              "button",
              { type: "button", className: "mcode-btn primary", onClick: handleExportWsSubmit },
              isZh ? "保存" : "Save",
            ),
          ),
        ),
      );
    }

    return React.createElement(
      "div",
      { className: "wb-shell", "data-narrow": String(narrow) },
      railNode,
      React.createElement(
        "div",
        { className: "wb-stage" },
        React.createElement(
          Excalidraw,
          {
            theme,
            langCode: isZh ? "zh-CN" : "en",
            viewModeEnabled: readOnly,
            initialData,
            excalidrawAPI: (instance: any) => {
              apiRef.current = instance;
              setApi(instance);
            },
            onChange: (elements: readonly any[], appState: Record<string, any>, files: Record<string, any>) => {
              schedulePersist(elements, appState, files);
            },
            UIOptions: {
              canvasActions: {
                changeViewBackgroundColor: true,
                clearCanvas: true,
                export: { saveFileToDisk: true },
                loadScene: true,
                saveToActiveFile: false,
                toggleTheme: false,
                saveAsImage: true,
              },
              tools: { image: true },
            },
            renderTopRightUI: () =>
              React.createElement(
                "div",
                { className: "mcode-topbar-actions" },
                mode === "panel" && !sidebarOpen
                  ? React.createElement(
                      "button",
                      {
                        id: "btnExpandRail",
                        type: "button",
                        className: "mcode-btn",
                        onClick: () => setSidebarOpen(true),
                        title: isZh ? "展开画板列表" : "Show boards",
                      },
                      `☰ ${activeMeta?.title || (isZh ? "画板" : "Boards")}`,
                    )
                  : null,
                mode === "editor"
                  ? React.createElement("span", { className: "mcode-badge", id: "modeBadge" }, isZh ? ".excalidraw 文件" : ".excalidraw File")
                  : null,
                mcode?.host?.has?.("ai.complete") !== false
                  ? React.createElement(
                      "button",
                      {
                        id: "btnAiDraw",
                        type: "button",
                        className: "mcode-btn primary",
                        onClick: () =>
                          setModal({
                            kind: "ai",
                            prompt: "",
                            applyMode: "replace",
                            generatedMermaid: "",
                            busy: false,
                            error: "",
                          }),
                      },
                      isZh ? "✦ AI 画图" : "✦ AI Draw",
                    )
                  : null,
                React.createElement(
                  "button",
                  {
                    id: "btnMermaidOpen",
                    type: "button",
                    className: "mcode-btn",
                    onClick: () =>
                      setModal({
                        kind: "mermaid",
                        code: activeMetaRef.current?.sourceMermaid || MERMAID_TEMPLATES[0].code,
                        applyMode: "replace",
                        error: "",
                      }),
                  },
                  "Mermaid",
                ),
                React.createElement(
                  "button",
                  { id: "btnExportPng", type: "button", className: "mcode-btn", onClick: handleExportPng },
                  "PNG",
                ),
                React.createElement(
                  "button",
                  { id: "btnExportSvg", type: "button", className: "mcode-btn", onClick: handleExportSvg },
                  "SVG",
                ),
              ),
          },
          React.createElement(
            MainMenu,
            null,
            React.createElement(MainMenu.DefaultItems.LoadScene, null),
            React.createElement(MainMenu.DefaultItems.Export, null),
            React.createElement(MainMenu.DefaultItems.SaveAsImage, null),
            React.createElement(MainMenu.DefaultItems.ClearCanvas, null),
            React.createElement(MainMenu.Separator, null),
            React.createElement(MainMenu.DefaultItems.ChangeCanvasBackground, null),
          ),
          React.createElement(
            WelcomeScreen,
            null,
            React.createElement(WelcomeScreen.Hints.ToolbarHint, null),
            React.createElement(WelcomeScreen.Hints.MenuHint, null),
          ),
        ),
      ),
      modalNode,
    );
  }

  const container = document.getElementById("root");
  if (!container) {
    mcode?.log?.error?.("Missing #root mount container");
    return;
  }
  createRoot(container).render(React.createElement(WorkbenchApp, null));
  mcode?.log?.info?.(`Excalidraw AI Whiteboard mounted (mode=${mode}, theme=${colorScheme}, locale=${locale})`);
}

boot().catch((err) => {
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  window.mcode?.log?.error?.(`Excalidraw boot failed: ${msg}`);
  const root = document.getElementById("root");
  if (root) {
    root.textContent = `Excalidraw failed to start: ${msg}`;
  }
});
