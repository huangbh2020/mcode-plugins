/**
 * Mcode Excalidraw AI Whiteboard — `@draw` mention provider and controlled AI tools.
 *
 * Exposes 6 tools via Mcode's unified `mcode-plugins` MCP bridge:
 *   readonly: board_list, board_read, board_open
 *   write:    draw_mermaid, draw_diagram, board_delete
 */
import { buildElementsFromDiagram, emptyScene, summarizeScene, uid } from "./boards-store.mjs";

const OVERVIEW_MENTION_ID = "__overview__";
const ALL_SUGGESTED_TOOLS = [
  "plugin_excalidraw_board_list",
  "plugin_excalidraw_board_read",
  "plugin_excalidraw_draw_mermaid",
  "plugin_excalidraw_draw_diagram",
  "plugin_excalidraw_board_open",
];

function jsonResult(obj) {
  return { content: JSON.stringify(obj, null, 1) };
}

function errorResult(msg) {
  return { content: String(msg), isError: true };
}

function formatBoardCompact(b) {
  return {
    id: b.id,
    title: b.title,
    source: b.source,
    ...(b.projectName ? { project: b.projectName } : {}),
    ...(b.relativePath ? { path: b.relativePath } : {}),
    ...(typeof b.elementCount === "number" ? { elements: b.elementCount } : {}),
    updatedAt: b.updatedAt ? new Date(b.updatedAt).toISOString() : undefined,
  };
}

export function registerBoardsAi({
  bridge,
  store,
  getSettings,
  getActiveBoardId,
  setActiveBoardId,
  emitPanel,
  revealWhiteboard,
  waitForMermaidAck,
}) {
  // ==================== 1. @draw Mention Provider ====================
  bridge.mentions?.register("draw", {
    async search(query, { limit = 15 } = {}) {
      const q = String(query || "").trim().toLowerCase();
      const boards = await store.listBoards({ rescanWorkspace: true });
      const activeId = getActiveBoardId?.() || "";

      const candidates = [];
      if (!q || "白板画布全部新建ai画图whiteboarddrawoverview".includes(q)) {
        candidates.push({
          id: OVERVIEW_MENTION_ID,
          label: "AI 手绘白板（全部画板 / 绘图）",
          detail: `共 ${boards.length} 张画板 · 选中后可直接让 AI 读图或绘制可编辑架构图/流程图`,
          group: "白板",
          icon: "board",
          badge: { text: `${boards.length}`, tone: "info" },
        });
      }

      const filtered = boards.filter((b) => {
        if (!q) return true;
        return (
          b.title.toLowerCase().includes(q) ||
          (b.relativePath && b.relativePath.toLowerCase().includes(q)) ||
          (b.projectName && b.projectName.toLowerCase().includes(q))
        );
      });

      for (const b of filtered) {
        if (candidates.length >= limit) break;
        const isWs = b.source === "workspace";
        const detail = isWs
          ? `${b.projectName || "项目"}/${b.relativePath}`
          : `${typeof b.elementCount === "number" ? `${b.elementCount} 个元素` : "私有画板"}${b.id === activeId ? " · 当前打开" : ""}`;
        candidates.push({
          id: b.id,
          label: b.title,
          detail,
          group: isWs ? "工作区 .excalidraw" : "私有画板",
          icon: "board",
          badge: isWs ? { text: "工作区", tone: "neutral" } : b.id === activeId ? { text: "当前", tone: "success" } : undefined,
        });
      }
      return candidates;
    },

    async resolve(itemId) {
      if (itemId === OVERVIEW_MENTION_ID) {
        const boards = await store.listBoards({ rescanWorkspace: true });
        const activeId = getActiveBoardId?.() || "";
        const lines = [
          "# Excalidraw AI 白板工作台概览",
          `当前共有 ${boards.length} 张画板（含私有画板与工作区 .excalidraw 文件）。`,
          "",
          "使用指引：",
          "- 需要查看某张画布详细结构时，调用 `board_read`。",
          "- 需要绘制流程图/时序图/类图/ER图/状态图时，优先调用 `draw_mermaid`（传入标准 Mermaid 语法，白板会自动转为可手动拖拽编辑的 Excalidraw 矢量元素）。",
          "- 需要精确控制节点颜色、布局或在面板关闭时立即生成可编辑框图/架构图时，调用 `draw_diagram`。",
          "",
          "## 画板列表",
        ];
        for (const b of boards.slice(0, 30)) {
          const tag = b.source === "workspace" ? `[工作区: ${b.projectName}/${b.relativePath}]` : `[私有, ${b.elementCount ?? 0}元素]`;
          const cur = b.id === activeId ? " *(当前打开)*" : "";
          lines.push(`- **${b.title}** (id=\`${b.id}\`) ${tag}${cur}`);
        }
        return {
          contextText: lines.join("\n"),
          summary: `AI 白板 · ${boards.length} 张画板`,
          suggestedTools: ALL_SUGGESTED_TOOLS,
          truncated: boards.length > 30,
        };
      }

      const { meta, scene } = await store.getBoard(itemId);
      const sum = summarizeScene(scene, {
        title: meta.title,
        source: meta.source === "workspace" ? `workspace (${meta.projectName}/${meta.relativePath})` : "private",
        filePath: meta.filePath,
        updatedAt: meta.updatedAt,
        sourceMermaid: meta.sourceMermaid,
        pendingMermaid: meta.pendingMermaid,
        maxChars: 24_000,
      });
      const header = `Board ID: \`${meta.id}\`\n\n`;
      return {
        contextText: header + sum.markdown,
        summary: `${meta.title} (${sum.stats.nodes} 节点, ${sum.stats.edges} 连线)`,
        suggestedTools: ALL_SUGGESTED_TOOLS,
        truncated: sum.truncated,
      };
    },
  });

  // ==================== 2. Controlled AI Tools ====================

  // 2.1 board_list (readonly)
  bridge.tools?.register(
    {
      name: "board_list",
      description:
        "列出所有 Excalidraw 白板（包括插件私有画板与当前工作区扫描到的 .excalidraw 文件），返回 id、标题、来源、路径与元素数量。",
      inputSchema: {
        type: "object",
        properties: {
          source: {
            type: "string",
            enum: ["all", "private", "workspace"],
            description: "筛选来源：all（默认）、private（仅私有画板）、workspace（仅工作区文件）",
          },
          search: {
            type: "string",
            description: "按标题或相对路径模糊筛选",
          },
        },
        additionalProperties: false,
      },
      riskLevel: "readonly",
      activation: "always",
    },
    async (args) => {
      const source = String(args?.source || "all");
      const q = String(args?.search || "").trim().toLowerCase();
      let boards = await store.listBoards({ rescanWorkspace: true });
      if (source === "private" || source === "workspace") {
        boards = boards.filter((b) => b.source === source);
      }
      if (q) {
        boards = boards.filter(
          (b) =>
            b.title.toLowerCase().includes(q) ||
            (b.relativePath && b.relativePath.toLowerCase().includes(q)),
        );
      }
      return jsonResult({
        activeBoardId: getActiveBoardId?.() || null,
        total: boards.length,
        boards: boards.slice(0, 60).map(formatBoardCompact),
      });
    },
  );

  // 2.2 board_read (readonly)
  bridge.tools?.register(
    {
      name: "board_read",
      description:
        "读取指定 Excalidraw 画板的语义结构摘要：包含所有节点标题与类型、箭头连线关系、独立文本、元素统计及已保存的 Mermaid 源码。支持传画板 id 或标题。",
      inputSchema: {
        type: "object",
        properties: {
          board: {
            type: "string",
            description: "画板 id 或标题（留空则读取当前打开的画板）",
          },
        },
        additionalProperties: false,
      },
      riskLevel: "readonly",
      activation: "always",
    },
    async (args) => {
      const ref = String(args?.board || "").trim() || getActiveBoardId?.() || "";
      let targetId = ref;
      if (ref) {
        const found = await store.findBoardByIdOrTitle(ref);
        if (!found) return errorResult(`未找到匹配的画板: "${ref}"`);
        targetId = found.id;
      } else {
        const all = await store.listBoards({ rescanWorkspace: false });
        if (!all.length) return errorResult("当前没有任何画板");
        targetId = all[0].id;
      }

      const { meta, scene } = await store.getBoard(targetId);
      const sum = summarizeScene(scene, {
        title: meta.title,
        source: meta.source,
        filePath: meta.filePath,
        updatedAt: meta.updatedAt,
        sourceMermaid: meta.sourceMermaid,
        pendingMermaid: meta.pendingMermaid,
        maxChars: 48_000,
      });
      return jsonResult({
        board: formatBoardCompact(meta),
        stats: sum.stats,
        summaryMarkdown: sum.markdown,
        truncated: sum.truncated,
      });
    },
  );

  // 2.3 board_open (readonly)
  bridge.tools?.register(
    {
      name: "board_open",
      description: "在 Mcode 主区拉起 Excalidraw 白板面板并切换到指定画板展示给用户。",
      inputSchema: {
        type: "object",
        properties: {
          board: {
            type: "string",
            description: "要打开的画板 id 或标题（留空则打开当前画板）",
          },
        },
        additionalProperties: false,
      },
      riskLevel: "readonly",
      activation: "always",
    },
    async (args) => {
      const ref = String(args?.board || "").trim();
      let target = null;
      if (ref) {
        target = await store.findBoardByIdOrTitle(ref);
        if (!target) return errorResult(`未找到匹配的画板: "${ref}"`);
      } else {
        const all = await store.listBoards({ rescanWorkspace: false });
        target = all.find((b) => b.id === getActiveBoardId?.()) || all[0] || null;
      }
      if (target) {
        setActiveBoardId?.(target.id);
        emitPanel?.("boards.select", { boardId: target.id });
      }
      await revealWhiteboard?.();
      return jsonResult({
        ok: true,
        openedBoard: target ? formatBoardCompact(target) : null,
      });
    },
  );

  // 2.4 draw_mermaid (write)
  bridge.tools?.register(
    {
      name: "draw_mermaid",
      description:
        "用 Mermaid 语法（flowchart / sequenceDiagram / classDiagram / erDiagram / stateDiagram 等）在 Excalidraw 白板中新建或更新一张可手动编辑的手绘矢量图。会自动打开白板将 Mermaid 转换为原生 Excalidraw 元素。",
      inputSchema: {
        type: "object",
        properties: {
          mermaid: {
            type: "string",
            description: "标准 Mermaid 图表源码（不要包含 ```mermaid 代码围栏）",
          },
          title: {
            type: "string",
            description: "画板标题（新建画板时生效；更新已有画板时可选重命名）",
          },
          boardId: {
            type: "string",
            description: "要更新的已有画板 id 或标题；留空则新建一张私有画板（除非指定 workspacePath）",
          },
          mode: {
            type: "string",
            enum: ["replace", "append"],
            description: "replace（默认，替换画布内容）或 append（在现有画布下方追加）",
          },
          workspacePath: {
            type: "string",
            description: "可选：保存为工作区项目内的 .excalidraw 相对路径（如 docs/arch.excalidraw）",
          },
          projectId: {
            type: "string",
            description: "配合 workspacePath 指定目标项目 id 或名称（留空默认第一个项目）",
          },
        },
        required: ["mermaid"],
        additionalProperties: false,
      },
      riskLevel: "write",
      activation: "always",
    },
    async (args, { signal } = {}) => {
      const rawMermaid = String(args?.mermaid || "")
        .replace(/^```(?:mermaid)?\s*\r?\n/i, "")
        .replace(/\r?\n```\s*$/i, "")
        .trim();
      if (!rawMermaid) return errorResult("mermaid 参数不能为空");

      const mode = args?.mode === "append" ? "append" : "replace";
      const title = String(args?.title || "").trim();
      const boardRef = String(args?.boardId || "").trim();
      const workspacePath = String(args?.workspacePath || "").trim();
      const projectId = String(args?.projectId || "").trim();

      let target;
      if (boardRef) {
        const found = await store.findBoardByIdOrTitle(boardRef);
        if (!found) return errorResult(`未找到要更新的画板: "${boardRef}"`);
        const cur = await store.getBoard(found.id);
        target = await store.saveBoard(found.id, {
          scene: cur.scene,
          title: title || undefined,
          sourceMermaid: rawMermaid,
          pendingMermaid: rawMermaid,
        });
      } else {
        target = await store.createBoard({
          title: title || "AI 流程图",
          scene: emptyScene({ customData: { mermaid: rawMermaid } }),
          sourceMermaid: rawMermaid,
          pendingMermaid: rawMermaid,
          workspacePath,
          projectId,
        });
      }

      const boardId = target.meta.id;
      setActiveBoardId?.(boardId);

      const requestId = uid("mmd");
      const ackPromise = waitForMermaidAck ? waitForMermaidAck(requestId, 4000, signal) : Promise.resolve(null);

      const boards = await store.listBoards({ rescanWorkspace: false });
      emitPanel?.("boards.changed", { boards, activeBoardId: boardId });
      emitPanel?.("boards.renderMermaid", {
        requestId,
        boardId,
        mermaid: rawMermaid,
        mode,
        title: target.meta.title,
      });

      const cfg = (await getSettings?.()) || {};
      if (cfg.autoRevealOnAiDraw !== false) {
        await revealWhiteboard?.();
      }

      const ack = await ackPromise;
      if (ack && ack.ok === false) {
        return errorResult(`Mermaid 渲染失败，请修正语法后重试: ${ack.error || "Unknown parse error"}`);
      }

      const latest = await store.getBoard(boardId);
      return jsonResult({
        ok: true,
        board: formatBoardCompact(latest.meta),
        renderedInWhiteboard: Boolean(ack?.ok),
        elementCount: latest.meta.elementCount,
        ...(ack?.ok
          ? {}
          : {
              pendingRender: true,
              note: "已保存 Mermaid 源码并请求打开白板面板；白板挂载完成后会自动转换为可编辑的 Excalidraw 矢量元素。",
            }),
      });
    },
  );

  // 2.5 draw_diagram (write) — Pure Node declarative builder (works even when panel is closed!)
  bridge.tools?.register(
    {
      name: "draw_diagram",
      description:
        "用声明式节点(nodes)与连线(edges)直接在后台生成完整可编辑的 Excalidraw 矢量图（不依赖白板是否打开，适合系统架构图、分层框图、模块依赖图或增量追加节点）。",
      inputSchema: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "画板标题（同时可选作为图表顶部标题）",
          },
          boardId: {
            type: "string",
            description: "要更新的已有画板 id 或标题；留空则新建私有画板（除非指定 workspacePath）",
          },
          mode: {
            type: "string",
            enum: ["replace", "append"],
            description: "replace（默认，替换画布）或 append（追加到现有内容下方）",
          },
          layout: {
            type: "string",
            enum: ["LR", "TD"],
            description: "自动排版方向：LR（从左到右，默认）或 TD（从上到下）",
          },
          showHeading: {
            type: "boolean",
            description: "是否在画布顶部绘制大标题文字（默认 false）",
          },
          nodes: {
            type: "array",
            description: "节点列表",
            items: {
              type: "object",
              properties: {
                id: { type: "string", description: "节点唯一标识（供 edges 引用）" },
                label: { type: "string", description: "节点显示文本（支持 \\n 换行）" },
                type: { type: "string", enum: ["rectangle", "diamond", "ellipse"] },
                color: { type: "string", enum: ["blue", "green", "amber", "purple", "red", "teal", "gray", "default"] },
                x: { type: "number", description: "可选手工 X 坐标（省略则自动分层排版）" },
                y: { type: "number", description: "可选手工 Y 坐标（省略则自动分层排版）" },
                width: { type: "number" },
                height: { type: "number" },
              },
              required: ["id", "label"],
              additionalProperties: false,
            },
          },
          edges: {
            type: "array",
            description: "有向箭头连线列表",
            items: {
              type: "object",
              properties: {
                from: { type: "string", description: "起点节点 id" },
                to: { type: "string", description: "终点节点 id" },
                label: { type: "string", description: "箭头上的可选文字标签" },
                dashed: { type: "boolean", description: "是否使用虚线箭头" },
              },
              required: ["from", "to"],
              additionalProperties: false,
            },
          },
          workspacePath: {
            type: "string",
            description: "可选：保存为工作区项目内的 .excalidraw 相对路径（如 docs/architecture.excalidraw）",
          },
          projectId: {
            type: "string",
            description: "配合 workspacePath 指定目标项目 id 或名称",
          },
        },
        required: ["nodes"],
        additionalProperties: false,
      },
      riskLevel: "write",
      activation: "always",
    },
    async (args) => {
      const nodes = Array.isArray(args?.nodes) ? args.nodes : [];
      const edges = Array.isArray(args?.edges) ? args.edges : [];
      if (nodes.length === 0) return errorResult("nodes 至少需要包含 1 个节点");
      if (nodes.length > 150) return errorResult("单次最多支持 150 个节点");

      const mode = args?.mode === "append" ? "append" : "replace";
      const layout = args?.layout === "TD" ? "TD" : "LR";
      const title = String(args?.title || "").trim();
      const boardRef = String(args?.boardId || "").trim();
      const workspacePath = String(args?.workspacePath || "").trim();
      const projectId = String(args?.projectId || "").trim();
      const showHeading = Boolean(args?.showHeading);

      let existingScene = emptyScene();
      let existingId = "";
      if (boardRef) {
        const found = await store.findBoardByIdOrTitle(boardRef);
        if (!found) return errorResult(`未找到要更新的画板: "${boardRef}"`);
        existingId = found.id;
        existingScene = (await store.getBoard(found.id)).scene;
      }

      const elements = buildElementsFromDiagram({
        nodes,
        edges,
        layout,
        existingElements: existingScene.elements || [],
        mode,
        title: showHeading ? title : "",
      });

      const nextScene = {
        ...existingScene,
        elements,
      };

      let saved;
      if (existingId) {
        saved = await store.saveBoard(existingId, {
          scene: nextScene,
          title: title || undefined,
          pendingMermaid: "",
        });
      } else {
        saved = await store.createBoard({
          title: title || "AI 架构图",
          scene: nextScene,
          workspacePath,
          projectId,
        });
      }

      const boardId = saved.meta.id;
      setActiveBoardId?.(boardId);
      const boards = await store.listBoards({ rescanWorkspace: false });
      emitPanel?.("boards.changed", { boards, activeBoardId: boardId, reloadBoardId: boardId });

      const cfg = (await getSettings?.()) || {};
      if (cfg.autoRevealOnAiDraw !== false) {
        await revealWhiteboard?.();
      }

      return jsonResult({
        ok: true,
        board: formatBoardCompact(saved.meta),
        nodesCreated: nodes.length,
        edgesCreated: edges.length,
        totalElements: saved.meta.elementCount,
      });
    },
  );

  // 2.6 board_delete (write)
  bridge.tools?.register(
    {
      name: "board_delete",
      description: "删除一张私有画板（不可恢复；工作区中的 .excalidraw 文件为安全起见不支持由此工具删除）。",
      inputSchema: {
        type: "object",
        properties: {
          boardId: {
            type: "string",
            description: "要删除的私有画板 id 或标题",
          },
        },
        required: ["boardId"],
        additionalProperties: false,
      },
      riskLevel: "write",
      activation: "always",
    },
    async (args) => {
      const ref = String(args?.boardId || "").trim();
      if (!ref) return errorResult("boardId 不能为空");
      const found = await store.findBoardByIdOrTitle(ref);
      if (!found) return errorResult(`未找到画板: "${ref}"`);
      try {
        const removed = await store.deleteBoard(found.id);
        const boards = await store.listBoards({ rescanWorkspace: false });
        if (getActiveBoardId?.() === found.id) {
          setActiveBoardId?.(boards[0]?.id || "");
        }
        emitPanel?.("boards.changed", { boards, activeBoardId: getActiveBoardId?.() || "" });
        return jsonResult({ ok: true, deleted: { id: removed.id, title: removed.title } });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
