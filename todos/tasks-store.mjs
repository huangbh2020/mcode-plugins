/**
 * Mcode Todos — Worker-side task store (v2.1).
 *
 * The panel keeps its IndexedDB snapshot as the UI cache, but this module is
 * the authoritative copy inside the trusted worker so AI tools (`chat:tools`)
 * and `@todos` mentions can read / mutate tasks even while the panel is closed.
 *
 *  - Persisted in the plugin's private host KV (`storage:own`), bucketed to
 *    respect the 64 KiB per-value cap; oversized tasks are chunked.
 *  - All mutations run through one promise chain (panel pushes and AI edits
 *    never interleave mid-write).
 *  - A panel push carries the `rev` it was based on; if the store moved on in
 *    the meantime (AI edits the panel has not applied yet) the two payloads
 *    are merged with the same task-level LWW + tombstones rules the panel uses
 *    for cloud sync, so neither side silently loses work.
 *
 * Pure Node (no Electron); `storage` is injected so the module can be exercised
 * headlessly with an in-memory KV.
 */

export const DEFAULT_LISTS = [
  { id: "inbox", name: "收集箱", color: "#5b8def", builtin: true },
  { id: "work", name: "工作研发", color: "#34c77b" },
  { id: "personal", name: "日常个人", color: "#a855f7" },
];

const META_KEY = "tasks.v2.meta";
const TOMBSTONES_KEY = "tasks.v2.tombstones";
const BUCKET_PREFIX = "tasks.v2.b";
const CHUNK_PREFIX = "tasks.v2.c.";
/** JSON-serialized bytes per KV value; the host rejects values above 64 KiB. */
const BUCKET_LIMIT_BYTES = 60 * 1024;
const CHUNK_LIMIT_BYTES = 56 * 1024;
const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const REPEAT_RULES = new Set(["none", "daily", "weekdays", "weekly", "monthly"]);

export function getTaskStatus(node) {
  if (node?.done) return "done";
  if (node?.status === "in_progress") return "in_progress";
  return "todo";
}

/* ── Date utilities (local time; YYYY-MM-DD strings like the panel) ── */

export function fmtYMD(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function todayYMD() {
  return fmtYMD(new Date());
}

function parseYMD(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ""));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return { y, mo, d };
}

export function addDaysYMD(baseYmd, delta) {
  const p = parseYMD(baseYmd) ?? { y: 1970, mo: 1, d: 1 };
  const dt = new Date(p.y, p.mo - 1, p.d);
  dt.setDate(dt.getDate() + delta);
  return fmtYMD(dt);
}

export function daysBetweenYMD(a, b) {
  const pa = parseYMD(a);
  const pb = parseYMD(b);
  if (!pa || !pb) return 0;
  const ta = Date.UTC(pa.y, pa.mo - 1, pa.d);
  const tb = Date.UTC(pb.y, pb.mo - 1, pb.d);
  return Math.round((tb - ta) / 86400000);
}

function msToYMD(ms) {
  return typeof ms === "number" && Number.isFinite(ms) ? fmtYMD(new Date(ms)) : "";
}

/** Normalize a loose date input (YYYY-MM-DD, YYYY/MM/DD, ISO datetime) to YYYY-MM-DD or "". */
export function coerceDate(input) {
  if (input === undefined || input === null || input === "") return "";
  const s = String(input).trim();
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s);
  if (!m) return "";
  return `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`;
}

/** Normalize a time input (H:mm, HH:mm, HH:mm:ss, "am"/"上午", "pm"/"下午") or "". */
export function coerceTime(input) {
  if (input === undefined || input === null || input === "") return "";
  const s = String(input).trim();
  const lower = s.toLowerCase();
  if (lower === "am" || s === "上午") return "am";
  if (lower === "pm" || s === "下午") return "pm";
  const m = /^(\d{1,2}):(\d{2})/.exec(s);
  if (!m) return "";
  return `${String(m[1]).padStart(2, "0")}:${m[2]}`;
}

/** Monday-based week range containing `ymd` (Chinese convention). */
export function weekRange(ymd) {
  const p = parseYMD(ymd) ?? parseYMD(todayYMD());
  const dt = new Date(p.y, p.mo - 1, p.d);
  const dow = dt.getDay(); // 0 = Sunday
  const offset = dow === 0 ? -6 : 1 - dow;
  const from = addDaysYMD(ymd, offset);
  return { from, to: addDaysYMD(from, 6) };
}

export function monthRange(ymd) {
  const p = parseYMD(ymd) ?? parseYMD(todayYMD());
  const lastDay = new Date(p.y, p.mo, 0).getDate();
  return {
    from: `${p.y}-${String(p.mo).padStart(2, "0")}-01`,
    to: `${p.y}-${String(p.mo).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
  };
}

export function computeNextRepeatDate(dateStr, repeat) {
  const base = dateStr || todayYMD();
  const p = parseYMD(base) ?? parseYMD(todayYMD());
  const dt = new Date(p.y, p.mo - 1, p.d);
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

export function advanceScheduleForRepeat(startDate, dueDate, repeat) {
  if (startDate && dueDate) {
    const span = Math.max(0, daysBetweenYMD(startDate, dueDate));
    const nextStart = computeNextRepeatDate(startDate, repeat);
    return { startDate: nextStart, dueDate: addDaysYMD(nextStart, span) };
  }
  if (dueDate) return { startDate: "", dueDate: computeNextRepeatDate(dueDate, repeat) };
  if (startDate) return { startDate: computeNextRepeatDate(startDate, repeat), dueDate: "" };
  return { startDate: "", dueDate: computeNextRepeatDate(todayYMD(), repeat) };
}

/* ── Node normalization (mirrors db.ts normalizeTaskTree + defaults) ── */

const PRIORITY_BY_NAME = { high: 0, medium: 1, low: 2, none: 3 };
const PRIORITY_NAMES = ["high", "medium", "low", "none"];

export function priorityToName(p) {
  return PRIORITY_NAMES[p] ?? "none";
}

export function uid(prefix = "t") {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function str(v, fallback = "") {
  return typeof v === "string" ? v : fallback;
}

export function normalizeNode(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = str(raw.id);
  if (!id) return null;
  const priority = Number.isInteger(raw.priority) && raw.priority >= 0 && raw.priority <= 3 ? raw.priority : 1;
  const status = raw.done === true
    ? "done"
    : raw.status === "in_progress"
      ? "in_progress"
      : raw.status === "done" && raw.done === undefined
        ? "done"
        : "todo";
  const done = status === "done";
  const images = Array.isArray(raw.images)
    ? raw.images
        .filter((im) => im && typeof im === "object" && typeof im.id === "string")
        .map((im) => ({
          id: im.id,
          name: str(im.name, "image"),
          mimeType: str(im.mimeType, "image/png"),
          sizeBytes: Number.isFinite(im.sizeBytes) ? im.sizeBytes : 0,
          ...(Number.isFinite(im.width) ? { width: im.width } : {}),
          ...(Number.isFinite(im.height) ? { height: im.height } : {}),
          ...(typeof im.url === "string" && im.url.trim() ? { url: im.url.trim() } : {}),
          ...(typeof im.storageKey === "string" && im.storageKey.trim() ? { storageKey: im.storageKey.trim() } : {}),
          ...(typeof im.provider === "string" && im.provider.trim() ? { provider: im.provider.trim() } : {}),
          createdAt: Number.isFinite(im.createdAt) ? im.createdAt : Date.now(),
        }))
    : [];
  return {
    // Forward-compatible: keep fields newer panel builds may add on top of
    // the ones this worker knows how to normalize.
    ...raw,
    id,
    title: str(raw.title),
    listId: str(raw.listId, "inbox"),
    projectId: typeof raw.projectId === "string" ? raw.projectId : null,
    priority,
    done,
    status,
    startDate: str(raw.startDate),
    startTime: str(raw.startTime),
    dueDate: str(raw.dueDate),
    dueTime: str(raw.dueTime),
    repeat: REPEAT_RULES.has(raw.repeat) ? raw.repeat : "none",
    tags: Array.isArray(raw.tags)
      ? Array.from(new Set(raw.tags.filter((t) => typeof t === "string").map((t) => t.trim().replace(/^#+/, "")).filter(Boolean)))
      : [],
    notes: str(raw.notes),
    images,
    children: Array.isArray(raw.children) ? raw.children.map(normalizeNode).filter(Boolean) : [],
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
    // Exact completion time (v2.1+); absent on tasks completed by older builds
    // and on open tasks (un-checking clears it).
    ...(done && Number.isFinite(raw.completedAt) ? { completedAt: raw.completedAt } : {}),
    ...(raw.createdBy === "ai" ? { createdBy: "ai" } : {}),
    ...(typeof raw.createdSessionId === "string" && raw.createdSessionId ? { createdSessionId: raw.createdSessionId } : {}),
  };
}

export function normalizeTaskTree(nodes) {
  if (!Array.isArray(nodes)) return [];
  return nodes.map(normalizeNode).filter(Boolean);
}

export function pruneTombstones(tombstones, now = Date.now()) {
  const out = {};
  for (const [id, ts] of Object.entries(tombstones ?? {})) {
    if (typeof ts === "number" && Number.isFinite(ts) && now - ts < TOMBSTONE_TTL_MS) out[id] = ts;
  }
  return out;
}

export function flattenTasks(list, out = []) {
  for (const t of list) {
    out.push(t);
    if (Array.isArray(t.children) && t.children.length > 0) flattenTasks(t.children, out);
  }
  return out;
}

/** Every node with its parent chain: `{ node, parent, parentList, depth }`. */
export function walkTasks(list, out = [], parent = null, depth = 0) {
  for (const t of list) {
    out.push({ node: t, parent, parentList: list, depth });
    if (Array.isArray(t.children) && t.children.length > 0) walkTasks(t.children, out, t, depth + 1);
  }
  return out;
}

export function findById(id, list) {
  return walkTasks(list).find((e) => e.node.id === id) ?? null;
}

export function countSubtasks(task) {
  let total = 0;
  let done = 0;
  walkTasks(task.children ?? []).forEach((e) => {
    total++;
    if (e.node.done) done++;
  });
  return { total, done };
}

/* ── LWW merge (port of db.ts mergeRemotePayloads, used on stale panel push) ── */

function mergeTaskTrees(localList, remoteList, tombstones) {
  const localMap = new Map(localList.map((t) => [t.id, t]));
  const remoteMap = new Map(remoteList.map((t) => [t.id, t]));
  const orderedIds = [];
  const seen = new Set();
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
  const out = [];
  for (const id of orderedIds) {
    const loc = localMap.get(id);
    const rem = remoteMap.get(id);
    const delAt = tombstones[id] ?? 0;
    const locAlive = loc && delAt < (loc.updatedAt || 0);
    const remAlive = rem && delAt < (rem.updatedAt || 0);
    if (!locAlive && !remAlive) continue;
    if (locAlive && remAlive) {
      const winner = loc.updatedAt >= rem.updatedAt ? loc : rem;
      out.push({ ...winner, children: mergeTaskTrees(loc.children, rem.children, tombstones) });
    } else if (locAlive) {
      out.push({ ...loc, children: mergeTaskTrees(loc.children, [], tombstones) });
    } else {
      out.push({ ...rem, children: mergeTaskTrees([], rem.children, tombstones) });
    }
  }
  return out;
}

function mergeLists(localLists, remoteLists, tombstones) {
  const map = new Map();
  map.set("inbox", { ...DEFAULT_LISTS[0] });
  const apply = (arr) => {
    for (const l of arr ?? []) {
      if (!l || typeof l.id !== "string" || l.id === "inbox") continue;
      if (tombstones[`list:${l.id}`]) continue;
      map.set(l.id, { ...l });
    }
  };
  apply(remoteLists);
  apply(localLists);
  return Array.from(map.values());
}

/** Task-level LWW union of two payloads (tombstones win over older edits). */
export function mergePayloads(local, other) {
  if (!other) {
    return {
      tasks: normalizeTaskTree(local.tasks),
      lists: (local.lists ?? []).map((l) => ({ ...l })),
      sortBy: local.sortBy ?? "date",
      tombstones: pruneTombstones(local.tombstones ?? {}),
    };
  }
  const tombstones = pruneTombstones({ ...(other.tombstones ?? {}), ...(local.tombstones ?? {}) }, Date.now());
  // Keep the later tombstone timestamp per id.
  for (const [k, v] of Object.entries(other.tombstones ?? {})) {
    if (typeof v === "number") tombstones[k] = Math.max(tombstones[k] ?? 0, v);
  }
  return {
    tasks: mergeTaskTrees(normalizeTaskTree(local.tasks), normalizeTaskTree(other.tasks), tombstones),
    lists: mergeLists(local.lists ?? [], other.lists ?? [], tombstones),
    sortBy: local.updatedAt >= (other.updatedAt || 0) || !other.sortBy ? local.sortBy ?? "date" : other.sortBy,
    tombstones,
  };
}

/* ── KV packing: buckets of root tasks, oversized tasks chunked ── */

function byteLength(s) {
  return Buffer.byteLength(s, "utf8");
}

/** Split a string into pieces whose UTF-8 length is <= maxBytes (never breaks a char). */
function splitByBytes(s, maxBytes) {
  const buf = Buffer.from(s, "utf8");
  if (buf.length <= maxBytes) return [s];
  const parts = [];
  let start = 0;
  while (start < buf.length) {
    let end = Math.min(start + maxBytes, buf.length);
    if (end < buf.length) {
      while (end > start && (buf[end] & 0xc0) === 0x80) end--;
    }
    parts.push(buf.subarray(start, end).toString("utf8"));
    start = end;
  }
  return parts;
}

/**
 * Pack root tasks into KV values.
 * Returns `{ buckets: unknown[][], chunks: Map<key, string> }`; a task too large
 * for one value becomes a `{ __chunk: { id, n } }` placeholder + string chunks.
 */
export function unpackBuckets(buckets) {
  const out = [];
  const placeholders = [];
  for (const bucket of buckets) {
    if (!Array.isArray(bucket)) continue;
    for (const item of bucket) {
      if (item && typeof item === "object" && item.__chunk) placeholders.push(item.__chunk);
      else out.push(item);
    }
  }
  return { tasks: out, placeholders };
}

export function packTasks(rootTasks) {
  const buckets = [];
  const chunks = new Map();
  let current = [];
  let currentBytes = 2; // array brackets
  const flush = () => {
    if (current.length > 0) buckets.push(current);
    current = [];
    currentBytes = 2;
  };
  for (const task of rootTasks) {
    const json = JSON.stringify(task);
    const size = byteLength(json);
    if (size > BUCKET_LIMIT_BYTES) {
      flush();
      const parts = splitByBytes(json, CHUNK_LIMIT_BYTES);
      parts.forEach((p, i) => chunks.set(`${CHUNK_PREFIX}${task.id}.${i}`, p));
      buckets.push([{ __chunk: { id: task.id, n: parts.length } }]);
      continue;
    }
    const add = size + (current.length > 0 ? 1 : 0);
    if (currentBytes + add > BUCKET_LIMIT_BYTES) flush();
    current.push(task);
    currentBytes += size + (current.length > 1 ? 1 : 0);
  }
  flush();
  return { buckets, chunks };
}

/* ── Store ── */

/**
 * @param {{ storage: { get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void>, delete(key: string): Promise<void> }, log?: { warn(msg: string): void, error(msg: string): void } }} deps
 */
export function createTaskStore(deps) {
  const storage = deps.storage;
  const log = deps.log ?? { warn() {}, error() {} };
  const mem = {
    loaded: false,
    initialized: false,
    rev: 0,
    tasks: [],
    lists: DEFAULT_LISTS.map((l) => ({ ...l })),
    sortBy: "date",
    tombstones: {},
    updatedAt: 0,
  };
  /** Keys written by the previous persist, so shrinking datasets drop stale buckets/chunks. */
  let writtenKeys = new Set();
  let chain = Promise.resolve();

  const serialize = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };

  async function readChunked(placeholders) {
    const out = [];
    for (const ph of placeholders) {
      const parts = [];
      for (let i = 0; i < ph.n; i++) {
        const v = await storage.get(`${CHUNK_PREFIX}${ph.id}.${i}`);
        parts.push(typeof v === "string" ? v : "");
      }
      try {
        out.push(normalizeNode(JSON.parse(parts.join(""))));
      } catch (err) {
        log.warn(`task ${ph.id} chunked payload is corrupt: ${String(err)}`);
      }
    }
    return out.filter(Boolean);
  }

  async function load() {
    if (mem.loaded) return mem;
    let meta = null;
    try {
      meta = await storage.get(META_KEY);
    } catch (err) {
      log.warn(`tasks-store: read meta failed: ${String(err)}`);
    }
    if (!meta || typeof meta !== "object" || typeof meta.bucketCount !== "number") {
      mem.loaded = true;
      mem.initialized = false;
      return mem;
    }
    const tombstonesRaw = await storage.get(TOMBSTONES_KEY);
    const bucketValues = await Promise.all(
      Array.from({ length: meta.bucketCount }, (_, i) => storage.get(`${BUCKET_PREFIX}${i}`)),
    );
    // Walk the buckets in order so root positions stay stable; chunked tasks
    // are reassembled in place from their string pieces.
    const placeholders = [];
    for (const bucket of bucketValues) {
      if (!Array.isArray(bucket)) continue;
      for (const item of bucket) {
        if (item && typeof item === "object" && item.__chunk) placeholders.push(item.__chunk);
      }
    }
    const chunked = await readChunked(placeholders);
    const merged = [];
    let chunkIdx = 0;
    for (const bucket of bucketValues) {
      if (!Array.isArray(bucket)) continue;
      for (const item of bucket) {
        if (item && typeof item === "object" && item.__chunk) {
          const restored = chunked[chunkIdx++];
          if (restored) merged.push(restored);
        } else if (item) {
          merged.push(item);
        }
      }
    }
    mem.tasks = normalizeTaskTree(merged);
    mem.lists = Array.isArray(meta.lists) && meta.lists.length > 0 ? meta.lists : DEFAULT_LISTS.map((l) => ({ ...l }));
    mem.sortBy = meta.sortBy === "manual" || meta.sortBy === "priority" || meta.sortBy === "date" ? meta.sortBy : "date";
    mem.tombstones = tombstonesRaw && typeof tombstonesRaw === "object" ? tombstonesRaw : {};
    mem.rev = Number.isFinite(meta.rev) ? meta.rev : 1;
    mem.updatedAt = Number.isFinite(meta.updatedAt) ? meta.updatedAt : 0;
    mem.initialized = true;
    mem.loaded = true;
    return mem;
  }

  async function persist() {
    const { buckets, chunks } = packTasks(mem.tasks);
    const keys = new Set([META_KEY, TOMBSTONES_KEY]);
    for (let i = 0; i < buckets.length; i++) keys.add(`${BUCKET_PREFIX}${i}`);
    for (const k of chunks.keys()) keys.add(k);
    const meta = {
      v: 2,
      rev: mem.rev,
      updatedAt: mem.updatedAt,
      lists: mem.lists,
      sortBy: mem.sortBy,
      bucketCount: buckets.length,
    };
    await storage.set(META_KEY, meta);
    await storage.set(TOMBSTONES_KEY, mem.tombstones);
    for (let i = 0; i < buckets.length; i++) {
      await storage.set(`${BUCKET_PREFIX}${i}`, buckets[i]);
    }
    for (const [k, v] of chunks) await storage.set(k, v);
    for (const stale of writtenKeys) {
      if (!keys.has(stale)) await storage.delete(stale);
    }
    writtenKeys = keys;
  }

  function payload() {
    return {
      schemaVersion: 1,
      updatedAt: mem.updatedAt,
      tasks: mem.tasks,
      lists: mem.lists,
      sortBy: mem.sortBy,
      tombstones: mem.tombstones,
    };
  }

  function touchRev() {
    mem.rev += 1;
    mem.updatedAt = Date.now();
  }

  return {
    /** Load from KV (once) and return `{ initialized, payload, rev }`. */
    getAll() {
      return serialize(async () => {
        await load();
        if (!mem.initialized) return { initialized: false, payload: null, rev: 0 };
        return { initialized: true, payload: payload(), rev: mem.rev };
      });
    },

    /**
     * Panel push (full payload). `baseRev` is the store revision the panel's
     * state was built on. Returns `{ rev, merged }`; when the store had moved
     * on, the result is an LWW merge and callers should re-broadcast it.
     */
    replace({ payload: incoming, baseRev }) {
      return serialize(async () => {
        await load();
        if (!incoming || !Array.isArray(incoming.tasks)) {
          throw new Error("tasks.replace: payload.tasks must be an array");
        }
        const normalized = {
          tasks: normalizeTaskTree(incoming.tasks),
          lists: Array.isArray(incoming.lists) ? incoming.lists : mem.lists,
          sortBy: incoming.sortBy ?? mem.sortBy,
          tombstones: incoming.tombstones && typeof incoming.tombstones === "object" ? incoming.tombstones : {},
          updatedAt: Number.isFinite(incoming.updatedAt) ? incoming.updatedAt : Date.now(),
        };
        let merged = false;
        // Exact-rev push is a plain replace; anything else (store moved on, or
        // the panel did not say) is an LWW merge so concurrent AI edits survive.
        if (!mem.initialized || baseRev === mem.rev) {
          mem.tasks = normalized.tasks;
          mem.lists = normalized.lists.length > 0 ? normalized.lists : mem.lists;
          mem.sortBy = normalized.sortBy;
          mem.tombstones = pruneTombstones(normalized.tombstones);
        } else {
          const result = mergePayloads(normalized, payload());
          mem.tasks = result.tasks;
          mem.lists = result.lists;
          mem.sortBy = result.sortBy;
          mem.tombstones = result.tombstones;
          merged = true;
        }
        mem.initialized = true;
        touchRev();
        await persist();
        return { ok: true, rev: mem.rev, merged, payload: payload() };
      });
    },

    /** Used internally by AI mutations after they edit `mem` through `mutate`. */
    mutate(fn) {
      return serialize(async () => {
        await load();
        if (!mem.initialized) {
          mem.initialized = true;
          mem.lists = DEFAULT_LISTS.map((l) => ({ ...l }));
          mem.rev = 0;
        }
        const result = await fn(mem);
        // Handlers that turn out to be no-ops return `skipPersist` so the
        // revision only moves for real changes.
        if (result && result.skipPersist) {
          return { ...result, rev: mem.rev, payload: payload(), unchanged: true };
        }
        touchRev();
        await persist();
        return { ...result, rev: mem.rev, payload: payload() };
      });
    },

    /** Read-only snapshot access (loads if needed). */
    read(fn) {
      return serialize(async () => {
        await load();
        return fn(mem);
      });
    },
  };
}

/* ── List / project resolution helpers ── */

export function resolveList(lists, input) {
  if (!input) return lists.find((l) => l.id === "inbox") ?? lists[0] ?? null;
  const want = String(input).trim();
  const exact = lists.find((l) => l.id === want);
  if (exact) return exact;
  const lower = want.toLowerCase();
  const byName = lists.find((l) => l.name.toLowerCase() === lower);
  if (byName) return byName;
  const partial = lists.filter((l) => l.name.toLowerCase().includes(lower));
  return partial.length === 1 ? partial[0] : null;
}

export function resolveProject(projects, input) {
  if (!input) return null;
  const want = String(input).trim();
  const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const list = Array.isArray(projects) ? projects : [];
  const exact = list.find((p) => p.id === want);
  if (exact) return exact;
  const byPath = list.find((p) => norm(p.path) === norm(want));
  if (byPath) return byPath;
  const lower = want.toLowerCase();
  const byName = list.filter((p) => String(p.name ?? "").toLowerCase() === lower);
  if (byName.length === 1) return byName[0];
  const suffix = list.filter((p) => norm(p.path).endsWith(norm(want)) || String(p.name ?? "").toLowerCase().includes(lower));
  return suffix.length === 1 ? suffix[0] : null;
}

/* ── Ranges & summaries (shared by chat tools) ── */

function taskEnd(node) {
  return node.dueDate || node.startDate || "";
}

export function taskStart(node) {
  return node.startDate || node.dueDate || "";
}

/** Completion timestamp: exact when known, else last update of a done task. */
export function completedMs(node) {
  if (!node.done) return null;
  return Number.isFinite(node.completedAt) ? node.completedAt : node.updatedAt;
}

export function isOverdue(node, today) {
  const end = taskEnd(node);
  if (!end || node.done) return false;
  if (end < today) return true;
  if (end === today) {
    const time = node.dueDate ? node.dueTime : node.startTime;
    if (time && /^\d{2}:\d{2}$/.test(time)) {
      const now = new Date();
      const nowHM = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      return time < nowHM;
    }
  }
  return false;
}

/** Schedule overlaps [from, to]? Tasks without any date never fall in a range. */
export function scheduleInRange(node, from, to) {
  const start = taskStart(node);
  const end = taskEnd(node);
  if (!start && !end) return false;
  const s = start || end;
  const e = end || start;
  return s <= to && e >= from;
}

const RANGE_LABELS = {
  zh: { today: "今天", this_week: "本周", last_week: "上周", this_month: "本月", last_month: "上个月", all: "全部" },
  en: { today: "Today", this_week: "This week", last_week: "Last week", this_month: "This month", last_month: "Last month", all: "All" },
};

export function resolveRange(input = {}, today = todayYMD(), locale = "zh") {
  const L = RANGE_LABELS[locale === "en" ? "en" : "zh"];
  const from = coerceDate(input.from);
  const to = coerceDate(input.to);
  if (from || to) {
    const f = from || to || today;
    const t = to || from || today;
    return f <= t ? { from: f, to: t, label: `${f} ~ ${t}`, kind: "custom" } : { from: t, to: f, label: `${t} ~ ${f}`, kind: "custom" };
  }
  switch (input.range) {
    case "today":
      return { from: today, to: today, label: L.today, kind: "today" };
    case "last_week": {
      const w = weekRange(addDaysYMD(today, -7));
      return { ...w, label: L.last_week, kind: "last_week" };
    }
    case "this_month": {
      const r = monthRange(today);
      return { ...r, label: L.this_month, kind: "this_month" };
    }
    case "last_month": {
      const p = parseYMD(today);
      const prev = new Date(p.y, p.mo - 2, 1);
      const ymd = fmtYMD(prev);
      const r = monthRange(ymd);
      return { ...r, label: L.last_month, kind: "last_month" };
    }
    case "all":
      return { from: "", to: "", label: L.all, kind: "all" };
    case "this_week":
    default: {
      const w = weekRange(today);
      return { ...w, label: L.this_week, kind: "this_week" };
    }
  }
}

function excerpt(text, maxChars) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  return s.length > maxChars ? `${s.slice(0, maxChars)}…` : s;
}

function checkbox(node) {
  const st = getTaskStatus(node);
  if (st === "done") return "[x]";
  if (st === "in_progress") return "[-]";
  return "[ ]";
}

function formatTimeLabel(t, locale = "zh") {
  if (t === "am") return locale === "en" ? "AM" : "上午";
  if (t === "pm") return locale === "en" ? "PM" : "下午";
  return t || "";
}

function scheduleLabel(node, locale = "zh") {
  const st = formatTimeLabel(node.startTime, locale);
  const dt = formatTimeLabel(node.dueTime, locale);
  const dailyWord = locale === "en" ? "Daily" : "每天";
  if (node.repeat === "daily" && !node.startDate && !node.dueDate) {
    return dt ? `${dailyWord} ${dt}` : dailyWord;
  }
  if (node.startDate && node.dueDate) {
    if (node.startDate === node.dueDate) {
      const d = node.dueDate;
      if (st && dt) return st === dt ? `${d} ${st}` : `${d} ${st}~${dt}`;
      if (st || dt) return `${d} ${st || dt}`;
      return d;
    }
    const left = st ? `${node.startDate} ${st}` : node.startDate;
    const right = dt ? `${node.dueDate} ${dt}` : node.dueDate;
    return `${left} ~ ${right}`;
  }
  const d = node.dueDate || node.startDate || "";
  const t = node.dueDate ? dt : st;
  return d ? (t ? `${d} ${t}` : d) : "";
}

/**
 * Structured digest of tasks for a period. Completion is attributed by
 * `completedAt` (exact for v2.1+, else the done task's last update time).
 * `locale` picks the wording of the markdown digest ("zh" | "en").
 */
const SUMMARY_TEXT = {
  zh: {
    allTitle: "待办总结 · 全部",
    title: (label, from, to) => `待办总结 · ${label}(${from} ~ ${to})`,
    metric: "指标",
    count: "数量",
    completed: "本期完成",
    created: "本期新建",
    inProgress: "进行中(状态)",
    scheduled: "排期在本期(未完成)",
    overdue: "逾期未完成",
    openTotal: "未完成总数",
    completedHeading: "本期完成",
    inProgressHeading: "进行中",
    scheduledHeading: "本期排期",
    overdueHeading: "逾期未完成",
    createdHeading: "本期新建",
    tagsHeading: "标签分布",
    none: "(无)",
    notes: "备注",
    high: "高优先级",
    doneMark: "已完成",
    inProgressMark: "进行中",
  },
  en: {
    allTitle: "Todos summary · All",
    title: (label, from, to) => `Todos summary · ${label} (${from} ~ ${to})`,
    metric: "Metric",
    count: "Count",
    completed: "Completed",
    created: "Created",
    inProgress: "In progress (status)",
    scheduled: "Scheduled in period (open)",
    overdue: "Overdue & open",
    openTotal: "Total open",
    completedHeading: "Completed",
    inProgressHeading: "In progress",
    scheduledHeading: "Scheduled",
    overdueHeading: "Overdue & open",
    createdHeading: "Created",
    tagsHeading: "Tags",
    none: "(none)",
    notes: "Notes",
    high: "High priority",
    doneMark: "done",
    inProgressMark: "in progress",
  },
};

export function buildSummary({ tasks, lists, range, today, noteExcerptChars = 240, locale = "zh" }) {
  const { from, to, label, kind } = range;
  const T = SUMMARY_TEXT[locale === "en" ? "en" : "zh"];
  const listName = (id) => lists.find((l) => l.id === id)?.name ?? id ?? "";
  const all = flattenTasks(tasks);
  const periodAll = kind === "all";

  const inRange = (ymd) => periodAll || (ymd && ymd >= from && ymd <= to);
  const msInRange = (ms) => (ms !== null ? inRange(msToYMD(ms)) : false);

  const completed = all.filter((t) => msInRange(completedMs(t)));
  const created = all.filter((t) => inRange(msToYMD(t.createdAt)));
  const inProgress = all.filter((t) => getTaskStatus(t) === "in_progress");
  const scheduled = all.filter((t) => !t.done && (periodAll ? Boolean(taskEnd(t)) : scheduleInRange(t, from, to)));
  const overdue = all.filter((t) => isOverdue(t, today));
  const open = all.filter((t) => !t.done);

  const tally = (arr, keyOf) => {
    const m = new Map();
    for (const t of arr) {
      const k = keyOf(t);
      if (!k) continue;
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return Array.from(m.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
  };
  const byList = (arr) =>
    tally(arr, (t) => t.listId).map((e) => ({ listId: e.name, name: listName(e.name), count: e.count }));
  const byTag = (arr) => tally(arr.flatMap((t) => t.tags.map((tag) => ({ tag }))), (x) => x.tag);
  const byPriority = (arr) =>
    tally(arr, (t) => priorityToName(t.priority)).map((e) => ({ priority: e.name, count: e.count }));

  const line = (t, withNotes) => {
    const bits = [`${checkbox(t)} ${t.title}`];
    const meta = [];
    const sl = scheduleLabel(t, locale);
    if (sl) meta.push(sl);
    if (t.priority === 0) meta.push(T.high);
    if (t.tags.length) meta.push(t.tags.map((x) => `#${x}`).join(" "));
    if (meta.length) bits[0] += ` (${meta.join(" · ")})`;
    if (withNotes) {
      const ex = excerpt(t.notes, noteExcerptChars);
      if (ex) bits.push(`    - ${T.notes}: ${ex}`);
    }
    return bits.join("\n");
  };

  const md = [];
  md.push(`# ${periodAll ? T.allTitle : T.title(label, from, to)}`);
  md.push("");
  md.push(`| ${T.metric} | ${T.count} |`);
  md.push("| --- | --- |");
  md.push(`| ${T.completed} | ${completed.length} |`);
  md.push(`| ${T.created} | ${created.length} |`);
  md.push(`| ${T.inProgress} | ${inProgress.length} |`);
  md.push(`| ${T.scheduled} | ${scheduled.length} |`);
  md.push(`| ${T.overdue} | ${overdue.length} |`);
  if (periodAll) md.push(`| ${T.openTotal} | ${open.length} |`);
  md.push("");

  md.push(`## ${T.completedHeading}(${completed.length})`);
  if (completed.length === 0) md.push(`- ${T.none}`);
  const completedByList = new Map();
  for (const t of completed) {
    const k = t.listId;
    if (!completedByList.has(k)) completedByList.set(k, []);
    completedByList.get(k).push(t);
  }
  for (const [listId, items] of completedByList) {
    md.push(`### ${listName(listId)}(${items.length})`);
    for (const t of items) md.push(line(t, true));
    md.push("");
  }
  if (completed.length > 0) md.push("");

  if (inProgress.length > 0) {
    md.push(`## ${T.inProgressHeading}(${inProgress.length})`);
    for (const t of inProgress) md.push(line(t, false));
    md.push("");
  }

  md.push(`## ${T.scheduledHeading}(${scheduled.length})`);
  if (scheduled.length === 0) md.push(`- ${T.none}`);
  for (const t of scheduled) md.push(line(t, false));
  md.push("");

  md.push(`## ${T.overdueHeading}(${overdue.length})`);
  if (overdue.length === 0) md.push(`- ${T.none}`);
  for (const t of overdue) md.push(line(t, false));
  md.push("");

  md.push(`## ${T.createdHeading}(${created.length})`);
  if (created.length === 0) md.push(`- ${T.none}`);
  for (const t of created) {
    const st = getTaskStatus(t);
    const mark = st === "done" ? ` · ${T.doneMark}` : st === "in_progress" ? ` · ${T.inProgressMark}` : "";
    md.push(`- ${t.title} — ${listName(t.listId)}${mark}`);
  }
  md.push("");

  const tagTally = byTag(completed.length > 0 ? completed : created);
  if (tagTally.length > 0) {
    md.push(`## ${T.tagsHeading}`);
    md.push(tagTally.map((e) => `- #${e.name}: ${e.count}`).join("\n"));
    md.push("");
  }

  return {
    range: { from, to, label, kind },
    today,
    totals: {
      completed: completed.length,
      created: created.length,
      inProgress: inProgress.length,
      scheduled: scheduled.length,
      overdue: overdue.length,
      open: open.length,
    },
    byList: { completed: byList(completed), created: byList(created) },
    byTag: { completed: byTag(completed), created: byTag(created) },
    byPriority: { completed: byPriority(completed) },
    completed,
    created,
    inProgress,
    scheduled,
    overdue,
    markdown: md.join("\n").trimEnd(),
  };
}
