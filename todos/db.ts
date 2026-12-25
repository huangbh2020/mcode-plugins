/// <reference path="../schemas/plugin-types.d.ts" />

/**
 * Mcode Todos v2 — Data model, IndexedDB persistence (for unlimited long text
 * & compressed image blobs), v1 migration, tree utilities, and safe Markdown.
 */

export type PriorityNum = 0 | 1 | 2 | 3; // 0=high, 1=medium, 2=low, 3=none
export type RepeatRule = "none" | "daily" | "weekdays" | "weekly" | "monthly";
export type TaskStatus = "todo" | "in_progress" | "done";

export interface ImageAttachmentMeta {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  url?: string;
  storageKey?: string;
  provider?: string;
  createdAt: number;
}

export interface TodoNode {
  id: string;
  title: string;
  listId: string;
  projectId: string | null;
  priority: PriorityNum;
  done: boolean;
  status: TaskStatus;
  startDate: string; // YYYY-MM-DD or ""
  startTime: string; // HH:mm, "am", "pm", or ""
  dueDate: string; // YYYY-MM-DD or ""
  dueTime: string; // HH:mm, "am", "pm", or ""
  repeat: RepeatRule;
  tags: string[];
  notes: string;
  images: ImageAttachmentMeta[];
  children: TodoNode[];
  createdAt: number;
  updatedAt: number;
  /** When `done` was set (v2.1+). Lets weekly summaries attribute completions
   *  exactly; older done tasks fall back to `updatedAt`. Cleared when reopened. */
  completedAt?: number;
}

export interface TodoList {
  id: string;
  name: string;
  color: string;
  builtin?: boolean;
}

export interface StoredImageRecord {
  id: string;
  blob: Blob;
  mimeType: string;
  name: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  createdAt: number;
}

export type SortMode = "manual" | "date" | "priority";

export interface PanelWidths {
  nav?: number;
  detail?: number;
}

export interface TodosSnapshot {
  tasks: TodoNode[];
  lists: TodoList[];
  sortBy?: SortMode;
  panelWidths?: PanelWidths;
  tombstones?: Record<string, number>;
  lastSyncedAt?: number;
}

export interface RemoteTodosPayload {
  schemaVersion: 1;
  updatedAt: number;
  tasks: TodoNode[];
  lists: TodoList[];
  sortBy: SortMode;
  tombstones: Record<string, number>;
}

export const DEFAULT_LISTS: TodoList[] = [
  { id: "inbox", name: "收集箱", color: "#5b8def", builtin: true },
  { id: "work", name: "工作研发", color: "#34c77b" },
  { id: "personal", name: "日常个人", color: "#a855f7" },
];

export const LIST_COLOR_PALETTE = [
  "#5b8def",
  "#34c77b",
  "#f59e0b",
  "#ef5350",
  "#a855f7",
  "#ec4899",
  "#14b8a6",
  "#64748b",
];

const DB_NAME = "mcode-todos-v2";
const DB_VERSION = 1;
const STORE_META = "meta";
const STORE_BLOBS = "blobs";
const META_KEY_STATE = "state";
const LEGACY_V1_STORAGE_KEY = "todos.items.v1";

export function uid(prefix = "t"): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/* ── IndexedDB wrapper ── */

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error("Failed to open IndexedDB"));
    };
  });
  return dbPromise;
}

export async function loadSnapshot(): Promise<TodosSnapshot | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_META, "readonly");
      const req = tx.objectStore(STORE_META).get(META_KEY_STATE);
      req.onsuccess = () => resolve((req.result as TodosSnapshot | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    window.mcode.log.warn(`IndexedDB loadSnapshot failed: ${String(err)}`);
    return null;
  }
}

export async function saveSnapshot(snapshot: TodosSnapshot): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_META, "readwrite");
      tx.objectStore(STORE_META).put(snapshot, META_KEY_STATE);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    window.mcode.log.error(`IndexedDB saveSnapshot failed: ${String(err)}`);
  }
}

export async function putImageBlob(record: StoredImageRecord): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_BLOBS, "readwrite");
    tx.objectStore(STORE_BLOBS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getImageBlob(id: string): Promise<StoredImageRecord | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_BLOBS, "readonly");
      const req = tx.objectStore(STORE_BLOBS).get(id);
      req.onsuccess = () => resolve((req.result as StoredImageRecord | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function deleteImageBlob(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_BLOBS, "readwrite");
      tx.objectStore(STORE_BLOBS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore cleanup failures
  }
}

export async function listStoredImageIds(): Promise<string[]> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_BLOBS, "readonly");
      const req = tx.objectStore(STORE_BLOBS).getAllKeys();
      req.onsuccess = () => resolve((req.result as unknown[]).map((k) => String(k)));
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || "image/png" });
}

/** One-time migration from Todos v1 (`todos.items.v1` in Host KV). */
export async function migrateLegacyV1Tasks(): Promise<TodoNode[]> {
  try {
    const raw = await window.mcode.storage.get<
      Array<{
        id?: string;
        title?: string;
        done?: boolean;
        priority?: "high" | "medium" | "low";
        projectId?: string | null;
        createdAt?: number;
      }>
    >(LEGACY_V1_STORAGE_KEY);
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const now = Date.now();
    return raw
      .filter((r) => r && typeof r.title === "string" && r.title.trim())
      .map((r) => ({
        id: r.id || uid("t"),
        title: String(r.title).trim(),
        listId: "inbox",
        projectId: typeof r.projectId === "string" ? r.projectId : null,
        priority: r.priority === "high" ? 0 : r.priority === "low" ? 2 : 1,
        done: Boolean(r.done),
        status: r.done ? "done" : "todo",
        startDate: "",
        startTime: "",
        dueDate: "",
        dueTime: "",
        repeat: "none",
        tags: [],
        notes: "",
        images: [],
        children: [],
        createdAt: typeof r.createdAt === "number" ? r.createdAt : now,
        updatedAt: now,
      }));
  } catch {
    return [];
  }
}

/* ── Image Compression & Blob URL Cache ── */

const blobUrlCache = new Map<string, string>();

export async function resolveImageUrl(id: string): Promise<string | null> {
  const cached = blobUrlCache.get(id);
  if (cached) return cached;
  const rec = await getImageBlob(id);
  if (!rec) return null;
  const url = URL.createObjectURL(rec.blob);
  blobUrlCache.set(id, url);
  return url;
}

export function getCachedImageUrl(id: string): string | null {
  return blobUrlCache.get(id) ?? null;
}

export function revokeImageUrl(id: string): void {
  const url = blobUrlCache.get(id);
  if (url) {
    URL.revokeObjectURL(url);
    blobUrlCache.delete(id);
  }
}

/** Compress large bitmap images (>350KB or >1920px wide) to WebP/JPEG via canvas. */
export async function processAndStoreImage(file: File): Promise<ImageAttachmentMeta> {
  const id = uid("img");
  const name = file.name || `screenshot-${new Date().toTimeString().slice(0, 8).replace(/:/g, "")}.png`;
  const now = Date.now();

  let finalBlob: Blob = file;
  let mimeType = file.type || "image/png";
  let width: number | undefined;
  let height: number | undefined;

  const isCompressible =
    mimeType === "image/png" || mimeType === "image/jpeg" || mimeType === "image/webp" || mimeType === "image/bmp";

  if (isCompressible) {
    try {
      const bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
      const maxEdge = 1920;
      const needsResize = width > maxEdge || height > maxEdge;
      const needsCompress = needsResize || file.size > 380 * 1024;
      if (needsCompress) {
        const scale = needsResize ? Math.min(maxEdge / width, maxEdge / height) : 1;
        const targetW = Math.max(1, Math.round(width * scale));
        const targetH = Math.max(1, Math.round(height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0, targetW, targetH);
          const encoded = await new Promise<Blob | null>((res) =>
            canvas.toBlob((b) => res(b), "image/webp", 0.86),
          );
          if (encoded && encoded.size < file.size) {
            finalBlob = encoded;
            mimeType = encoded.type || "image/webp";
            width = targetW;
            height = targetH;
          }
        }
      }
      bitmap.close();
    } catch {
      // Fallback to original blob if createImageBitmap fails (e.g. SVG)
    }
  }

  const record: StoredImageRecord = {
    id,
    blob: finalBlob,
    mimeType,
    name,
    sizeBytes: finalBlob.size,
    width,
    height,
    createdAt: now,
  };
  await putImageBlob(record);
  const url = URL.createObjectURL(finalBlob);
  blobUrlCache.set(id, url);

  return {
    id,
    name,
    mimeType,
    sizeBytes: finalBlob.size,
    width,
    height,
    createdAt: now,
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/* ── Date Utilities ── */

export function fmtYMD(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function todayYMD(): string {
  return fmtYMD(new Date());
}

export function addDaysYMD(baseYmd: string, delta: number): string {
  const [y, m, d] = baseYmd.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + delta);
  return fmtYMD(dt);
}

export function isClockTime(t: string): boolean {
  return /^\d{2}:\d{2}$/.test(t);
}

export function isOverdue(task: TodoNode, today: string): boolean {
  const endDate = task.dueDate || task.startDate;
  if (!endDate || task.done) return false;
  if (endDate < today) return true;
  const endTime = task.dueDate ? task.dueTime : task.startTime;
  if (endDate === today && isClockTime(endTime)) {
    const now = new Date();
    const nowHM = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    return endTime < nowHM;
  }
  return false;
}

export function hasAnySchedule(task: TodoNode): boolean {
  return Boolean(task.startDate || task.dueDate || task.repeat !== "none");
}

export function isActiveToday(task: TodoNode, today: string): boolean {
  if (!task.startDate && !task.dueDate && task.repeat === "daily") return true;
  if (task.startDate && task.dueDate) {
    return task.startDate <= today && today <= task.dueDate;
  }
  return task.dueDate === today || task.startDate === today;
}

export function isWithin7Days(dateStr: string, today: string): boolean {
  if (!dateStr) return false;
  const limit = addDaysYMD(today, 7);
  return dateStr >= today && dateStr <= limit;
}

export function isActiveWithin7Days(task: TodoNode, today: string): boolean {
  const limit = addDaysYMD(today, 7);
  if (task.startDate && task.dueDate) {
    return task.startDate <= limit && task.dueDate >= today;
  }
  const single = task.dueDate || task.startDate;
  return isWithin7Days(single, today);
}

export function daysBetweenYMD(a: string, b: string): number {
  const [y1, m1, d1] = a.split("-").map(Number);
  const [y2, m2, d2] = b.split("-").map(Number);
  const t1 = Date.UTC(y1, (m1 || 1) - 1, d1 || 1);
  const t2 = Date.UTC(y2, (m2 || 1) - 1, d2 || 1);
  return Math.round((t2 - t1) / 86400000);
}

export function getTaskStatus(task: Pick<TodoNode, "done" | "status">): TaskStatus {
  if (task.done) return "done";
  if (task.status === "in_progress") return "in_progress";
  return "todo";
}

export function isInProgress(task: Pick<TodoNode, "done" | "status">): boolean {
  return !task.done && task.status === "in_progress";
}

export function nextTaskStatus(current: TaskStatus): TaskStatus {
  if (current === "todo") return "in_progress";
  if (current === "in_progress") return "done";
  return "todo";
}

export function normalizeTaskTree(nodes: TodoNode[]): TodoNode[] {
  return nodes.map((n) => {
    const done = Boolean(n.done) || (n.done === undefined && n.status === "done");
    const status: TaskStatus = done ? "done" : n.status === "in_progress" ? "in_progress" : "todo";
    return {
      ...n,
      done,
      status,
      startDate: typeof n.startDate === "string" ? n.startDate : "",
      startTime: typeof n.startTime === "string" ? n.startTime : "",
      dueDate: typeof n.dueDate === "string" ? n.dueDate : "",
      dueTime: typeof n.dueTime === "string" ? n.dueTime : "",
      repeat: n.repeat || "none",
      tags: Array.isArray(n.tags) ? n.tags : [],
      notes: typeof n.notes === "string" ? n.notes : "",
      images: Array.isArray(n.images) ? n.images : [],
      children: Array.isArray(n.children) ? normalizeTaskTree(n.children) : [],
      ...(done && typeof n.completedAt === "number" && Number.isFinite(n.completedAt)
        ? { completedAt: n.completedAt }
        : {}),
    };
  });
}

export function computeNextRepeatDate(dateStr: string, repeat: RepeatRule): string {
  const base = dateStr || todayYMD();
  const [y, m, d] = base.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  if (repeat === "daily") {
    dt.setDate(dt.getDate() + 1);
  } else if (repeat === "weekdays") {
    do {
      dt.setDate(dt.getDate() + 1);
    } while (dt.getDay() === 0 || dt.getDay() === 6);
  } else if (repeat === "weekly") {
    dt.setDate(dt.getDate() + 7);
  } else if (repeat === "monthly") {
    dt.setMonth(dt.getMonth() + 1);
  }
  return fmtYMD(dt);
}

export function advanceScheduleForRepeat(
  startDate: string,
  dueDate: string,
  repeat: RepeatRule,
): { startDate: string; dueDate: string } {
  if (startDate && dueDate) {
    const span = Math.max(0, daysBetweenYMD(startDate, dueDate));
    const nextStart = computeNextRepeatDate(startDate, repeat);
    return { startDate: nextStart, dueDate: addDaysYMD(nextStart, span) };
  }
  if (dueDate) {
    return { startDate: "", dueDate: computeNextRepeatDate(dueDate, repeat) };
  }
  if (startDate) {
    return { startDate: computeNextRepeatDate(startDate, repeat), dueDate: "" };
  }
  return { startDate: "", dueDate: computeNextRepeatDate(todayYMD(), repeat) };
}

/* ── Recursive Tree Helpers ── */

export interface TaskLookup {
  task: TodoNode;
  path: TodoNode[];
  parentList: TodoNode[];
}

export function findTaskWithPath(
  id: string,
  list: TodoNode[],
  trail: TodoNode[] = [],
): TaskLookup | null {
  for (const t of list) {
    if (t.id === id) return { task: t, path: [...trail, t], parentList: list };
    if (t.children.length > 0) {
      const found = findTaskWithPath(id, t.children, [...trail, t]);
      if (found) return found;
    }
  }
  return null;
}

export function isDescendantTask(ancestor: TodoNode, targetId: string): boolean {
  for (const c of ancestor.children) {
    if (c.id === targetId || isDescendantTask(c, targetId)) return true;
  }
  return false;
}

export function countSubtasks(task: TodoNode): { total: number; done: number } {
  let total = 0;
  let done = 0;
  const walk = (arr: TodoNode[]) => {
    for (const c of arr) {
      total++;
      if (c.done) done++;
      if (c.children.length > 0) walk(c.children);
    }
  };
  walk(task.children);
  return { total, done };
}

export function flattenTasks(list: TodoNode[], out: TodoNode[] = []): TodoNode[] {
  for (const t of list) {
    out.push(t);
    if (t.children.length > 0) flattenTasks(t.children, out);
  }
  return out;
}

export function collectImageIds(task: TodoNode): string[] {
  const ids: string[] = [];
  const walk = (n: TodoNode) => {
    for (const im of n.images) ids.push(im.id);
    for (const c of n.children) walk(c);
  };
  walk(task);
  return ids;
}

export function collectAllImageIds(tasks: TodoNode[]): string[] {
  const ids: string[] = [];
  for (const t of tasks) ids.push(...collectImageIds(t));
  return ids;
}

/* ── Bidirectional Cloud Sync Merge (Task-level LWW + Tombstones) ── */

const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export function pruneTombstones(
  tombstones: Record<string, number>,
  now = Date.now(),
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, ts] of Object.entries(tombstones)) {
    if (typeof ts === "number" && Number.isFinite(ts) && now - ts < TOMBSTONE_TTL_MS) {
      out[id] = ts;
    }
  }
  return out;
}

function mergeTaskTrees(
  localList: TodoNode[],
  remoteList: TodoNode[],
  tombstones: Record<string, number>,
): TodoNode[] {
  const localMap = new Map<string, TodoNode>();
  const remoteMap = new Map<string, TodoNode>();
  for (const t of localList) localMap.set(t.id, t);
  for (const t of remoteList) remoteMap.set(t.id, t);

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const t of localList) {
    if (!seen.has(t.id)) {
      seen.add(t.id);
      orderedIds.push(t.id);
    }
  }
  for (const t of remoteList) {
    if (!seen.has(t.id)) {
      seen.add(t.id);
      orderedIds.push(t.id);
    }
  }

  const out: TodoNode[] = [];
  for (const id of orderedIds) {
    const loc = localMap.get(id);
    const rem = remoteMap.get(id);
    const delAt = tombstones[id] ?? 0;

    const locAlive = loc && delAt < (loc.updatedAt || 0);
    const remAlive = rem && delAt < (rem.updatedAt || 0);

    if (!locAlive && !remAlive) continue;

    if (locAlive && remAlive) {
      const winner = loc.updatedAt >= rem.updatedAt ? loc : rem;
      const mergedChildren = mergeTaskTrees(loc.children, rem.children, tombstones);
      out.push({
        ...winner,
        tags: [...winner.tags],
        images: winner.images.map((im) => ({ ...im })),
        children: mergedChildren,
      });
    } else if (locAlive) {
      out.push({
        ...loc,
        tags: [...loc.tags],
        images: loc.images.map((im) => ({ ...im })),
        children: mergeTaskTrees(loc.children, [], tombstones),
      });
    } else if (remAlive) {
      out.push({
        ...rem,
        tags: [...rem.tags],
        images: rem.images.map((im) => ({ ...im })),
        children: mergeTaskTrees([], rem.children, tombstones),
      });
    }
  }
  return out;
}

function mergeTodoLists(
  localLists: TodoList[],
  remoteLists: TodoList[],
  tombstones: Record<string, number>,
): TodoList[] {
  const map = new Map<string, TodoList>();
  map.set("inbox", { ...DEFAULT_LISTS[0] });

  const apply = (arr: TodoList[]) => {
    for (const l of arr) {
      if (!l || typeof l.id !== "string" || l.id === "inbox") continue;
      if (tombstones[`list:${l.id}`]) continue;
      map.set(l.id, { ...l });
    }
  };
  apply(remoteLists);
  apply(localLists);
  return Array.from(map.values());
}

export function mergeRemotePayloads(
  local: RemoteTodosPayload,
  remote: RemoteTodosPayload | null,
): RemoteTodosPayload {
  if (!remote) {
    return {
      schemaVersion: 1,
      updatedAt: local.updatedAt,
      tasks: normalizeTaskTree(local.tasks),
      lists: local.lists.map((l) => ({ ...l })),
      sortBy: local.sortBy,
      tombstones: pruneTombstones(local.tombstones),
    };
  }

  const mergedTombstones: Record<string, number> = {};
  for (const [k, v] of Object.entries(remote.tombstones ?? {})) {
    if (typeof v === "number") mergedTombstones[k] = v;
  }
  for (const [k, v] of Object.entries(local.tombstones ?? {})) {
    if (typeof v === "number") {
      mergedTombstones[k] = Math.max(mergedTombstones[k] ?? 0, v);
    }
  }
  const prunedTombstones = pruneTombstones(mergedTombstones);
  const normLocalTasks = normalizeTaskTree(local.tasks);
  const normRemoteTasks = normalizeTaskTree(remote.tasks);
  const mergedTasks = mergeTaskTrees(normLocalTasks, normRemoteTasks, prunedTombstones);
  const mergedLists = mergeTodoLists(local.lists, remote.lists ?? [], prunedTombstones);

  return {
    schemaVersion: 1,
    updatedAt: Math.max(local.updatedAt || 0, remote.updatedAt || 0, Date.now()),
    tasks: mergedTasks,
    lists: mergedLists,
    sortBy: local.updatedAt >= (remote.updatedAt || 0) ? local.sortBy : (remote.sortBy ?? local.sortBy),
    tombstones: prunedTombstones,
  };
}

/* ── Safe Minimal Markdown Renderer ── */

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function getReferencedImageIds(md: string): Set<string> {
  const ids = new Set<string>();
  const re = /!\[[^\]]*\]\(img:([A-Za-z0-9_-]{1,96})\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(md || "")) !== null) {
    ids.add(m[1]);
  }
  return ids;
}

export function renderMarkdown(md: string, emptyHint: string): string {
  if (!md || !md.trim()) {
    return emptyHint ? `<p class="md-empty">${escapeHtml(emptyHint)}</p>` : "";
  }
  const blocks: string[] = [];
  let text = md.replace(/\r\n/g, "\n");
  text = text.replace(/```(\w*)\n([\s\S]*?)```/g, (_m, _lang, code: string) => {
    const idx = blocks.length;
    blocks.push(`<pre><code>${escapeHtml(code.trimEnd())}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });

  const lines = text.split("\n");
  let html = "";
  let inUl = false;
  const inline = (s: string) =>
    escapeHtml(s)
      .replace(/!\[([^\]]*)\]\(img:([A-Za-z0-9_-]{1,96})\)/g, (_m, alt: string, id: string) => {
        const safeId = escapeHtml(id);
        return `<img class="notes-inline-img" data-blob-id="${safeId}" data-open-lb-id="${safeId}" alt="${alt}" title="${alt}" />`;
      })
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>")
      .replace(/~~([^~]+)~~/g, "<del>$1</del>");

  for (const raw of lines) {
    const line = raw.trimEnd();
    const codeMatch = line.match(/^@@CODEBLOCK_(\d+)@@$/);
    if (codeMatch) {
      if (inUl) {
        html += "</ul>";
        inUl = false;
      }
      html += blocks[Number(codeMatch[1])] ?? "";
      continue;
    }
    if (/^#{1,3}\s+/.test(line)) {
      if (inUl) {
        html += "</ul>";
        inUl = false;
      }
      const lvl = Math.min(3, (line.match(/^(#+)/)?.[1]?.length ?? 1));
      html += `<h${lvl}>${inline(line.replace(/^#+\s+/, ""))}</h${lvl}>`;
    } else if (/^>\s?/.test(line)) {
      if (inUl) {
        html += "</ul>";
        inUl = false;
      }
      html += `<blockquote>${inline(line.replace(/^>\s?/, ""))}</blockquote>`;
    } else if (/^[-*]\s+\[( |x|X)\]\s+/.test(line)) {
      if (!inUl) {
        html += "<ul>";
        inUl = true;
      }
      const checked = /^[-*]\s+\[(x|X)\]/.test(line);
      const body = line.replace(/^[-*]\s+\[( |x|X)\]\s+/, "");
      html += `<li class="md-check">${checked ? "☑" : "☐"} ${inline(body)}</li>`;
    } else if (/^[-*]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      if (!inUl) {
        html += "<ul>";
        inUl = true;
      }
      html += `<li>${inline(line.replace(/^([-*]|\d+\.)\s+/, ""))}</li>`;
    } else if (/^---+$/.test(line.trim())) {
      if (inUl) {
        html += "</ul>";
        inUl = false;
      }
      html += "<hr/>";
    } else if (!line.trim()) {
      if (inUl) {
        html += "</ul>";
        inUl = false;
      }
    } else {
      if (inUl) {
        html += "</ul>";
        inUl = false;
      }
      html += `<p>${inline(line)}</p>`;
    }
  }
  if (inUl) html += "</ul>";
  return html;
}
