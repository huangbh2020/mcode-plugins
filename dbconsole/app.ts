/// <reference path="../schemas/plugin-types.d.ts" />
/**
 * Mcode DB Console v1.0 — Frontend Workbench (zero npm dependencies)
 * Runs inside Mcode's isolated sandboxed webview; all real DB I/O flows through worker.mjs.
 */

type DbType = "mysql" | "pg" | "sqlite" | "mssql";
type EnvType = "prod" | "stage" | "test" | "local";

interface ConnConfig {
  id: string;
  name: string;
  type: DbType;
  env: EnvType;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  filePath?: string;
  ssl?: boolean;
  readonly?: boolean;
  savePassword?: boolean;
  lastDb?: string;
}

interface ColumnMeta {
  name: string;
  type: string;
  pk?: boolean;
  nn?: boolean;
  ai?: boolean;
  uq?: boolean;
  def?: string | null;
  comment?: string;
}

interface TableMeta {
  name: string;
  type: "table" | "view";
  comment?: string;
  rows?: number | null;
  engine?: string;
  pk?: string | null;
  cols: ColumnMeta[];
}

interface IndexMeta {
  name: string;
  unique: boolean;
  type: string;
  columns: string;
}

interface TableDetail extends TableMeta {
  charset?: string;
  indexes: IndexMeta[];
  ddl: string;
}

interface SnippetItem {
  id: string;
  title: string;
  folder: string;
  scope: string; // "global" or connId
  note: string;
  sql: string;
  pinned: boolean;
  updatedAt: number;
}

interface HistoryItem {
  id: string;
  status: "ok" | "err";
  time: string;
  connName: string;
  db: string;
  meta: string;
  sql: string;
}

interface MessageItem {
  level: "ok" | "warn" | "err";
  title: string;
  detail: string;
  sql?: string;
  time: string;
}

interface QueryResultState {
  executedSql: string;
  columns: string[];
  columnTypes: Record<string, string>;
  rows: Record<string, unknown>[];
  rowCount: number;
  affectedRows: number | null;
  durationMs: number;
  limitApplied: boolean;
  tableName: string | null; // non-null only when editable single-table view
  pkCol: string | null;
}

interface QueryTab {
  id: string;
  title: string;
  sql: string;
  mode: "table" | "query";
  tableName: string | null;
  dirty: boolean;
  snippetId?: string;
  filterCol?: string;
  filterOp?: string;
  filterVal?: string;
  sortCol?: string;
  sortDir?: "ASC" | "DESC";
  page?: number;
  result?: QueryResultState | null;
  pendingEdits?: Record<number, Record<string, string | null>>;
}

interface AcItem {
  kind: "table" | "view" | "col" | "kw" | "fn";
  kindLabel: string;
  label: string;
  insert: string;
  meta: string;
  score: number;
  html: string;
}

/* ── Storage keys (dot-separated to match Mcode host KV validation, well under 64 KiB/key) ── */
const KEY_CONNS = "connections.meta";
const KEY_SNIPS = "snippets.v1";
const KEY_HIST = "history.v1";
const KEY_TABS = "tabs.draft";
const KEY_LAYOUT = "ui.layout";
const KEY_SESSION = "session.v1";
const LEGACY_STORAGE_KEYS: Record<string, string> = {
  [KEY_CONNS]: "connections:meta",
  [KEY_SNIPS]: "snippets:v1",
  [KEY_HIST]: "history:v1",
  [KEY_TABS]: "tabs:draft",
  [KEY_LAYOUT]: "ui:layout",
};
const LOCAL_STORAGE_PREFIX = "mcode.dbconsole.";
const MAX_STORAGE_BYTES = 56 * 1024;
/**
 * Session snapshots carry full result grids, so they bypass the 64 KiB/key host KV and live only in
 * the shared `persist:` localStorage partition. Chromium meters that quota in UTF-16 code units
 * (≈10 MiB), so keep the JSON string comfortably below it with headroom for the other keys.
 */
const MAX_SESSION_BYTES = 3 * 1024 * 1024;
const MAX_HISTORY_ITEMS = 120;

const DB_BADGE_TEXT: Record<DbType, string> = { mysql: "My", pg: "Pg", sqlite: "Lt", mssql: "Ms" };

/* ── DOM helpers ── */
const $ = <T extends HTMLElement = HTMLElement>(sel: string, root?: ParentNode): T =>
  (root || document).querySelector(sel) as T;
const $$ = <T extends HTMLElement = HTMLElement>(sel: string, root?: ParentNode): T[] =>
  Array.from((root || document).querySelectorAll(sel)) as T[];
const esc = (s: unknown): string =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const uid = (prefix = "id") => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const nowTime = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

const ENV_LABELS: Record<EnvType, string> = { prod: "生产", stage: "预发", test: "测试", local: "本地" };
const DEFAULT_PORTS: Record<DbType, number> = { mysql: 3306, pg: 5432, sqlite: 0, mssql: 1433 };

const SQL_KW_SET = new Set([
  "SELECT", "FROM", "WHERE", "LEFT", "RIGHT", "INNER", "OUTER", "FULL", "CROSS", "JOIN", "ON",
  "GROUP", "BY", "ORDER", "HAVING", "LIMIT", "OFFSET", "AND", "OR", "NOT", "IN", "IS", "NULL",
  "LIKE", "ILIKE", "BETWEEN", "AS", "DISTINCT", "UNION", "ALL", "CASE", "WHEN", "THEN", "ELSE",
  "END", "EXISTS", "UPDATE", "SET", "INSERT", "INTO", "VALUES", "DELETE", "CREATE", "TABLE",
  "VIEW", "INDEX", "PRIMARY", "KEY", "UNIQUE", "DEFAULT", "ENGINE", "CHARSET", "COLLATE",
  "COMMENT", "DESC", "ASC", "INTERVAL", "DAY", "DROP", "TRUNCATE", "ALTER", "ADD", "COLUMN",
  "EXPLAIN", "PRAGMA", "WITH", "RETURNING", "TRUE", "FALSE",
]);

const SQL_FN_SET = new Set([
  "COUNT", "SUM", "AVG", "MIN", "MAX", "NOW", "CURRENT_TIMESTAMP", "DATE_SUB", "DATE_ADD",
  "DATE_TRUNC", "COALESCE", "IFNULL", "CONCAT", "SUBSTRING", "LENGTH", "LOWER", "UPPER",
  "ROUND", "CAST", "JSON_EXTRACT", "AUTO_INCREMENT", "GROUP_CONCAT", "STRING_AGG",
]);

const AC_KEYWORDS = [
  "SELECT", "FROM", "WHERE", "LEFT JOIN", "INNER JOIN", "ON", "GROUP BY", "ORDER BY", "HAVING",
  "LIMIT", "OFFSET", "AND", "OR", "IN", "IS NULL", "IS NOT NULL", "LIKE", "BETWEEN", "AS",
  "DISTINCT", "UPDATE", "SET", "INSERT INTO", "VALUES", "DELETE FROM", "DESC", "ASC", "ORDER BY",
];

const AC_FUNCS = [
  { name: "COUNT()", desc: "聚合计数" },
  { name: "SUM()", desc: "数值求和" },
  { name: "AVG()", desc: "平均值" },
  { name: "MAX()", desc: "最大值" },
  { name: "MIN()", desc: "最小值" },
  { name: "NOW()", desc: "当前时间" },
  { name: "COALESCE()", desc: "空值兜底" },
  { name: "JSON_EXTRACT()", desc: "提取 JSON 字段" },
];

/* ── Application State ── */
const state = {
  connections: [] as ConnConfig[],
  connStates: {} as Record<string, "on" | "off" | "err">,
  tempPasswords: {} as Record<string, string>,
  activeConnId: "" as string,
  version: "" as string,
  databases: [] as { name: string; count: number | null }[],
  currentDb: "" as string,
  tables: [] as TableMeta[],
  views: [] as TableMeta[],
  expandedTables: new Set<string>(),
  connsGroupOpen: true,
  tablesGroupOpen: true,
  viewsGroupOpen: true,
  sidebarTab: "explorer" as "explorer" | "snippets",
  sideSnipFolder: "全部",
  qsTab: "conns" as "conns" | "dbs" | "tables",
  ctxTableName: "" as string,
  preferredPlacement: "" as "" | "sidebar" | "mainTab",
  selectedTable: "" as string,
  tableDetailCache: new Map<string, TableDetail>(),
  tabs: [] as QueryTab[],
  activeTabId: "" as string,
  /** Identifies the current worker process lifetime; gates session-snapshot restores across remounts. */
  workerBootId: "" as string,
  rpanel: "result" as "result" | "msg" | "hist",
  sessionSaveTimer: null as number | null,
  snippets: [] as SnippetItem[],
  history: [] as HistoryItem[],
  messages: [] as MessageItem[],
  settings: {
    defaultPageSize: 100,
    autoLimit: true,
    confirmDangerousSql: true,
    queryTimeoutSec: 30,
  },
  unlockedUntil: 0, // timestamp ms for temporary prod write unlock
  unlockTimer: null as number | null,
  runningQueryId: null as string | null,
  activeFolder: "全部",
  selectedSnipId: "",
  editingSnipId: null as string | null,
  editingConnId: null as string | null,
  histFilter: "all" as "all" | "ok" | "err",
  activeCell: null as { col: string; type: string; raw: unknown; rowIdx: number; rowObj: Record<string, unknown> } | null,
  activeInlineEditor: null as { rIdx: number; col: string; td: HTMLElement; commit: (moveDir?: 1 | -1) => void; cancel: () => void } | null,
  savingEdits: false,
  jsonPretty: false,
  rowModalMode: "edit" as "edit" | "insert",
  rowModalOriginal: null as Record<string, unknown> | null,
  rowModalTable: null as TableMeta | null,
  pendingConfirm: null as { sql: string; verb: string; ai?: boolean; onAfter?: () => Promise<void>; onConfirm?: () => Promise<void> } | null,
  pendingPwdConn: null as ConnConfig | null,
  layoutLocked: false,
  saveDraftTimer: null as number | null,
};

/* ── Host API & Dual-Layer Storage Helpers ── */
const hasMcode = () => typeof window !== "undefined" && Boolean(window.mcode);

function lsGet<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_PREFIX + key);
    if (raw === null) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function lsSet(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(LOCAL_STORAGE_PREFIX + key, JSON.stringify(value));
  } catch {
    // Ignore localStorage quota/disabled errors
  }
}

async function storageGet<T>(key: string, fallback: T): Promise<T> {
  // 1) Primary: Mcode host KV storage (new dot-separated key)
  if (hasMcode()) {
    try {
      const val = await window.mcode.storage.get<T>(key);
      if (val !== null && val !== undefined) {
        lsSet(key, val);
        return val;
      }
    } catch (err) {
      window.mcode.log.warn(`storage.get(${key}) failed: ${String(err)}`);
    }

    // 2) One-time migration from legacy colon-separated key
    const legacyKey = LEGACY_STORAGE_KEYS[key];
    if (legacyKey) {
      try {
        const legacyVal = await window.mcode.storage.get<T>(legacyKey);
        if (legacyVal !== null && legacyVal !== undefined) {
          lsSet(key, legacyVal);
          window.mcode.storage.set(key, legacyVal).catch(() => {});
          return legacyVal;
        }
      } catch {
        // Legacy key not supported or missing
      }
    }
  }

  // 3) Fallback: localStorage mirror (also enables standalone preview & survives transient host errors)
  const localVal = lsGet<T>(key);
  if (localVal !== null && localVal !== undefined) {
    if (hasMcode()) {
      window.mcode.storage.set(key, localVal).catch(() => {});
    }
    return localVal;
  }
  return fallback;
}

async function storageSet(key: string, value: unknown): Promise<void> {
  let payload = value;
  const raw = JSON.stringify(payload);
  if (raw.length > MAX_STORAGE_BYTES && key === KEY_HIST && Array.isArray(value)) {
    const pruned = [...value];
    while (pruned.length > 10 && JSON.stringify(pruned).length > MAX_STORAGE_BYTES) {
      pruned.pop();
    }
    payload = pruned;
  }
  if (JSON.stringify(payload).length <= MAX_STORAGE_BYTES) {
    lsSet(key, payload);
  }
  if (!hasMcode()) return;
  try {
    if (JSON.stringify(payload).length <= MAX_STORAGE_BYTES) {
      await window.mcode.storage.set(key, payload);
    }
  } catch (err) {
    window.mcode.log.warn(`storage.set(${key}) failed: ${String(err)}`);
    if (key === KEY_CONNS) {
      showToast("宿主存储写入受限，已临时保存至本地缓存", "warn");
    }
  }
}

async function workerReq<T = any>(method: string, params?: unknown): Promise<T> {
  return await window.mcode.plugin.request<T>(method, params);
}

async function syncConnectionsToWorker(): Promise<void> {
  if (!hasMcode()) return;
  try {
    await workerReq("db.syncConnections", { connections: state.connections });
  } catch {
    // Non-fatal if worker not yet ready
  }
}

function setConnPill(text: string, tone: "" | "ok" | "busy" | "err" | "warn" = "") {
  const pill = $("#connPill");
  const txt = $("#connPillText");
  if (txt) txt.textContent = text;
  else pill.textContent = text;
  pill.className = tone ? `status-pill ${tone}` : "status-pill";
}

/* ── Toast & Messages ── */
let toastTimer: number | null = null;
const IC_OK = `<svg class="ic-sm t-ic-ok" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
const IC_WARN = `<svg class="ic-sm t-ic-warn" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 22 20H2z"/><path d="M12 10v4M12 17.2v.3"/></svg>`;
const IC_ERR = `<svg class="ic-sm t-ic-err" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 8v4.5M12 16v.3"/></svg>`;

function showToast(html: string, kind: "ok" | "warn" | "err" = "ok") {
  const t = $("#toast");
  const ic = kind === "err" ? IC_ERR : kind === "warn" ? IC_WARN : IC_OK;
  t.innerHTML = `${ic}<span>${html}</span>`;
  t.classList.add("show");
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove("show"), 2800);
}

function pushMessage(level: "ok" | "warn" | "err", title: string, detail: string, sql?: string) {
  state.messages.unshift({ level, title, detail, sql, time: nowTime() });
  if (state.messages.length > 60) state.messages.length = 60;
  renderMessages();
}

function pushHistory(status: "ok" | "err", sql: string, meta: string) {
  const conn = getActiveConn();
  state.history.unshift({
    id: uid("h"),
    status,
    time: nowTime().slice(0, 5),
    connName: conn?.name || "",
    db: state.currentDb,
    meta,
    sql,
  });
  if (state.history.length > MAX_HISTORY_ITEMS) state.history.length = MAX_HISTORY_ITEMS;
  storageSet(KEY_HIST, state.history);
  renderHistory();
}

async function copyText(text: string, label = "内容") {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`已复制${label}`);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    showToast(`已复制${label}`);
  }
}

/* ── Dialect helpers ── */
function getActiveConn(): ConnConfig | undefined {
  return state.connections.find((c) => c.id === state.activeConnId);
}

function qIdent(type: DbType, name: string): string {
  if (type === "mysql") return "`" + name.replace(/`/g, "``") + "`";
  return '"' + name.replace(/"/g, '""') + '"';
}

function sqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "number") return Number.isFinite(val) ? String(val) : "NULL";
  return "'" + String(val).replace(/'/g, "''") + "'";
}

function isEffectiveReadonly(): boolean {
  const conn = getActiveConn();
  if (!conn?.readonly) return false;
  return Date.now() >= state.unlockedUntil;
}

function updateReadonlyBadge() {
  const conn = getActiveConn();
  const btn = $("#readonlyToggleBtn");
  const txt = $("#readonlyText");
  if (!conn) {
    btn.classList.add("hidden");
    return;
  }
  btn.classList.remove("hidden");
  if (!conn.readonly) {
    btn.className = "readonly-pill safe";
    txt.textContent = `${ENV_LABELS[conn.env]} · 可写`;
    return;
  }
  const remainMs = state.unlockedUntil - Date.now();
  if (remainMs > 0) {
    const s = Math.ceil(remainMs / 1000);
    const m = Math.floor(s / 60);
    const sec = String(s % 60).padStart(2, "0");
    btn.className = "readonly-pill unlocked";
    txt.textContent = `已临时解锁 · ${m}:${sec}`;
  } else {
    btn.className = "readonly-pill";
    txt.textContent = `${ENV_LABELS[conn.env]} · 只读`;
  }
}

function startUnlockCountdown() {
  if (state.unlockTimer) window.clearInterval(state.unlockTimer);
  state.unlockTimer = window.setInterval(() => {
    if (Date.now() >= state.unlockedUntil) {
      window.clearInterval(state.unlockTimer!);
      state.unlockTimer = null;
      state.unlockedUntil = 0;
      const conn = getActiveConn();
      if (conn?.type === "sqlite" && conn.readonly) {
        connectTo(conn, state.tempPasswords[conn.id], true, false).catch(() => {});
      }
      showToast("临时解锁已到期，已恢复只读保护", "warn");
      scheduleSessionSave();
    }
    updateReadonlyBadge();
  }, 1000);
}

/* ── SQL Highlighting, Splitting & Formatting ── */
function highlightSql(src: string): string {
  const re =
    /(--[^\n]*)|(\/\*[\s\S]*?\*\/)|('(?:\\.|''|[^'\\])*')|(:[a-zA-Z_]\w*|\{\{[a-zA-Z_]\w*\}\})|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) out += esc(src.slice(last, m.index));
    const [, cmt1, cmt2, str, param, num, word] = m;
    if (cmt1 || cmt2) out += `<span class="cmt">${esc(cmt1 || cmt2)}</span>`;
    else if (str) out += `<span class="str">${esc(str)}</span>`;
    else if (param) out += `<span class="param">${esc(param)}</span>`;
    else if (num) out += `<span class="num">${esc(num)}</span>`;
    else if (word) {
      const up = word.toUpperCase();
      if (SQL_KW_SET.has(up)) out += `<span class="kw">${esc(word)}</span>`;
      else if (SQL_FN_SET.has(up)) out += `<span class="fn">${esc(word)}</span>`;
      else out += esc(word);
    }
    last = re.lastIndex;
  }
  if (last < src.length) out += esc(src.slice(last));
  return out + (src.endsWith("\n") ? " " : "");
}

function splitStatements(sql: string): { text: string; start: number; end: number }[] {
  const res: { text: string; start: number; end: number }[] = [];
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineCmt = false;
  let inBlockCmt = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (inLineCmt) {
      if (ch === "\n") inLineCmt = false;
    } else if (inBlockCmt) {
      if (ch === "*" && next === "/") { inBlockCmt = false; i++; }
    } else if (inSingle) {
      if (ch === "\\" && next) i++;
      else if (ch === "'" && next === "'") i++;
      else if (ch === "'") inSingle = false;
    } else if (inDouble) {
      if (ch === '"' && next === '"') i++;
      else if (ch === '"') inDouble = false;
    } else {
      if (ch === "-" && next === "-") { inLineCmt = true; i++; }
      else if (ch === "/" && next === "*") { inBlockCmt = true; i++; }
      else if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === ";") {
        const chunk = sql.slice(start, i).trim();
        if (chunk) res.push({ text: chunk, start, end: i + 1 });
        start = i + 1;
      }
    }
  }
  const tail = sql.slice(start).trim();
  if (tail) res.push({ text: tail, start, end: sql.length });
  return res;
}

function getStatementAtCursor(textarea: HTMLTextAreaElement): string {
  const selStart = textarea.selectionStart;
  const selEnd = textarea.selectionEnd;
  if (selEnd > selStart) {
    return textarea.value.slice(selStart, selEnd).trim();
  }
  const stmts = splitStatements(textarea.value);
  for (const s of stmts) {
    if (selStart >= s.start && selStart <= s.end) return s.text;
  }
  return stmts[stmts.length - 1]?.text || textarea.value.trim();
}

function detectDangerVerb(sql: string): string | null {
  const stripped = sql.replace(/^(?:\s*--[^\n]*\n|\s*\/\*[\s\S]*?\*\/|\s)+/, "");
  const m = stripped.match(/^(UPDATE|DELETE|DROP|TRUNCATE|ALTER|INSERT|REPLACE)\b/i);
  if (!m) return null;
  const verb = m[1].toUpperCase();
  if (verb === "INSERT" || verb === "REPLACE") return null; // INSERT is low risk unless readonly
  return verb;
}

function stripSqlLiteralsAndComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:\\.|''|[^'\\])*'/g, "''")
    .trim();
}

function detectEditableTable(sql: string, columns: string[]): { tableName: string; pkCol: string } | null {
  if (!columns || columns.length === 0 || state.tables.length === 0) return null;
  const cleaned = stripSqlLiteralsAndComments(sql).replace(/;+\s*$/, "").trim();
  if (!/^SELECT\b/i.test(cleaned)) return null;
  // Reject queries that cannot be unambiguously mapped back to a single table row
  if (/\b(?:JOIN|UNION|INTERSECT|EXCEPT|DISTINCT|GROUP\s+BY|HAVING)\b/i.test(cleaned)) return null;

  // Locate top-level FROM keyword (depth 0)
  let depth = 0;
  let fromIdx = -1;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && /^FROM\b/i.test(cleaned.slice(i))) {
      const prev = i === 0 ? " " : cleaned[i - 1];
      if (!/[A-Za-z0-9_$]/.test(prev)) {
        fromIdx = i;
        break;
      }
    }
  }
  if (fromIdx === -1) return null;

  const afterFrom = cleaned.slice(fromIdx + 4).trim();
  if (!afterFrom || afterFrom.startsWith("(")) return null;

  // Parse optional schema/db prefix + table name
  const ident = `(?:` + "`" + `[^` + "`" + `]+` + "`" + `|"[^"]+"|[A-Za-z0-9_$]+)`;
  const m = afterFrom.match(new RegExp(`^(?:(${ident})\\s*\\.\\s*)?(${ident})`));
  if (!m) return null;

  const unquote = (s: string) => s.replace(/^[`"]|[`"]$/g, "").replace(/``/g, "`").replace(/""/g, '"');
  const dbPrefix = m[1] ? unquote(m[1]) : "";
  const rawTable = unquote(m[2]);

  if (dbPrefix && state.currentDb && dbPrefix.toLowerCase() !== state.currentDb.toLowerCase()) {
    return null;
  }

  // Ensure there is no second comma-joined table in the FROM clause before WHERE/ORDER/LIMIT/etc.
  const rest = afterFrom.slice(m[0].length);
  let rDepth = 0;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === "(") rDepth += 1;
    else if (ch === ")") rDepth = Math.max(0, rDepth - 1);
    else if (rDepth === 0) {
      if (ch === ",") return null;
      if (/^(?:WHERE|ORDER|LIMIT|OFFSET|FOR|LOCK|INTO)\b/i.test(rest.slice(i))) {
        const prev = i === 0 ? " " : rest[i - 1];
        if (!/[A-Za-z0-9_$]/.test(prev)) break;
      }
    }
  }

  const meta =
    state.tables.find((t) => t.name === rawTable) ||
    state.tables.find((t) => t.name.toLowerCase() === rawTable.toLowerCase());
  if (!meta?.pk) return null;

  const pkExact = columns.find((c) => c === meta.pk) || columns.find((c) => c.toLowerCase() === meta.pk!.toLowerCase());
  if (!pkExact) return null;

  return { tableName: meta.name, pkCol: pkExact };
}

function isWriteStatement(sql: string): boolean {
  const stripped = sql.replace(/^(?:\s*--[^\n]*\n|\s*\/\*[\s\S]*?\*\/|\s)+/, "");
  return /^(UPDATE|DELETE|INSERT|REPLACE|DROP|TRUNCATE|ALTER|CREATE|GRANT|REVOKE|RENAME)\b/i.test(stripped);
}

function simpleFormatSql(sql: string): string {
  let out = sql.trim().replace(/\s+/g, " ");
  const breaks = [
    "SELECT", "FROM", "WHERE", "LEFT JOIN", "RIGHT JOIN", "INNER JOIN", "JOIN",
    "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET", "UNION ALL", "UNION",
    "SET", "VALUES", "AND", "OR",
  ];
  for (const kw of breaks) {
    const re = new RegExp(`\\s+(${kw})\\b`, "gi");
    out = out.replace(re, (_, matched) => {
      const u = matched.toUpperCase();
      return u === "AND" || u === "OR" ? `\n  ${u}` : `\n${u}`;
    });
  }
  return out;
}

/* ── Secret Management (safeStorage via settings) ── */
async function loadSecretsMap(): Promise<Record<string, string>> {
  if (!hasMcode()) return {};
  try {
    const raw = await window.mcode.settings.get<string>("connectionSecrets");
    const parsed = JSON.parse(String(raw || "{}"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function saveSecret(connId: string, password: string | null) {
  if (!hasMcode()) return;
  try {
    const map = await loadSecretsMap();
    if (password === null) delete map[connId];
    else map[connId] = password;
    await window.mcode.settings.set({ connectionSecrets: JSON.stringify(map) });
  } catch (err) {
    window.mcode.log.warn(`saveSecret(${connId}) failed: ${String(err)}`);
    showToast("密码加密保存失败，连接信息已保留", "warn");
  }
}

/* ── Tabs Management ── */
function getActiveTab(): QueryTab | undefined {
  return state.tabs.find((t) => t.id === state.activeTabId) || state.tabs[0];
}

function ensureDefaultTab() {
  if (state.tabs.length === 0) {
    const tab: QueryTab = {
      id: uid("tab"),
      title: "查询 1",
      sql: "",
      mode: "query",
      tableName: null,
      dirty: false,
    };
    state.tabs.push(tab);
    state.activeTabId = tab.id;
  }
}

function saveTabsDraftDebounced() {
  if (state.saveDraftTimer) window.clearTimeout(state.saveDraftTimer);
  state.saveDraftTimer = window.setTimeout(() => {
    const slim = state.tabs.slice(0, 12).map((t) => ({
      id: t.id,
      title: t.title,
      sql: t.sql.slice(0, 8000),
      mode: t.mode,
      tableName: t.tableName,
      dirty: t.dirty,
      snippetId: t.snippetId,
    }));
    storageSet(KEY_TABS, { activeTabId: state.activeTabId, tabs: slim });
  }, 450);
}

function renderTabs() {
  const strip = $("#qtabsStrip");
  const html =
    state.tabs
      .map(
        (t) => `
      <div class="qtab ${t.id === state.activeTabId ? "active" : ""}" data-qtab="${esc(t.id)}" role="button" tabindex="0">
        ${t.mode === "table" ? '<span class="q-tag">表</span>' : t.dirty ? '<span class="q-dot" title="未保存修改"></span>' : ""}
        <span class="qt-title">${esc(t.title)}</span>
        ${state.tabs.length > 1 ? `<button class="q-close" data-qclose="${esc(t.id)}" type="button" title="关闭"><svg class="ic-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` : ""}
      </div>`
      )
      .join("") +
    `<button class="qt-add" id="newTabBtn" type="button" title="新建查询标签">
      <svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
    </button>
    <span class="qtabs-spacer"></span>
    <span class="draft-hint" title="草稿与查询结果在侧边栏 / 主区标签间切换时自动保留">草稿与结果自动保留</span>`;
  strip.innerHTML = html;

  $$("[data-qtab]", strip).forEach((el) => {
    el.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("[data-qclose]")) return;
      switchTab(el.dataset.qtab!);
    });
  });
  $$("[data-qclose]", strip).forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTab(btn.dataset.qclose!);
    });
  });
  $("#newTabBtn").addEventListener("click", () => createNewTab("查询 " + (state.tabs.length + 1), ""));
}

function createNewTab(title: string, sql: string, mode: "query" | "table" = "query", tableName: string | null = null, snippetId?: string) {
  const tab: QueryTab = { id: uid("tab"), title, sql, mode, tableName, dirty: false, snippetId };
  state.tabs.push(tab);
  state.activeTabId = tab.id;
  syncActiveTabToUI();
  saveTabsDraftDebounced();
  return tab;
}

function switchTab(tabId: string) {
  state.activeTabId = tabId;
  syncActiveTabToUI();
  saveTabsDraftDebounced();
}

function closeTab(tabId: string) {
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  if (idx === -1 || state.tabs.length <= 1) return;
  state.tabs.splice(idx, 1);
  if (state.activeTabId === tabId) {
    state.activeTabId = state.tabs[Math.max(0, idx - 1)].id;
  }
  syncActiveTabToUI();
  saveTabsDraftDebounced();
}

function syncActiveTabToUI() {
  const tab = getActiveTab();
  if (!tab) return;
  const sqlInput = $<HTMLTextAreaElement>("#sqlInput");
  sqlInput.value = tab.sql;
  syncEditorVisual();
  renderTabs();
  renderGrid();
  syncFilterBarOptions(tab);
  scheduleSessionSave();
}

/* ── Workbench Session Snapshot (survives sidebar ↔ mainTab remounts) ──
 * The host keeps a plugin panel single-instance: moving DB Console between the right sidebar and a
 * main-editor tab (or closing and reopening it) destroys the guest webview and boots a fresh one.
 * Only host storage and the long-lived worker survive that, so everything that lives purely in this
 * webview's heap — result grids, per-tab grid state, pending inline edits, the message log — would
 * be lost. We mirror it into localStorage (both placements share one `persist:` partition) tagged
 * with the worker's bootId, and restore it on boot only while the same worker lifetime, i.e. the
 * same live DB sessions, is still running. Typing is NOT tracked here; `tabs.draft` remains the
 * source of truth for SQL text and is overlaid on restore. */
interface SessionSnapshot {
  v: 1;
  bootId: string;
  savedAt: number;
  activeTabId: string;
  tabs: QueryTab[];
  messages: MessageItem[];
  selectedTable: string;
  expandedTables: string[];
  rpanel: "result" | "msg" | "hist";
  histFilter: "all" | "ok" | "err";
  sidebarTab: "explorer" | "snippets";
  unlockedUntil: number;
}

function buildSessionSnapshot(): SessionSnapshot {
  return {
    v: 1,
    bootId: state.workerBootId,
    savedAt: Date.now(),
    activeTabId: state.activeTabId,
    tabs: state.tabs.slice(0, 12).map((t) => ({ ...t })),
    messages: state.messages.slice(),
    selectedTable: state.selectedTable,
    expandedTables: [...state.expandedTables],
    rpanel: state.rpanel,
    histFilter: state.histFilter,
    sidebarTab: state.sidebarTab,
    unlockedUntil: state.unlockedUntil,
  };
}

/** Synchronously persist the snapshot; sheds background result grids first if it exceeds the budget. */
function writeSessionSnapshot(snap: SessionSnapshot): boolean {
  if (!snap.bootId) return false; // no worker lifetime to tag → nothing worth restoring later
  let json = JSON.stringify(snap);
  if (json.length > MAX_SESSION_BYTES) {
    const tabs = snap.tabs.map((t) => ({ ...t }));
    // Keep the active tab's grid longest; shed the oldest background tabs first.
    const background = tabs.filter((t) => t.result && t.id !== snap.activeTabId).reverse();
    for (const t of background) {
      t.result = null;
      t.pendingEdits = undefined; // edits index into the shed rows, so they cannot survive it
      json = JSON.stringify({ ...snap, tabs });
      if (json.length <= MAX_SESSION_BYTES) break;
    }
  }
  try {
    window.localStorage.setItem(LOCAL_STORAGE_PREFIX + KEY_SESSION, json);
    return true;
  } catch {
    return false;
  }
}

function saveSessionSnapshot() {
  if (state.sessionSaveTimer) {
    window.clearTimeout(state.sessionSaveTimer);
    state.sessionSaveTimer = null;
  }
  writeSessionSnapshot(buildSessionSnapshot());
}

/**
 * Coalesced save for render-tail hooks. Several of those tails also run per keystroke (tree /
 * history / snippet search), so the trailing delay keeps a big result grid from being re-serialized
 * on every character; discrete actions are additionally flushed synchronously where results are born.
 */
function scheduleSessionSave() {
  if (state.sessionSaveTimer) window.clearTimeout(state.sessionSaveTimer);
  state.sessionSaveTimer = window.setTimeout(() => {
    state.sessionSaveTimer = null;
    writeSessionSnapshot(buildSessionSnapshot());
  }, 150);
}

function clearSessionSnapshot() {
  try {
    window.localStorage.removeItem(LOCAL_STORAGE_PREFIX + KEY_SESSION);
  } catch {}
}

function readSessionSnapshot(): SessionSnapshot | null {
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_PREFIX + KEY_SESSION);
    if (!raw) return null;
    const snap = JSON.parse(raw) as Partial<SessionSnapshot>;
    if (!snap || snap.v !== 1 || typeof snap.bootId !== "string" || !Array.isArray(snap.tabs)) return null;
    return snap as SessionSnapshot;
  } catch {
    return null;
  }
}

function syncHistFilterUI() {
  $$("[data-hfilter]").forEach((x) => x.classList.toggle("active", x.dataset.hfilter === state.histFilter));
}

function syncSidebarTabUI() {
  const target = state.sidebarTab;
  $$(".sb-tab").forEach((x) => {
    const isAct = x.dataset.sbtab === target;
    x.classList.toggle("active", isAct);
    x.setAttribute("aria-selected", String(isAct));
  });
  $("#sbPaneExplorer").classList.toggle("hidden", target !== "explorer");
  $("#sbPaneSnippets").classList.toggle("hidden", target !== "snippets");
}

/** Restore the heap-only workbench state recorded by the previous webview instance, if still valid. */
function restoreSessionSnapshot(): boolean {
  const snap = readSessionSnapshot();
  if (!snap) return false;
  if (!snap.bootId || snap.bootId !== state.workerBootId) {
    // Different worker lifetime (app restart, idle worker recycle): those grids came from sessions
    // that no longer exist, so drop them and keep the slim draft-restore behaviour.
    clearSessionSnapshot();
    return false;
  }

  const draftById = new Map(state.tabs.map((t) => [t.id, t]));
  const restoredTabs = snap.tabs
    .filter((t) => t && typeof t.id === "string")
    .map((t) => {
      const tab: QueryTab = { ...t, pendingEdits: t.pendingEdits || undefined };
      const draft = draftById.get(t.id);
      if (draft) {
        tab.sql = draft.sql; // the draft follows typing, which the snapshot deliberately does not
        tab.dirty = draft.dirty;
      }
      return tab;
    });
  if (restoredTabs.length > 0) state.tabs = restoredTabs;
  const stillValid = (id?: string) => Boolean(id) && state.tabs.some((t) => t.id === id);
  state.activeTabId = stillValid(snap.activeTabId)
    ? snap.activeTabId
    : stillValid(state.activeTabId)
      ? state.activeTabId
      : state.tabs[0]?.id || "";
  ensureDefaultTab();

  state.messages = Array.isArray(snap.messages) ? snap.messages.slice(0, 60) : [];
  const knownObjects = [...state.tables, ...state.views];
  state.selectedTable =
    typeof snap.selectedTable === "string" && knownObjects.some((o) => o.name === snap.selectedTable)
      ? snap.selectedTable
      : state.selectedTable;
  state.expandedTables = new Set(Array.isArray(snap.expandedTables) ? snap.expandedTables.filter((x) => typeof x === "string") : []);
  state.rpanel = snap.rpanel === "msg" || snap.rpanel === "hist" ? snap.rpanel : "result";
  state.histFilter = snap.histFilter === "ok" || snap.histFilter === "err" ? snap.histFilter : "all";
  state.sidebarTab = snap.sidebarTab === "snippets" ? "snippets" : "explorer";
  state.unlockedUntil = Number(snap.unlockedUntil) > Date.now() ? Number(snap.unlockedUntil) : 0;

  syncSidebarTabUI();
  if (state.sidebarTab === "snippets") renderSideSnippets();
  syncHistFilterUI();
  switchRpanel(state.rpanel);
  syncActiveTabToUI();
  renderMessages();
  renderHistory();
  renderObjectTree();
  updateReadonlyBadge();
  if (state.unlockedUntil > 0) startUnlockCountdown();
  if ($("#appShell").classList.contains("detail-open") && state.selectedTable) {
    void inspectTable(state.selectedTable, false);
  }

  const withResults = state.tabs.filter((t) => t.result).length;
  if (withResults > 0 || state.messages.length > 0) {
    showToast(`已恢复查询现场 · ${withResults} 个结果标签 · ${state.messages.length} 条消息`);
  }
  return true;
}

/* ── Editor & Context-Aware Autocomplete ── */
const sqlInput = $<HTMLTextAreaElement>("#sqlInput");
const editorHighlight = $("#editorHighlight");
const editorGutter = $("#editorGutter");
const acPopup = $("#acPopup");
const acList = $("#acList");
let acItems: AcItem[] = [];
let acIndex = 0;
let acReplaceStart = 0;

function syncEditorVisual() {
  const val = sqlInput.value;
  editorHighlight.innerHTML = highlightSql(val);
  const lines = val.split("\n").length;
  let g = "";
  for (let i = 1; i <= Math.max(lines, 6); i++) g += `<div>${i}</div>`;
  editorGutter.innerHTML = g;
}

function insertAtCursor(text: string) {
  const s = sqlInput.selectionStart;
  const e = sqlInput.selectionEnd;
  const v = sqlInput.value;
  sqlInput.value = v.slice(0, s) + text + v.slice(e);
  sqlInput.selectionStart = sqlInput.selectionEnd = s + text.length;
  const tab = getActiveTab();
  if (tab) {
    tab.sql = sqlInput.value;
    tab.dirty = true;
    saveTabsDraftDebounced();
  }
  sqlInput.focus();
  syncEditorVisual();
}

function parseTableAliases(sql: string): Record<string, string> {
  const map: Record<string, string> = {};
  const re = /\b(?:FROM|JOIN|UPDATE|INTO)\s+(?:[`"\w]+\.)?[`"]?([A-Za-z_]\w*)[`"]?(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/gi;
  const stop = new Set(["WHERE", "ON", "SET", "LEFT", "RIGHT", "INNER", "OUTER", "JOIN", "ORDER", "GROUP", "LIMIT", "HAVING", "UNION", "VALUES"]);
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) {
    const tbl = m[1];
    map[tbl.toLowerCase()] = tbl;
    if (m[2] && !stop.has(m[2].toUpperCase())) {
      map[m[2].toLowerCase()] = tbl;
    }
  }
  return map;
}

function fuzzyMatch(name: string, query: string): { ok: boolean; score: number; html: string } {
  if (!query) return { ok: true, score: 1, html: esc(name) };
  const nl = name.toLowerCase();
  const ql = query.toLowerCase();
  const idx = nl.indexOf(ql);
  if (idx !== -1) {
    return {
      ok: true,
      score: idx === 0 ? 100 : 72,
      html: esc(name.slice(0, idx)) + `<mark>${esc(name.slice(idx, idx + query.length))}</mark>` + esc(name.slice(idx + query.length)),
    };
  }
  let qi = 0;
  let html = "";
  for (let i = 0; i < name.length; i++) {
    if (qi < ql.length && nl[i] === ql[qi]) {
      html += `<mark>${esc(name[i])}</mark>`;
      qi++;
    } else {
      html += esc(name[i]);
    }
  }
  return qi === ql.length ? { ok: true, score: 45, html } : { ok: false, score: 0, html: esc(name) };
}

function getCaretPopupCoords(): { top: number; left: number } {
  const before = sqlInput.value.slice(0, sqlInput.selectionStart);
  const lines = before.split("\n");
  const lineIdx = lines.length - 1;
  const colIdx = lines[lines.length - 1].length;
  const cardH = $("#editorCard").getBoundingClientRect().height;
  const top = Math.min(cardH - 8, Math.max(46, 52 + (lineIdx + 1) * 20 - sqlInput.scrollTop));
  const left = Math.min(Math.max(54, $("#editorCard").getBoundingClientRect().width - 360), Math.max(52, 56 + colIdx * 7.6 - sqlInput.scrollLeft));
  return { top, left };
}

function computeAutocomplete(forceOpen = false) {
  const allObjects = [...state.tables, ...state.views];
  const pos = sqlInput.selectionStart;
  const fullSql = sqlInput.value;
  const before = fullSql.slice(0, pos);
  const aliases = parseTableAliases(fullSql);
  const dotMatch = before.match(/([A-Za-z_]\w*)\.([A-Za-z0-9_]*)$/);

  let rawCandidates: Omit<AcItem, "score" | "html">[] = [];
  let prefix = "";
  let ctxTitle = "智能补全 · SQL 建议";

  if (dotMatch) {
    const alias = dotMatch[1];
    prefix = dotMatch[2] || "";
    acReplaceStart = pos - prefix.length;
    const tblName = aliases[alias.toLowerCase()] || alias;
    const tbl = allObjects.find((t) => t.name.toLowerCase() === tblName.toLowerCase());
    if (tbl) {
      ctxTitle = `字段补全 · <b>${esc(alias)}</b> → <b>${esc(tbl.name)}</b>`;
      rawCandidates = (tbl.cols || []).map((c) => ({
        kind: "col",
        kindLabel: "列",
        label: c.name,
        insert: c.name,
        meta: `${c.type}${c.comment ? " · " + c.comment : ""}`,
      }));
    }
  } else {
    const wordMatch = before.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
    prefix = wordMatch ? wordMatch[1] : "";
    acReplaceStart = pos - prefix.length;
    const prevClause = before.slice(0, acReplaceStart).trim().toUpperCase();
    const wantsTable = /\b(FROM|JOIN|UPDATE|INTO|TABLE)$/.test(prevClause);

    if (wantsTable) {
      ctxTitle = `表与视图 · <b>${esc(state.currentDb || "当前库")}</b>`;
      rawCandidates = [
        ...state.tables.map((t) => ({
          kind: "table" as const,
          kindLabel: "表",
          label: t.name,
          insert: t.name,
          meta: [t.comment, t.rows !== null && t.rows !== undefined ? `${t.rows}行` : ""].filter(Boolean).join(" · "),
        })),
        ...state.views.map((v) => ({
          kind: "view" as const,
          kindLabel: "视图",
          label: v.name,
          insert: v.name,
          meta: v.comment || "视图",
        })),
      ];
    } else if (forceOpen || prefix.length >= 1) {
      const refTables = new Set(Object.values(aliases).map((n) => n.toLowerCase()));
      const colItems: Omit<AcItem, "score" | "html">[] = [];
      for (const t of state.tables) {
        if (refTables.size === 0 || refTables.has(t.name.toLowerCase())) {
          for (const c of t.cols || []) {
            colItems.push({
              kind: "col",
              kindLabel: "列",
              label: c.name,
              insert: c.name,
              meta: `${t.name}.${c.type}${c.comment ? " · " + c.comment : ""}`,
            });
          }
        }
      }
      ctxTitle = refTables.size ? `上下文补全 · <b>${esc(Array.from(refTables).join(", "))}</b>` : "SQL 补全";
      rawCandidates = [
        ...colItems,
        ...state.tables.map((t) => ({
          kind: "table" as const,
          kindLabel: "表",
          label: t.name,
          insert: t.name,
          meta: t.comment || "数据表",
        })),
        ...AC_FUNCS.map((f) => ({ kind: "fn" as const, kindLabel: "函数", label: f.name, insert: f.name, meta: f.desc })),
        ...AC_KEYWORDS.map((k) => ({ kind: "kw" as const, kindLabel: "KW", label: k, insert: k + " ", meta: "关键字" })),
      ];
    }
  }

  const seen = new Set<string>();
  const scored: AcItem[] = [];
  for (const it of rawCandidates) {
    const key = `${it.kind}:${it.label}`;
    if (seen.has(key)) continue;
    const fm = fuzzyMatch(it.label, prefix);
    if (fm.ok) {
      seen.add(key);
      scored.push({ ...it, score: fm.score, html: fm.html });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  acItems = scored.slice(0, 14);

  const autoTrigger = Boolean(dotMatch) || prefix.length >= 1 || /\b(FROM|JOIN|UPDATE|INTO|TABLE)\s+$/i.test(before);
  if (acItems.length === 0 || (!forceOpen && !autoTrigger)) {
    closeAutocomplete();
    return;
  }
  acIndex = 0;
  $("#acContextTitle").innerHTML = ctxTitle;
  renderAcList();
  const { top, left } = getCaretPopupCoords();
  acPopup.style.top = `${top}px`;
  acPopup.style.left = `${left}px`;
  acPopup.classList.add("open");
}

function renderAcList() {
  acList.innerHTML = acItems
    .map(
      (it, idx) => `
      <button class="ac-item ${idx === acIndex ? "active" : ""}" data-acidx="${idx}" type="button">
        <span class="ac-kind ${it.kind}">${it.kindLabel}</span>
        <span class="ac-name">${it.html}</span>
        <span class="ac-meta">${esc(it.meta)}</span>
      </button>`
    )
    .join("");
  $$(".ac-item", acList).forEach((el) => {
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      acceptAutocomplete(Number(el.dataset.acidx));
    });
  });
}

function acceptAutocomplete(idx: number) {
  const it = acItems[idx];
  if (!it) return;
  const pos = sqlInput.selectionStart;
  const v = sqlInput.value;
  sqlInput.value = v.slice(0, acReplaceStart) + it.insert + v.slice(pos);
  const nextPos = acReplaceStart + it.insert.length;
  sqlInput.selectionStart = sqlInput.selectionEnd = nextPos;
  const tab = getActiveTab();
  if (tab) { tab.sql = sqlInput.value; tab.dirty = true; saveTabsDraftDebounced(); }
  sqlInput.focus();
  syncEditorVisual();
  closeAutocomplete();
}

function closeAutocomplete() {
  acPopup.classList.remove("open");
}

function connSubtitle(c: ConnConfig): string {
  if (c.type === "sqlite") return c.filePath || c.database || ":memory:";
  const dbPart = c.lastDb || c.database ? `/${c.lastDb || c.database}` : "";
  return `${c.host || "127.0.0.1"}:${c.port || DEFAULT_PORTS[c.type]}${dbPart}`;
}

function syncConnsGroupUI() {
  const sec = $("#connsSection");
  const btn = $("#toggleConnsGroupBtn");
  sec.classList.toggle("collapsed", !state.connsGroupOpen);
  btn.classList.toggle("open", state.connsGroupOpen);
  btn.setAttribute("aria-expanded", String(state.connsGroupOpen));
}

function renderEmptyHero() {
  const grid = $("#emptyConnGrid");
  const quickTypes = $("#emptyQuickTypes");
  const reconnectBtn = $("#reconnectLastBtn");
  const titleEl = $("#emptyHeroTitle");
  const descEl = $("#emptyHeroDesc");

  if (state.connections.length === 0) {
    grid.classList.add("hidden");
    quickTypes.classList.remove("hidden");
    reconnectBtn.classList.add("hidden");
    titleEl.textContent = "新建第一个数据库连接";
    descEl.textContent = "支持 MySQL / PostgreSQL / SQLite。连接信息自动持久化保存，密码经系统 safeStorage 加密或仅驻留内存。";
    return;
  }

  quickTypes.classList.add("hidden");
  grid.classList.remove("hidden");
  reconnectBtn.classList.remove("hidden");
  titleEl.textContent = "选择一个数据源开始查询";
  descEl.textContent = "点击下方任意已保存的数据源即可一键连接（支持同时管理多个连接与跨库切换）。";

  grid.innerHTML = state.connections
    .map((c) => {
      const st = state.connStates[c.id] || "off";
      return `
        <div class="empty-conn-card" data-econn-id="${esc(c.id)}" role="button" tabindex="0">
          <span class="type-badge ${esc(c.type)}">${DB_BADGE_TEXT[c.type] || "DB"}</span>
          <span class="empty-conn-meta">
            <span class="empty-conn-name">${esc(c.name)}</span>
            <span class="empty-conn-sub">${esc(connSubtitle(c))}</span>
          </span>
          <span class="empty-conn-acts">
            <span class="env-tag ${esc(c.env)}">${ENV_LABELS[c.env]}</span>
            <span class="conn-state ${st}" title="${st === "on" ? "已连接" : st === "err" ? "连接失败" : "未连接"}"></span>
          </span>
        </div>`;
    })
    .join("");

  $$("[data-econn-id]", grid).forEach((el) => {
    el.addEventListener("click", async () => {
      const conn = state.connections.find((c) => c.id === el.dataset.econnId);
      if (conn) await initiateConnect(conn);
    });
  });
}

/* ── Rendering: Connections / Databases / Object Tree ── */
function renderConnections() {
  const list = $("#connList");
  $("#connsCount").textContent = String(state.connections.length);
  syncConnsGroupUI();
  renderEmptyHero();

  if (state.connections.length === 0) {
    list.innerHTML = `<div class="nav-empty">暂无保存的数据源<br/>点击右上角 + 新建</div>`;
    return;
  }

  list.innerHTML = state.connections
    .map((c) => {
      const st = state.connStates[c.id] || "off";
      const stTitle = st === "on" ? "已连接" : st === "err" ? "连接失败" : "未连接";
      return `
        <div class="nav-item ${c.id === state.activeConnId ? "active" : ""}" data-conn-id="${esc(c.id)}" role="button" tabindex="0" title="${esc(c.name)} · ${esc(connSubtitle(c))}（${stTitle}）">
          <span class="db-badge-sm ${esc(c.type)}">${DB_BADGE_TEXT[c.type] || "DB"}</span>
          <span class="nav-item-main">
            <span class="nav-item-top">
              <span class="label">${esc(c.name)}</span>
            </span>
            <span class="sub">${esc(connSubtitle(c))}</span>
          </span>
          <span class="nav-item-right">
            <span class="nav-badges">
              <span class="env-tag ${esc(c.env)}">${ENV_LABELS[c.env]}</span>
              <span class="conn-state ${st}" title="${stTitle}"></span>
            </span>
            <span class="nav-actions">
              <button class="nav-mini-btn" data-act="edit" type="button" title="编辑连接"><svg class="ic-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></button>
              <button class="nav-mini-btn" data-act="dup" type="button" title="复制连接"><svg class="ic-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg></button>
              <button class="nav-mini-btn del" data-act="del" type="button" title="删除连接"><svg class="ic-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
            </span>
          </span>
        </div>`;
    })
    .join("");

  $$("[data-conn-id]", list).forEach((el) => {
    const id = el.dataset.connId!;
    el.addEventListener("click", async (e) => {
      const actBtn = (e.target as HTMLElement).closest("[data-act]") as HTMLElement | null;
      const conn = state.connections.find((c) => c.id === id);
      if (!conn) return;
      if (actBtn) {
        e.stopPropagation();
        const act = actBtn.dataset.act;
        if (act === "edit") openConnModal(conn);
        else if (act === "dup") {
          const copy: ConnConfig = { ...conn, id: uid("conn"), name: `${conn.name} (副本)` };
          state.connections.push(copy);
          await storageSet(KEY_CONNS, state.connections);
          await syncConnectionsToWorker();
          renderConnections();
          openConnModal(copy);
        } else if (act === "del") {
          await workerReq("db.disconnect", { connId: conn.id }).catch(() => {});
          delete state.connStates[conn.id];
          await saveSecret(conn.id, null);
          state.connections = state.connections.filter((x) => x.id !== conn.id);
          await storageSet(KEY_CONNS, state.connections);
          await syncConnectionsToWorker();
          if (state.activeConnId === conn.id) setDisconnectedUI();
          renderConnections();
          showToast(`已删除连接「${esc(conn.name)}」`, "warn");
        }
        return;
      }
      await initiateConnect(conn);
    });
  });

  if ($("#quickSwitcherPop").classList.contains("open")) renderQuickSwitcher();
}

function renderDatabases() {
  const conn = getActiveConn();
  $("#currentDbName").textContent = state.currentDb || "未选择库";
  $("#treeDbDot").className = `db-dot ${conn?.type || "mysql"}`;
  const dd = $("#dbDropdown");
  dd.innerHTML =
    state.databases
      .map(
        (d) => `<button class="db-opt ${d.name === state.currentDb ? "active" : ""}" data-db="${esc(d.name)}" type="button"><span>${esc(d.name)}</span></button>`
      )
      .join("") || `<div class="nav-empty">暂无可切换的数据库</div>`;
  $$("[data-db]", dd).forEach((b) => {
    b.addEventListener("click", async () => {
      const nextDb = b.dataset.db!;
      dd.classList.remove("open");
      if (nextDb === state.currentDb) return;
      await loadObjectsForDb(nextDb);
      const c = getActiveConn();
      if (c) {
        c.lastDb = nextDb;
        storageSet(KEY_CONNS, state.connections);
        syncConnectionsToWorker();
      }
      showToast(`已切换至 <b>${esc(nextDb)}</b>`);
    });
  });
}

function renderObjectTree() {
  const rawQ = $<HTMLInputElement>("#treeSearchInput").value || "";
  const q = rawQ.trim().toLowerCase();
  $("#treeSearchClearBtn").classList.toggle("hidden", !rawQ);

  const matchObj = (o: TableMeta) =>
    !q || o.name.toLowerCase().includes(q) || (o.comment || "").toLowerCase().includes(q);
  const tables = state.tables.filter(matchObj);
  const views = state.views.filter(matchObj);

  $("#narrowTableBtn").textContent = `${state.currentDb || "表"} (${state.tables.length})`;
  const collapseBtn = $<HTMLButtonElement>("#collapseAllTablesBtn");
  collapseBtn.disabled = state.expandedTables.size === 0;

  const tablesOpen = q ? true : state.tablesGroupOpen;
  const viewsOpen = q ? true : state.viewsGroupOpen;

  const IC_CHEV = `<svg class="ic-xs chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>`;
  const IC_PLUS = `<svg class="ic-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`;
  const IC_STRUCT = `<svg class="ic-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>`;

  let html = "";

  if (tables.length > 0 || !q) {
    html += `
      <div class="tree-group ${tablesOpen ? "" : "collapsed"}">
        <button class="tree-group-head ${tablesOpen ? "open" : ""}" data-toggle-group="tables" type="button" aria-expanded="${tablesOpen}">
          ${IC_CHEV}
          <span>表</span>
          <span class="g-count">${tables.length}</span>
          <span class="g-hint">${tablesOpen ? "收起" : "展开"}</span>
        </button>
        <div class="tree-group-body">`;

    if (tables.length === 0) {
      html += `<div style="padding:8px 12px;color:var(--content-faint);font-size:11.5px;">暂无数据表</div>`;
    } else {
      for (const t of tables) {
        const isSel = t.name === state.selectedTable;
        const isOpen = state.expandedTables.has(t.name);
        html += `
          <div class="tree-node ${isOpen ? "open" : ""}" data-tbl="${esc(t.name)}">
            <div class="tree-row ${isOpen ? "open" : ""} ${isSel ? "selected" : ""}" title="${esc(t.name)}${t.comment ? " · " + esc(t.comment) : ""}（双击打开数据，右键更多）" role="button" tabindex="0">
              <button class="tree-chev-btn" data-toggle-node="1" type="button" title="${isOpen ? "收起字段" : "展开字段"}" aria-expanded="${isOpen}">${IC_CHEV}</button>
              <svg class="ic-sm t-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M9.5 9.5v10"/></svg>
              <span class="t-label">${esc(t.name)}</span>
              <span class="t-meta">${t.rows != null ? t.rows.toLocaleString() : ""}</span>
              <span class="t-acts">
                <button class="t-act-btn" data-insert="${esc(t.name)}" type="button" title="插入表名到光标">${IC_PLUS}</button>
                <button class="t-act-btn" data-inspect="${esc(t.name)}" type="button" title="查看结构与 DDL">${IC_STRUCT}</button>
              </span>
            </div>
            <div class="tree-cols">
              ${(t.cols || [])
                .map(
                  (c) => `
                <button class="tree-col-row" data-insert="${esc(c.name)}" type="button" title="${esc(c.name)} (${esc(c.type)}) ${esc(c.comment || "")} · 点击插入">
                  ${c.pk ? '<svg class="ic-xs key-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"/><path d="M10.8 12.2 20 3M16 7l3 3M13 10l2 2"/></svg>' : ""}
                  <span class="c-name">${esc(c.name)}</span>
                  <span class="c-type">${esc(String(c.type || "").split("(")[0])}</span>
                  <span class="c-ins">+ 插入</span>
                </button>`
                )
                .join("")}
            </div>
          </div>`;
      }
    }
    html += `</div></div>`;
  }

  if (views.length > 0) {
    html += `
      <div class="tree-group ${viewsOpen ? "" : "collapsed"}">
        <button class="tree-group-head ${viewsOpen ? "open" : ""}" data-toggle-group="views" type="button" aria-expanded="${viewsOpen}">
          ${IC_CHEV}
          <span>视图</span>
          <span class="g-count">${views.length}</span>
          <span class="g-hint">${viewsOpen ? "收起" : "展开"}</span>
        </button>
        <div class="tree-group-body">`;
    for (const v of views) {
      html += `
        <div class="tree-row ${v.name === state.selectedTable ? "selected" : ""}" data-view="${esc(v.name)}" title="${esc(v.comment || v.name)}（双击打开数据）" role="button" tabindex="0">
          <span style="width:20px;flex-shrink:0"></span>
          <svg class="ic-sm t-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.6"/></svg>
          <span class="t-label">${esc(v.name)}</span>
          <span class="t-acts">
            <button class="t-act-btn" data-insert="${esc(v.name)}" type="button" title="插入视图名">${IC_PLUS}</button>
            <button class="t-act-btn" data-inspect="${esc(v.name)}" type="button" title="查看结构">${IC_STRUCT}</button>
          </span>
        </div>`;
    }
    html += `</div></div>`;
  }

  if (tables.length === 0 && views.length === 0 && q) {
    html = `<div style="padding:22px 10px;text-align:center;color:var(--content-faint);font-size:12px;">未匹配 “${esc(q)}”</div>`;
  }

  const treeScroll = $("#treeScroll");
  treeScroll.innerHTML = html;

  // Collapsible group headers (Fix Bug 2!)
  $$("[data-toggle-group]", treeScroll).forEach((btn) => {
    btn.addEventListener("click", () => {
      const grp = btn.dataset.toggleGroup;
      if (grp === "tables") state.tablesGroupOpen = !state.tablesGroupOpen;
      else if (grp === "views") state.viewsGroupOpen = !state.viewsGroupOpen;
      renderObjectTree();
      saveLayoutPrefs();
    });
  });

  $$("[data-insert]", treeScroll).forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      insertAtCursor(b.dataset.insert!);
      showToast(`已插入 <b>${esc(b.dataset.insert!)}</b>`);
    });
  });
  $$("[data-inspect]", treeScroll).forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      inspectTable(b.dataset.inspect!, true);
    });
  });
  $$(".tree-node > .tree-row", treeScroll).forEach((r) => {
    const tblName = r.closest<HTMLElement>(".tree-node")!.dataset.tbl!;
    r.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("[data-toggle-node]")) {
        e.stopPropagation();
        if (state.expandedTables.has(tblName)) state.expandedTables.delete(tblName);
        else state.expandedTables.add(tblName);
        renderObjectTree();
        return;
      }
      state.selectedTable = tblName;
      renderObjectTree();
      if ($("#appShell").classList.contains("detail-open")) inspectTable(tblName, false);
    });
    r.addEventListener("dblclick", () => openTableData(tblName));
    r.addEventListener("contextmenu", (e) => openTableContextMenu(e, tblName));
  });
  $$("[data-view]", treeScroll).forEach((r) => {
    const vName = r.dataset.view!;
    r.addEventListener("click", () => {
      state.selectedTable = vName;
      renderObjectTree();
      if ($("#appShell").classList.contains("detail-open")) inspectTable(vName, false);
    });
    r.addEventListener("dblclick", () => openTableData(vName));
    r.addEventListener("contextmenu", (e) => openTableContextMenu(e, vName));
  });

  if ($("#quickSwitcherPop").classList.contains("open")) renderQuickSwitcher();
  scheduleSessionSave();
}

function openTableContextMenu(e: MouseEvent, tableName: string) {
  e.preventDefault();
  e.stopPropagation();
  state.ctxTableName = tableName;
  state.selectedTable = tableName;
  renderObjectTree();
  const menu = $("#tableCtxMenu");
  menu.style.left = `${Math.min(window.innerWidth - 205, e.clientX)}px`;
  menu.style.top = `${Math.min(window.innerHeight - 210, e.clientY)}px`;
  menu.classList.add("open");
}

function renderQuickSwitcher() {
  const pop = $("#quickSwitcherPop");
  if (!pop.classList.contains("open")) return;
  $$(".qs-tab", pop).forEach((t) => t.classList.toggle("active", t.dataset.qstab === state.qsTab));
  const searchWrap = $("#qsSearchWrap");
  const q = ($<HTMLInputElement>("#qsSearchInput").value || "").trim().toLowerCase();
  searchWrap.classList.toggle("hidden", state.qsTab !== "tables");
  const body = $("#qsBody");

  if (state.qsTab === "conns") {
    if (state.connections.length === 0) {
      body.innerHTML = `<div class="nav-empty">暂无已保存数据源，点击下方「+ 新建连接」</div>`;
      return;
    }
    body.innerHTML = state.connections
      .map((c) => {
        const st = state.connStates[c.id] || "off";
        return `
          <button class="db-opt ${c.id === state.activeConnId ? "active" : ""}" data-qs-conn="${esc(c.id)}" type="button" style="gap:8px;padding:7px 8px">
            <span class="db-badge-sm ${esc(c.type)}">${DB_BADGE_TEXT[c.type] || "DB"}</span>
            <span style="flex:1;min-width:0;text-align:left">
              <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.name)}</div>
              <div class="dm" style="font-family:var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(connSubtitle(c))}</div>
            </span>
            <span class="env-tag ${esc(c.env)}">${ENV_LABELS[c.env]}</span>
            <span class="conn-state ${st}"></span>
          </button>`;
      })
      .join("");
    $$("[data-qs-conn]", body).forEach((b) => {
      b.addEventListener("click", async () => {
        pop.classList.remove("open");
        const conn = state.connections.find((c) => c.id === b.dataset.qsConn);
        if (conn) await initiateConnect(conn);
      });
    });
    return;
  }

  if (state.qsTab === "dbs") {
    if (!state.activeConnId || state.databases.length === 0) {
      body.innerHTML = `<div class="nav-empty">请先连接一个数据源</div>`;
      return;
    }
    body.innerHTML = state.databases
      .map(
        (d) => `<button class="db-opt ${d.name === state.currentDb ? "active" : ""}" data-qs-db="${esc(d.name)}" type="button"><span class="mono">${esc(d.name)}</span></button>`
      )
      .join("");
    $$("[data-qs-db]", body).forEach((b) => {
      b.addEventListener("click", async () => {
        const nextDb = b.dataset.qsDb!;
        pop.classList.remove("open");
        if (nextDb === state.currentDb) return;
        await loadObjectsForDb(nextDb);
        const c = getActiveConn();
        if (c) { c.lastDb = nextDb; storageSet(KEY_CONNS, state.connections); syncConnectionsToWorker(); }
        showToast(`已切换至 <b>${esc(nextDb)}</b>`);
      });
    });
    return;
  }

  const all = [...state.tables, ...state.views].filter(
    (t) => !q || t.name.toLowerCase().includes(q) || (t.comment || "").toLowerCase().includes(q)
  );
  if (!state.activeConnId) {
    body.innerHTML = `<div class="nav-empty">请先连接一个数据源</div>`;
    return;
  }
  body.innerHTML =
    all
      .slice(0, 60)
      .map(
        (t) => `<button class="db-opt" data-qs-tbl="${esc(t.name)}" type="button"><span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.name)}</span><span class="dm">${esc(t.type === "view" ? "视图" : (t.comment || (t.rows != null ? t.rows + "行" : "")))}</span></button>`
      )
      .join("") || `<div class="nav-empty">未找到匹配的数据表</div>`;
  $$("[data-qs-tbl]", body).forEach((b) => {
    b.addEventListener("click", () => {
      pop.classList.remove("open");
      openTableData(b.dataset.qsTbl!);
    });
  });
}

function openQuickSwitcher(tab: "conns" | "dbs" | "tables") {
  const pop = $("#quickSwitcherPop");
  const isSame = pop.classList.contains("open") && state.qsTab === tab;
  if (isSame) { pop.classList.remove("open"); return; }
  state.qsTab = tab;
  $<HTMLInputElement>("#qsSearchInput").value = "";
  pop.classList.add("open");
  renderQuickSwitcher();
  if (tab === "tables") setTimeout(() => $("#qsSearchInput").focus(), 20);
}

function connAuthParams(conn: ConnConfig) {
  return {
    connId: conn.id,
    config: conn,
    passwordOverride: state.tempPasswords[conn.id],
  };
}

function isSessionExpiredError(msg: string): boolean {
  return (
    msg.includes("SESSION_EXPIRED_NEED_PASSWORD") ||
    msg.includes("当前连接尚未建立或已断开") ||
    msg.includes("连接已中断") ||
    msg.includes("PROTOCOL_CONNECTION_LOST") ||
    msg.includes("Connection is closed") ||
    msg.includes("in closed state")
  );
}

async function inspectTable(tableName: string, openDrawer: boolean) {
  state.selectedTable = tableName;
  if (openDrawer) {
    $("#appShell").classList.add("detail-open");
    $("#toggleDetailBtn").classList.add("active");
  }
  const conn = getActiveConn();
  if (!conn) return;
  const cacheKey = `${state.activeConnId}:${state.currentDb}:${tableName}`;
  let detail = state.tableDetailCache.get(cacheKey);
  if (!detail) {
    $("#detailTableTitle").textContent = tableName;
    $("#detailColsList").innerHTML = `<div class="nav-empty">正在加载表结构…</div>`;
    try {
      detail = await workerReq<TableDetail>("db.describeTable", {
        ...connAuthParams(conn),
        db: state.currentDb,
        table: tableName,
      });
      state.tableDetailCache.set(cacheKey, detail);
    } catch (err) {
      $("#detailColsList").innerHTML = `<div class="nav-empty" style="color:var(--danger)">${esc(err)}</div>`;
      return;
    }
  }
  renderTableDetail(detail);
}

function renderTableDetail(t: TableDetail) {
  $("#detailTableTitle").textContent = t.name;
  $("#detailTableType").textContent = t.type === "view" ? "视图" : "基表";
  $("#detailInfo").innerHTML = [
    t.rows != null ? `<span class="di-item">≈ <b>${t.rows.toLocaleString()}</b> 行</span>` : "",
    t.engine ? `<span class="di-item"><b>${esc(t.engine)}</b></span>` : "",
    t.charset ? `<span class="di-item"><b>${esc(t.charset)}</b></span>` : "",
    t.comment ? `<span class="di-item">${esc(t.comment)}</span>` : "",
  ].filter(Boolean).join("");

  $("#detailColsList").innerHTML = (t.cols || [])
    .map(
      (c) => `
      <div class="col-row ${c.pk ? "pk" : ""}" data-dcol-insert="${esc(c.name)}" title="点击插入字段名 ${esc(c.name)}">
        <div class="col-row-top">
          <span class="col-name">${esc(c.name)}</span>
          <span class="col-type">${esc(c.type)}</span>
        </div>
        <div class="col-badges">
          ${c.pk ? '<span class="col-badge pk">PK</span>' : ""}
          ${c.ai ? '<span class="col-badge ai">AI</span>' : ""}
          ${c.nn ? '<span class="col-badge nn">NN</span>' : '<span class="col-badge">可空</span>'}
          ${c.uq ? '<span class="col-badge uq">UQ</span>' : ""}
          ${c.def !== null && c.def !== undefined && c.def !== "" ? `<span class="col-badge">默认 ${esc(c.def)}</span>` : ""}
        </div>
        ${c.comment ? `<div class="col-comment">${esc(c.comment)}</div>` : ""}
      </div>`
    )
    .join("");
  $$("[data-dcol-insert]", $("#detailColsList")).forEach((el) => {
    el.addEventListener("click", () => {
      const col = el.dataset.dcolInsert!;
      insertAtCursor(col);
      showToast(`已插入字段 <b>${esc(col)}</b>`);
    });
  });

  $("#dpanelIdx").innerHTML =
    (t.indexes || []).length > 0
      ? t.indexes
          .map(
            (ix) => `
          <div class="col-row ${ix.name === "PRIMARY" ? "pk" : ""}">
            <div class="col-row-top">
              <span class="col-name">${esc(ix.name)}</span>
              <span class="col-type">${esc(ix.type)}</span>
            </div>
            <div class="col-badges">
              <span class="col-badge ${ix.unique ? "uq" : ""}">${ix.unique ? "唯一" : "普通"}</span>
            </div>
            <div class="col-comment" style="font-family:var(--mono)">${esc(ix.columns)}</div>
          </div>`
          )
          .join("")
      : `<div class="nav-empty">暂无索引信息</div>`;

  $("#detailDdlBlock").innerHTML = highlightSql(t.ddl || "-- 暂无 DDL");
}

/* ── Connection Lifecycle & Live Session Sync ── */
function setConnectedChrome(conn: ConnConfig) {
  document.body.dataset.state = "connected";
  document.body.dataset.env = conn.env;
  setConnPill("已连接", "ok");
  $("#disconnectBtn").classList.remove("hidden");
  $("#copySchemaBtn").classList.remove("hidden");
  $("#toggleDetailBtn").classList.remove("hidden");
  $("#mainCrumbIc").className = `crumb-ic ${conn.type}`;
  $("#mainTitlePath").textContent = state.currentDb ? `${conn.name} / ${state.currentDb}` : conn.name;
  $("#mainSubtitle").textContent = `${state.version || conn.type} · ${state.tables.length} 表 · ${state.views.length} 视图`;
  updateReadonlyBadge();
}

async function applyActiveSessionsPayload(
  payload: { activeConnId?: string; bootId?: string; sessions?: Array<{ connId: string; config?: ConnConfig; version?: string; currentDb?: string; databases?: { name: string; count: number | null }[] }> } | null,
  shouldLoadObjects = true
) {
  if (!payload || !Array.isArray(payload.sessions)) return;
  if (typeof payload.bootId === "string" && payload.bootId) state.workerBootId = payload.bootId;
  const liveIds = new Set<string>();
  let needConnSave = false;

  for (const s of payload.sessions) {
    if (!s?.connId) continue;
    liveIds.add(s.connId);
    state.connStates[s.connId] = "on";
    if (!state.connections.some((c) => c.id === s.connId) && s.config) {
      state.connections.push({ ...s.config, id: s.connId });
      needConnSave = true;
    }
  }
  for (const id of Object.keys(state.connStates)) {
    if (state.connStates[id] === "on" && !liveIds.has(id)) {
      state.connStates[id] = "off";
    }
  }
  if (needConnSave) {
    await storageSet(KEY_CONNS, state.connections);
  }

  if (payload.sessions.length === 0) {
    if (state.activeConnId && !liveIds.has(state.activeConnId)) {
      setDisconnectedUI();
    }
    renderConnections();
    return;
  }

  const targetId =
    (state.activeConnId && liveIds.has(state.activeConnId) ? state.activeConnId : "") ||
    (payload.activeConnId && liveIds.has(payload.activeConnId) ? payload.activeConnId : "") ||
    payload.sessions[0].connId;

  const targetSession = payload.sessions.find((s) => s.connId === targetId);
  const conn = state.connections.find((c) => c.id === targetId) || targetSession?.config;
  if (!targetSession || !conn) {
    renderConnections();
    return;
  }

  const connChanged = state.activeConnId !== targetId;
  const dbChanged = state.currentDb !== (targetSession.currentDb || state.currentDb);

  state.activeConnId = targetId;
  state.version = targetSession.version || state.version;
  state.databases = Array.isArray(targetSession.databases) ? targetSession.databases : state.databases;
  state.currentDb = targetSession.currentDb || state.currentDb;
  if (connChanged) state.tableDetailCache.clear();

  setConnectedChrome(conn);
  renderConnections();
  renderDatabases();
  if (shouldLoadObjects && (connChanged || dbChanged || state.tables.length === 0)) {
    await loadObjectsForDb(state.currentDb, true);
  }
}

async function syncActiveSessionsFromWorker() {
  if (!hasMcode()) return;
  try {
    const res = await workerReq<{ activeConnId: string; sessions: any[] }>("db.getActiveSessions");
    await applyActiveSessionsPayload(res, true);
  } catch {
    // Worker may not be initialized yet
  }
}

async function initiateConnect(conn: ConnConfig) {
  if (conn.id === state.activeConnId && state.connStates[conn.id] === "on") {
    // Verify live session health instead of silently ignoring click
    await connectTo(conn, state.tempPasswords[conn.id], true, false, true);
    return;
  }
  const alreadyLive = state.connStates[conn.id] === "on";
  if (!alreadyLive && conn.savePassword === false && !state.tempPasswords[conn.id] && conn.type !== "sqlite") {
    state.pendingPwdConn = conn;
    $("#tempPwdTitle").textContent = `输入「${conn.name}」的密码`;
    $<HTMLInputElement>("#tempPwdInput").value = "";
    $("#tempPwdModal").classList.add("open");
    setTimeout(() => $("#tempPwdInput").focus(), 50);
    return;
  }
  await connectTo(conn, state.tempPasswords[conn.id], false, false, alreadyLive);
}

async function connectTo(
  conn: ConnConfig,
  passwordOverride?: string,
  skipToast = false,
  forceWritable = false,
  reuseIfAlive = false
) {
  setConnPill(reuseIfAlive ? "切换中…" : "连接中…", "busy");
  try {
    const res = await workerReq<{
      reused?: boolean;
      version: string;
      latencyMs: number;
      currentDb: string;
      databases: { name: string; count: number | null }[];
    }>("db.connect", {
      config: conn,
      passwordOverride,
      dbOverride: conn.lastDb || conn.database,
      forceWritable,
      reuseIfAlive,
    });
    if (passwordOverride !== undefined && conn.savePassword === false) {
      state.tempPasswords[conn.id] = passwordOverride;
    }
    state.activeConnId = conn.id;
    state.connStates[conn.id] = "on";
    state.version = res.version;
    state.databases = res.databases || [];
    state.currentDb = res.currentDb;
    state.tableDetailCache.clear();
    if (!forceWritable) state.unlockedUntil = 0;

    setConnectedChrome(conn);
    renderConnections();
    renderDatabases();
    await loadObjectsForDb(state.currentDb, Boolean(res.reused));
    if (!res.reused) {
      pushMessage("ok", `已连接 ${conn.name}`, `${res.version} · 耗时 ${res.latencyMs} ms`);
    }
    if (!skipToast) {
      showToast(res.reused ? `已切换至 <b>${esc(conn.name)}</b>` : `已连接 <b>${esc(conn.name)}</b>（${res.latencyMs} ms）`);
    }
  } catch (err) {
    state.connStates[conn.id] = "err";
    renderConnections();
    if (state.activeConnId && state.connStates[state.activeConnId] === "on") {
      setConnPill("已连接", "ok");
    } else {
      setConnPill("连接失败", "err");
    }
    pushMessage("err", `连接失败：${conn.name}`, String((err as Error)?.message || err));
    showToast(`连接失败：${esc((err as Error)?.message || err)}`, "err");
  }
}

async function loadObjectsForDb(dbName: string, useCache = false) {
  if (!state.activeConnId) return;
  const conn = getActiveConn()!;
  try {
    const res = await workerReq<{ db: string; tables: TableMeta[]; views: TableMeta[] }>("db.listObjects", {
      ...connAuthParams(conn),
      db: dbName,
      useCache,
    });
    state.currentDb = res.db || dbName;
    state.tables = res.tables || [];
    state.views = res.views || [];
    if (!state.selectedTable || ![...state.tables, ...state.views].some((t) => t.name === state.selectedTable)) {
      state.selectedTable = state.tables[0]?.name || "";
    }
    setConnectedChrome(conn);
    renderDatabases();
    renderObjectTree();
    if ($("#appShell").classList.contains("detail-open") && state.selectedTable) {
      void inspectTable(state.selectedTable, false);
    }
  } catch (err) {
    const msg = String((err as Error)?.message || err);
    if (isSessionExpiredError(msg)) {
      state.connStates[conn.id] = "off";
      setConnPill("已断开", "err");
      renderConnections();
    }
    pushMessage("err", "加载库对象失败", msg);
    showToast(`加载库对象失败：${esc(msg)}`, "err");
  }
}

function setDisconnectedUI() {
  state.activeConnId = "";
  state.currentDb = "";
  state.tables = [];
  state.views = [];
  state.databases = [];
  state.expandedTables.clear();
  state.selectedTable = "";
  state.unlockedUntil = 0;
  document.body.dataset.state = "empty";
  document.body.dataset.env = "local";
  setConnPill("未连接", "");
  $("#mainCrumbIc").className = "crumb-ic";
  $("#mainTitlePath").textContent = "数据库工作台";
  $("#mainSubtitle").textContent = "支持 MySQL · PostgreSQL · SQLite";
  $("#narrowTableBtn").textContent = "表 (0)";
  $("#readonlyToggleBtn").classList.add("hidden");
  $("#disconnectBtn").classList.add("hidden");
  $("#copySchemaBtn").classList.add("hidden");
  $("#toggleDetailBtn").classList.add("hidden");
  $("#appShell").classList.remove("detail-open");
  $("#toggleDetailBtn").classList.remove("active");
}

/* ── Single-table Data & Query Execution ── */
function buildTableQuerySql(tab: QueryTab): string {
  const conn = getActiveConn();
  if (!conn || !tab.tableName) return tab.sql;
  const tRef = qIdent(conn.type, tab.tableName);
  let where = "";
  if (tab.filterCol && tab.filterOp) {
    const col = qIdent(conn.type, tab.filterCol);
    if (tab.filterOp === "IS NULL" || tab.filterOp === "IS NOT NULL") {
      where = ` WHERE ${col} ${tab.filterOp}`;
    } else if ((tab.filterVal || "").trim() !== "") {
      const val = (tab.filterVal || "").trim();
      if (tab.filterOp === "LIKE") where = ` WHERE ${col} LIKE ${sqlLiteral(`%${val}%`)}`;
      else where = ` WHERE ${col} ${tab.filterOp} ${/^-?\d+(\.\d+)?$/.test(val) ? val : sqlLiteral(val)}`;
    }
  }
  const order = tab.sortCol ? ` ORDER BY ${qIdent(conn.type, tab.sortCol)} ${tab.sortDir || "ASC"}` : "";
  const pageSize = Number(state.settings.defaultPageSize) || 100;
  const page = Math.max(1, tab.page || 1);
  const offset = (page - 1) * pageSize;
  return `SELECT * FROM ${tRef}${where}${order} LIMIT ${pageSize} OFFSET ${offset};`;
}

async function openTableData(tableName: string) {
  const conn = getActiveConn();
  if (!conn) return;
  const existing = state.tabs.find((t) => t.mode === "table" && t.tableName === tableName);
  const tab = existing || createNewTab(tableName, "", "table", tableName);
  tab.page = 1;
  tab.sql = buildTableQuerySql(tab);
  state.activeTabId = tab.id;
  syncActiveTabToUI();
  await executeSqlWithGuards(tab.sql, { tableName, isTableMode: true });
}

function syncFilterBarOptions(tab: QueryTab) {
  const colSel = $<HTMLSelectElement>("#filterCol");
  if (tab.mode !== "table" || !tab.tableName) return;
  const tMeta = state.tables.find((t) => t.name === tab.tableName);
  const cols = tMeta?.cols || [];
  colSel.innerHTML = cols.map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join("");
  if (tab.filterCol && cols.some((c) => c.name === tab.filterCol)) colSel.value = tab.filterCol;
  $<HTMLSelectElement>("#filterOp").value = tab.filterOp || "LIKE";
  $<HTMLInputElement>("#filterVal").value = tab.filterVal || "";
}

function setRunningUI(running: boolean) {
  const btn = $("#runBtn");
  btn.classList.toggle("running", running);
  $("#runBtnText").textContent = running ? "停止" : "运行";
  $("#runBtnIc").innerHTML = running
    ? `<rect x="6" y="6" width="12" height="12" rx="1.5"/>`
    : `<path d="M8 5.5v13l11-6.5z"/>`;
  if (running) {
    setConnPill("查询中…", "busy");
  } else if (state.activeConnId && state.connStates[state.activeConnId] === "on") {
    setConnPill("已连接", "ok");
  }
}

async function executeSqlWithGuards(
  sql: string,
  opts: { tableName?: string | null; isTableMode?: boolean; skipConfirm?: boolean; onAfter?: () => Promise<void> } = {}
) {
  const conn = getActiveConn();
  if (!conn) {
    showToast("请先连接一个数据库", "warn");
    return;
  }
  const clean = sql.trim();
  if (!clean) {
    showToast("请输入要执行的 SQL", "warn");
    return;
  }

  // 1) Read-only protection
  if (isWriteStatement(clean) && isEffectiveReadonly()) {
    const msg = `当前连接「${conn.name}」处于只读模式，已拦截写操作。可点击顶部「${ENV_LABELS[conn.env]} · 只读」临时解锁 5 分钟。`;
    pushMessage("warn", "只读保护已拦截写操作", msg, clean);
    pushHistory("err", clean, "只读已拦截");
    showToast("只读模式已拦截写操作（点击顶部只读徽章可临时解锁）", "warn");
    return;
  }

  // 2) Dangerous SQL confirmation
  const verb = detectDangerVerb(clean);
  if (verb && state.settings.confirmDangerousSql && !opts.skipConfirm) {
    let estText = "该操作将直接提交事务，<strong>无法自动回滚</strong>，请仔细核对 SQL 与影响范围。";
    if (verb === "DELETE" || verb === "UPDATE") {
      try {
        const est = await workerReq<{ count: number | null }>("db.estimateAffected", {
          ...connAuthParams(conn),
          db: state.currentDb,
          sql: clean,
        });
        if (est.count !== null) {
          estText = `预计影响 <strong style="color:var(--danger)">${est.count.toLocaleString()}</strong> 行。该操作将直接提交事务，<strong>无法自动回滚</strong>。`;
        }
      } catch {}
    }
    state.pendingConfirm = { sql: clean, verb, onAfter: opts.onAfter };
    $("#confirmSqlBox").innerHTML = highlightSql(clean);
    $("#confirmNoteText").innerHTML = estText;
    $("#confirmVerbLabel").textContent = verb;
    $<HTMLInputElement>("#confirmInput").value = "";
    $<HTMLInputElement>("#confirmInput").placeholder = verb;
    $<HTMLButtonElement>("#confirmOkBtn").disabled = true;
    $("#confirmOkBtn").textContent = `执行 ${verb}`;
    $("#confirmTargetLabel").textContent = `${conn.name} / ${state.currentDb}`;
    $("#confirmEnvTag").classList.toggle("hidden", conn.env !== "prod");
    $("#confirmModal").classList.add("open");
    setTimeout(() => $("#confirmInput").focus(), 50);
    return;
  }

  // 3) Run query
  const queryId = uid("q");
  state.runningQueryId = queryId;
  setRunningUI(true);
  try {
    const res = await workerReq<any>("db.query", {
      queryId,
      ...connAuthParams(conn),
      db: state.currentDb,
      sql: clean,
      maxRows: state.settings.defaultPageSize,
      autoLimit: state.settings.autoLimit,
    });
    if (res?.reconnected) {
      state.connStates[conn.id] = "on";
      renderConnections();
      showToast(`已自动恢复连接 <b>${esc(conn.name)}</b>`);
    }
    const tab = getActiveTab();
    if (tab) {
      let tableName: string | null = opts.isTableMode ? opts.tableName || tab.tableName : null;
      let pkCol: string | null = null;
      if (tableName) {
        const meta = state.tables.find((t) => t.name === tableName);
        if (meta?.pk && res.columns.includes(meta.pk)) pkCol = meta.pk;
        else tableName = null;
      }
      if (!tableName && res.columns.length > 0) {
        const detected = detectEditableTable(res.executedSql || clean, res.columns);
        if (detected) {
          tableName = detected.tableName;
          pkCol = detected.pkCol;
        }
      }
      if (res.columns.length > 0) {
        if (state.activeInlineEditor) {
          state.activeInlineEditor = null;
        }
        tab.pendingEdits = undefined;
        tab.result = {
          executedSql: res.executedSql,
          columns: res.columns,
          columnTypes: res.columnTypes || {},
          rows: res.rows || [],
          rowCount: res.rowCount || 0,
          affectedRows: null,
          durationMs: res.durationMs || 0,
          limitApplied: Boolean(res.limitApplied),
          tableName,
          pkCol,
        };
        saveSessionSnapshot();
        state.activeCell = null;
        switchRpanel("result");
        renderGrid();
        pushMessage(
          "ok",
          `${res.rowCount} 行结果 · 耗时 ${res.durationMs} ms`,
          res.limitApplied ? `已自动追加 LIMIT ${state.settings.defaultPageSize} 保护` : "查询完成",
          res.executedSql
        );
        pushHistory("ok", clean, `${res.rowCount} 行 · ${res.durationMs} ms`);
      } else {
        const aff = res.affectedRows ?? 0;
        switchRpanel("msg");
        pushMessage("ok", `执行成功 · 影响 ${aff} 行`, `耗时 ${res.durationMs} ms`, res.executedSql);
        pushHistory("ok", clean, `影响 ${aff} 行 · ${res.durationMs} ms`);
        showToast(`执行成功 · 影响 <b>${aff}</b> 行（${res.durationMs} ms）`);
        if (/^(CREATE|DROP|ALTER)\b/i.test(clean.replace(/^\s*--[^\n]*\n/, ""))) {
          state.tableDetailCache.clear();
          await loadObjectsForDb(state.currentDb);
        }
      }
    }
    if (opts.onAfter) await opts.onAfter();
  } catch (err) {
    const msg = String((err as Error)?.message || err);
    if (msg.includes("SESSION_EXPIRED_NEED_PASSWORD")) {
      state.connStates[conn.id] = "off";
      setConnPill("需重连", "warn");
      renderConnections();
      state.pendingPwdConn = conn;
      $("#tempPwdTitle").textContent = `输入「${conn.name}」的密码`;
      $<HTMLInputElement>("#tempPwdInput").value = "";
      $("#tempPwdModal").classList.add("open");
    } else if (isSessionExpiredError(msg)) {
      state.connStates[conn.id] = "off";
      setConnPill("已断开", "err");
      renderConnections();
    }
    pushMessage("err", "执行失败", msg, clean);
    pushHistory("err", clean, msg.slice(0, 60));
    showToast(`执行失败：${esc(msg.slice(0, 80))}`, "err");
    switchRpanel("msg");
  } finally {
    state.runningQueryId = null;
    setRunningUI(false);
  }
}

/* ── Grid, Cell Preview & Inline Editing ── */
function formatCellText(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "object") {
    try { return JSON.stringify(val); } catch { return String(val); }
  }
  return String(val);
}

function getColumnMeta(tableName: string | null | undefined, col: string): ColumnMeta | undefined {
  if (!tableName) return undefined;
  return state.tables.find((t) => t.name === tableName)?.cols.find((c) => c.name === col);
}

function isCellDirty(tab: QueryTab | undefined, rIdx: number, col: string): boolean {
  const rowEdits = tab?.pendingEdits?.[rIdx];
  return Boolean(rowEdits && Object.prototype.hasOwnProperty.call(rowEdits, col));
}

function getEffectiveCellValue(tab: QueryTab | undefined, rIdx: number, col: string, origRow: Record<string, unknown>): unknown {
  const rowEdits = tab?.pendingEdits?.[rIdx];
  if (rowEdits && Object.prototype.hasOwnProperty.call(rowEdits, col)) return rowEdits[col];
  return origRow[col];
}

function getPendingEditStats(tab: QueryTab | undefined): { cells: number; rows: number } {
  const edits = tab?.pendingEdits;
  if (!edits) return { cells: 0, rows: 0 };
  let rows = 0;
  let cells = 0;
  for (const rowMap of Object.values(edits)) {
    const keys = Object.keys(rowMap);
    if (keys.length > 0) {
      rows += 1;
      cells += keys.length;
    }
  }
  return { cells, rows };
}

function renderFootMain(tab: QueryTab | undefined) {
  const res = tab?.result;
  if (!res) {
    $("#footMain").textContent = "就绪";
    return;
  }
  const pageSize = Number(state.settings.defaultPageSize) || 100;
  if (res.rowCount === 0) {
    $("#footMain").innerHTML = `<span>0 行</span> · <span>耗时 <b>${res.durationMs} ms</b></span>`;
    return;
  }
  const stats = getPendingEditStats(tab);
  const dirtyHtml = stats.cells > 0
    ? ` · <span class="foot-dirty-badge">未保存：${stats.cells} 处（${stats.rows} 行）· Ctrl+S</span>`
    : "";
  $("#footMain").innerHTML = `<span><b>${res.rowCount}</b> 行</span> · <span>耗时 <b>${res.durationMs} ms</b></span>${res.limitApplied ? ` · <span>已自动 LIMIT ${pageSize}</span>` : ""}${dirtyHtml}`;
}

function updatePendingEditsUI() {
  const tab = getActiveTab();
  const res = tab?.result;
  const isEditable = Boolean(res?.tableName && res?.pkCol);
  const stats = isEditable ? getPendingEditStats(tab) : { cells: 0, rows: 0 };
  const saveBtn = $<HTMLButtonElement>("#saveEditsBtn");
  const discardBtn = $<HTMLButtonElement>("#discardEditsBtn");
  const saveLbl = $("#saveEditsLabel");
  saveBtn.classList.toggle("hidden", !isEditable || stats.cells === 0);
  discardBtn.classList.toggle("hidden", !isEditable || stats.cells === 0);
  saveBtn.disabled = state.savingEdits;
  discardBtn.disabled = state.savingEdits;
  if (saveLbl) {
    saveLbl.textContent = state.savingEdits
      ? "保存中…"
      : stats.cells > 0
        ? `保存 (${stats.cells})`
        : "保存";
  }
  renderFootMain(tab);
  scheduleSessionSave();
}

function getRowDisplayObj(tab: QueryTab | undefined, rIdx: number, origRow: Record<string, unknown>): Record<string, unknown> {
  const rowEdits = tab?.pendingEdits?.[rIdx];
  if (!rowEdits || Object.keys(rowEdits).length === 0) return origRow;
  return { ...origRow, ...rowEdits };
}

function updateCellDOM(tab: QueryTab, rIdx: number, col: string, td: HTMLElement | null) {
  const res = tab.result;
  if (!res || !td) return;
  const row = res.rows[rIdx];
  if (!row) return;
  const val = getEffectiveCellValue(tab, rIdx, col, row);
  const dirty = isCellDirty(tab, rIdx, col);
  td.classList.toggle("cell-dirty", dirty);
  td.innerHTML = val === null || val === undefined ? '<span class="null-t">NULL</span>' : esc(formatCellText(val));
  const tr = td.closest("tr");
  if (tr) {
    const rowEdits = tab.pendingEdits?.[rIdx];
    tr.classList.toggle("row-dirty", Boolean(rowEdits && Object.keys(rowEdits).length > 0));
  }
  if (state.activeCell && state.activeCell.rowIdx === rIdx && state.activeCell.col === col) {
    state.activeCell.raw = val;
    state.activeCell.rowObj = getRowDisplayObj(tab, rIdx, row);
    renderCellPreview();
  }
}

function setCellPendingValue(tab: QueryTab, rIdx: number, col: string, nextVal: string | null, td?: HTMLElement | null) {
  const res = tab.result;
  if (!res) return;
  const origRow = res.rows[rIdx];
  if (!origRow) return;
  const origIsNull = origRow[col] === null || origRow[col] === undefined;
  const origStr = origIsNull ? null : formatCellText(origRow[col]);

  if (nextVal === origStr) {
    if (tab.pendingEdits?.[rIdx]) {
      delete tab.pendingEdits[rIdx][col];
      if (Object.keys(tab.pendingEdits[rIdx]).length === 0) delete tab.pendingEdits[rIdx];
      if (Object.keys(tab.pendingEdits).length === 0) tab.pendingEdits = undefined;
    }
  } else {
    if (!tab.pendingEdits) tab.pendingEdits = {};
    if (!tab.pendingEdits[rIdx]) tab.pendingEdits[rIdx] = {};
    tab.pendingEdits[rIdx][col] = nextVal;
  }

  const targetTd = td || $<HTMLElement>(`td[data-ridx="${rIdx}"][data-col="${CSS.escape(col)}"]`, $("#gridScroll"));
  updateCellDOM(tab, rIdx, col, targetTd);
  updatePendingEditsUI();
}

function findNextEditableTd(currentTd: HTMLElement, dir: 1 | -1): HTMLElement | null {
  const all = $$<HTMLElement>("td[data-col]:not([data-pk-col='1'])", $("#gridScroll"));
  const idx = all.indexOf(currentTd);
  if (idx === -1) return null;
  return all[idx + dir] || null;
}

function startInlineCellEdit(td: HTMLElement) {
  const tab = getActiveTab();
  const res = tab?.result;
  if (!tab || !res || !res.tableName || !res.pkCol) {
    showToast("该查询结果不可直接编辑（需为包含主键的单表 SELECT）", "warn");
    return;
  }
  const rIdx = Number(td.dataset.ridx);
  const col = td.dataset.col!;
  const colMeta = getColumnMeta(res.tableName, col);
  if (colMeta?.pk || col === res.pkCol) {
    showToast("主键列暂不支持直接修改", "warn");
    return;
  }
  if (state.activeInlineEditor) {
    if (state.activeInlineEditor.td === td) return;
    state.activeInlineEditor.commit();
  }
  const origRow = res.rows[rIdx];
  if (!origRow) return;

  // Ensure cell is selected
  $$("td.cell-sel", $("#gridScroll")).forEach((x) => x.classList.remove("cell-sel"));
  td.classList.add("cell-sel");
  const effectiveVal = getEffectiveCellValue(tab, rIdx, col, origRow);
  const colType = td.dataset.type || colMeta?.type || "text";
  state.activeCell = {
    col,
    type: colType,
    raw: effectiveVal,
    rowIdx: rIdx,
    rowObj: getRowDisplayObj(tab, rIdx, origRow),
  };
  state.jsonPretty = false;
  renderCellPreview();

  const isNullInit = effectiveVal === null || effectiveVal === undefined;
  const initStr = isNullInit ? "" : formatCellText(effectiveVal);
  const isNum = /int|decimal|numeric|float|double|real|number/i.test(colType);
  const useTextarea = /text|json|blob/i.test(colType) || initStr.includes("\n") || initStr.length > 80;
  const canNull = colMeta ? !colMeta.nn : true;

  let nullMode = isNullInit;
  let finished = false;

  const wrap = document.createElement("div");
  wrap.className = `inline-edit-wrap${useTextarea ? " has-textarea" : ""}`;

  const editor = document.createElement(useTextarea ? "textarea" : "input") as HTMLInputElement | HTMLTextAreaElement;
  editor.className = `inline-cell-editor${useTextarea ? " is-textarea" : ""}${isNum && !useTextarea ? " is-num" : ""}`;
  if (editor instanceof HTMLInputElement) editor.type = "text";
  editor.value = initStr;
  editor.placeholder = isNullInit ? "NULL" : "";
  editor.spellcheck = false;
  wrap.appendChild(editor);

  let nullBtn: HTMLButtonElement | null = null;
  if (canNull) {
    nullBtn = document.createElement("button");
    nullBtn.type = "button";
    nullBtn.className = `inline-null-btn${isNullInit ? " is-null" : ""}`;
    nullBtn.textContent = "NULL";
    nullBtn.title = "设为 NULL";
    wrap.appendChild(nullBtn);
  }

  td.classList.add("cell-editing");
  td.innerHTML = "";
  td.appendChild(wrap);

  const cleanup = () => {
    td.classList.remove("cell-editing");
    if (state.activeInlineEditor?.td === td) state.activeInlineEditor = null;
  };

  const cancel = () => {
    if (finished) return;
    finished = true;
    cleanup();
    updateCellDOM(tab, rIdx, col, td);
  };

  const commit = (moveDir?: 1 | -1) => {
    if (finished) return;
    finished = true;
    const nextVal = nullMode ? null : editor.value;
    cleanup();
    setCellPendingValue(tab, rIdx, col, nextVal, td);
    if (moveDir) {
      const nextTd = findNextEditableTd(td, moveDir);
      if (nextTd) window.setTimeout(() => startInlineCellEdit(nextTd), 0);
    }
  };

  state.activeInlineEditor = { rIdx, col, td, commit, cancel };

  editor.addEventListener("input", () => {
    nullMode = false;
    nullBtn?.classList.remove("is-null");
    editor.placeholder = "";
  });

  nullBtn?.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    nullMode = true;
    commit();
  });

  editor.addEventListener("keydown", (ev) => {
    const e = ev as KeyboardEvent;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    } else if (e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      commit(e.shiftKey ? -1 : 1);
    } else if (e.key === "Enter") {
      if (!useTextarea || e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        commit();
      }
    }
  });

  editor.addEventListener("blur", () => {
    commit();
  });

  editor.focus();
  if (!isNullInit && typeof editor.select === "function") {
    editor.select();
  }
}

function buildPendingUpdateStatements(tab: QueryTab): { rIdx: number; sql: string; updates: Record<string, string | null> }[] {
  const conn = getActiveConn();
  const res = tab.result;
  if (!conn || !res?.tableName || !res.pkCol || !tab.pendingEdits) return [];
  const tRef = qIdent(conn.type, res.tableName);
  const pkCol = res.pkCol;
  const items: { rIdx: number; sql: string; updates: Record<string, string | null> }[] = [];
  for (const [rIdxStr, colMap] of Object.entries(tab.pendingEdits)) {
    const rIdx = Number(rIdxStr);
    const origRow = res.rows[rIdx];
    if (!origRow) continue;
    const cols = Object.keys(colMap);
    if (cols.length === 0) continue;
    const sets = cols.map((col) => `${qIdent(conn.type, col)} = ${sqlLiteral(colMap[col])}`);
    const sql = `UPDATE ${tRef} SET ${sets.join(", ")} WHERE ${qIdent(conn.type, pkCol)} = ${sqlLiteral(origRow[pkCol])};`;
    items.push({ rIdx, sql, updates: { ...colMap } });
  }
  return items;
}

function discardInlineEdits() {
  const tab = getActiveTab();
  if (!tab) return;
  if (state.activeInlineEditor) state.activeInlineEditor.cancel();
  tab.pendingEdits = undefined;
  if (state.activeCell && tab.result?.rows[state.activeCell.rowIdx]) {
    const row = tab.result.rows[state.activeCell.rowIdx];
    state.activeCell.raw = row[state.activeCell.col];
    state.activeCell.rowObj = row;
    renderCellPreview();
  }
  renderGrid();
  showToast("已放弃未保存的修改");
}

async function commitInlineEdits(tab: QueryTab, items: { rIdx: number; sql: string; updates: Record<string, string | null> }[]) {
  const conn = getActiveConn();
  const res = tab.result;
  if (!conn || !res?.tableName || !res.pkCol || items.length === 0) return;

  state.savingEdits = true;
  updatePendingEditsUI();
  setConnPill("保存中…", "busy");

  let okRows = 0;
  let totalAffected = 0;
  let totalMs = 0;
  let failCount = 0;
  let lastErr = "";

  try {
    for (const item of items) {
      try {
        const qRes = await workerReq<any>("db.query", {
          queryId: uid("upd"),
          ...connAuthParams(conn),
          db: state.currentDb,
          sql: item.sql,
          maxRows: 1,
          autoLimit: false,
        });
        const aff = Number(qRes?.affectedRows ?? 0);
        const ms = Number(qRes?.durationMs ?? 0);
        totalAffected += aff;
        totalMs += ms;
        okRows += 1;

        // Apply locally right away so UI reflects saved state even if a later row fails
        Object.assign(res.rows[item.rIdx], item.updates);
        if (tab.pendingEdits) {
          delete tab.pendingEdits[item.rIdx];
        }
        pushHistory("ok", item.sql, `影响 ${aff} 行 · ${ms} ms`);
      } catch (err) {
        failCount += 1;
        lastErr = String((err as Error)?.message || err);
        pushMessage("err", `第 ${item.rIdx + 1} 行保存失败`, lastErr, item.sql);
        pushHistory("err", item.sql, lastErr.slice(0, 60));
        if (lastErr.includes("SESSION_EXPIRED_NEED_PASSWORD")) {
          state.connStates[conn.id] = "off";
          setConnPill("需重连", "warn");
          renderConnections();
          state.pendingPwdConn = conn;
          $("#tempPwdTitle").textContent = `输入「${conn.name}」的密码`;
          $<HTMLInputElement>("#tempPwdInput").value = "";
          $("#tempPwdModal").classList.add("open");
          break;
        }
      }
    }

    if (tab.pendingEdits && Object.keys(tab.pendingEdits).length === 0) {
      tab.pendingEdits = undefined;
    }

    if (failCount === 0) {
      pushMessage(
        "ok",
        `已保存 ${okRows} 行修改 · 影响 ${totalAffected} 行`,
        `耗时 ${totalMs} ms`,
        items.length === 1 ? items[0].sql : undefined
      );
      showToast(`已保存 <b>${okRows}</b> 行修改（影响 ${totalAffected} 行，${totalMs} ms）`);

      // Silently reload current table page to sync DB triggers / updated_at, keeping scroll & selection
      const gridScroll = $("#gridScroll");
      const prevTop = gridScroll.scrollTop;
      const prevLeft = gridScroll.scrollLeft;
      const prevActive = state.activeCell ? { ...state.activeCell } : null;
      const reloadSql = res.executedSql || tab.sql;
      try {
        const reload = await workerReq<any>("db.query", {
          queryId: uid("rel"),
          ...connAuthParams(conn),
          db: state.currentDb,
          sql: reloadSql,
          maxRows: state.settings.defaultPageSize,
          autoLimit: state.settings.autoLimit,
        });
        if (reload?.columns?.length > 0 && res.tableName) {
          const meta = state.tables.find((t) => t.name === res.tableName);
          const pkCol = meta?.pk && reload.columns.includes(meta.pk) ? meta.pk : null;
          tab.result = {
            executedSql: reload.executedSql,
            columns: reload.columns,
            columnTypes: reload.columnTypes || {},
            rows: reload.rows || [],
            rowCount: reload.rowCount || 0,
            affectedRows: null,
            durationMs: reload.durationMs || 0,
            limitApplied: Boolean(reload.limitApplied),
            tableName: pkCol ? res.tableName : null,
            pkCol,
          };
          if (prevActive && tab.result.rows[prevActive.rowIdx] && tab.result.columns.includes(prevActive.col)) {
            const nextRow = tab.result.rows[prevActive.rowIdx];
            state.activeCell = {
              col: prevActive.col,
              type: prevActive.type,
              raw: nextRow[prevActive.col],
              rowIdx: prevActive.rowIdx,
              rowObj: nextRow,
            };
          } else {
            state.activeCell = null;
          }
        }
      } catch {
        // Fallback: keep locally applied values in res.rows
      }
      if (state.activeTabId === tab.id) {
        renderGrid();
        renderCellPreview();
        const gs = $("#gridScroll");
        gs.scrollTop = prevTop;
        gs.scrollLeft = prevLeft;
      }
    } else {
      if (state.activeTabId === tab.id) {
        renderGrid();
        renderCellPreview();
      }
      showToast(
        okRows > 0
          ? `已保存 ${okRows} 行，${failCount} 行失败：${esc(lastErr.slice(0, 60))}`
          : `保存失败：${esc(lastErr.slice(0, 80))}`,
        "err"
      );
    }
  } finally {
    state.savingEdits = false;
    updatePendingEditsUI();
    saveSessionSnapshot();
    if (state.activeConnId && state.connStates[state.activeConnId] === "on") {
      setConnPill("已连接", "ok");
    }
  }
}

async function saveInlineEdits() {
  if (state.savingEdits) return;
  if (state.activeInlineEditor) state.activeInlineEditor.commit();
  const tab = getActiveTab();
  const conn = getActiveConn();
  if (!tab || !conn || !tab.result?.tableName || !tab.result.pkCol) return;

  const items = buildPendingUpdateStatements(tab);
  if (items.length === 0) {
    updatePendingEditsUI();
    return;
  }

  if (isEffectiveReadonly()) {
    const joinedSql = items.map((x) => x.sql).join("\n");
    const msg = `当前连接「${conn.name}」处于只读模式，已拦截写操作。可点击顶部「${ENV_LABELS[conn.env]} · 只读」临时解锁 5 分钟。`;
    pushMessage("warn", "只读保护已拦截写操作", msg, joinedSql);
    pushHistory("err", joinedSql, "只读已拦截");
    showToast("只读模式已拦截写操作（点击顶部只读徽章可临时解锁）", "warn");
    return;
  }

  if (conn.env === "prod" && state.settings.confirmDangerousSql) {
    const joinedSql = items.map((x) => x.sql).join("\n");
    state.pendingConfirm = {
      sql: joinedSql,
      verb: "UPDATE",
      onConfirm: async () => { await commitInlineEdits(tab, items); },
    };
    $("#confirmSqlBox").innerHTML = highlightSql(joinedSql);
    $("#confirmNoteText").innerHTML = `将按主键更新 <strong style="color:var(--danger)">${items.length}</strong> 行数据。该操作将直接提交事务，<strong>无法自动回滚</strong>。`;
    $("#confirmVerbLabel").textContent = "UPDATE";
    $<HTMLInputElement>("#confirmInput").value = "";
    $<HTMLInputElement>("#confirmInput").placeholder = "UPDATE";
    $<HTMLButtonElement>("#confirmOkBtn").disabled = true;
    $("#confirmOkBtn").textContent = "执行 UPDATE";
    $("#confirmTargetLabel").textContent = `${conn.name} / ${state.currentDb}`;
    $("#confirmEnvTag").classList.remove("hidden");
    $("#confirmModal").classList.add("open");
    setTimeout(() => $("#confirmInput").focus(), 50);
    return;
  }

  await commitInlineEdits(tab, items);
}

function renderGrid() {
  state.activeInlineEditor = null;
  const tab = getActiveTab();
  const res = tab?.result;
  const gridScroll = $("#gridScroll");
  const modeTag = $("#resultModeTag");
  const addRowBtn = $("#addRowBtn");
  const delRowsBtn = $("#delRowsBtn");
  const toggleFilterBtn = $("#toggleFilterBtn");
  const filterBar = $("#filterBar");
  const exportBtn = $<HTMLButtonElement>("#exportBtn");

  if (!res) {
    $("#resultCountBadge").textContent = "0";
    $("#narrowResCount").textContent = "0";
    modeTag.textContent = "未执行查询";
    modeTag.className = "mode-tag ro";
    addRowBtn.classList.add("hidden");
    delRowsBtn.classList.add("hidden");
    toggleFilterBtn.classList.add("hidden");
    filterBar.classList.add("hidden");
    exportBtn.disabled = true;
    $("#cellPreviewBar").classList.add("hidden");
    $("#pagerBar").innerHTML = "";
    gridScroll.innerHTML = `<div class="grid-empty"><svg class="empty-inline-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M9.5 9.5v10"/></svg><div>双击数据表预览数据，或输入 SQL 按 <b>Ctrl+Enter</b> 执行</div></div>`;
    updatePendingEditsUI();
    return;
  }

  const isEditable = Boolean(res.tableName && res.pkCol);
  const isTableBrowse = isEditable && tab?.mode === "table";
  $("#resultCountBadge").textContent = String(res.rowCount);
  $("#narrowResCount").textContent = String(res.rowCount);
  exportBtn.disabled = res.rowCount === 0;
  modeTag.textContent = isEditable ? `单表可编辑 · ${res.tableName} (PK: ${res.pkCol})` : "只读查询结果";
  modeTag.title = isEditable ? "双击单元格或按 Enter/F2 可直接编辑，修改后点击「保存」提交" : "仅包含主键的单表 SELECT 结果支持直接编辑";
  modeTag.className = `mode-tag${isEditable ? "" : " ro"}`;
  addRowBtn.classList.toggle("hidden", !isEditable);
  delRowsBtn.classList.toggle("hidden", !isEditable);
  toggleFilterBtn.classList.toggle("hidden", !isTableBrowse);
  if (!isTableBrowse) filterBar.classList.add("hidden");
  else if (toggleFilterBtn.classList.contains("active")) filterBar.classList.remove("hidden");

  if (res.rowCount === 0) {
    gridScroll.innerHTML = `<div class="grid-empty">查询完成，返回 0 行结果</div>`;
    updatePendingEditsUI();
    return;
  }

  let thead = `<thead><tr>${isEditable ? '<th class="ck-col"><input class="row-ck" id="ckAllRows" type="checkbox" /></th>' : ""}<th style="width:38px;text-align:right">#</th>`;
  for (const col of res.columns) {
    const t = res.columnTypes[col] || "";
    const isNum = /int|decimal|numeric|float|double|real|number/i.test(t);
    const sortIcon = tab?.sortCol === col ? (tab.sortDir === "DESC" ? " ↓" : " ↑") : "";
    thead += `<th class="${isNum ? "num" : ""}" data-sort-col="${esc(col)}">${esc(col)}${sortIcon ? `<span class="sort-ic">${sortIcon}</span>` : ""}</th>`;
  }
  thead += "</tr></thead>";

  let tbody = "<tbody>";
  res.rows.forEach((row, rIdx) => {
    const rowEdits = tab?.pendingEdits?.[rIdx];
    const rowDirty = isEditable && Boolean(rowEdits && Object.keys(rowEdits).length > 0);
    tbody += `<tr data-ridx="${rIdx}" class="${rowDirty ? "row-dirty" : ""}">`;
    if (isEditable) {
      const pkVal = row[res.pkCol!];
      tbody += `<td class="ck-col"><input class="row-ck row-item-ck" data-pk="${esc(pkVal)}" type="checkbox" /></td>`;
    }
    tbody += `<td class="rowno">${rIdx + 1}</td>`;
    for (const col of res.columns) {
      const val = isEditable ? getEffectiveCellValue(tab, rIdx, col, row) : row[col];
      const t = res.columnTypes[col] || "";
      const isNum = /int|decimal|numeric|float|double|real|number/i.test(t);
      const isJson = /json/i.test(t);
      const colMeta = isEditable ? getColumnMeta(res.tableName, col) : undefined;
      const isPkCol = isEditable && Boolean(colMeta?.pk || col === res.pkCol);
      const isDirty = isEditable && isCellDirty(tab, rIdx, col);
      const isSel = state.activeCell && state.activeCell.rowIdx === rIdx && state.activeCell.col === col;
      const cls = [isNum ? "num" : "", isJson ? "json-cell" : "", isDirty ? "cell-dirty" : "", isSel ? "cell-sel" : ""].filter(Boolean).join(" ");
      const display = val === null || val === undefined ? '<span class="null-t">NULL</span>' : esc(formatCellText(val));
      const titleAttr = isEditable ? (isPkCol ? ' title="主键列"' : ' title="双击直接编辑"') : "";
      tbody += `<td class="${cls}" data-col="${esc(col)}" data-type="${esc(t)}" data-ridx="${rIdx}"${isPkCol ? ' data-pk-col="1"' : ""}${titleAttr}>${display}</td>`;
    }
    tbody += "</tr>";
  });
  tbody += "</tbody>";
  gridScroll.innerHTML = `<table class="grid">${thead}${tbody}</table>`;

  const updateDelBtn = () => {
    const cnt = $$(".row-item-ck:checked", gridScroll).length;
    const delBtn = $<HTMLButtonElement>("#delRowsBtn");
    delBtn.disabled = cnt === 0;
    const lbl = delBtn.querySelector(".rh-label");
    if (lbl) lbl.textContent = cnt > 0 ? `删除 (${cnt})` : "删除";
  };
  const ckAll = $<HTMLInputElement>("#ckAllRows", gridScroll);
  if (ckAll) {
    ckAll.addEventListener("change", () => {
      $$<HTMLInputElement>(".row-item-ck", gridScroll).forEach((c) => { c.checked = ckAll.checked; });
      updateDelBtn();
    });
  }
  $$(".row-item-ck", gridScroll).forEach((c) => c.addEventListener("change", updateDelBtn));

  // Column sort for single-table mode
  $$<HTMLElement>("th[data-sort-col]", gridScroll).forEach((th) => {
    th.addEventListener("click", () => {
      if (!tab || !isTableBrowse) return;
      const col = th.dataset.sortCol!;
      if (tab.sortCol === col) tab.sortDir = tab.sortDir === "ASC" ? "DESC" : "ASC";
      else { tab.sortCol = col; tab.sortDir = "ASC"; }
      tab.sql = buildTableQuerySql(tab);
      sqlInput.value = tab.sql;
      syncEditorVisual();
      executeSqlWithGuards(tab.sql, { tableName: tab.tableName, isTableMode: true });
    });
  });

  // Cell click preview, dblclick inline edit, right-click menu
  $$<HTMLElement>("td[data-col]", gridScroll).forEach((td) => {
    td.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".inline-edit-wrap")) return;
      $$("td.cell-sel", gridScroll).forEach((x) => x.classList.remove("cell-sel"));
      td.classList.add("cell-sel");
      const rIdx = Number(td.dataset.ridx);
      const col = td.dataset.col!;
      const origRow = res.rows[rIdx];
      const effVal = isEditable ? getEffectiveCellValue(tab, rIdx, col, origRow) : origRow[col];
      state.activeCell = {
        col,
        type: td.dataset.type || "text",
        raw: effVal,
        rowIdx: rIdx,
        rowObj: isEditable ? getRowDisplayObj(tab, rIdx, origRow) : origRow,
      };
      state.jsonPretty = false;
      renderCellPreview();
    });
    td.addEventListener("dblclick", (e) => {
      if ((e.target as HTMLElement).closest(".inline-edit-wrap")) return;
      if (!isEditable) { showToast("该查询结果不可直接编辑（需为包含主键的单表 SELECT）", "warn"); return; }
      startInlineCellEdit(td);
    });
    td.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (!(e.target as HTMLElement).closest(".inline-edit-wrap")) td.click();
      const menu = $("#gridCtxMenu");
      const editItems = ["#ctxEditSep", '[data-ctx="edit-cell"]', '[data-ctx="set-null"]', '[data-ctx="dup-row"]', '[data-ctx="del-row"]'];
      editItems.forEach((s) => $(s, menu)?.classList.toggle("hidden", !isEditable));
      if (isEditable) {
        const col = td.dataset.col!;
        const colMeta = getColumnMeta(res.tableName, col);
        const isPk = Boolean(colMeta?.pk || col === res.pkCol);
        const canNull = !isPk && (colMeta ? !colMeta.nn : true);
        $('[data-ctx="edit-cell"]', menu)?.classList.toggle("hidden", isPk);
        $('[data-ctx="set-null"]', menu)?.classList.toggle("hidden", !canNull);
      }
      menu.style.left = `${Math.min(window.innerWidth - 210, e.clientX)}px`;
      menu.style.top = `${Math.min(window.innerHeight - 250, e.clientY)}px`;
      menu.classList.add("open");
    });
  });

  // Footer + Pager
  updatePendingEditsUI();
  const pageSize = Number(state.settings.defaultPageSize) || 100;
  const curPage = Math.max(1, tab?.page || 1);
  if (isTableBrowse) {
    const hasNext = res.rowCount >= pageSize;
    $("#pagerBar").innerHTML = `
      <button class="pg-btn" id="pgPrevBtn" type="button" ${curPage <= 1 ? "disabled" : ""}>‹</button>
      <span class="pg-btn cur">${curPage}</span>
      <button class="pg-btn" id="pgNextBtn" type="button" ${!hasNext ? "disabled" : ""}>›</button>`;
    $("#pgPrevBtn")?.addEventListener("click", () => {
      if (!tab || curPage <= 1) return;
      tab.page = curPage - 1;
      tab.sql = buildTableQuerySql(tab);
      sqlInput.value = tab.sql;
      syncEditorVisual();
      executeSqlWithGuards(tab.sql, { tableName: tab.tableName, isTableMode: true });
    });
    $("#pgNextBtn")?.addEventListener("click", () => {
      if (!tab || !hasNext) return;
      tab.page = curPage + 1;
      tab.sql = buildTableQuerySql(tab);
      sqlInput.value = tab.sql;
      syncEditorVisual();
      executeSqlWithGuards(tab.sql, { tableName: tab.tableName, isTableMode: true });
    });
  } else {
    $("#pagerBar").innerHTML = "";
  }
}

function renderCellPreview() {
  const bar = $("#cellPreviewBar");
  const c = state.activeCell;
  if (!c) { bar.classList.add("hidden"); return; }
  bar.classList.remove("hidden");
  $("#cpCol").textContent = c.col;
  $("#cpType").textContent = c.type || "text";
  const isNull = c.raw === null || c.raw === undefined;
  let text = isNull ? "NULL" : String(c.raw);
  let canJson = false;
  if (!isNull && (text.startsWith("{") || text.startsWith("["))) {
    try {
      const parsed = JSON.parse(text);
      canJson = true;
      if (state.jsonPretty) text = JSON.stringify(parsed, null, 2);
    } catch {}
  }
  $("#cpVal").textContent = text;
  $("#cpFormatJsonBtn").classList.toggle("hidden", !canJson);
  $("#cpFormatJsonBtn").textContent = state.jsonPretty ? "压缩 JSON" : "美化 JSON";
}

/* ── Row Edit / Insert Modal ── */
function openRowModal(mode: "edit" | "insert", row: Record<string, unknown> | null) {
  const tab = getActiveTab();
  const res = tab?.result;
  const conn = getActiveConn();
  if (!conn || !res?.tableName) return;
  const tbl = state.tables.find((t) => t.name === res.tableName);
  if (!tbl) return;

  state.rowModalMode = mode;
  state.rowModalOriginal = row;
  state.rowModalTable = tbl;
  const isIns = mode === "insert";
  $("#rowModalTitle").textContent = isIns ? "新增行（INSERT）" : "编辑行（UPDATE）";
  $("#rowModalBadge").textContent = isIns ? `${tbl.name} · 新记录` : `${tbl.name} · ${tbl.pk}=${row?.[tbl.pk || ""]}`;
  $("#rowSaveBtn").textContent = isIns ? "插入新行" : "保存修改";
  $("#rowFootNote").textContent = isIns ? "校验约束后写入数据库" : "主键定位，仅更新变更字段";

  const body = $("#rowModalBody");
  body.innerHTML =
    tbl.cols
      .map((c) => {
        const val = row ? row[c.name] : null;
        const isPkEdit = !isIns && c.pk;
        const isNull = isIns ? !c.nn : val === null || val === undefined;
        const isLong = /text|json|blob/i.test(c.type);
        const hint = [c.type, c.pk ? "PK" : "", c.ai ? "AI" : "", c.nn ? "NN" : "可空", c.comment || ""].filter(Boolean).join(" · ");
        return `
          <div class="field">
            <div class="field-label">
              <span>${esc(c.name)} <span class="f-hint">${esc(hint)}</span></span>
              ${!c.nn && !isPkEdit ? `<label class="check-pill" style="font-size:11px"><input class="rm-null" data-col="${esc(c.name)}" type="checkbox" ${isNull ? "checked" : ""}/><span class="ck-box"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>NULL</label>` : ""}
            </div>
            ${
              isLong
                ? `<textarea class="field-input mono rm-val" data-col="${esc(c.name)}" rows="2" ${isPkEdit || isNull ? "disabled" : ""}>${isNull ? "" : esc(val ?? "")}</textarea>`
                : `<input class="field-input mono rm-val" data-col="${esc(c.name)}" type="text" value="${isNull ? "" : esc(val ?? "")}" ${isPkEdit || isNull ? "disabled" : ""} placeholder="${isIns && c.ai ? "自增留空" : ""}" />`
            }
          </div>`;
      })
      .join("") +
    `<div class="field"><div class="field-label">将执行的 SQL <span class="f-hint">${isIns ? "INSERT INTO" : "仅含变更字段"}</span></div><div class="sql-preview" id="rowSqlPreview"></div></div>`;

  const refreshSql = () => {
    const sql = buildRowModalSql();
    $("#rowSqlPreview").innerHTML = sql ? highlightSql(sql) : `<span style="color:var(--content-faint)">（尚未修改任何字段）</span>`;
  };
  $$<HTMLInputElement>(".rm-null", body).forEach((chk) => {
    chk.addEventListener("change", () => {
      const inp = $<HTMLInputElement>(`.rm-val[data-col="${chk.dataset.col}"]`, body);
      if (inp) inp.disabled = chk.checked;
      refreshSql();
    });
  });
  $$(".rm-val", body).forEach((inp) => inp.addEventListener("input", refreshSql));
  refreshSql();
  $("#rowModal").classList.add("open");
}

function buildRowModalSql(): string {
  const conn = getActiveConn();
  const tbl = state.rowModalTable;
  if (!conn || !tbl) return "";
  const body = $("#rowModalBody");
  const tRef = qIdent(conn.type, tbl.name);

  if (state.rowModalMode === "insert") {
    const cols: string[] = [];
    const vals: string[] = [];
    for (const c of tbl.cols) {
      const nullChk = $<HTMLInputElement>(`.rm-null[data-col="${c.name}"]`, body);
      const inp = $<HTMLInputElement | HTMLTextAreaElement>(`.rm-val[data-col="${c.name}"]`, body);
      if (c.ai && (!inp || inp.value === "")) continue;
      cols.push(qIdent(conn.type, c.name));
      vals.push(nullChk?.checked ? "NULL" : sqlLiteral(inp?.value ?? ""));
    }
    return `INSERT INTO ${tRef} (${cols.join(", ")})\nVALUES (${vals.join(", ")});`;
  }

  const orig = state.rowModalOriginal || {};
  const pkCol = tbl.pk;
  if (!pkCol) return "";
  const sets: string[] = [];
  for (const c of tbl.cols) {
    if (c.pk) continue;
    const nullChk = $<HTMLInputElement>(`.rm-null[data-col="${c.name}"]`, body);
    const inp = $<HTMLInputElement | HTMLTextAreaElement>(`.rm-val[data-col="${c.name}"]`, body);
    const nextIsNull = Boolean(nullChk?.checked);
    const origIsNull = orig[c.name] === null || orig[c.name] === undefined;
    const nextVal = nextIsNull ? null : (inp?.value ?? "");
    const origVal = origIsNull ? null : String(orig[c.name]);
    if (nextVal !== origVal) {
      sets.push(`${qIdent(conn.type, c.name)} = ${sqlLiteral(nextVal)}`);
    }
  }
  if (sets.length === 0) return "";
  return `UPDATE ${tRef}\nSET ${sets.join(", ")}\nWHERE ${qIdent(conn.type, pkCol)} = ${sqlLiteral(orig[pkCol])};`;
}

/* ── Messages, History & Snippet Library ── */
function renderMessages() {
  $("#msgCountBadge").textContent = String(state.messages.length);
  const el = $("#msgList");
  if (state.messages.length === 0) {
    el.innerHTML = `<div class="grid-empty">暂无执行消息</div>`;
    scheduleSessionSave();
    return;
  }
  el.innerHTML = state.messages
    .map(
      (m, idx) => {
        const canReconnect = m.level === "err" && isSessionExpiredError(m.detail);
        return `
      <div class="msg-card ${m.level}">
        <span class="m-ic">${m.level === "ok" ? IC_OK : m.level === "warn" ? IC_WARN : IC_ERR}</span>
        <span class="m-body"><strong>${esc(m.title)}</strong> · ${esc(m.detail)}${m.sql ? `<span class="m-sql">${esc(m.sql)}</span>` : ""}</span>
        ${canReconnect ? `<button class="hist-act" data-msg-reconnect="1" type="button" title="重新连接当前数据源">重新连接</button>` : ""}
        ${m.level === "err" && m.sql && !canReconnect && hasMcode() && window.mcode.host.has("ai.complete") ? `<button class="hist-act" data-ai-fix="${idx}" type="button" title="调用宿主模型修正此 SQL">AI 修正</button>` : ""}
        <span class="m-time">${esc(m.time)}</span>
      </div>`;
      }
    )
    .join("");
  el.querySelectorAll<HTMLButtonElement>("[data-msg-reconnect]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const conn = getActiveConn();
      if (conn) void connectTo(conn, state.tempPasswords[conn.id], false, false, false);
    });
  });
  el.querySelectorAll<HTMLButtonElement>("[data-ai-fix]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const m = state.messages[Number(btn.dataset.aiFix)];
      if (!m?.sql) return;
      void runAiFixSql(m.sql, m.detail, btn);
    });
  });
  scheduleSessionSave();
}

async function runAiFixSql(badSql: string, errMsg: string, btn?: HTMLButtonElement) {
  if (!hasMcode() || !window.mcode.host.has("ai.complete")) {
    showToast("当前宿主不支持 ai.complete", "warn");
    return;
  }
  const origLabel = btn?.textContent || "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "修正中…";
  }
  try {
    const conn = getActiveConn();
    const schemaSummary = state.tables
      .slice(0, 20)
      .map((t) => `${t.name}(${(t.cols || []).map((c) => `${c.name}:${c.type}`).join(",")})`)
      .join("\n");
    const res = await window.mcode.host.call<{ text: string; model: string }>("ai.complete", {
      system: `You are a SQL debugger for ${conn?.type || "SQL"}. Fix the broken SQL based on the database error. Return ONLY the corrected SQL statement without markdown fences or explanations.`,
      prompt: `Error:\n${errMsg}\n\nBroken SQL:\n${badSql}${schemaSummary ? `\n\nTables:\n${schemaSummary}` : ""}`,
      maxTokens: 512,
      purpose: "fix_sql",
    });
    const fixed = String(res?.text || "")
      .trim()
      .replace(/^```(?:sql)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    if (!fixed) {
      showToast("AI 未返回修正后的 SQL", "warn");
      return;
    }
    const tab = getActiveTab();
    if (tab) {
      tab.sql = fixed;
      tab.dirty = true;
      syncActiveTabToUI();
      saveTabsDraftDebounced();
    }
    showToast("✨ 已将 AI 修正后的 SQL 回填编辑器");
  } catch (err) {
    showToast(`AI 修正失败：${esc(String((err as Error)?.message || err))}`, "err");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origLabel || "✨ AI 修正";
    }
  }
}

function handleAiQueryResult(payload: any) {
  if (!payload || !payload.sql) return;
  const tabTitle = `AI · ${payload.db || payload.connName || "查询"}`.slice(0, 24);
  let tab = state.tabs.find((t) => t.id === "ai_live_tab");
  if (!tab) {
    tab = {
      id: "ai_live_tab",
      title: tabTitle,
      sql: String(payload.sql),
      mode: "query",
      tableName: null,
      dirty: false,
    };
    state.tabs.push(tab);
  } else {
    tab.title = tabTitle;
    tab.sql = String(payload.sql);
  }
  tab.pendingEdits = undefined;
  tab.result = {
    executedSql: String(payload.sql),
    columns: Array.isArray(payload.columns) ? payload.columns : [],
    columnTypes: payload.columnTypes || {},
    rows: Array.isArray(payload.rows) ? payload.rows : [],
    rowCount: Number(payload.rowCount || 0),
    affectedRows: null,
    durationMs: Number(payload.durationMs || 0),
    limitApplied: Boolean(payload.limitApplied),
    tableName: null,
    pkCol: null,
  };
  state.activeTabId = tab.id;
  state.activeCell = null;
  saveSessionSnapshot();
  renderTabs();
  syncActiveTabToUI();
  switchRpanel("result");
  renderGrid();
  pushMessage(
    "ok",
    `AI 查询 · ${tab.result.rowCount} 行 · ${tab.result.durationMs} ms`,
    `${payload.connName || payload.connId || ""} / ${payload.db || ""}`,
    tab.result.executedSql
  );
  pushHistory("ok", tab.result.executedSql, `AI · ${tab.result.rowCount} 行 · ${tab.result.durationMs} ms`);
  showToast(`AI 查询结果已同步（${tab.result.rowCount} 行）`);
}

function handleAiProposeWrite(payload: any) {
  if (!payload || !payload.sql) return;
  const clean = String(payload.sql).trim();
  const connId = String(payload.connId || "");
  const conn = state.connections.find((c) => c.id === connId) || getActiveConn();
  if (conn && conn.id !== state.activeConnId) {
    state.activeConnId = conn.id;
    state.connStates[conn.id] = "on";
    if (payload.db) state.currentDb = String(payload.db);
    renderConnections();
  }
  const verb = detectDangerVerb(clean) || clean.match(/^([A-Za-z]+)/)?.[1]?.toUpperCase() || "EXECUTE";
  const reasonHtml = payload.reason
    ? `<div style="margin-bottom:6px;padding:6px 8px;border-radius:6px;background:var(--surface-2);color:var(--text);"><strong>AI 变更说明：</strong>${esc(String(payload.reason))}</div>`
    : "";
  const estCount = payload.estimatedRows !== null && payload.estimatedRows !== undefined ? Number(payload.estimatedRows) : null;
  const estHtml =
    estCount !== null
      ? `预计影响 <strong style="color:var(--danger)">${estCount.toLocaleString()}</strong> 行。`
      : "";
  state.pendingConfirm = {
    sql: clean,
    verb,
    ai: true,
  };
  const opLabel = payload.operation ? `（${esc(String(payload.operation))}）` : "";
  $("#confirmSqlBox").innerHTML = highlightSql(clean);
  $("#confirmNoteText").innerHTML = `${reasonHtml}${estHtml}此操作${opLabel}由主对话 AI 提议，<strong>尚未执行</strong>；手动输入动词解锁后将直接提交事务。`;
  $("#confirmVerbLabel").textContent = verb;
  $<HTMLInputElement>("#confirmInput").value = "";
  $<HTMLInputElement>("#confirmInput").placeholder = verb;
  $<HTMLButtonElement>("#confirmOkBtn").disabled = true;
  $("#confirmOkBtn").textContent = `执行 ${verb}`;
  $("#confirmTargetLabel").textContent = `${conn?.name || payload.connName || connId} / ${payload.db || state.currentDb || ""}`;
  $("#confirmEnvTag").classList.toggle("hidden", conn?.env !== "prod");
  $("#confirmModal").classList.add("open");
  setTimeout(() => $("#confirmInput").focus(), 60);
}

/**
 * Pick up an AI write proposal that the worker parked because `panels.reveal` moved this panel
 * into a main tab (remounting the webview) before `ai.proposeWrite` could be emitted to it.
 */
async function takePendingAiProposal() {
  if (!hasMcode()) return;
  try {
    const res = await workerReq<{ payload?: any } | null>("ui.peekProposeWrite");
    if (res?.payload) handleAiProposeWrite(res.payload);
  } catch {
    // Worker not ready yet; the proposal stays parked for the next boot.
  }
}

/** The user acted on an AI-proposed write (confirmed or dismissed): drop the worker's parked copy. */
function clearParkedAiProposal() {
  if (!state.pendingConfirm?.ai) return;
  if (hasMcode()) workerReq("ui.clearProposeWrite").catch(() => {});
}

/** Close any modal by id-less element; the dangerous-SQL dialog also settles its pending state. */
function closeModal(el: HTMLElement) {
  el.classList.remove("open");
  if (el.id !== "confirmModal" || !state.pendingConfirm) return;
  clearParkedAiProposal();
  state.pendingConfirm = null;
}

function renderHistory() {
  const q = ($<HTMLInputElement>("#histSearchInput").value || "").trim().toLowerCase();
  const filtered = state.history.filter((h) => {
    const okSt = state.histFilter === "all" || h.status === state.histFilter;
    const okQ = !q || h.sql.toLowerCase().includes(q) || h.meta.toLowerCase().includes(q);
    return okSt && okQ;
  });
  $("#histCountBadge").textContent = String(state.history.length);
  $("#narrowHistCount").textContent = String(state.history.length);
  const el = $("#histList");
  if (filtered.length === 0) {
    el.innerHTML = `<div class="grid-empty">${q ? "无匹配的历史记录" : "暂无查询历史"}</div>`;
    return;
  }
  el.innerHTML = filtered
    .map(
      (h) => `
      <div class="msg-card ${h.status}">
        <span class="m-ic">${h.status === "ok" ? IC_OK : IC_ERR}</span>
        <span class="m-body">
          <span class="hist-sql">${esc(h.sql)}</span>
          <span class="m-sql">${esc(h.connName ? h.connName + " / " + h.db + " · " : "")}${esc(h.meta)} · ${esc(h.time)}</span>
        </span>
        <span class="hist-acts">
          <button class="hist-act" data-hfill="${esc(h.id)}" type="button">回填</button>
          <button class="hist-act star" data-hstar="${esc(h.id)}" type="button" title="存为常用片段">⭐ 收藏</button>
        </span>
      </div>`
    )
    .join("");

  $$("[data-hfill]", el).forEach((b) => {
    b.addEventListener("click", () => {
      const h = state.history.find((x) => x.id === b.dataset.hfill);
      if (!h) return;
      const tab = getActiveTab();
      if (tab) { tab.sql = h.sql; tab.dirty = true; }
      sqlInput.value = h.sql;
      syncEditorVisual();
      showToast("已回填历史 SQL 到编辑器");
    });
  });
  $$("[data-hstar]", el).forEach((b) => {
    b.addEventListener("click", () => {
      const h = state.history.find((x) => x.id === b.dataset.hstar);
      if (h) openSaveSnippetModal(h.sql, "来自历史的常用查询");
    });
  });
  scheduleSessionSave();
}

function renderPinnedSnippets() {
  $("#navSnipCount").textContent = String(state.snippets.length);
  renderSideSnippets();
}

function renderSideSnippets() {
  const folders = ["全部", ...Array.from(new Set(state.snippets.map((s) => s.folder).filter(Boolean)))];
  if (!folders.includes(state.sideSnipFolder)) state.sideSnipFolder = "全部";
  const fWrap = $("#sideSnipFolders");
  fWrap.innerHTML = folders
    .map((f) => `<button class="pill-filter ${f === state.sideSnipFolder ? "active" : ""}" data-sfolder="${esc(f)}" type="button">${esc(f)}</button>`)
    .join("");
  $$("[data-sfolder]", fWrap).forEach((b) => {
    b.addEventListener("click", () => {
      state.sideSnipFolder = b.dataset.sfolder!;
      renderSideSnippets();
    });
  });

  const q = ($<HTMLInputElement>("#sideSnipSearch").value || "").trim().toLowerCase();
  const list = [...state.snippets]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
    .filter((s) => {
      const okF = state.sideSnipFolder === "全部" || s.folder === state.sideSnipFolder;
      const okQ = !q || s.title.toLowerCase().includes(q) || s.sql.toLowerCase().includes(q) || (s.note || "").toLowerCase().includes(q);
      return okF && okQ;
    });

  const el = $("#sideSnipList");
  if (list.length === 0) {
    el.innerHTML = `<div class="nav-empty">${q ? `未匹配 “${esc(q)}”` : "暂无 SQL 片段<br/>在编辑器按 Ctrl+S 或点击下方新建"}</div>`;
    return;
  }
  el.innerHTML = list
    .map(
      (s) => `
      <button class="sb-snip-card" data-use-snip="${esc(s.id)}" type="button" title="${esc(s.note || s.title)}（点击在新标签打开）">
        <span class="sb-snip-card-top">
          ${s.pinned ? '<svg class="ic-xs sb-snip-pin" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21 7 14.2l-5-4.9 6.9-1z"/></svg>' : ""}
          <span class="sb-snip-title">${esc(s.title)}</span>
        </span>
        <span class="sb-snip-preview">${esc(s.sql.replace(/\s+/g, " "))}</span>
      </button>`
    )
    .join("");
  $$("[data-use-snip]", el).forEach((b) => {
    b.addEventListener("click", () => {
      const s = state.snippets.find((x) => x.id === b.dataset.useSnip);
      if (!s) return;
      createNewTab(s.title, s.sql, "query", null, s.id);
      showToast(`已打开片段：<b>${esc(s.title)}</b>`);
    });
  });
}

function renderSnippetLibrary() {
  const folders = ["全部", ...Array.from(new Set(state.snippets.map((s) => s.folder).filter(Boolean)))];
  if (!folders.includes(state.activeFolder)) state.activeFolder = "全部";
  const ff = $("#snipFolderFilters");
  ff.innerHTML = folders
    .map((f) => `<button class="pill-filter ${f === state.activeFolder ? "active" : ""}" data-folder="${esc(f)}" type="button">${esc(f)}</button>`)
    .join("");
  $$("[data-folder]", ff).forEach((b) => {
    b.addEventListener("click", () => { state.activeFolder = b.dataset.folder!; renderSnippetLibrary(); });
  });

  const q = ($<HTMLInputElement>("#snipSearchInput").value || "").trim().toLowerCase();
  const list = state.snippets.filter((s) => {
    const okF = state.activeFolder === "全部" || s.folder === state.activeFolder;
    const okQ = !q || s.title.toLowerCase().includes(q) || s.sql.toLowerCase().includes(q) || (s.note || "").toLowerCase().includes(q);
    return okF && okQ;
  });
  if (!list.some((s) => s.id === state.selectedSnipId)) state.selectedSnipId = list[0]?.id || "";
  $("#snipLibCountPill").textContent = `${state.snippets.length} 条片段`;

  $("#snipLibList").innerHTML =
    list
      .map(
        (s) => `
      <button class="snip-item ${s.id === state.selectedSnipId ? "active" : ""}" data-sid="${esc(s.id)}" type="button">
        <div class="snip-item-top">
          <span class="snip-item-title">${s.pinned ? "⭐ " : ""}${esc(s.title)}</span>
          <span class="status-pill" style="font-size:10px;padding:1px 6px">${esc(s.folder)}</span>
        </div>
        <div class="snip-item-sub">${esc(s.sql.replace(/\s+/g, " "))}</div>
      </button>`
      )
      .join("") || `<div style="padding:24px;text-align:center;color:var(--content-faint);font-size:12px;">暂无匹配的 SQL 片段</div>`;

  $$(".snip-item", $("#snipLibList")).forEach((b) => {
    b.addEventListener("click", () => { state.selectedSnipId = b.dataset.sid!; renderSnippetLibrary(); });
  });

  const cur = state.snippets.find((s) => s.id === state.selectedSnipId);
  if (!cur) {
    $("#sdTitle").textContent = "尚未选择片段";
    $("#sdTags").innerHTML = "";
    $("#sdNote").textContent = "点击右上角「+ 新建片段」，或在编辑器中按 Ctrl+S 保存常用 SQL。";
    $("#sdSql").innerHTML = "";
    $("#sdPinBtn").textContent = "☆ 置顶";
    return;
  }
  const scopeLabel = cur.scope === "global" ? "全部连接通用" : state.connections.find((c) => c.id === cur.scope)?.name || "指定连接";
  $("#sdTitle").textContent = cur.title;
  $("#sdTags").innerHTML = `<span class="status-pill busy">${esc(cur.folder)}</span><span class="status-pill">${esc(scopeLabel)}</span>`;
  $("#sdNote").textContent = cur.note || "暂无备注说明";
  $("#sdSql").innerHTML = highlightSql(cur.sql);
  $("#sdPinBtn").textContent = cur.pinned ? "⭐ 已置顶" : "☆ 置顶到侧栏";
}

function openSaveSnippetModal(sql: string, defaultTitle = "", editing?: SnippetItem) {
  state.editingSnipId = editing?.id || null;
  $("#saveSnipModalTitle").textContent = editing ? "编辑 SQL 片段" : "存为常用 SQL 片段";
  $<HTMLInputElement>("#saveSnipTitle").value = editing?.title || defaultTitle || "";
  $<HTMLInputElement>("#saveSnipFolder").value = editing?.folder || "常用查询";
  $<HTMLInputElement>("#saveSnipNote").value = editing?.note || "";
  $<HTMLTextAreaElement>("#saveSnipSql").value = editing?.sql || sql.trim();
  $<HTMLInputElement>("#saveSnipPin").checked = editing ? editing.pinned : true;

  const scopeSel = $<HTMLSelectElement>("#saveSnipScope");
  const conn = getActiveConn();
  scopeSel.innerHTML =
    `<option value="global">全部连接通用</option>` +
    (conn ? `<option value="${esc(conn.id)}">仅当前连接（${esc(conn.name)}）</option>` : "");
  scopeSel.value = editing?.scope || "global";

  $("#snippetModal").classList.add("open");
  setTimeout(() => $("#saveSnipTitle").focus(), 40);
}

/* ── Connection Modal ── */
function setConnModalType(type: DbType) {
  $$(".type-card", $("#connModal")).forEach((c) => c.classList.toggle("selected", c.dataset.dbtype === type));
  const isSqlite = type === "sqlite";
  $("#sqlitePathRow").classList.toggle("hidden", !isSqlite);
  $("#netFieldsGroup").classList.toggle("hidden", isSqlite);
  $("#uriRow").classList.toggle("hidden", isSqlite);
  $("#noSavePwdLabel").classList.toggle("hidden", isSqlite);
  $("#sslLabel").classList.toggle("hidden", isSqlite);
  if (!isSqlite && !state.editingConnId) {
    $<HTMLInputElement>("#connPortInput").value = String(DEFAULT_PORTS[type] || 3306);
    $<HTMLInputElement>("#connUserInput").value = type === "pg" ? "postgres" : "root";
  }
}

function getSelectedConnModalType(): DbType {
  return ($(".type-card.selected", $("#connModal"))?.dataset.dbtype as DbType) || "mysql";
}

function getSelectedConnModalEnv(): EnvType {
  return ($(".env-opt.active", $("#envPicker"))?.dataset.env as EnvType) || "local";
}

function openConnModal(conn?: ConnConfig, defaultType: DbType = "mysql") {
  state.editingConnId = conn?.id || null;
  $("#connModalTitle").textContent = conn ? "编辑连接" : "新建连接";
  $<HTMLInputElement>("#connUriInput").value = "";
  $<HTMLInputElement>("#connNameInput").value = conn?.name || "";
  $<HTMLInputElement>("#connHostInput").value = conn?.host || "127.0.0.1";
  const nextType = conn?.type || defaultType;
  $<HTMLInputElement>("#connPortInput").value = String(conn?.port || DEFAULT_PORTS[nextType] || 3306);
  $<HTMLInputElement>("#connDbInput").value = conn?.database || "";
  $<HTMLInputElement>("#connUserInput").value = conn?.user || (nextType === "pg" ? "postgres" : "root");
  $<HTMLInputElement>("#connPwdInput").value = "";
  $<HTMLInputElement>("#connPwdInput").placeholder = conn ? "留空保持原密码" : "数据库密码（可留空）";
  $("#connPwdHint").textContent = conn && conn.savePassword !== false ? "已配置加密保存，留空保持不变" : "经宿主 safeStorage 加密保存";
  $<HTMLInputElement>("#connFileInput").value = conn?.filePath || "";
  $<HTMLInputElement>("#connReadonlyChk").checked = Boolean(conn?.readonly);
  $<HTMLInputElement>("#connNoSavePwdChk").checked = conn?.savePassword === false;
  $<HTMLInputElement>("#connPwdInput").disabled = false;
  $<HTMLInputElement>("#connSslChk").checked = Boolean(conn?.ssl);
  $("#testConnRes").textContent = "";
  $("#testConnRes").className = "test-result";

  const env: EnvType = conn?.env || "local";
  $$(".env-opt", $("#envPicker")).forEach((b) => b.classList.toggle("active", b.dataset.env === env));
  setConnModalType(nextType);
  $("#connModal").classList.add("open");
  setTimeout(() => $("#connNameInput").focus(), 40);
}

function validateConnConfig(config: ConnConfig): string | null {
  if (config.type === "sqlite") {
    if (!config.filePath) return "请填写 SQLite 文件路径或 :memory:";
    return null;
  }
  if (!config.host) return "请填写主机地址";
  if (!config.port || config.port < 1 || config.port > 65535) return "端口须为 1–65535 之间的数字";
  return null;
}

async function persistConnFromModal(shouldConnect: boolean) {
  const { config, rawPwd } = readConnModalConfig();
  const errMsg = validateConnConfig(config);
  if (errMsg) {
    const resEl = $("#testConnRes");
    resEl.textContent = `✗ ${errMsg}`;
    resEl.className = "test-result err";
    showToast(esc(errMsg), "warn");
    return;
  }
  const idx = state.connections.findIndex((c) => c.id === config.id);
  if (idx !== -1) state.connections[idx] = { ...state.connections[idx], ...config };
  else state.connections.push(config);
  await storageSet(KEY_CONNS, state.connections);
  await syncConnectionsToWorker();

  if (config.type !== "sqlite") {
    if (config.savePassword === false) {
      await saveSecret(config.id, null);
      if (rawPwd !== "") state.tempPasswords[config.id] = rawPwd;
    } else if (rawPwd !== "") {
      await saveSecret(config.id, rawPwd);
    }
  }
  $("#connModal").classList.remove("open");
  renderConnections();
  if (shouldConnect) {
    await connectTo(config, rawPwd !== "" ? rawPwd : state.tempPasswords[config.id]);
  } else {
    showToast(`已保存数据源「${esc(config.name)}」`);
  }
}

function readConnModalConfig(): { config: ConnConfig; rawPwd: string } {
  const type = getSelectedConnModalType();
  const env = getSelectedConnModalEnv();
  const id = state.editingConnId || uid("conn");
  const name =
    $<HTMLInputElement>("#connNameInput").value.trim() ||
    (type === "sqlite" ? "SQLite 数据库" : `${$<HTMLInputElement>("#connHostInput").value.trim() || "127.0.0.1"}`);
  const savePassword = !$<HTMLInputElement>("#connNoSavePwdChk").checked;
  const config: ConnConfig = {
    id,
    name,
    type,
    env,
    host: $<HTMLInputElement>("#connHostInput").value.trim() || "127.0.0.1",
    port: Number($<HTMLInputElement>("#connPortInput").value) || DEFAULT_PORTS[type],
    database: $<HTMLInputElement>("#connDbInput").value.trim(),
    user: $<HTMLInputElement>("#connUserInput").value.trim(),
    filePath: $<HTMLInputElement>("#connFileInput").value.trim(),
    ssl: $<HTMLInputElement>("#connSslChk").checked,
    readonly: $<HTMLInputElement>("#connReadonlyChk").checked,
    savePassword,
  };
  return { config, rawPwd: $<HTMLInputElement>("#connPwdInput").value };
}

/* ── Panel Switching & Resizers ── */
function switchRpanel(name: "result" | "msg" | "hist") {
  state.rpanel = name;
  $$(".rtab").forEach((t) => t.classList.toggle("active", t.dataset.rpanel === name));
  $("#panelResult").classList.toggle("hidden", name !== "result");
  $("#panelMsg").classList.toggle("hidden", name !== "msg");
  $("#panelHist").classList.toggle("hidden", name !== "hist");
  $("#resultActions").classList.toggle("hidden", name !== "result");
  scheduleSessionSave();
}

function bindResizer(el: HTMLElement, apply: (ev: PointerEvent) => void, vert = false) {
  el.addEventListener("pointerdown", (e) => {
    el.setPointerCapture(e.pointerId);
    el.classList.add("dragging");
    document.body.classList.add(vert ? "is-vresizing" : "is-resizing");
    const move = (ev: PointerEvent) => apply(ev);
    const up = () => {
      el.classList.remove("dragging");
      document.body.classList.remove("is-resizing", "is-vresizing");
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      saveLayoutPrefs();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  });
}

function saveLayoutPrefs() {
  const s = document.documentElement.style;
  storageSet(KEY_LAYOUT, {
    sidebarW: s.getPropertyValue("--sidebar-w"),
    detailW: s.getPropertyValue("--detail-w"),
    editorH: s.getPropertyValue("--editor-h"),
    leftCollapsed: $("#appShell").classList.contains("left-collapsed"),
    detailOpen: $("#appShell").classList.contains("detail-open"),
    connsGroupOpen: state.connsGroupOpen,
    tablesGroupOpen: state.tablesGroupOpen,
    viewsGroupOpen: state.viewsGroupOpen,
  });
}

function autoLayout() {
  if (state.layoutLocked) return;
  const w = window.innerWidth;
  if (state.preferredPlacement === "sidebar" && w < 860) {
    document.documentElement.dataset.layout = "sidebar";
    return;
  }
  document.documentElement.dataset.layout = w < 680 ? "sidebar" : w < 1020 ? "medium" : "mainTab";
}

/* ── Event Binding ── */
function bindEvents() {
  // Editor sync & keys
  sqlInput.addEventListener("scroll", () => {
    editorHighlight.scrollTop = sqlInput.scrollTop;
    editorHighlight.scrollLeft = sqlInput.scrollLeft;
    editorGutter.scrollTop = sqlInput.scrollTop;
  });
  sqlInput.addEventListener("input", () => {
    const tab = getActiveTab();
    if (tab) { tab.sql = sqlInput.value; tab.dirty = true; saveTabsDraftDebounced(); }
    syncEditorVisual();
    computeAutocomplete(false);
  });
  sqlInput.addEventListener("keydown", (e) => {
    if (acPopup.classList.contains("open")) {
      if (e.key === "ArrowDown") { e.preventDefault(); acIndex = (acIndex + 1) % acItems.length; renderAcList(); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); acIndex = (acIndex - 1 + acItems.length) % acItems.length; renderAcList(); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); acceptAutocomplete(acIndex); return; }
      if (e.key === "Escape") { e.preventDefault(); closeAutocomplete(); return; }
    }
    if ((e.ctrlKey || e.metaKey) && e.code === "Space") { e.preventDefault(); computeAutocomplete(true); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); $("#runBtn").click(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); openSaveSnippetModal(sqlInput.value); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === "/") {
      e.preventDefault();
      const s = sqlInput.selectionStart;
      const v = sqlInput.value;
      const ls = v.lastIndexOf("\n", s - 1) + 1;
      if (v.slice(ls, ls + 3) === "-- ") {
        sqlInput.value = v.slice(0, ls) + v.slice(ls + 3);
        sqlInput.selectionStart = sqlInput.selectionEnd = Math.max(ls, s - 3);
      } else {
        sqlInput.value = v.slice(0, ls) + "-- " + v.slice(ls);
        sqlInput.selectionStart = sqlInput.selectionEnd = s + 3;
      }
      syncEditorVisual();
      return;
    }
    if (e.key === "Tab") { e.preventDefault(); insertAtCursor("  "); }
  });

  // Toolbar buttons
  $("#runBtn").addEventListener("click", async () => {
    if (state.runningQueryId) {
      await workerReq("db.cancel", { queryId: state.runningQueryId }).catch(() => {});
      showToast("正在取消查询…", "warn");
      return;
    }
    const stmt = getStatementAtCursor(sqlInput);
    const tab = getActiveTab();
    await executeSqlWithGuards(stmt, {
      tableName: tab?.mode === "table" ? tab.tableName : null,
      isTableMode: tab?.mode === "table" && /^SELECT\s+\*\s+FROM\s+/i.test(stmt),
    });
  });
  $("#runAllBtn").addEventListener("click", async () => {
    const stmts = splitStatements(sqlInput.value);
    for (const s of stmts) {
      await executeSqlWithGuards(s.text);
    }
  });
  $("#explainBtn").addEventListener("click", async () => {
    const stmt = getStatementAtCursor(sqlInput);
    if (!stmt) return;
    const prefix = getActiveConn()?.type === "sqlite" ? "EXPLAIN QUERY PLAN " : "EXPLAIN ";
    await executeSqlWithGuards(prefix + stmt);
  });
  $("#formatBtn").addEventListener("click", () => {
    sqlInput.value = simpleFormatSql(sqlInput.value);
    const tab = getActiveTab();
    if (tab) { tab.sql = sqlInput.value; tab.dirty = true; saveTabsDraftDebounced(); }
    syncEditorVisual();
    showToast("SQL 已格式化");
  });
  $("#saveSnipBtn").addEventListener("click", () => openSaveSnippetModal(sqlInput.value));
  $("#triggerAcBtn").addEventListener("click", () => { sqlInput.focus(); computeAutocomplete(true); });
  $("#clearEditorBtn").addEventListener("click", () => {
    sqlInput.value = "";
    const tab = getActiveTab();
    if (tab) { tab.sql = ""; tab.dirty = true; saveTabsDraftDebounced(); }
    syncEditorVisual();
  });

  // Header & layout buttons
  $("#newConnNavBtn").addEventListener("click", () => openConnModal());
  $("#emptyNewConnBtn").addEventListener("click", () => openConnModal());
  $$("[data-quick-type]").forEach((btn) => {
    btn.addEventListener("click", () => openConnModal(undefined, (btn.dataset.quickType as DbType) || "mysql"));
  });
  $("#reconnectLastBtn").addEventListener("click", () => {
    if (state.connections[0]) initiateConnect(state.connections[0]);
  });

  // Sidebar tabs (数据源与表 / SQL 片段)
  $$(".sb-tab").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      state.sidebarTab = tabBtn.dataset.sbtab === "snippets" ? "snippets" : "explorer";
      syncSidebarTabUI();
      scheduleSessionSave();
      if (state.sidebarTab === "snippets") renderSideSnippets();
    });
  });
  $("#sideSnipSearch").addEventListener("input", renderSideSnippets);

  // Collapsible Connections section header
  $("#toggleConnsGroupBtn").addEventListener("click", () => {
    state.connsGroupOpen = !state.connsGroupOpen;
    syncConnsGroupUI();
    saveLayoutPrefs();
  });

  // Unified Quick Switcher (header breadcrumb + narrow chips)
  $("#contextSwitcherBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    openQuickSwitcher(state.activeConnId ? "dbs" : "conns");
  });
  $("#narrowConnBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    openQuickSwitcher("conns");
  });
  $$(".qs-tab", $("#quickSwitcherPop")).forEach((t) => {
    t.addEventListener("click", (e) => {
      e.stopPropagation();
      state.qsTab = (t.dataset.qstab as "conns" | "dbs" | "tables") || "conns";
      $<HTMLInputElement>("#qsSearchInput").value = "";
      renderQuickSwitcher();
      if (state.qsTab === "tables") setTimeout(() => $("#qsSearchInput").focus(), 20);
    });
  });
  $("#qsSearchInput").addEventListener("input", renderQuickSwitcher);
  $("#qsNewConnBtn").addEventListener("click", () => {
    $("#quickSwitcherPop").classList.remove("open");
    openConnModal();
  });
  $("#qsOpenSnipsBtn").addEventListener("click", () => {
    $("#quickSwitcherPop").classList.remove("open");
    renderSnippetLibrary();
    $("#snippetLibModal").classList.add("open");
  });

  // Table object right-click context menu
  $$("[data-tctx]", $("#tableCtxMenu")).forEach((item) => {
    item.addEventListener("click", () => {
      $("#tableCtxMenu").classList.remove("open");
      const name = state.ctxTableName;
      const conn = getActiveConn();
      if (!name || !conn) return;
      const act = item.dataset.tctx;
      if (act === "open") openTableData(name);
      else if (act === "struct") inspectTable(name, true);
      else if (act === "select") {
        const sql = `SELECT * FROM ${qIdent(conn.type, name)} LIMIT ${state.settings.defaultPageSize};`;
        createNewTab(`查询 ${name}`, sql, "query", null);
      } else if (act === "insert-name") {
        insertAtCursor(name);
        showToast(`已插入 <b>${esc(name)}</b>`);
      } else if (act === "copy-name") copyText(name, "表名");
    });
  });
  $("#disconnectBtn").addEventListener("click", async () => {
    if (!state.activeConnId) return;
    const name = getActiveConn()?.name || "";
    const id = state.activeConnId;
    await workerReq("db.disconnect", { connId: id }).catch(() => {});
    state.connStates[id] = "off";
    setDisconnectedUI();
    renderConnections();
    showToast(`已断开 ${esc(name)}`);
  });
  $("#toggleLeftBtn").addEventListener("click", () => {
    const c = $("#appShell").classList.toggle("left-collapsed");
    $("#toggleLeftBtn").classList.toggle("active", c);
    saveLayoutPrefs();
  });
  const setDetailOpen = (open: boolean) => {
    $("#appShell").classList.toggle("detail-open", open);
    $("#toggleDetailBtn").classList.toggle("active", open);
    if (open && state.selectedTable) inspectTable(state.selectedTable, false);
    saveLayoutPrefs();
  };
  $("#toggleDetailBtn").addEventListener("click", () => setDetailOpen(!$("#appShell").classList.contains("detail-open")));
  $("#closeDetailBtn").addEventListener("click", () => setDetailOpen(false));
  $("#detailOpenDataBtn").addEventListener("click", () => { if (state.selectedTable) openTableData(state.selectedTable); });
  $("#detailCopyDdlBtn").addEventListener("click", () => {
    const key = `${state.activeConnId}:${state.currentDb}:${state.selectedTable}`;
    const d = state.tableDetailCache.get(key);
    if (d?.ddl) copyText(d.ddl, " DDL");
  });
  $("#copySchemaBtn").addEventListener("click", async () => {
    if (!state.activeConnId) return;
    try {
      const tables = state.selectedTable ? [state.selectedTable] : [];
      const conn = getActiveConn();
      if (!conn) return;
      const res = await workerReq<{ text: string; count: number }>("db.buildSchemaText", {
        ...connAuthParams(conn),
        db: state.currentDb,
        tables,
      });
      await copyText(res.text, ` ${res.count} 张表 Schema（可贴入 AI 对话）`);
    } catch (err) {
      showToast(`复制失败：${esc(err)}`, "err");
    }
  });

  // Read-only temporary unlock
  $("#readonlyToggleBtn").addEventListener("click", async () => {
    const conn = getActiveConn();
    if (!conn || !conn.readonly) return;
    if (Date.now() < state.unlockedUntil) {
      state.unlockedUntil = 0;
      if (state.unlockTimer) { window.clearInterval(state.unlockTimer); state.unlockTimer = null; }
      if (conn.type === "sqlite") await connectTo(conn, state.tempPasswords[conn.id], true, false);
      updateReadonlyBadge();
      saveSessionSnapshot();
      showToast("已恢复只读保护");
    } else {
      state.unlockedUntil = Date.now() + 5 * 60 * 1000;
      if (conn.type === "sqlite") await connectTo(conn, state.tempPasswords[conn.id], true, true);
      updateReadonlyBadge();
      startUnlockCountdown();
      saveSessionSnapshot();
      showToast("已临时解锁写入权限（5 分钟后自动恢复只读）", "warn");
    }
  });

  // Tree controls
  $("#dbPickerBtn").addEventListener("click", (e) => { e.stopPropagation(); $("#dbDropdown").classList.toggle("open"); });
  $("#collapseAllTablesBtn").addEventListener("click", () => {
    state.expandedTables.clear();
    renderObjectTree();
    showToast("已收起全部表字段");
  });
  $("#treeRefreshBtn").addEventListener("click", async () => {
    state.tableDetailCache.clear();
    await loadObjectsForDb(state.currentDb);
    showToast("已刷新库与表元数据");
  });
  $("#treeSearchInput").addEventListener("input", renderObjectTree);
  $("#treeSearchClearBtn").addEventListener("click", () => {
    $<HTMLInputElement>("#treeSearchInput").value = "";
    renderObjectTree();
    $("#treeSearchInput").focus();
  });

  // Result tabs, filter bar, CRUD & export
  $$(".rtab").forEach((t) => t.addEventListener("click", () => switchRpanel(t.dataset.rpanel as any)));
  $$("[data-rpanel-jump]").forEach((b) => b.addEventListener("click", () => switchRpanel(b.dataset.rpanelJump as any)));
  $("#narrowTableBtn").addEventListener("click", (e) => { e.stopPropagation(); openQuickSwitcher("tables"); });
  $("#narrowSnipBtn").addEventListener("click", () => { renderSnippetLibrary(); $("#snippetLibModal").classList.add("open"); });

  $("#toggleFilterBtn").addEventListener("click", () => {
    $("#toggleFilterBtn").classList.toggle("active");
    $("#filterBar").classList.toggle("hidden");
  });
  const applyFilter = () => {
    const tab = getActiveTab();
    if (!tab || tab.mode !== "table") return;
    tab.filterCol = $<HTMLSelectElement>("#filterCol").value;
    tab.filterOp = $<HTMLSelectElement>("#filterOp").value;
    tab.filterVal = $<HTMLInputElement>("#filterVal").value;
    tab.page = 1;
    tab.sql = buildTableQuerySql(tab);
    sqlInput.value = tab.sql;
    syncEditorVisual();
    executeSqlWithGuards(tab.sql, { tableName: tab.tableName, isTableMode: true });
  };
  $("#applyFilterBtn").addEventListener("click", applyFilter);
  $("#filterVal").addEventListener("keydown", (e) => { if (e.key === "Enter") applyFilter(); });
  $("#clearFilterBtn").addEventListener("click", () => {
    const tab = getActiveTab();
    if (!tab) return;
    tab.filterVal = "";
    tab.page = 1;
    $<HTMLInputElement>("#filterVal").value = "";
    tab.sql = buildTableQuerySql(tab);
    sqlInput.value = tab.sql;
    syncEditorVisual();
    executeSqlWithGuards(tab.sql, { tableName: tab.tableName, isTableMode: true });
  });

  $("#saveEditsBtn").addEventListener("click", () => { void saveInlineEdits(); });
  $("#discardEditsBtn").addEventListener("click", () => { discardInlineEdits(); });
  $("#addRowBtn").addEventListener("click", () => openRowModal("insert", null));
  $("#delRowsBtn").addEventListener("click", () => {
    const tab = getActiveTab();
    const res = tab?.result;
    const conn = getActiveConn();
    if (!conn || !res?.tableName || !res.pkCol) return;
    const pks = $$<HTMLInputElement>(".row-item-ck:checked", $("#gridScroll")).map((c) => c.dataset.pk!);
    if (pks.length === 0) return;
    const sql = `DELETE FROM ${qIdent(conn.type, res.tableName)} WHERE ${qIdent(conn.type, res.pkCol)} IN (${pks.map((p) => (/^-?\d+(\.\d+)?$/.test(p) ? p : sqlLiteral(p))).join(", ")});`;
    executeSqlWithGuards(sql, {
      onAfter: async () => { await executeSqlWithGuards(res.executedSql || tab!.sql, { tableName: res.tableName, isTableMode: tab!.mode === "table", skipConfirm: true }); },
    });
  });

  // Export menu
  $("#exportBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    const rect = $("#exportBtn").getBoundingClientRect();
    const menu = $("#exportMenu");
    menu.style.left = `${Math.min(window.innerWidth - 160, rect.left)}px`;
    menu.style.top = `${rect.bottom + 4}px`;
    menu.classList.add("open");
  });
  $$("[data-export]", $("#exportMenu")).forEach((b) => {
    b.addEventListener("click", async () => {
      $("#exportMenu").classList.remove("open");
      const tab = getActiveTab();
      const res = tab?.result;
      if (!res) return;
      const fmt = b.dataset.export === "json" ? "json" : "csv";
      try {
        const out = await workerReq<{ content: string; mime: string; ext: string }>("db.export", {
          format: fmt,
          columns: res.columns,
          rows: res.rows,
        });
        const blob = new Blob([out.content], { type: out.mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${res.tableName || "query_result"}.${out.ext}`;
        a.click();
        URL.revokeObjectURL(url);
        showToast(`已导出 ${out.ext.toUpperCase()}（${res.rowCount} 行）`);
      } catch (err) {
        showToast(`导出失败：${esc(err)}`, "err");
      }
    });
  });

  // Cell preview
  $("#cpFormatJsonBtn").addEventListener("click", () => { state.jsonPretty = !state.jsonPretty; renderCellPreview(); });
  $("#cpCopyBtn").addEventListener("click", () => {
    if (state.activeCell) copyText(String(state.activeCell.raw ?? "NULL"), "单元格值");
  });
  $("#cpCloseBtn").addEventListener("click", () => $("#cellPreviewBar").classList.add("hidden"));

  // Context menu
  $$("[data-ctx]", $("#gridCtxMenu")).forEach((item) => {
    item.addEventListener("click", () => {
      $("#gridCtxMenu").classList.remove("open");
      const act = item.dataset.ctx;
      const c = state.activeCell;
      const res = getActiveTab()?.result;
      const conn = getActiveConn();
      if (!c || !res || !conn) return;
      if (act === "copy-cell") copyText(String(c.raw ?? "NULL"), "单元格值");
      else if (act === "copy-in") {
        const vals = Array.from(new Set(res.rows.map((r) => r[c.col]).filter((v) => v !== null && v !== undefined)));
        const list = "(" + vals.map((v) => (/^-?\d+(\.\d+)?$/.test(String(v)) ? String(v) : sqlLiteral(v))).join(", ") + ")";
        copyText(list, " IN (...) 列表");
      } else if (act === "copy-insert") {
        const cols = res.columns.map((col) => qIdent(conn.type, col)).join(", ");
        const vals = res.columns.map((col) => sqlLiteral(c.rowObj[col])).join(", ");
        copyText(`INSERT INTO ${qIdent(conn.type, res.tableName || "table_name")} (${cols}) VALUES (${vals});`, " INSERT SQL");
      } else if (act === "copy-json") copyText(JSON.stringify(c.rowObj, null, 2), "行 JSON");
      else if (act === "edit-cell") {
        const td = $<HTMLElement>(`td[data-ridx="${c.rowIdx}"][data-col="${CSS.escape(c.col)}"]`, $("#gridScroll"));
        if (td) startInlineCellEdit(td);
      } else if (act === "set-null" && res.tableName && res.pkCol) {
        const tab = getActiveTab();
        const colMeta = getColumnMeta(res.tableName, c.col);
        if (tab && !colMeta?.pk && c.col !== res.pkCol) {
          setCellPendingValue(tab, c.rowIdx, c.col, null);
        }
      } else if (act === "dup-row") openRowModal("insert", c.rowObj);
      else if (act === "del-row" && res.tableName && res.pkCol) {
        const sql = `DELETE FROM ${qIdent(conn.type, res.tableName)} WHERE ${qIdent(conn.type, res.pkCol)} = ${sqlLiteral(c.rowObj[res.pkCol])};`;
        const curTab = getActiveTab();
        executeSqlWithGuards(sql, {
          onAfter: async () => { await executeSqlWithGuards(res.executedSql || curTab!.sql, { tableName: res.tableName, isTableMode: curTab?.mode === "table", skipConfirm: true }); },
        });
      }
    });
  });

  // History controls
  $("#histSearchInput").addEventListener("input", renderHistory);
  $$("[data-hfilter]").forEach((b) => {
    b.addEventListener("click", () => {
      state.histFilter = b.dataset.hfilter as any;
      syncHistFilterUI();
      renderHistory();
    });
  });
  $("#clearHistBtn").addEventListener("click", () => {
    state.history = [];
    storageSet(KEY_HIST, []);
    renderHistory();
    showToast("已清空查询历史");
  });

  // Detail pane segmented switch
  $$("[data-dpanel]").forEach((b) => {
    b.addEventListener("click", () => {
      $$("[data-dpanel]").forEach((x) => x.classList.toggle("active", x === b));
      const p = b.dataset.dpanel!;
      $("#dpanelStruct").classList.toggle("hidden", p !== "struct");
      $("#dpanelIdx").classList.toggle("hidden", p !== "idx");
      $("#dpanelDDL").classList.toggle("hidden", p !== "ddl");
    });
  });

  // Snippet Library & Save Snippet modals
  const openSnipLib = () => { renderSnippetLibrary(); $("#snippetLibModal").classList.add("open"); };
  $("#openSnipLibNavBtn").addEventListener("click", openSnipLib);
  $("#openSnipHeaderBtn").addEventListener("click", openSnipLib);
  $("#navNewSnipBtn").addEventListener("click", () => openSaveSnippetModal(sqlInput.value || "SELECT * FROM "));
  $("#libNewSnipBtn").addEventListener("click", () => { $("#snippetLibModal").classList.remove("open"); openSaveSnippetModal(sqlInput.value); });
  $("#snipSearchInput").addEventListener("input", renderSnippetLibrary);
  $("#sdPinBtn").addEventListener("click", () => {
    const cur = state.snippets.find((s) => s.id === state.selectedSnipId);
    if (!cur) return;
    cur.pinned = !cur.pinned;
    storageSet(KEY_SNIPS, state.snippets);
    renderPinnedSnippets();
    renderSnippetLibrary();
  });
  $("#sdOpenTabBtn").addEventListener("click", () => {
    const cur = state.snippets.find((s) => s.id === state.selectedSnipId);
    if (!cur) return;
    createNewTab(cur.title, cur.sql, "query", null, cur.id);
    $("#snippetLibModal").classList.remove("open");
  });
  $("#sdInsertBtn").addEventListener("click", () => {
    const cur = state.snippets.find((s) => s.id === state.selectedSnipId);
    if (!cur) return;
    $("#snippetLibModal").classList.remove("open");
    insertAtCursor(cur.sql);
  });
  $("#sdRunBtn").addEventListener("click", () => {
    const cur = state.snippets.find((s) => s.id === state.selectedSnipId);
    if (!cur) return;
    createNewTab(cur.title, cur.sql, "query", null, cur.id);
    $("#snippetLibModal").classList.remove("open");
    executeSqlWithGuards(cur.sql);
  });
  $("#sdEditBtn").addEventListener("click", () => {
    const cur = state.snippets.find((s) => s.id === state.selectedSnipId);
    if (!cur) return;
    $("#snippetLibModal").classList.remove("open");
    openSaveSnippetModal(cur.sql, cur.title, cur);
  });
  $("#sdCopyBtn").addEventListener("click", () => {
    const cur = state.snippets.find((s) => s.id === state.selectedSnipId);
    if (cur) copyText(cur.sql, "片段 SQL");
  });
  $("#sdDelBtn").addEventListener("click", () => {
    if (!state.selectedSnipId) return;
    state.snippets = state.snippets.filter((s) => s.id !== state.selectedSnipId);
    state.selectedSnipId = state.snippets[0]?.id || "";
    storageSet(KEY_SNIPS, state.snippets);
    renderPinnedSnippets();
    renderSnippetLibrary();
    showToast("已删除 SQL 片段", "warn");
  });
  $("#confirmSaveSnipBtn").addEventListener("click", () => {
    const title = $<HTMLInputElement>("#saveSnipTitle").value.trim() || "未命名片段";
    const sql = $<HTMLTextAreaElement>("#saveSnipSql").value.trim();
    if (!sql) { showToast("SQL 内容不能为空", "warn"); return; }
    const item: SnippetItem = {
      id: state.editingSnipId || uid("snip"),
      title,
      folder: $<HTMLInputElement>("#saveSnipFolder").value.trim() || "常用查询",
      scope: $<HTMLSelectElement>("#saveSnipScope").value || "global",
      note: $<HTMLInputElement>("#saveSnipNote").value.trim(),
      sql,
      pinned: $<HTMLInputElement>("#saveSnipPin").checked,
      updatedAt: Date.now(),
    };
    const idx = state.snippets.findIndex((s) => s.id === item.id);
    if (idx !== -1) state.snippets[idx] = item;
    else state.snippets.unshift(item);
    state.selectedSnipId = item.id;
    storageSet(KEY_SNIPS, state.snippets);
    renderPinnedSnippets();
    renderSnippetLibrary();
    $("#snippetModal").classList.remove("open");
    showToast(`已保存片段：<b>${esc(title)}</b>`);
  });

  // Connection modal interactions
  $$(".type-card", $("#connModal")).forEach((c) => {
    c.addEventListener("click", () => {
      if ((c as HTMLButtonElement).disabled) return;
      setConnModalType(c.dataset.dbtype as DbType);
    });
  });
  $$(".env-opt", $("#envPicker")).forEach((b) => {
    b.addEventListener("click", () => {
      $$(".env-opt", $("#envPicker")).forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      if (b.dataset.env === "prod" && !state.editingConnId) $<HTMLInputElement>("#connReadonlyChk").checked = true;
    });
  });
  $("#togglePwdEye").addEventListener("click", () => {
    const inp = $<HTMLInputElement>("#connPwdInput");
    inp.type = inp.type === "password" ? "text" : "password";
  });
  $("#connNoSavePwdChk").addEventListener("change", (e) => {
    const noSave = (e.target as HTMLInputElement).checked;
    $("#connPwdHint").textContent = noSave ? "仅用于本次测试或连接，不会写入磁盘" : "经宿主 safeStorage 加密保存";
  });
  $("#parseUriBtn").addEventListener("click", () => {
    const raw = $<HTMLInputElement>("#connUriInput").value.trim();
    if (!raw) return;
    try {
      const u = new URL(raw);
      const type: DbType = u.protocol.startsWith("postgres") ? "pg" : "mysql";
      setConnModalType(type);
      $<HTMLInputElement>("#connHostInput").value = u.hostname || "127.0.0.1";
      $<HTMLInputElement>("#connPortInput").value = u.port || String(DEFAULT_PORTS[type]);
      $<HTMLInputElement>("#connDbInput").value = decodeURIComponent((u.pathname || "").replace(/^\//, ""));
      $<HTMLInputElement>("#connUserInput").value = decodeURIComponent(u.username || "");
      $<HTMLInputElement>("#connPwdInput").value = decodeURIComponent(u.password || "");
      showToast("连接串解析成功");
    } catch {
      showToast("无法解析连接串，示例：mysql://user:pass@host:3306/db", "warn");
    }
  });
  $("#testConnBtn").addEventListener("click", async () => {
    const { config, rawPwd } = readConnModalConfig();
    const resEl = $("#testConnRes");
    resEl.textContent = "测试中…";
    resEl.className = "test-result";
    try {
      const res = await workerReq<{ version: string; latencyMs: number }>("db.test", {
        config,
        passwordOverride: rawPwd !== "" ? rawPwd : undefined,
      });
      resEl.textContent = `✓ ${res.version} · ${res.latencyMs} ms`;
      resEl.className = "test-result ok";
    } catch (err) {
      resEl.textContent = `✗ ${(err as Error)?.message || err}`;
      resEl.className = "test-result err";
    }
  });
  $("#saveOnlyConnBtn").addEventListener("click", async () => {
    await persistConnFromModal(false);
  });
  $("#saveConnBtn").addEventListener("click", async () => {
    await persistConnFromModal(true);
  });

  // Temp password modal
  $("#tempPwdOkBtn").addEventListener("click", async () => {
    const conn = state.pendingPwdConn;
    if (!conn) return;
    const pwd = $<HTMLInputElement>("#tempPwdInput").value;
    $("#tempPwdModal").classList.remove("open");
    state.pendingPwdConn = null;
    await connectTo(conn, pwd);
  });
  $("#tempPwdInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#tempPwdOkBtn").click(); });

  // Row modal save
  $("#rowSaveBtn").addEventListener("click", async () => {
    const sql = buildRowModalSql();
    if (!sql) { $("#rowModal").classList.remove("open"); return; }
    const tab = getActiveTab();
    $("#rowModal").classList.remove("open");
    await executeSqlWithGuards(sql, {
      skipConfirm: state.rowModalMode === "insert" || !state.settings.confirmDangerousSql,
      onAfter: async () => {
        if (tab?.result?.tableName) {
          await executeSqlWithGuards(tab.result.executedSql || tab.sql, { tableName: tab.result.tableName, isTableMode: tab.mode === "table", skipConfirm: true });
        }
      },
    });
  });

  // Dangerous SQL confirmation modal
  $("#confirmInput").addEventListener("input", (e) => {
    const verb = state.pendingConfirm?.verb || "DELETE";
    $<HTMLButtonElement>("#confirmOkBtn").disabled = (e.target as HTMLInputElement).value.trim().toUpperCase() !== verb;
  });
  $("#confirmOkBtn").addEventListener("click", async () => {
    const p = state.pendingConfirm;
    if (!p) return;
    clearParkedAiProposal();
    state.pendingConfirm = null;
    $("#confirmModal").classList.remove("open");
    if (p.onConfirm) await p.onConfirm();
    else await executeSqlWithGuards(p.sql, { skipConfirm: true, onAfter: p.onAfter });
  });

  // Modal close handlers
  $$("[data-close]").forEach((b) => b.addEventListener("click", () => closeModal($("#" + b.dataset.close!))));
  $$(".modal-mask").forEach((m) => m.addEventListener("click", (e) => { if (e.target === m) closeModal(m); }));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (state.activeInlineEditor) { state.activeInlineEditor.cancel(); return; }
      if (acPopup.classList.contains("open")) { closeAutocomplete(); return; }
      $("#quickSwitcherPop").classList.remove("open");
      $("#tableCtxMenu").classList.remove("open");
      $$(".modal-mask.open").forEach((m) => closeModal(m));
      return;
    }
    const target = e.target as HTMLElement | null;
    const inModal = Boolean($(".modal-mask.open"));
    if (inModal) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && target !== sqlInput && !target?.closest(".editor-card")) {
      const tab = getActiveTab();
      if (tab && getPendingEditStats(tab).cells > 0) {
        e.preventDefault();
        void saveInlineEdits();
      }
      return;
    }
    if (
      (e.key === "F2" || e.key === "Enter") &&
      !state.activeInlineEditor &&
      state.activeCell &&
      !acPopup.classList.contains("open") &&
      !target?.closest("input, textarea, select, button, [contenteditable]")
    ) {
      const tab = getActiveTab();
      const res = tab?.result;
      if (res?.tableName && res.pkCol) {
        const td = $<HTMLElement>(`td[data-ridx="${state.activeCell.rowIdx}"][data-col="${CSS.escape(state.activeCell.col)}"]`, $("#gridScroll"));
        if (td) {
          e.preventDefault();
          startInlineCellEdit(td);
        }
      }
    }
  });
  document.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (!t.closest(".tree-db-bar")) $("#dbDropdown").classList.remove("open");
    if (!t.closest(".context-trigger-wrap") && !t.closest("#narrowConnBtn") && !t.closest("#narrowTableBtn")) {
      $("#quickSwitcherPop").classList.remove("open");
    }
    if (!t.closest("#tableCtxMenu")) $("#tableCtxMenu").classList.remove("open");
    if (!t.closest("#gridCtxMenu")) $("#gridCtxMenu").classList.remove("open");
    if (!t.closest("#exportMenu") && !t.closest("#exportBtn")) $("#exportMenu").classList.remove("open");
    if (!t.closest("#acPopup") && !t.closest("#sqlInput") && !t.closest("#triggerAcBtn")) closeAutocomplete();
  });

  // Resizers
  const root = document.documentElement;
  bindResizer($("#resizerSidebar"), (ev) => root.style.setProperty("--sidebar-w", `${Math.min(420, Math.max(210, ev.clientX))}px`));
  bindResizer($("#resizerDetail"), (ev) => root.style.setProperty("--detail-w", `${Math.min(480, Math.max(220, window.innerWidth - ev.clientX))}px`));
  bindResizer(
    $("#resizerV"),
    (ev) => {
      const rect = $(".main-body").getBoundingClientRect();
      root.style.setProperty("--editor-h", `${Math.min(72, Math.max(18, ((ev.clientY - rect.top) / rect.height) * 100))}%`);
    },
    true
  );
  window.addEventListener("resize", autoLayout);
}

/* ── Bootstrap ── */
async function init() {
  if (hasMcode()) {
    try {
      const ctx = await window.mcode.host.call<{ colorScheme?: "light" | "dark"; placement?: "sidebar" | "mainTab" }>("app.readContext");
      if (ctx?.colorScheme) document.documentElement.dataset.theme = ctx.colorScheme;
      if (ctx?.placement === "sidebar") {
        state.preferredPlacement = "sidebar";
        document.documentElement.dataset.layout = "sidebar";
      } else if (ctx?.placement === "mainTab") {
        state.preferredPlacement = "mainTab";
      }
      window.mcode.on("theme.changed", (payload: { colorScheme: "light" | "dark" }) => {
        document.documentElement.dataset.theme = payload.colorScheme;
      });
      window.mcode.on("worker.event", (msg: { event?: string; payload?: any }) => {
        if (!msg?.event) return;
        if (msg.event === "ai.queryResult") handleAiQueryResult(msg.payload);
        else if (msg.event === "ai.proposeWrite") handleAiProposeWrite(msg.payload);
        else if (msg.event === "db.sessionChanged") {
          void applyActiveSessionsPayload(msg.payload, true);
        }
      });
      window.mcode.storage.watch(({ key, value, deleted }: { key: string; value?: unknown; deleted?: boolean }) => {
        if (deleted) return;
        if (key === KEY_CONNS && Array.isArray(value)) {
          state.connections = value as ConnConfig[];
          lsSet(KEY_CONNS, state.connections);
          renderConnections();
        } else if (key === KEY_SNIPS && Array.isArray(value)) {
          state.snippets = value as SnippetItem[];
          lsSet(KEY_SNIPS, state.snippets);
          renderPinnedSnippets();
          renderSnippetLibrary();
        }
      });
    } catch {}

    try {
      const allSettings = await window.mcode.settings.get();
      if (allSettings) {
        state.settings.defaultPageSize = Number(allSettings.defaultPageSize || 100) || 100;
        state.settings.autoLimit = allSettings.autoLimit !== false;
        state.settings.confirmDangerousSql = allSettings.confirmDangerousSql !== false;
        state.settings.queryTimeoutSec = Number(allSettings.queryTimeoutSec || 30) || 30;
      }
    } catch {}
  }

  state.connections = await storageGet<ConnConfig[]>(KEY_CONNS, []);
  state.snippets = await storageGet<SnippetItem[]>(KEY_SNIPS, []);
  state.history = await storageGet<HistoryItem[]>(KEY_HIST, []);

  const layout = await storageGet<any>(KEY_LAYOUT, null);
  if (layout) {
    const s = document.documentElement.style;
    if (layout.sidebarW) s.setProperty("--sidebar-w", layout.sidebarW);
    if (layout.detailW) s.setProperty("--detail-w", layout.detailW);
    if (layout.editorH) s.setProperty("--editor-h", layout.editorH);
    if (layout.leftCollapsed) { $("#appShell").classList.add("left-collapsed"); $("#toggleLeftBtn").classList.add("active"); }
    if (layout.detailOpen) { $("#appShell").classList.add("detail-open"); $("#toggleDetailBtn").classList.add("active"); }
    if (typeof layout.connsGroupOpen === "boolean") state.connsGroupOpen = layout.connsGroupOpen;
    if (typeof layout.tablesGroupOpen === "boolean") state.tablesGroupOpen = layout.tablesGroupOpen;
    if (typeof layout.viewsGroupOpen === "boolean") state.viewsGroupOpen = layout.viewsGroupOpen;
  }

  const savedTabs = await storageGet<{ activeTabId?: string; tabs?: QueryTab[] } | null>(KEY_TABS, null);
  if (savedTabs?.tabs && savedTabs.tabs.length > 0) {
    state.tabs = savedTabs.tabs.map((t) => ({ ...t, result: null }));
    state.activeTabId = savedTabs.activeTabId || state.tabs[0].id;
  }
  ensureDefaultTab();

  bindEvents();
  renderConnections();
  renderPinnedSnippets();
  renderMessages();
  renderHistory();
  syncActiveTabToUI();
  autoLayout();

  // Flush on reload paths (dev hot-reload). Note: the host's sidebar ↔ mainTab teardown is an
  // abrupt webview destroy that fires no unload event (verified in Electron), so that path relies
  // solely on the coalesced + synchronous saves above, not on these listeners.
  window.addEventListener("pagehide", saveSessionSnapshot);
  window.addEventListener("beforeunload", saveSessionSnapshot);

  // Sync saved connections to worker and restore any already-live DB sessions (Fix Bug 3!)
  await syncConnectionsToWorker();
  await syncActiveSessionsFromWorker();
  // Then bring back what only lived in the previous webview's heap: result grids, grid state,
  // pending edits, messages. Must run after the sessions sync so `state.tables` is populated.
  restoreSessionSnapshot();
  await takePendingAiProposal();
}

init();
