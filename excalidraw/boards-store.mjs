/**
 * Mcode Excalidraw AI Whiteboard — Worker-side Board Store, Workspace Scanner,
 * Semantic Diagram Summarizer, and Pure-Node Declarative Diagram Builder.
 *
 * Pure Node.js (zero npm dependencies) so it runs cleanly inside Mcode's
 * trusted-worker utilityProcess and can be unit-tested headlessly.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const SAFE_BOARD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;
const WS_ID_PREFIX = "ws:";
const MAX_SCAN_DEPTH = 5;
const MAX_FILES_PER_PROJECT = 100;
const MAX_SCENE_FILE_BYTES = 32 * 1024 * 1024; // 32 MiB guard
const SKIP_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".pnpm-store",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".vscode",
  "coverage",
]);

const PALETTE = {
  blue: { stroke: "#1971c2", fill: "#a5d8ff" },
  green: { stroke: "#2f9e44", fill: "#b2f2bb" },
  amber: { stroke: "#e8590c", fill: "#ffd8a8" },
  purple: { stroke: "#7048e8", fill: "#d0bfff" },
  red: { stroke: "#c92a2a", fill: "#ffc9c9" },
  teal: { stroke: "#0c8599", fill: "#99e9f2" },
  gray: { stroke: "#495057", fill: "#e9ecef" },
  default: { stroke: "#1e1e1e", fill: "#ffffff" },
};

export function uid(prefix = "brd") {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

function randomSeed() {
  return crypto.randomInt(1, 2_000_000_000);
}

export function encodeWorkspaceBoardId(absPath) {
  const normalized = path.resolve(absPath);
  return WS_ID_PREFIX + Buffer.from(normalized, "utf8").toString("base64url");
}

export function decodeWorkspaceBoardId(id) {
  if (typeof id !== "string" || !id.startsWith(WS_ID_PREFIX)) return null;
  try {
    const raw = Buffer.from(id.slice(WS_ID_PREFIX.length), "base64url").toString("utf8");
    return raw ? path.resolve(raw) : null;
  } catch {
    return null;
  }
}

export function isWorkspaceBoardId(id) {
  return typeof id === "string" && id.startsWith(WS_ID_PREFIX);
}

export function emptyScene(extra = {}) {
  return {
    type: "excalidraw",
    version: 2,
    source: "mcode-excalidraw",
    elements: [],
    appState: {
      gridSize: null,
      viewBackgroundColor: "#ffffff",
      ...(extra.appState || {}),
    },
    files: {},
    ...(extra.customData ? { customData: extra.customData } : {}),
  };
}

function normalizeSceneObject(raw) {
  if (!raw || typeof raw !== "object") return emptyScene();
  const elements = Array.isArray(raw.elements) ? raw.elements : [];
  const appState = raw.appState && typeof raw.appState === "object" ? { ...raw.appState } : {};
  delete appState.collaborators;
  const files = raw.files && typeof raw.files === "object" ? raw.files : {};
  const scene = {
    type: "excalidraw",
    version: typeof raw.version === "number" ? raw.version : 2,
    source: typeof raw.source === "string" ? raw.source : "mcode-excalidraw",
    elements,
    appState,
    files,
  };
  if (raw.customData && typeof raw.customData === "object") {
    scene.customData = raw.customData;
  }
  return scene;
}

export function parseSceneText(text) {
  if (!text || !String(text).trim()) return emptyScene();
  const parsed = JSON.parse(String(text));
  return normalizeSceneObject(parsed);
}

function activeElementsOf(scene) {
  return (Array.isArray(scene?.elements) ? scene.elements : []).filter((e) => e && !e.isDeleted);
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, typeof data === "string" ? data : JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

function isPathInsideRoot(candidatePath, rootPath) {
  const rel = path.relative(path.resolve(rootPath), path.resolve(candidatePath));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function isPathInsideAnyProject(candidatePath, projects) {
  if (!Array.isArray(projects) || projects.length === 0) return false;
  const resolved = path.resolve(candidatePath);
  return projects.some((p) => {
    if (!p?.path) return false;
    const root = path.resolve(p.path);
    return resolved === root || isPathInsideRoot(resolved, root);
  });
}

/**
 * Extract a compact semantic Markdown summary of an Excalidraw scene for AI
 * consumption (`@draw` mentions and `board_read` tool).
 */
export function summarizeScene(scene, opts = {}) {
  const maxChars = typeof opts.maxChars === "number" ? opts.maxChars : 24_000;
  const title = opts.title || "Untitled Board";
  const elements = activeElementsOf(scene);

  const byId = new Map();
  for (const el of elements) {
    if (el?.id) byId.set(el.id, el);
  }

  // Map container element id -> bound text strings
  const boundTextByContainer = new Map();
  const standaloneTexts = [];
  for (const el of elements) {
    if (el.type !== "text") continue;
    const text = String(el.text ?? el.originalText ?? "").trim();
    if (!text) continue;
    if (el.containerId && byId.has(el.containerId)) {
      const list = boundTextByContainer.get(el.containerId) || [];
      list.push(text);
      boundTextByContainer.set(el.containerId, list);
    } else {
      standaloneTexts.push({ id: el.id, text, x: Math.round(el.x || 0), y: Math.round(el.y || 0) });
    }
  }

  const typeCounts = {};
  const nodes = [];
  const edges = [];

  for (const el of elements) {
    const t = String(el.type || "unknown");
    typeCounts[t] = (typeCounts[t] || 0) + 1;

    if (t === "rectangle" || t === "diamond" || t === "ellipse" || t === "frame" || t === "image") {
      const label = (boundTextByContainer.get(el.id) || []).join(" / ") || (el.name ? String(el.name) : "");
      nodes.push({
        id: el.id,
        type: t,
        label: label || `(${t})`,
        x: Math.round(el.x || 0),
        y: Math.round(el.y || 0),
        w: Math.round(el.width || 0),
        h: Math.round(el.height || 0),
      });
    } else if (t === "arrow" || t === "line") {
      const fromId = el.startBinding?.elementId || null;
      const toId = el.endBinding?.elementId || null;
      const label = (boundTextByContainer.get(el.id) || []).join(" / ");
      if (fromId || toId || label) {
        edges.push({
          id: el.id,
          type: t,
          fromId,
          toId,
          label,
        });
      }
    }
  }

  // Helper to render human-readable node reference
  const labelForId = (id) => {
    if (!id) return "?";
    const bound = boundTextByContainer.get(id);
    if (bound && bound.length > 0) return bound.join(" / ").replace(/\s+/g, " ");
    const el = byId.get(id);
    if (!el) return id;
    if (el.type === "text") return String(el.text || "").replace(/\s+/g, " ") || id;
    return `${el.type}#${String(id).slice(0, 6)}`;
  };

  // Sort nodes top-to-bottom, left-to-right for natural reading order
  nodes.sort((a, b) => (Math.abs(a.y - b.y) > 40 ? a.y - b.y : a.x - b.x));
  standaloneTexts.sort((a, b) => (Math.abs(a.y - b.y) > 30 ? a.y - b.y : a.x - b.x));

  const lines = [];
  lines.push(`# ${title}`);
  const statsPairs = Object.entries(typeCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k}:${v}`);
  lines.push(`- Elements: ${elements.length}${statsPairs.length ? ` (${statsPairs.join(", ")})` : ""}`);
  if (opts.source) lines.push(`- Source: ${opts.source}`);
  if (opts.filePath) lines.push(`- File: ${opts.filePath}`);
  if (opts.updatedAt) lines.push(`- Updated: ${new Date(opts.updatedAt).toISOString()}`);

  if (nodes.length > 0) {
    lines.push("");
    lines.push(`## Nodes (${nodes.length})`);
    for (const n of nodes.slice(0, 120)) {
      const cleanLabel = n.label.replace(/\r?\n/g, " / ");
      lines.push(`- [${n.type}] ${cleanLabel} (id=${n.id}, pos=${n.x},${n.y})`);
    }
    if (nodes.length > 120) lines.push(`- ... (${nodes.length - 120} more nodes omitted)`);
  }

  if (edges.length > 0) {
    lines.push("");
    lines.push(`## Connections (${edges.length})`);
    for (const e of edges.slice(0, 160)) {
      const from = labelForId(e.fromId);
      const to = labelForId(e.toId);
      const arrow = e.type === "line" ? "---" : "-->";
      const mid = e.label ? ` --[${e.label.replace(/\r?\n/g, " ")}]--> ` : ` ${arrow} `;
      lines.push(`- ${from}${mid}${to}`);
    }
    if (edges.length > 160) lines.push(`- ... (${edges.length - 160} more connections omitted)`);
  }

  if (standaloneTexts.length > 0) {
    lines.push("");
    lines.push(`## Free Text / Notes (${standaloneTexts.length})`);
    for (const t of standaloneTexts.slice(0, 80)) {
      lines.push(`- ${t.text.replace(/\r?\n/g, " / ")}`);
    }
    if (standaloneTexts.length > 80) lines.push(`- ... (${standaloneTexts.length - 80} more texts omitted)`);
  }

  const mermaidSrc = opts.sourceMermaid || scene?.customData?.mermaid || "";
  if (mermaidSrc) {
    lines.push("");
    lines.push("## Saved Mermaid Source");
    lines.push("```mermaid");
    lines.push(String(mermaidSrc).trim());
    lines.push("```");
  }

  if (opts.pendingMermaid) {
    lines.push("");
    lines.push("## Pending Mermaid (awaiting whiteboard render)");
    lines.push("```mermaid");
    lines.push(String(opts.pendingMermaid).trim());
    lines.push("```");
  }

  let markdown = lines.join("\n");
  let truncated = false;
  if (markdown.length > maxChars) {
    markdown = markdown.slice(0, maxChars - 32) + "\n\n... [summary truncated]";
    truncated = true;
  }

  return {
    markdown,
    truncated,
    stats: {
      totalElements: elements.length,
      nodes: nodes.length,
      edges: edges.length,
      standaloneTexts: standaloneTexts.length,
      typeCounts,
    },
    nodes: nodes.slice(0, 120),
    edges: edges.slice(0, 160).map((e) => ({
      from: labelForId(e.fromId),
      to: labelForId(e.toId),
      fromId: e.fromId,
      toId: e.toId,
      label: e.label,
    })),
    standaloneTexts: standaloneTexts.slice(0, 80).map((t) => t.text),
  };
}

/**
 * Estimate pixel width/height for a text label (handles CJK wide chars cleanly).
 */
function measureLabel(text, fontSize = 18) {
  const lines = String(text || "").split(/\r?\n/);
  let maxUnits = 0;
  for (const line of lines) {
    let units = 0;
    for (const ch of line) {
      units += ch.charCodeAt(0) > 0x2e7f ? 1.05 : 0.6;
    }
    if (units > maxUnits) maxUnits = units;
  }
  const width = Math.max(40, Math.ceil(maxUnits * fontSize) + 8);
  const height = Math.max(fontSize * 1.25, Math.ceil(lines.length * fontSize * 1.25));
  return { width, height };
}

/**
 * Pure-Node declarative diagram builder: turns high-level `{ nodes, edges }`
 * into valid, well-laid-out, editable Excalidraw v2 elements with bound text
 * and bound arrows (works even when the panel webview is closed).
 */
export function buildElementsFromDiagram({
  nodes = [],
  edges = [],
  layout = "LR",
  existingElements = [],
  mode = "replace",
  title = "",
} = {}) {
  const now = Date.now();
  const baseElements = mode === "append" ? existingElements.filter((e) => e && !e.isDeleted) : [];

  // Offset new elements below existing content when appending
  let originX = 80;
  let originY = 80;
  if (mode === "append" && baseElements.length > 0) {
    let maxY = 0;
    for (const el of baseElements) {
      const bottom = (el.y || 0) + Math.abs(el.height || 0);
      if (bottom > maxY) maxY = bottom;
    }
    originY = Math.round(maxY + 120);
  }

  const out = [...baseElements];

  // Optional diagram title text above the layout
  if (title && String(title).trim()) {
    const cleanTitle = String(title).trim();
    const tm = measureLabel(cleanTitle, 26);
    out.push({
      id: uid("title"),
      type: "text",
      x: originX,
      y: originY,
      width: tm.width,
      height: tm.height,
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
      seed: randomSeed(),
      version: 1,
      versionNonce: randomSeed(),
      isDeleted: false,
      boundElements: null,
      updated: now,
      link: null,
      locked: false,
      text: cleanTitle,
      fontSize: 26,
      fontFamily: 5,
      textAlign: "left",
      verticalAlign: "top",
      containerId: null,
      originalText: cleanTitle,
      autoResize: true,
      lineHeight: 1.25,
    });
    originY += tm.height + 36;
  }

  // Assign topological layers for auto-layout when coordinates aren't provided
  const nodeList = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(edges) ? edges : [];
  const nodeByKey = new Map();
  const incoming = new Map();
  const adj = new Map();

  for (let i = 0; i < nodeList.length; i++) {
    const n = nodeList[i];
    const key = String(n?.id || `n${i + 1}`);
    nodeByKey.set(key, { ...n, key });
    incoming.set(key, 0);
    adj.set(key, []);
  }
  for (const e of edgeList) {
    const f = String(e?.from || "");
    const t = String(e?.to || "");
    if (nodeByKey.has(f) && nodeByKey.has(t) && f !== t) {
      adj.get(f).push(t);
      incoming.set(t, (incoming.get(t) || 0) + 1);
    }
  }

  // Kahn-like layering (gracefully breaks cycles)
  const layerOf = new Map();
  const queue = [];
  for (const [k, deg] of incoming.entries()) {
    if (deg === 0) {
      layerOf.set(k, 0);
      queue.push(k);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift();
    const curL = layerOf.get(cur) || 0;
    for (const nxt of adj.get(cur) || []) {
      const nextL = Math.max(layerOf.get(nxt) || 0, curL + 1);
      layerOf.set(nxt, nextL);
      incoming.set(nxt, (incoming.get(nxt) || 1) - 1);
      if (incoming.get(nxt) === 0) queue.push(nxt);
    }
  }
  // Assign any remaining cyclic/disconnected nodes
  let fallbackLayer = 0;
  for (const n of nodeByKey.values()) {
    if (!layerOf.has(n.key)) {
      layerOf.set(n.key, fallbackLayer);
      fallbackLayer = (fallbackLayer + 1) % Math.max(1, Math.ceil(Math.sqrt(nodeList.length)));
    }
  }

  // Group by layer to compute tidy positions
  const layers = new Map();
  for (const n of nodeByKey.values()) {
    const l = layerOf.get(n.key) || 0;
    if (!layers.has(l)) layers.set(l, []);
    layers.get(l).push(n);
  }

  const isHorizontal = String(layout || "LR").toUpperCase() === "LR";
  const shapeByKey = new Map();
  const pendingBoundArrows = new Map(); // shapeId -> [{ id, type: 'arrow' }]

  const GAP_MAIN = 135;
  const GAP_CROSS = 72;

  // Measure every node first
  const dimsByKey = new Map();
  for (const n of nodeByKey.values()) {
    const label = String(n.label ?? n.id ?? "").trim() || n.key;
    const shapeType = ["rectangle", "diamond", "ellipse"].includes(n.type) ? n.type : "rectangle";
    const fontSize = 18;
    const m = measureLabel(label, fontSize);
    const padX = shapeType === "diamond" ? 64 : 44;
    const padY = shapeType === "diamond" ? 44 : 28;
    const w = typeof n.width === "number" && n.width > 40 ? n.width : Math.max(150, m.width + padX);
    const h = typeof n.height === "number" && n.height > 30 ? n.height : Math.max(64, m.height + padY);
    dimsByKey.set(n.key, { label, shapeType, w, h, textW: m.width, textH: m.height, fontSize });
  }

  const sortedLayers = [...layers.keys()].sort((a, b) => a - b);
  let mainCursor = isHorizontal ? originX : originY;
  for (const l of sortedLayers) {
    const group = layers.get(l);
    let maxMainSpan = 0;
    let crossCursor = isHorizontal ? originY : originX;

    for (const n of group) {
      const d = dimsByKey.get(n.key);
      const x = typeof n.x === "number" ? n.x : isHorizontal ? mainCursor : crossCursor;
      const y = typeof n.y === "number" ? n.y : isHorizontal ? crossCursor : mainCursor;

      const pal = PALETTE[String(n.color || "").toLowerCase()] || PALETTE.blue;
      const shapeId = uid("node");
      const textId = uid("txt");
      const boundElements = [{ id: textId, type: "text" }];
      pendingBoundArrows.set(shapeId, boundElements);

      const shapeEl = {
        id: shapeId,
        type: d.shapeType,
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(d.w),
        height: Math.round(d.h),
        angle: 0,
        strokeColor: pal.stroke,
        backgroundColor: pal.fill,
        fillStyle: "solid",
        strokeWidth: 2,
        strokeStyle: "solid",
        roughness: 1,
        opacity: 100,
        groupIds: [],
        frameId: null,
        roundness: d.shapeType === "rectangle" ? { type: 3 } : null,
        seed: randomSeed(),
        version: 1,
        versionNonce: randomSeed(),
        isDeleted: false,
        boundElements,
        updated: now,
        link: null,
        locked: false,
      };

      const textEl = {
        id: textId,
        type: "text",
        x: Math.round(x + (d.w - d.textW) / 2),
        y: Math.round(y + (d.h - d.textH) / 2),
        width: Math.round(d.textW),
        height: Math.round(d.textH),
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
        seed: randomSeed(),
        version: 1,
        versionNonce: randomSeed(),
        isDeleted: false,
        boundElements: null,
        updated: now,
        link: null,
        locked: false,
        text: d.label,
        fontSize: d.fontSize,
        fontFamily: 5,
        textAlign: "center",
        verticalAlign: "middle",
        containerId: shapeId,
        originalText: d.label,
        autoResize: true,
        lineHeight: 1.25,
      };

      out.push(shapeEl, textEl);
      shapeByKey.set(n.key, shapeEl);

      if (isHorizontal) {
        maxMainSpan = Math.max(maxMainSpan, d.w);
        crossCursor += d.h + GAP_CROSS;
      } else {
        maxMainSpan = Math.max(maxMainSpan, d.h);
        crossCursor += d.w + GAP_CROSS;
      }
    }
    mainCursor += maxMainSpan + GAP_MAIN;
  }

  // Create bound arrows between shapes
  for (const e of edgeList) {
    const src = shapeByKey.get(String(e?.from || ""));
    const dst = shapeByKey.get(String(e?.to || ""));
    if (!src || !dst) continue;

    const srcCx = src.x + src.width / 2;
    const srcCy = src.y + src.height / 2;
    const dstCx = dst.x + dst.width / 2;
    const dstCy = dst.y + dst.height / 2;
    const dx = dstCx - srcCx;
    const dy = dstCy - srcCy;

    let sx, sy, ex, ey;
    if (Math.abs(dx) >= Math.abs(dy)) {
      sx = dx >= 0 ? src.x + src.width + 4 : src.x - 4;
      sy = srcCy;
      ex = dx >= 0 ? dst.x - 4 : dst.x + dst.width + 4;
      ey = dstCy;
    } else {
      sx = srcCx;
      sy = dy >= 0 ? src.y + src.height + 4 : src.y - 4;
      ex = dstCx;
      ey = dy >= 0 ? dst.y - 4 : dst.y + dst.height + 4;
    }

    const relX = Math.round(ex - sx);
    const relY = Math.round(ey - sy);
    const arrowId = uid("arr");
    const edgeLabel = String(e.label || "").trim();
    const arrowBound = [];

    let labelEl = null;
    if (edgeLabel) {
      const labelId = uid("lbl");
      const lm = measureLabel(edgeLabel, 14);
      arrowBound.push({ id: labelId, type: "text" });
      const labelOffsetY = Math.abs(dx) >= Math.abs(dy) ? -18 : 0;
      labelEl = {
        id: labelId,
        type: "text",
        x: Math.round(sx + relX / 2 - lm.width / 2),
        y: Math.round(sy + relY / 2 - lm.height / 2 + labelOffsetY),
        width: lm.width,
        height: lm.height,
        angle: 0,
        strokeColor: "#495057",
        backgroundColor: "transparent",
        fillStyle: "solid",
        strokeWidth: 2,
        strokeStyle: "solid",
        roughness: 1,
        opacity: 100,
        groupIds: [],
        frameId: null,
        roundness: null,
        seed: randomSeed(),
        version: 1,
        versionNonce: randomSeed(),
        isDeleted: false,
        boundElements: null,
        updated: now,
        link: null,
        locked: false,
        text: edgeLabel,
        fontSize: 14,
        fontFamily: 5,
        textAlign: "center",
        verticalAlign: "middle",
        containerId: arrowId,
        originalText: edgeLabel,
        autoResize: true,
        lineHeight: 1.25,
      };
    }

    const arrowEl = {
      id: arrowId,
      type: "arrow",
      x: Math.round(sx),
      y: Math.round(sy),
      width: Math.abs(relX),
      height: Math.abs(relY),
      angle: 0,
      strokeColor: "#868e96",
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: e.dashed ? "dashed" : "solid",
      roughness: 1,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: { type: 2 },
      seed: randomSeed(),
      version: 1,
      versionNonce: randomSeed(),
      isDeleted: false,
      boundElements: arrowBound.length ? arrowBound : null,
      updated: now,
      link: null,
      locked: false,
      points: [
        [0, 0],
        [relX, relY],
      ],
      lastCommittedPoint: null,
      startBinding: { elementId: src.id, focus: 0, gap: 4 },
      endBinding: { elementId: dst.id, focus: 0, gap: 4 },
      startArrowhead: null,
      endArrowhead: "arrow",
      elbowed: false,
    };

    pendingBoundArrows.get(src.id)?.push({ id: arrowId, type: "arrow" });
    pendingBoundArrows.get(dst.id)?.push({ id: arrowId, type: "arrow" });
    out.push(arrowEl);
    if (labelEl) out.push(labelEl);
  }

  return out;
}

/**
 * Create the authoritative worker-side board store managing both:
 *  - Private boards stored in `<dataDir>/boards/<id>.excalidraw` + `index.json`
 *  - Workspace `.excalidraw` files discovered across open Mcode projects
 */
export function createBoardStore({ getDataDir, listProjects, shouldScanWorkspace, log }) {
  let writeChain = Promise.resolve();
  let cachedWorkspaceBoards = [];

  function resolveBaseDir() {
    const envDir = String(process.env.MCODE_EXCALIDRAW_DATA_DIR || "").trim();
    if (envDir) return path.resolve(envDir);
    const customDir = typeof getDataDir === "function" ? String(getDataDir() || "").trim() : "";
    if (customDir) return path.resolve(customDir);
    return path.join(os.homedir(), ".mcode", "excalidraw-boards");
  }

  function ensurePrivateDirs() {
    const base = resolveBaseDir();
    const boardsDir = path.join(base, "boards");
    fs.mkdirSync(boardsDir, { recursive: true });
    return { base, boardsDir, indexPath: path.join(base, "index.json") };
  }

  function boardFilePath(id) {
    if (!SAFE_BOARD_ID_RE.test(String(id || ""))) {
      throw new Error(`Invalid board id: "${id}"`);
    }
    const { boardsDir } = ensurePrivateDirs();
    return path.join(boardsDir, `${id}.excalidraw`);
  }

  function readIndex() {
    const { indexPath } = ensurePrivateDirs();
    if (!fs.existsSync(indexPath)) {
      return { version: 1, boards: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(indexPath, "utf8"));
      if (parsed && Array.isArray(parsed.boards)) return parsed;
    } catch (err) {
      log?.warn?.(`Failed to read index.json: ${err.message}`);
    }
    return { version: 1, boards: [] };
  }

  function writeIndex(index) {
    const { indexPath } = ensurePrivateDirs();
    atomicWriteJson(indexPath, index);
  }

  function ensureAtLeastOneBoard() {
    const idx = readIndex();
    if (idx.boards.length === 0) {
      const now = Date.now();
      const id = uid("brd");
      const scene = emptyScene();
      atomicWriteJson(boardFilePath(id), scene);
      idx.boards.push({
        id,
        title: "默认画板",
        source: "private",
        createdAt: now,
        updatedAt: now,
        elementCount: 0,
        sourceMermaid: "",
        pendingMermaid: "",
      });
      writeIndex(idx);
    }
    return idx;
  }

  function scanSingleProject(project) {
    const results = [];
    if (!project?.path) return results;
    const root = path.resolve(project.path);
    if (!fs.existsSync(root)) return results;

    function walk(dir, depth) {
      if (depth > MAX_SCAN_DEPTH || results.length >= MAX_FILES_PER_PROJECT) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (results.length >= MAX_FILES_PER_PROJECT) break;
        if (ent.isSymbolicLink()) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (SKIP_DIRS.has(ent.name) || ent.name.startsWith(".")) continue;
          walk(full, depth + 1);
        } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".excalidraw")) {
          try {
            const st = fs.statSync(full);
            if (st.size > MAX_SCENE_FILE_BYTES) continue;
            const rel = path.relative(root, full).split(path.sep).join("/");
            const title = ent.name.replace(/\.excalidraw$/i, "");
            results.push({
              id: encodeWorkspaceBoardId(full),
              title,
              source: "workspace",
              projectId: project.id || "",
              projectName: project.name || path.basename(root),
              relativePath: rel,
              filePath: full,
              updatedAt: Math.round(st.mtimeMs),
              createdAt: Math.round(st.birthtimeMs || st.mtimeMs),
              sizeBytes: st.size,
              elementCount: null, // lazily inspected on read
            });
          } catch {
            /* ignore unreadable file */
          }
        }
      }
    }

    walk(root, 0);
    return results;
  }

  async function scanWorkspaceBoards() {
    const enabled = typeof shouldScanWorkspace === "function" ? Boolean(shouldScanWorkspace()) : true;
    if (!enabled || typeof listProjects !== "function") {
      cachedWorkspaceBoards = [];
      return [];
    }
    let projects = [];
    try {
      projects = (await listProjects()) || [];
    } catch (err) {
      log?.warn?.(`project.list failed during workspace scan: ${err.message}`);
      return cachedWorkspaceBoards;
    }
    const found = [];
    for (const proj of projects) {
      found.push(...scanSingleProject(proj));
    }
    found.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    cachedWorkspaceBoards = found;
    return found;
  }

  function runSerialized(fn) {
    const next = writeChain.then(fn, fn);
    writeChain = next.catch(() => {});
    return next;
  }

  async function listBoards({ rescanWorkspace = true } = {}) {
    const idx = ensureAtLeastOneBoard();
    const priv = idx.boards
      .map((b) => ({
        id: b.id,
        title: b.title || "未命名画板",
        source: "private",
        createdAt: b.createdAt || Date.now(),
        updatedAt: b.updatedAt || Date.now(),
        elementCount: typeof b.elementCount === "number" ? b.elementCount : 0,
        hasMermaid: Boolean(b.sourceMermaid || b.pendingMermaid),
        hasPendingMermaid: Boolean(b.pendingMermaid),
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);

    const ws = rescanWorkspace ? await scanWorkspaceBoards() : cachedWorkspaceBoards;
    return [...priv, ...ws];
  }

  async function getBoard(id) {
    if (!id) throw new Error("Board id is required");
    if (isWorkspaceBoardId(id)) {
      const absPath = decodeWorkspaceBoardId(id);
      if (!absPath) throw new Error("Invalid workspace board id");
      const projects = typeof listProjects === "function" ? await listProjects() : [];
      if (!isPathInsideAnyProject(absPath, projects)) {
        throw new Error("Workspace file is outside currently open projects");
      }
      if (!fs.existsSync(absPath)) {
        throw new Error(`Workspace file not found: ${absPath}`);
      }
      const st = fs.statSync(absPath);
      if (st.size > MAX_SCENE_FILE_BYTES) {
        throw new Error("Scene file exceeds 32 MiB limit");
      }
      const raw = fs.readFileSync(absPath, "utf8");
      const scene = parseSceneText(raw);
      const proj = projects.find((p) => p?.path && isPathInsideRoot(absPath, p.path));
      const rel = proj ? path.relative(proj.path, absPath).split(path.sep).join("/") : path.basename(absPath);
      return {
        meta: {
          id,
          title: path.basename(absPath).replace(/\.excalidraw$/i, ""),
          source: "workspace",
          projectId: proj?.id || "",
          projectName: proj?.name || "",
          relativePath: rel,
          filePath: absPath,
          updatedAt: Math.round(st.mtimeMs),
          createdAt: Math.round(st.birthtimeMs || st.mtimeMs),
          elementCount: activeElementsOf(scene).length,
          sourceMermaid: scene?.customData?.mermaid || "",
          pendingMermaid: "",
        },
        scene,
      };
    }

    const idx = ensureAtLeastOneBoard();
    const entry = idx.boards.find((b) => b.id === id);
    if (!entry) throw new Error(`Board "${id}" not found`);
    const fp = boardFilePath(id);
    let scene = emptyScene();
    if (fs.existsSync(fp)) {
      scene = parseSceneText(fs.readFileSync(fp, "utf8"));
    } else {
      atomicWriteJson(fp, scene);
    }
    return {
      meta: {
        id: entry.id,
        title: entry.title || "未命名画板",
        source: "private",
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        elementCount: activeElementsOf(scene).length,
        sourceMermaid: entry.sourceMermaid || scene?.customData?.mermaid || "",
        pendingMermaid: entry.pendingMermaid || "",
      },
      scene,
    };
  }

  async function createBoard({ title = "新画板", scene = null, sourceMermaid = "", pendingMermaid = "", workspacePath = "", projectId = "" } = {}) {
    return runSerialized(async () => {
      const now = Date.now();
      const cleanTitle = String(title || "新画板").trim().slice(0, 120) || "新画板";
      const normalized = normalizeSceneObject(scene || emptyScene());
      if (sourceMermaid) {
        normalized.customData = { ...(normalized.customData || {}), mermaid: String(sourceMermaid) };
      }

      if (workspacePath || projectId) {
        const projects = typeof listProjects === "function" ? await listProjects() : [];
        const proj = projectId
          ? projects.find((p) => p.id === projectId || p.name === projectId)
          : projects[0];
        if (!proj?.path) throw new Error("No matching workspace project found");
        let rel = String(workspacePath || `${cleanTitle}.excalidraw`).trim().replace(/\\/g, "/");
        if (!rel.toLowerCase().endsWith(".excalidraw")) rel += ".excalidraw";
        const abs = path.resolve(proj.path, rel);
        if (!isPathInsideRoot(abs, proj.path)) {
          throw new Error("Target path must stay inside the workspace project directory");
        }
        atomicWriteJson(abs, normalized);
        await scanWorkspaceBoards();
        return getBoard(encodeWorkspaceBoardId(abs));
      }

      const idx = ensureAtLeastOneBoard();
      const id = uid("brd");
      atomicWriteJson(boardFilePath(id), normalized);
      const entry = {
        id,
        title: cleanTitle,
        source: "private",
        createdAt: now,
        updatedAt: now,
        elementCount: activeElementsOf(normalized).length,
        sourceMermaid: String(sourceMermaid || ""),
        pendingMermaid: String(pendingMermaid || ""),
      };
      idx.boards.unshift(entry);
      writeIndex(idx);
      return { meta: { ...entry }, scene: normalized };
    });
  }

  async function saveBoard(id, { scene, title, sourceMermaid, pendingMermaid } = {}) {
    return runSerialized(async () => {
      const now = Date.now();
      const normalized = normalizeSceneObject(scene);
      if (typeof sourceMermaid === "string" && sourceMermaid.trim()) {
        normalized.customData = { ...(normalized.customData || {}), mermaid: sourceMermaid };
      }

      if (isWorkspaceBoardId(id)) {
        const absPath = decodeWorkspaceBoardId(id);
        if (!absPath) throw new Error("Invalid workspace board id");
        const projects = typeof listProjects === "function" ? await listProjects() : [];
        if (!isPathInsideAnyProject(absPath, projects)) {
          throw new Error("Workspace file is outside currently open projects");
        }
        atomicWriteJson(absPath, normalized);
        return getBoard(id);
      }

      const idx = ensureAtLeastOneBoard();
      const entry = idx.boards.find((b) => b.id === id);
      if (!entry) throw new Error(`Board "${id}" not found`);

      atomicWriteJson(boardFilePath(id), normalized);
      if (typeof title === "string" && title.trim()) {
        entry.title = title.trim().slice(0, 120);
      }
      entry.updatedAt = now;
      entry.elementCount = activeElementsOf(normalized).length;
      if (typeof sourceMermaid === "string") entry.sourceMermaid = sourceMermaid;
      if (typeof pendingMermaid === "string") entry.pendingMermaid = pendingMermaid;
      writeIndex(idx);
      return { meta: { ...entry }, scene: normalized };
    });
  }

  async function renameBoard(id, newTitle) {
    return runSerialized(async () => {
      if (isWorkspaceBoardId(id)) {
        throw new Error("Renaming workspace files from the board list is disabled for safety");
      }
      const clean = String(newTitle || "").trim().slice(0, 120);
      if (!clean) throw new Error("Title cannot be empty");
      const idx = ensureAtLeastOneBoard();
      const entry = idx.boards.find((b) => b.id === id);
      if (!entry) throw new Error(`Board "${id}" not found`);
      entry.title = clean;
      entry.updatedAt = Date.now();
      writeIndex(idx);
      return { ...entry };
    });
  }

  async function deleteBoard(id) {
    return runSerialized(async () => {
      if (isWorkspaceBoardId(id)) {
        throw new Error("Workspace .excalidraw files cannot be deleted from here; delete them in the file explorer instead");
      }
      const idx = ensureAtLeastOneBoard();
      const i = idx.boards.findIndex((b) => b.id === id);
      if (i < 0) throw new Error(`Board "${id}" not found`);
      const [removed] = idx.boards.splice(i, 1);
      const fp = boardFilePath(id);
      try {
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch {
        /* ignore */
      }
      writeIndex(idx);
      ensureAtLeastOneBoard();
      return removed;
    });
  }

  async function exportBoardToWorkspace(id, { projectId = "", relativePath = "" } = {}) {
    const { meta, scene } = await getBoard(id);
    const safeName = (meta.title || "diagram").replace(/[<>:"/\\|?*]+/g, "-").trim() || "diagram";
    const rel = relativePath && relativePath.trim() ? relativePath.trim() : `docs/diagrams/${safeName}.excalidraw`;
    return createBoard({
      title: meta.title,
      scene,
      sourceMermaid: meta.sourceMermaid,
      workspacePath: rel,
      projectId,
    });
  }

  async function findBoardByIdOrTitle(ref) {
    const q = String(ref || "").trim();
    if (!q) return null;
    const all = await listBoards({ rescanWorkspace: true });
    const exactId = all.find((b) => b.id === q);
    if (exactId) return exactId;
    const lower = q.toLowerCase();
    const exactTitle = all.find((b) => b.title.toLowerCase() === lower || (b.relativePath && b.relativePath.toLowerCase() === lower));
    if (exactTitle) return exactTitle;
    return all.find((b) => b.title.toLowerCase().includes(lower) || (b.relativePath && b.relativePath.toLowerCase().includes(lower))) || null;
  }

  return {
    resolveBaseDir,
    listBoards,
    getBoard,
    createBoard,
    saveBoard,
    renameBoard,
    deleteBoard,
    exportBoardToWorkspace,
    findBoardByIdOrTitle,
    scanWorkspaceBoards,
  };
}
