/**
 * Mcode DB Console — Trusted Worker
 *
 * Handles all real database I/O (SQLite via node:sqlite, MySQL via bundled drivers/mysql.mjs,
 * PostgreSQL via bundled drivers/pg.mjs) inside Mcode's isolated Node utilityProcess.
 *
 * Passwords are read from host-encrypted `settings.connectionSecrets` (safeStorage)
 * or supplied per-session via `passwordOverride` (never written to plain storage).
 */

/* ── Lazy driver loaders ── */

let cachedSqlite = null;
let cachedMysql = null;
let cachedPg = null;

async function loadSqlite() {
  if (!cachedSqlite) {
    try {
      cachedSqlite = await import("node:sqlite");
    } catch (err) {
      throw new Error(`当前运行时不支持内置 node:sqlite：${err?.message || err}`);
    }
  }
  return cachedSqlite;
}

async function loadMysql() {
  if (!cachedMysql) {
    const mod = await import("./drivers/mysql.mjs");
    cachedMysql = mod.default || mod;
  }
  return cachedMysql;
}

async function loadPg() {
  if (!cachedPg) {
    cachedPg = await import("./drivers/pg.mjs");
  }
  return cachedPg;
}

/* ── Active sessions & query handles ── */

/** @type {Map<string, any>} connId -> { type, config, password, client, version, currentDb, databases, serverPid } */
const sessions = new Map();
/** @type {Map<string, { cancelled: boolean, cancel: () => Promise<void> }>} */
const activeQueries = new Map();
/** @type {Map<string, { db: string, tables: any[], views: any[], updatedAt: number }>} `${connId}::${db}` */
const objectsCache = new Map();
/** Tracks the most recently focused/active connected session across panel remounts (mainTab <-> sidebar). */
let lastActiveConnId = "";
/** In-memory mirror of saved connections pushed by UI as fallback when host storage.get is unavailable. */
let savedConnectionsCache = [];
/** Reference to active bridge for emitting session lifecycle updates. */
let activeBridge = null;
/**
 * Identifies this worker process lifetime. The panel stores it alongside its UI session snapshot and
 * only restores that snapshot while the id still matches, so result grids never outlive the DB
 * sessions they were fetched from (app restart / idle worker recycle start a fresh lifetime).
 */
const WORKER_BOOT_ID = `boot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
/**
 * Latest `db_propose_write` payload awaiting a panel. `panels.reveal` moves the panel from the
 * sidebar to a main tab, which destroys the guest webview before `panels.emit` can reach the new
 * one — so the proposal is parked here and the freshly mounted panel takes it on boot.
 */
let pendingProposeWrite = null;

function serializeSessionSummary(connId, s) {
  return {
    connId,
    config: s.config || { id: connId, name: connId, type: s.type, env: "local" },
    type: s.type,
    version: s.version || dbTypeLabel(s.type),
    currentDb: s.currentDb || "",
    databases: Array.isArray(s.databases) ? s.databases : [],
    connectedAt: s.connectedAt || 0,
  };
}

function getActiveSessionsPayload() {
  const list = [];
  for (const [id, s] of sessions.entries()) {
    if (!s || s.dead) continue;
    list.push(serializeSessionSummary(id, s));
  }
  const activeId = (sessions.has(lastActiveConnId) && !sessions.get(lastActiveConnId)?.dead)
    ? lastActiveConnId
    : (list[0]?.connId || "");
  return { activeConnId: activeId, sessions: list, bootId: WORKER_BOOT_ID };
}

function isConnectionLostError(err) {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  const msg = String(err.sqlMessage || err.message || err).toLowerCase();
  if (
    code === "PROTOCOL_CONNECTION_LOST" ||
    code === "ECONNRESET" ||
    code === "EPIPE" ||
    code === "ETIMEDOUT" ||
    code === "PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR" ||
    code === "PROTOCOL_ENQUEUE_AFTER_QUIT" ||
    code === "57P01" ||
    code === "57P02" ||
    code === "57P03"
  ) {
    return true;
  }
  return (
    msg.includes("connection is closed") ||
    msg.includes("connection lost") ||
    msg.includes("connection terminated") ||
    msg.includes("server closed the connection") ||
    msg.includes("in closed state") ||
    msg.includes("socket hang up") ||
    msg.includes("not connected") ||
    msg.includes("client was closed") ||
    msg.includes("broken pipe") ||
    msg.includes("econnreset") ||
    msg.includes("enqueue after fatal error") ||
    msg.includes("enqueue after quit")
  );
}

function isSessionUsable(s) {
  if (!s || s.dead || !s.client) return false;
  if (s.type === "mysql") {
    const raw = s.client.connection || s.client;
    if (raw?._closing || raw?._fatalError || raw?.stream?.destroyed) return false;
  } else if (s.type === "pg") {
    if (s.client._ending || s.client._ended) return false;
  }
  return true;
}

function attachSessionLifecycle(connId, session) {
  const client = session?.client;
  if (!client || typeof client.on !== "function") return;
  const markDead = (reason) => {
    session.dead = true;
    if (sessions.get(connId) === session) {
      sessions.delete(connId);
      if (lastActiveConnId === connId) {
        lastActiveConnId = sessions.keys().next().value || "";
      }
      activeBridge?.log?.warn?.(`DB session ${connId} closed (${reason || "unknown"})`);
      emitSessionChanged();
    }
  };
  try {
    client.on("error", (err) => markDead(err?.code || err?.message || "error"));
    client.on("end", () => markDead("end"));
    // mysql2 exposes underlying connection EventEmitter
    if (session.type === "mysql" && client.connection && typeof client.connection.on === "function" && client.connection !== client) {
      client.connection.on("error", (err) => markDead(err?.code || err?.message || "conn_error"));
      client.connection.on("end", () => markDead("conn_end"));
    }
  } catch {
    // Ignore listener attachment errors
  }
}

async function ensureLiveSession(bridge, connId, opts = {}) {
  const id = String(connId || "").trim();
  if (!id) throw new Error("当前连接尚未建立或已断开，请重新连接");

  const existing = sessions.get(id);
  if (isSessionUsable(existing)) {
    return { session: existing, reconnected: false };
  }
  if (existing) {
    existing.dead = true;
    await closeSession(id);
  }

  let cfg = opts.config && opts.config.id === id ? opts.config : null;
  if (!cfg) {
    const saved = await loadSavedConnections(bridge);
    cfg = saved.find((c) => c && c.id === id) || null;
  }
  if (!cfg) {
    throw new Error("当前连接尚未建立或已断开，请重新连接");
  }

  if (cfg.savePassword === false && (opts.passwordOverride === undefined || opts.passwordOverride === null) && cfg.type !== "sqlite") {
    throw new Error("SESSION_EXPIRED_NEED_PASSWORD: 连接已断开且未保存密码，请重新输入密码连接");
  }

  const password = await resolvePassword(bridge, cfg, opts.passwordOverride);
  const targetDb = opts.dbOverride || cfg.lastDb || cfg.database;
  const raw = await openRawConnection(cfg, password, targetDb, {
    forceWritable: Boolean(opts.forceWritable),
  });
  const session = {
    ...raw,
    config: cfg,
    password,
    connectedAt: Date.now(),
    dead: false,
  };
  sessions.set(id, session);
  attachSessionLifecycle(id, session);
  lastActiveConnId = id;
  emitSessionChanged();
  return { session, reconnected: true };
}

function emitSessionChanged() {
  try {
    activeBridge?.panels?.emit?.("db.sessionChanged", getActiveSessionsPayload());
  } catch {
    // Ignore emit failures when no panel is attached
  }
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const SAFE_PRAGMAS = new Set([
  "table_info",
  "table_xinfo",
  "index_list",
  "index_info",
  "foreign_key_list",
  "database_list",
  "compile_options",
  "user_version",
  "schema_version",
  "collation_list",
]);

function stripSqlStringsAndComments(sql) {
  return String(sql || "")
    .replace(/'(?:\\.|''|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|""|[^"\\])*"/g, '""')
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
}

function isReadOnlySql(sql) {
  const clean = stripLeadingComments(sql).trim().replace(/;+\s*$/, "");
  if (!clean) return { ok: false, reason: "SQL 不能为空" };
  const stripped = stripSqlStringsAndComments(clean).trim();
  if (stripped.includes(";")) {
    return { ok: false, reason: "db_query 仅允许单条只读语句（禁止多语句执行）" };
  }
  const head = stripped.match(/^([A-Za-z]+)/)?.[1]?.toUpperCase() || "";
  const allowed = new Set(["SELECT", "WITH", "SHOW", "EXPLAIN", "DESCRIBE", "DESC", "PRAGMA"]);
  if (!allowed.has(head)) {
    return {
      ok: false,
      reason: `db_query 仅允许只读查询（SELECT/WITH/SHOW/EXPLAIN/DESCRIBE/PRAGMA），已拦截 ${head || "未知"} 语句。如需修改数据，请改用 db_propose_write 提议并等待人工确认。`,
    };
  }
  if (/\b(FOR\s+UPDATE|LOCK\s+IN\s+SHARE\s+MODE|INTO\s+OUTFILE|INTO\s+DUMPFILE)\b/i.test(stripped)) {
    return { ok: false, reason: "db_query 禁止带锁或导出子句的查询" };
  }
  if (/\bSELECT\b[\s\S]+\bINTO\b/i.test(stripped)) {
    return { ok: false, reason: "db_query 禁止 SELECT ... INTO 写入操作" };
  }
  if (head === "PRAGMA") {
    const pm = stripped.match(/^PRAGMA\s+(?:[A-Za-z_]\w*\.)?([A-Za-z_]\w*)/i);
    const pragmaName = pm?.[1]?.toLowerCase() || "";
    if (!SAFE_PRAGMAS.has(pragmaName) || /=/.test(stripped)) {
      return { ok: false, reason: `db_query 仅允许只读元数据 PRAGMA，已拦截：${pragmaName || stripped.slice(0, 32)}` };
    }
  }
  return { ok: true };
}

function envBadgeFor(conn) {
  const envLabel =
    conn.env === "prod"
      ? "生产"
      : conn.env === "stage"
        ? "预发"
        : conn.env === "test"
          ? "测试"
          : "本地";
  const text = conn.readonly ? `${envLabel}·只读` : envLabel;
  const tone =
    conn.env === "prod"
      ? "danger"
      : conn.env === "stage"
        ? "warning"
        : conn.env === "local"
          ? "success"
          : "info";
  return { text, tone };
}

function dbTypeLabel(type) {
  if (type === "mysql") return "MySQL";
  if (type === "pg") return "PostgreSQL";
  if (type === "sqlite") return "SQLite";
  return String(type || "DB").toUpperCase();
}

function cacheObjects(connId, db, objs) {
  if (!connId || !db || !objs) return;
  objectsCache.set(`${connId}::${db}`, {
    db,
    tables: Array.isArray(objs.tables) ? objs.tables : [],
    views: Array.isArray(objs.views) ? objs.views : [],
    updatedAt: Date.now(),
  });
}

async function loadSavedConnections(bridge) {
  for (const key of ["connections.meta", "connections:meta"]) {
    try {
      const res = await bridge.host.call("storage.get", { key });
      const list = Array.isArray(res) ? res : (Array.isArray(res?.value) ? res.value : null);
      if (list && list.length > 0) {
        savedConnectionsCache = list;
        return list;
      }
    } catch {
      // Try next fallback key
    }
  }
  return Array.isArray(savedConnectionsCache) ? savedConnectionsCache : [];
}

async function loadConnectionListSummary(bridge) {
  const saved = await loadSavedConnections(bridge);
  const byId = new Map();
  for (const c of saved) {
    if (!c?.id) continue;
    const live = sessions.get(c.id);
    byId.set(c.id, {
      connId: c.id,
      name: c.name || c.id,
      type: c.type,
      host: c.host || "",
      database: c.database || "",
      currentDb: live?.currentDb || c.database || "",
      databases: (live?.databases || []).map((d) => d.name).filter(Boolean),
      env: c.env || "local",
      readonly: Boolean(c.readonly),
      connected: Boolean(live),
    });
  }
  for (const [id, live] of sessions.entries()) {
    if (byId.has(id)) continue;
    const cfg = live.config || {};
    byId.set(id, {
      connId: id,
      name: cfg.name || id,
      type: live.type,
      host: cfg.host || "",
      database: cfg.database || "",
      currentDb: live.currentDb || "",
      databases: (live.databases || []).map((d) => d.name).filter(Boolean),
      env: cfg.env || "local",
      readonly: Boolean(cfg.readonly),
      connected: true,
    });
  }
  return Array.from(byId.values());
}

async function resolveConnectionConfig(bridge, connIdOrHint, dbOverride) {
  const rawHint = String(connIdOrHint || "").trim();
  const saved = await loadSavedConnections(bridge);

  // Build candidate pool: saved connections + any live session not in saved list
  const pool = [...saved];
  for (const [id, live] of sessions.entries()) {
    if (!pool.some((c) => c?.id === id) && live.config) {
      pool.push({ ...live.config, id });
    }
  }

  let hintName = rawHint;
  let hintDb = dbOverride ? String(dbOverride).trim() : undefined;
  if (rawHint.includes("/") && !pool.some((c) => c?.id === rawHint || c?.name === rawHint)) {
    const slash = rawHint.indexOf("/");
    hintName = rawHint.slice(0, slash).trim();
    if (!hintDb) hintDb = rawHint.slice(slash + 1).trim();
  }

  const lower = rawHint.toLowerCase();
  const lowerName = hintName.toLowerCase();
  const lowerDb = hintDb?.toLowerCase();

  // 1. Exact id match
  let match = pool.find((c) => c && c.id === rawHint) || pool.find((c) => c && c.id === hintName);
  // 2. Exact name match (case-insensitive)
  if (!match) {
    match = pool.find((c) => c && String(c.name || "").toLowerCase() === lower)
      || pool.find((c) => c && String(c.name || "").toLowerCase() === lowerName);
  }
  // 3. Match by database name (prefer currently connected session!)
  if (!match) {
    const dbTargets = [lower, lowerName, lowerDb].filter(Boolean);
    const liveMatches = Array.from(sessions.values()).filter((s) =>
      dbTargets.some(
        (t) =>
          String(s.currentDb || "").toLowerCase() === t ||
          (s.databases || []).some((d) => String(d.name || "").toLowerCase() === t),
      ),
    );
    if (liveMatches.length > 0) {
      const s = liveMatches[0];
      match = pool.find((c) => c?.id === s.config?.id) || s.config;
      if (!hintDb) {
        const hitDb = (s.databases || []).find((d) =>
          dbTargets.includes(String(d.name || "").toLowerCase()),
        );
        if (hitDb?.name) hintDb = hitDb.name;
      }
    } else {
      match = pool.find((c) => c && dbTargets.includes(String(c.database || "").toLowerCase()));
    }
  }
  // 4. Single-target fallback: if there is exactly 1 live session or 1 saved connection and hint is fuzzy
  if (!match && pool.length === 1 && !rawHint) {
    match = pool[0];
  }

  return { config: match || null, db: hintDb, pool };
}

async function ensureSessionForAi(bridge, connIdOrHint, dbOverride) {
  const rawHint = String(connIdOrHint || "").trim();
  const direct = sessions.get(rawHint);
  if (direct) {
    if (dbOverride && dbOverride !== direct.currentDb) {
      if (direct.type === "mysql") {
        await direct.client.changeUser({ database: dbOverride });
        direct.currentDb = dbOverride;
      } else if (direct.type === "pg" && targetSchemaValid(dbOverride)) {
        await direct.client.query(`SET search_path TO ${qIdent("pg", dbOverride)}`);
        direct.currentDb = dbOverride;
      }
    }
    return direct;
  }

  const { config: cfg, db: resolvedDb, pool } = await resolveConnectionConfig(bridge, rawHint, dbOverride);
  if (!cfg) {
    const avail = pool
      .filter((c) => c?.id)
      .map((c) => {
        const live = sessions.get(c.id);
        return `${c.name || c.id} (connId="${c.id}", db="${live?.currentDb || c.database || ""}", ${live ? "已连接" : "未连接"})`;
      });
    throw new Error(
      avail.length > 0
        ? `未找到连接 "${rawHint}"。当前可用连接：${avail.join("；")}。请使用上述 connId 重试或先调用 db_list_connections。`
        : `未找到连接 "${rawHint}"，当前没有任何已保存或已连接的数据库，请先在数据库工作台创建并保存连接。`,
    );
  }

  const existing = sessions.get(cfg.id);
  const targetDb = resolvedDb || existing?.currentDb || cfg.database;
  if (existing) {
    if (targetDb && targetDb !== existing.currentDb) {
      if (existing.type === "mysql") {
        await existing.client.changeUser({ database: targetDb });
        existing.currentDb = targetDb;
      } else if (existing.type === "pg" && targetSchemaValid(targetDb)) {
        await existing.client.query(`SET search_path TO ${qIdent("pg", targetDb)}`);
        existing.currentDb = targetDb;
      }
    }
    return existing;
  }

  const password = await resolvePassword(bridge, cfg, undefined);
  const raw = await openRawConnection(cfg, password, targetDb);
  const session = { ...raw, config: cfg, password, connectedAt: Date.now(), dead: false };
  sessions.set(cfg.id, session);
  attachSessionLifecycle(cfg.id, session);
  lastActiveConnId = cfg.id;
  emitSessionChanged();
  return session;
}

async function getCachedObjects(session, targetDb, forceRefresh = false) {
  const db = targetDb || session.currentDb;
  const cacheKey = `${session.config.id}::${db}`;
  const hit = objectsCache.get(cacheKey);
  if (!forceRefresh && hit && Date.now() - hit.updatedAt < CACHE_TTL_MS) {
    return hit;
  }
  const objs = await listObjects(session, db);
  cacheObjects(session.config.id, db, objs);
  return objs;
}

function buildCompactCatalogText(session, dbName, objs) {
  const cfg = session.config || {};
  const badge = envBadgeFor(cfg).text;
  const lines = [
    `# Database: ${cfg.name || session.config.id} / ${dbName || "default"}`,
    `Dialect: ${session.version || dbTypeLabel(session.type)} · Env: ${badge} · connId: "${cfg.id}"`,
    ``,
    `Tables (${(objs.tables || []).length}) & Views (${(objs.views || []).length}):`,
  ];
  for (const t of objs.tables || []) {
    const meta = [t.comment || "", t.rows !== null && t.rows !== undefined ? `≈${Number(t.rows).toLocaleString()} rows` : ""]
      .filter(Boolean)
      .join(", ");
    lines.push(`- ${t.name}${meta ? ` (${meta})` : ""}`);
  }
  for (const v of objs.views || []) {
    lines.push(`- [VIEW] ${v.name}${v.comment ? ` (${v.comment})` : ""}`);
  }
  lines.push("");
  lines.push("Tip: call `db_describe_table` to inspect full columns/indexes before writing complex SQL, and `db_query` for readonly SELECT queries.");
  return lines.join("\n");
}

function buildTableDetailText(session, dbName, detail) {
  const cfg = session.config || {};
  const badge = envBadgeFor(cfg).text;
  const lines = [
    `# Table: ${cfg.name || cfg.id} / ${dbName || "default"} . ${detail.name}`,
    `Dialect: ${session.version || dbTypeLabel(session.type)} · Env: ${badge} · connId: "${cfg.id}"`,
  ];
  if (detail.comment) lines.push(`Comment: ${detail.comment}`);
  lines.push("");
  lines.push("## Columns");
  for (const c of detail.cols || []) {
    const flags = [c.pk ? "PK" : "", c.ai ? "AI" : "", c.nn ? "NOT NULL" : "NULL", c.uq ? "UNIQUE" : ""]
      .filter(Boolean)
      .join(" ");
    lines.push(`- ${c.name}: ${c.type}${flags ? ` [${flags}]` : ""}${c.comment ? ` — ${c.comment}` : ""}`);
  }
  if (Array.isArray(detail.indexes) && detail.indexes.length > 0) {
    lines.push("");
    lines.push("## Indexes");
    for (const ix of detail.indexes) {
      lines.push(`- ${ix.name}${ix.unique ? " (UNIQUE)" : ""}: (${ix.columns})`);
    }
  }
  if (detail.ddl) {
    lines.push("");
    lines.push("## DDL");
    lines.push("```sql");
    lines.push(detail.ddl);
    lines.push("```");
  }
  return lines.join("\n");
}

function parseMentionItemId(itemId) {
  const s = String(itemId || "");
  const m = /^conn:([^/]+)(?:\/db:([^/]+))?(?:\/table:(.+))?$/.exec(s);
  if (!m) return null;
  return {
    connId: decodeURIComponent(m[1]),
    db: m[2] ? decodeURIComponent(m[2]) : undefined,
    table: m[3] ? decodeURIComponent(m[3]) : undefined,
  };
}

function formatAiRowsTable(columns, rows, maxPreviewRows = 50) {
  const slice = rows.slice(0, maxPreviewRows);
  const out = {
    columns,
    rowCount: rows.length,
    shownRows: slice.length,
    rows: slice,
  };
  return JSON.stringify(out, null, 2);
}

function resolveAiShareRows(settings, connConfig) {
  const policy = String(settings?.aiDataPolicy || "auto");
  if (policy === "schema-only") return false;
  if (policy === "allow-results") return true;
  // auto: protect prod connections by default
  return connConfig?.env !== "prod";
}

/* ── Helper utilities ── */

function qIdent(type, name) {
  const s = String(name ?? "");
  if (type === "mysql") return "`" + s.replace(/`/g, "``") + "`";
  return '"' + s.replace(/"/g, '""') + '"';
}

function stripLeadingComments(sql) {
  let s = String(sql || "");
  while (true) {
    const trimmed = s.trimStart();
    if (trimmed.startsWith("--")) {
      const nl = trimmed.indexOf("\n");
      s = nl === -1 ? "" : trimmed.slice(nl + 1);
    } else if (trimmed.startsWith("/*")) {
      const end = trimmed.indexOf("*/");
      s = end === -1 ? "" : trimmed.slice(end + 2);
    } else {
      return trimmed;
    }
  }
}

function isPureSelect(sql) {
  const clean = stripLeadingComments(sql).replace(/;+\s*$/, "");
  if (!clean) return false;
  if (!/^(SELECT|WITH)\b/i.test(clean)) return false;
  // Avoid wrapping multi-statement input
  if (clean.includes(";")) {
    const withoutStrings = clean.replace(/'(?:\\.|''|[^'\\])*'/g, "").replace(/"(?:\\.|""|[^"\\])*"/g, "");
    if (withoutStrings.includes(";")) return false;
  }
  return true;
}

function hasExplicitLimit(sql) {
  const withoutStrings = String(sql || "")
    .replace(/'(?:\\.|''|[^'\\])*'/g, "")
    .replace(/--[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  return /\b(LIMIT|FETCH\s+FIRST|FETCH\s+NEXT|FOR\s+UPDATE|LOCK\s+IN\s+SHARE\s+MODE)\b/i.test(withoutStrings);
}

function applyAutoLimit(sql, maxRows) {
  const clean = String(sql || "").trim().replace(/;+\s*$/, "");
  if (!isPureSelect(clean) || hasExplicitLimit(clean)) {
    return { sql: String(sql || "").trim(), applied: false };
  }
  return { sql: `${clean} LIMIT ${Math.max(1, Number(maxRows) || 100)}`, applied: true };
}

function serializeValue(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === "bigint") return val.toString();
  if (typeof val === "boolean") return val ? 1 : 0;
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) return String(val);
    const pad = (n) => String(n).padStart(2, "0");
    return `${val.getFullYear()}-${pad(val.getMonth() + 1)}-${pad(val.getDate())} ${pad(val.getHours())}:${pad(val.getMinutes())}:${pad(val.getSeconds())}`;
  }
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(val)) {
    if (val.length > 512) return `<BLOB ${val.length} bytes>`;
    return `0x${val.toString("hex")}`;
  }
  if (val instanceof Uint8Array) {
    if (val.length > 512) return `<BLOB ${val.length} bytes>`;
    return `0x${Array.from(val).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
  if (typeof val === "object") {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  return val;
}

function formatPgType(oid) {
  const map = {
    16: "boolean",
    20: "bigint",
    21: "smallint",
    23: "integer",
    25: "text",
    114: "json",
    700: "real",
    701: "double",
    1042: "char",
    1043: "varchar",
    1082: "date",
    1083: "time",
    1114: "timestamp",
    1184: "timestamptz",
    1700: "numeric",
    2950: "uuid",
    3802: "jsonb",
  };
  return map[oid] || "text";
}

function formatMysqlType(typeNum) {
  const map = {
    0: "decimal",
    1: "tinyint",
    2: "smallint",
    3: "int",
    4: "float",
    5: "double",
    7: "timestamp",
    8: "bigint",
    9: "mediumint",
    10: "date",
    11: "time",
    12: "datetime",
    13: "year",
    15: "varchar",
    16: "bit",
    245: "json",
    246: "decimal",
    249: "tinytext",
    250: "mediumtext",
    251: "longtext",
    252: "text",
    253: "varchar",
    254: "char",
  };
  return map[typeNum] || "value";
}

function guessValueType(val) {
  if (val === null || val === undefined) return "null";
  if (typeof val === "number" || typeof val === "bigint") return "number";
  if (typeof val === "string") {
    if ((val.startsWith("{") && val.endsWith("}")) || (val.startsWith("[") && val.endsWith("]"))) {
      try {
        JSON.parse(val);
        return "json";
      } catch {}
    }
    return "text";
  }
  return typeof val;
}

function normalizeError(err) {
  if (!err) return "未知数据库错误";
  const code = err.code ? `[${err.code}] ` : "";
  const msg = err.sqlMessage || err.message || String(err);
  return `${code}${msg}`;
}

async function resolveSettings(bridge) {
  try {
    const res = await bridge.host.call("settings.get");
    return res?.values || {};
  } catch {
    return {};
  }
}

async function resolvePassword(bridge, config, passwordOverride) {
  if (passwordOverride !== undefined && passwordOverride !== null) {
    return String(passwordOverride);
  }
  if (config?.savePassword === false) {
    throw new Error("此连接设置为「不保存密码」，请先输入临时密码");
  }
  const settings = await resolveSettings(bridge);
  try {
    const map = JSON.parse(String(settings.connectionSecrets || "{}"));
    return map && typeof map[config.id] === "string" ? map[config.id] : "";
  } catch {
    return "";
  }
}

/* ── Driver: Open connection ── */

async function openRawConnection(config, password, dbOverride, opts = {}) {
  const type = config.type;
  const timeoutMs = Math.max(3000, Number(config.connectTimeoutMs) || 12000);

  if (type === "sqlite") {
    const { DatabaseSync } = await loadSqlite();
    const filePath = String(config.filePath || config.database || ":memory:").trim();
    if (!filePath) throw new Error("请填写 SQLite 数据库文件路径或 :memory:");
    const isReadOnly = Boolean(config.readonly) && !opts.forceWritable && filePath !== ":memory:";
    const client = new DatabaseSync(filePath, { readOnly: isReadOnly });
    const verRow = client.prepare("SELECT sqlite_version() AS v").get();
    return {
      type: "sqlite",
      client,
      version: `SQLite ${verRow?.v || "3"}`,
      currentDb: filePath === ":memory:" ? ":memory:" : filePath.split(/[\\/]/).pop() || "main",
      databases: [{ name: filePath === ":memory:" ? ":memory:" : filePath.split(/[\\/]/).pop() || "main", count: null }],
    };
  }

  if (type === "mysql") {
    const mysql = await loadMysql();
    const ssl = config.ssl ? { rejectUnauthorized: false } : undefined;
    const dbName = dbOverride !== undefined ? dbOverride : config.database || undefined;
    const client = await mysql.createConnection({
      host: config.host || "127.0.0.1",
      port: Number(config.port) || 3306,
      user: config.user || "root",
      password: password || "",
      database: dbName || undefined,
      ssl,
      connectTimeout: timeoutMs,
      multipleStatements: false,
      supportBigNumbers: true,
      bigNumberStrings: true,
      dateStrings: true,
    });
    const [[verRow]] = await client.query("SELECT VERSION() AS v, CONNECTION_ID() AS tid, DATABASE() AS db");
    const [dbRows] = await client.query("SHOW DATABASES");
    const databases = dbRows
      .map((r) => String(Object.values(r)[0] || ""))
      .filter(Boolean)
      .map((name) => ({ name, count: null }));
    const currentDb = verRow?.db || dbName || databases[0]?.name || "";
    return {
      type: "mysql",
      client,
      version: `MySQL ${verRow?.v || ""}`.trim(),
      threadId: verRow?.tid,
      currentDb,
      databases,
    };
  }

  if (type === "pg") {
    const { Client } = await loadPg();
    const ssl = config.ssl ? { rejectUnauthorized: false } : undefined;
    const client = new Client({
      host: config.host || "127.0.0.1",
      port: Number(config.port) || 5432,
      user: config.user || "postgres",
      password: password || "",
      database: config.database || "postgres",
      ssl,
      connectionTimeoutMillis: timeoutMs,
    });
    await client.connect();
    const verRes = await client.query("SHOW server_version");
    const pidRes = await client.query("SELECT pg_backend_pid() AS pid, current_schema() AS sch");
    const schRes = await client.query(
      `SELECT schema_name AS name FROM information_schema.schemata
       WHERE schema_name NOT LIKE 'pg_%' AND schema_name <> 'information_schema'
       ORDER BY CASE WHEN schema_name = 'public' THEN 0 ELSE 1 END, schema_name`
    );
    const databases = schRes.rows.map((r) => ({ name: r.name, count: null }));
    const currentDb = dbOverride || pidRes.rows[0]?.sch || databases[0]?.name || "public";
    return {
      type: "pg",
      client,
      version: `PostgreSQL ${verRes.rows[0]?.server_version || ""}`.trim(),
      backendPid: pidRes.rows[0]?.pid,
      currentDb,
      databases,
    };
  }

  if (type === "mssql") {
    throw new Error("SQL Server 驱动规划在 v2.0 版本支持，当前 v1.0 支持 MySQL / PostgreSQL / SQLite");
  }

  throw new Error(`不支持的数据库类型：${type}`);
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function forceDestroyClient(session) {
  try {
    if (session.type === "mysql") {
      session.client.destroy?.();
      session.client.stream?.destroy?.();
    } else if (session.type === "pg") {
      session.client.connection?.stream?.destroy?.();
    }
  } catch {
    // Ignore destroy errors
  }
}

async function closeSession(connId) {
  const s = sessions.get(connId);
  if (!s) return;
  sessions.delete(connId);
  if (lastActiveConnId === connId) {
    lastActiveConnId = sessions.keys().next().value || "";
  }
  for (const key of Array.from(objectsCache.keys())) {
    if (key.startsWith(`${connId}::`)) objectsCache.delete(key);
  }
  try {
    if (s.type === "sqlite") s.client.close();
    else if (s.type === "mysql" || s.type === "pg") {
      await withTimeout(Promise.resolve(s.client.end()), 1500);
    }
  } catch {
    forceDestroyClient(s);
  }
}

async function getSessionOrThrow(connId) {
  const s = sessions.get(connId);
  if (!s) throw new Error("当前连接尚未建立或已断开，请重新连接");
  return s;
}

/* ── Schema metadata inspection (preloads columns for instant autocomplete) ── */

async function listObjects(session, dbName) {
  const db = dbName || session.currentDb;

  if (session.type === "sqlite") {
    const items = session.client
      .prepare(
        `SELECT name, type, sql FROM sqlite_master
         WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
         ORDER BY type, name`
      )
      .all();

    const tables = [];
    const views = [];
    for (const it of items) {
      let cols = [];
      try {
        const info = session.client.prepare(`PRAGMA table_info(${qIdent("sqlite", it.name)})`).all();
        cols = info.map((c) => ({
          name: c.name,
          type: c.type || "TEXT",
          pk: c.pk > 0,
          nn: c.notnull === 1 || c.pk > 0,
          ai: c.pk > 0 && /integer/i.test(c.type || "") && /autoincrement/i.test(it.sql || ""),
          uq: false,
          def: c.dflt_value ?? null,
          comment: "",
        }));
      } catch {}
      let rows = null;
      if (it.type === "table") {
        try {
          const cnt = session.client.prepare(`SELECT COUNT(*) AS c FROM ${qIdent("sqlite", it.name)}`).get();
          rows = Number(cnt?.c ?? 0);
        } catch {}
      }
      const pk = cols.find((c) => c.pk)?.name || null;
      const entry = {
        name: it.name,
        type: it.type,
        comment: "",
        rows,
        engine: "SQLite",
        pk,
        cols,
      };
      if (it.type === "view") views.push(entry);
      else tables.push(entry);
    }
    return { db, tables, views };
  }

  if (session.type === "mysql") {
    const targetDb = db || session.currentDb;
    const [tblRows] = await session.client.query(
      `SELECT TABLE_NAME AS name, TABLE_TYPE AS ttype, TABLE_COMMENT AS comment,
              TABLE_ROWS AS est_rows, ENGINE AS engine
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ?
       ORDER BY TABLE_TYPE, TABLE_NAME`,
      [targetDb]
    );

    const [colRows] = await session.client.query(
      `SELECT TABLE_NAME AS tname, COLUMN_NAME AS cname, COLUMN_TYPE AS ctype,
              IS_NULLABLE AS is_null, COLUMN_KEY AS ckey, COLUMN_DEFAULT AS cdef,
              EXTRA AS extra, COLUMN_COMMENT AS comment
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ?
       ORDER BY TABLE_NAME, ORDINAL_POSITION`,
      [targetDb]
    );

    const colMap = new Map();
    for (const c of colRows) {
      if (!colMap.has(c.tname)) colMap.set(c.tname, []);
      colMap.get(c.tname).push({
        name: c.cname,
        type: c.ctype || "",
        pk: c.ckey === "PRI",
        nn: c.is_null === "NO",
        ai: /auto_increment/i.test(c.extra || ""),
        uq: c.ckey === "UNI",
        def: c.cdef ?? null,
        comment: c.comment || "",
      });
    }

    const tables = [];
    const views = [];
    for (const r of tblRows) {
      const cols = colMap.get(r.name) || [];
      const pk = cols.find((c) => c.pk)?.name || null;
      const isView = /VIEW/i.test(r.ttype || "");
      const entry = {
        name: r.name,
        type: isView ? "view" : "table",
        comment: r.comment || "",
        rows: r.est_rows !== null && r.est_rows !== undefined ? Number(r.est_rows) : null,
        engine: r.engine || (isView ? "VIEW" : "InnoDB"),
        pk,
        cols,
      };
      if (isView) views.push(entry);
      else tables.push(entry);
    }
    return { db: targetDb, tables, views };
  }

  if (session.type === "pg") {
    const schema = db || session.currentDb || "public";
    const tblRes = await session.client.query(
      `SELECT c.relname AS name,
              CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END AS type,
              GREATEST(0, c.reltuples)::bigint AS est_rows,
              COALESCE(obj_description(c.oid, 'pg_class'), '') AS comment
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm')
       ORDER BY c.relkind, c.relname`,
      [schema]
    );

    const colRes = await session.client.query(
      `SELECT a.attrelid::regclass::text AS tname_raw,
              c.relname AS tname,
              a.attname AS cname,
              pg_catalog.format_type(a.atttypid, a.atttypmod) AS ctype,
              a.attnotnull AS nn,
              COALESCE(pg_get_expr(d.adbin, d.adrelid), '') AS cdef,
              COALESCE(col_description(a.attrelid, a.attnum), '') AS comment,
              EXISTS (
                SELECT 1 FROM pg_constraint con
                WHERE con.conrelid = a.attrelid AND con.contype = 'p' AND a.attnum = ANY(con.conkey)
              ) AS is_pk,
              EXISTS (
                SELECT 1 FROM pg_constraint con
                WHERE con.conrelid = a.attrelid AND con.contype = 'u' AND a.attnum = ANY(con.conkey)
              ) AS is_uq
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
       WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm')
         AND a.attnum > 0 AND NOT a.attisdropped
       ORDER BY c.relname, a.attnum`,
      [schema]
    );

    const colMap = new Map();
    for (const c of colRes.rows) {
      if (!colMap.has(c.tname)) colMap.set(c.tname, []);
      colMap.get(c.tname).push({
        name: c.cname,
        type: c.ctype || "",
        pk: Boolean(c.is_pk),
        nn: Boolean(c.nn),
        ai: /nextval\(/i.test(c.cdef || ""),
        uq: Boolean(c.is_uq),
        def: c.cdef || null,
        comment: c.comment || "",
      });
    }

    const tables = [];
    const views = [];
    for (const r of tblRes.rows) {
      const cols = colMap.get(r.name) || [];
      const pk = cols.find((c) => c.pk)?.name || null;
      const entry = {
        name: r.name,
        type: r.type,
        comment: r.comment || "",
        rows: Number(r.est_rows || 0),
        engine: r.type === "view" ? "VIEW" : "PostgreSQL",
        pk,
        cols,
      };
      if (r.type === "view") views.push(entry);
      else tables.push(entry);
    }
    return { db: schema, tables, views };
  }

  return { db, tables: [], views: [] };
}

async function describeTable(session, dbName, tableName) {
  const db = dbName || session.currentDb;
  const objs = await listObjects(session, db);
  const found = [...objs.tables, ...objs.views].find((t) => t.name === tableName);
  if (!found) throw new Error(`找不到表或视图：${tableName}`);

  let indexes = [];
  let ddl = "";
  let charset = "";

  if (session.type === "sqlite") {
    const masterRow = session.client
      .prepare("SELECT sql FROM sqlite_master WHERE name = ? AND type IN ('table','view')")
      .get(tableName);
    ddl = masterRow?.sql || "";
    try {
      const idxList = session.client.prepare(`PRAGMA index_list(${qIdent("sqlite", tableName)})`).all();
      for (const ix of idxList) {
        const idxCols = session.client.prepare(`PRAGMA index_info(${qIdent("sqlite", ix.name)})`).all();
        indexes.push({
          name: ix.name,
          unique: Boolean(ix.unique),
          type: "BTREE",
          columns: idxCols.map((c) => c.name).join(", "),
        });
      }
    } catch {}
    charset = "UTF-8";
  } else if (session.type === "mysql") {
    const fullName = db ? `${qIdent("mysql", db)}.${qIdent("mysql", tableName)}` : qIdent("mysql", tableName);
    try {
      const [idxRows] = await session.client.query(`SHOW INDEX FROM ${fullName}`);
      const grouped = new Map();
      for (const r of idxRows) {
        const key = r.Key_name;
        if (!grouped.has(key)) {
          grouped.set(key, {
            name: key,
            unique: Number(r.Non_unique) === 0,
            type: r.Index_type || "BTREE",
            cols: [],
          });
        }
        grouped.get(key).cols.push(r.Column_name);
      }
      indexes = Array.from(grouped.values()).map((g) => ({
        name: g.name,
        unique: g.unique,
        type: g.type,
        columns: g.cols.join(", "),
      }));
    } catch {}
    try {
      const [ddlRows] = await session.client.query(`SHOW CREATE TABLE ${fullName}`);
      const row = ddlRows[0] || {};
      ddl = row["Create Table"] || row["Create View"] || "";
      const m = ddl.match(/DEFAULT CHARSET=([A-Za-z0-9_]+)/i);
      charset = m ? m[1] : "utf8mb4";
    } catch {}
  } else if (session.type === "pg") {
    try {
      const ixRes = await session.client.query(
        `SELECT indexname AS name, indexdef AS def FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY indexname`,
        [db, tableName]
      );
      indexes = ixRes.rows.map((r) => ({
        name: r.name,
        unique: /UNIQUE INDEX/i.test(r.def || ""),
        type: "BTREE",
        columns: (r.def?.match(/\(([^)]+)\)/) || [])[1] || "",
      }));
    } catch {}
    ddl =
      `CREATE TABLE ${qIdent("pg", db)}.${qIdent("pg", tableName)} (\n` +
      found.cols
        .map(
          (c) =>
            `  ${qIdent("pg", c.name)} ${c.type}${c.nn ? " NOT NULL" : ""}${c.def ? ` DEFAULT ${c.def}` : ""}`
        )
        .join(",\n") +
      (found.pk ? `,\n  PRIMARY KEY (${qIdent("pg", found.pk)})` : "") +
      `\n);`;
    charset = "UTF8";
  }

  return {
    ...found,
    charset,
    indexes,
    ddl,
  };
}

/* ── Query execution with true cancel support ── */

async function execQuery(session, params, settings) {
  const queryId = String(params.queryId || `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const rawSql = String(params.sql || "").trim();
  if (!rawSql) throw new Error("SQL 不能为空");

  const useAutoLimit = params.autoLimit !== undefined ? Boolean(params.autoLimit) : settings.autoLimit !== false;
  const maxRows = Math.max(1, Math.min(5000, Number(params.maxRows || settings.defaultPageSize || 100)));
  const timeoutSec = Math.max(3, Math.min(300, Number(settings.queryTimeoutSec || 30)));

  const { sql: finalSql, applied: limitApplied } = useAutoLimit
    ? applyAutoLimit(rawSql, maxRows)
    : { sql: rawSql, applied: false };

  const startMs = Date.now();
  const handle = {
    cancelled: false,
    cancel: async () => {
      handle.cancelled = true;
      try {
        if (session.type === "mysql" && session.threadId) {
          const ctrl = await openRawConnection(session.config, session.password, session.currentDb);
          try {
            await ctrl.client.query(`KILL QUERY ${Number(session.threadId)}`);
          } finally {
            await ctrl.client.end();
          }
        } else if (session.type === "pg" && session.backendPid) {
          const ctrl = await openRawConnection(session.config, session.password, session.config.database);
          try {
            await ctrl.client.query("SELECT pg_cancel_backend($1)", [Number(session.backendPid)]);
          } finally {
            await ctrl.client.end();
          }
        }
      } catch {
        // Best-effort cancellation
      }
    },
  };
  activeQueries.set(queryId, handle);

  try {
    if (session.type === "sqlite") {
      const clean = stripLeadingComments(finalSql);
      const returnsRows = /^(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(clean);
      const stmt = session.client.prepare(finalSql);
      if (returnsRows) {
        const rawRows = stmt.all();
        const durationMs = Date.now() - startMs;
        const columns = rawRows.length > 0 ? Object.keys(rawRows[0]) : [];
        const rows = rawRows.map((r) => {
          const obj = {};
          for (const k of columns) obj[k] = serializeValue(r[k]);
          return obj;
        });
        const columnTypes = {};
        for (const k of columns) {
          const sample = rows.find((r) => r[k] !== null)?.[k];
          columnTypes[k] = guessValueType(sample);
        }
        return {
          queryId,
          executedSql: finalSql,
          limitApplied,
          columns,
          columnTypes,
          rows,
          rowCount: rows.length,
          affectedRows: null,
          durationMs,
        };
      } else {
        const info = stmt.run();
        return {
          queryId,
          executedSql: finalSql,
          limitApplied: false,
          columns: [],
          columnTypes: {},
          rows: [],
          rowCount: 0,
          affectedRows: Number(info.changes ?? 0),
          lastInsertRowid: info.lastInsertRowid !== undefined ? String(info.lastInsertRowid) : null,
          durationMs: Date.now() - startMs,
        };
      }
    }

    if (session.type === "mysql") {
      const targetDb = params.db || session.currentDb;
      if (targetDb && targetDb !== session.currentDb) {
        await session.client.changeUser({ database: targetDb });
        session.currentDb = targetDb;
      }
      const [res, fields] = await session.client.query({ sql: finalSql, timeout: timeoutSec * 1000 });
      const durationMs = Date.now() - startMs;
      if (Array.isArray(res)) {
        const columns = Array.isArray(fields) && fields.length > 0
          ? fields.map((f) => f.name)
          : res.length > 0
            ? Object.keys(res[0])
            : [];
        const columnTypes = {};
        if (Array.isArray(fields)) {
          for (const f of fields) columnTypes[f.name] = formatMysqlType(f.columnType);
        }
        const rows = res.map((r) => {
          const obj = {};
          for (const k of columns) obj[k] = serializeValue(r[k]);
          return obj;
        });
        return {
          queryId,
          executedSql: finalSql,
          limitApplied,
          columns,
          columnTypes,
          rows,
          rowCount: rows.length,
          affectedRows: null,
          durationMs,
        };
      } else {
        return {
          queryId,
          executedSql: finalSql,
          limitApplied: false,
          columns: [],
          columnTypes: {},
          rows: [],
          rowCount: 0,
          affectedRows: Number(res?.affectedRows ?? 0),
          insertId: res?.insertId ? String(res.insertId) : null,
          durationMs,
        };
      }
    }

    if (session.type === "pg") {
      const targetSchema = params.db || session.currentDb;
      if (targetSchema && targetSchema !== session.currentDb) {
        await session.client.query(`SET search_path TO ${qIdent("pg", targetSchema)}`);
        session.currentDb = targetSchema;
      }
      await session.client.query(`SET statement_timeout = ${timeoutSec * 1000}`);
      const res = await session.client.query(finalSql);
      const durationMs = Date.now() - startMs;
      const columns = Array.isArray(res.fields) ? res.fields.map((f) => f.name) : [];
      const columnTypes = {};
      if (Array.isArray(res.fields)) {
        for (const f of res.fields) columnTypes[f.name] = formatPgType(f.dataTypeID);
      }
      if (columns.length > 0) {
        const rows = (res.rows || []).map((r) => {
          const obj = {};
          for (const k of columns) obj[k] = serializeValue(r[k]);
          return obj;
        });
        return {
          queryId,
          executedSql: finalSql,
          limitApplied,
          columns,
          columnTypes,
          rows,
          rowCount: rows.length,
          affectedRows: null,
          durationMs,
        };
      }
      return {
        queryId,
        executedSql: finalSql,
        limitApplied: false,
        columns: [],
        columnTypes: {},
        rows: [],
        rowCount: 0,
        affectedRows: Number(res.rowCount ?? 0),
        durationMs,
      };
    }

    throw new Error(`不支持的数据库类型：${session.type}`);
  } catch (err) {
    if (handle.cancelled) {
      throw new Error("查询已被用户手动取消");
    }
    throw new Error(normalizeError(err));
  } finally {
    activeQueries.delete(queryId);
  }
}

/* ── Affected rows estimator for dangerous SQL ── */

async function estimateAffectedRows(session, sql, dbName) {
  const clean = stripLeadingComments(sql).trim().replace(/;+\s*$/, "");
  let countSql = null;

  const delMatch = clean.match(/^DELETE\s+FROM\s+((?:[`"\w]+\.)?[`"\w]+)(?:\s+WHERE\s+([\s\S]+))?$/i);
  if (delMatch) {
    const tbl = delMatch[1];
    const where = delMatch[2] ? ` WHERE ${delMatch[2].replace(/\bORDER\s+BY[\s\S]*$/i, "").replace(/\bLIMIT[\s\S]*$/i, "")}` : "";
    countSql = `SELECT COUNT(*) AS cnt FROM ${tbl}${where}`;
  }

  const updMatch = clean.match(/^UPDATE\s+((?:[`"\w]+\.)?[`"\w]+)\s+SET\s+[\s\S]+?(?:\s+WHERE\s+([\s\S]+))?$/i);
  if (!countSql && updMatch) {
    const tbl = updMatch[1];
    const where = updMatch[2] ? ` WHERE ${updMatch[2].replace(/\bORDER\s+BY[\s\S]*$/i, "").replace(/\bLIMIT[\s\S]*$/i, "")}` : "";
    countSql = `SELECT COUNT(*) AS cnt FROM ${tbl}${where}`;
  }

  if (!countSql) return { count: null, countSql: null };

  try {
    const res = await execQuery(session, { sql: countSql, db: dbName, autoLimit: false, maxRows: 1 }, {});
    const val = res.rows?.[0]?.cnt ?? res.rows?.[0]?.["COUNT(*)"] ?? null;
    return { count: val !== null ? Number(val) : null, countSql };
  } catch {
    return { count: null, countSql };
  }
}

/* ── Export helpers (CSV with UTF-8 BOM / JSON) ── */

function formatCsv(columns, rows) {
  const escape = (v) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  };
  const lines = [columns.map(escape).join(",")];
  for (const r of rows) {
    lines.push(columns.map((c) => escape(r[c])).join(","));
  }
  return "\uFEFF" + lines.join("\r\n");
}

function buildSchemaText(dbType, dbName, tables) {
  const lines = [`-- Database: ${dbName || "default"} (${dbType})`];
  for (const t of tables) {
    lines.push("");
    if (t.comment) lines.push(`-- ${t.name}: ${t.comment}`);
    const colLines = (t.cols || []).map((c) => {
      const flags = [
        c.pk ? "PK" : "",
        c.ai ? "AI" : "",
        c.nn ? "NOT NULL" : "NULL",
        c.uq ? "UNIQUE" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const cmt = c.comment ? ` -- ${c.comment}` : "";
      return `  ${c.name} ${c.type} ${flags}${cmt}`;
    });
    lines.push(`TABLE ${t.name} (\n${colLines.join(",\n")}\n);`);
  }
  return lines.join("\n");
}

/* ── Worker Entrypoint ── */

export async function activate(bridge) {
  activeBridge = bridge;
  bridge.log.info("DB Console worker activated");

  bridge.panels.handle("db.getActiveSessions", async () => {
    return getActiveSessionsPayload();
  });

  // Peek (not take): the proposal stays parked until the panel reports that the user confirmed or
  // dismissed it (`ui.clearProposeWrite`), so a frame that dies with the dialog open re-shows it.
  bridge.panels.handle("ui.peekProposeWrite", async () => {
    return { payload: pendingProposeWrite };
  });

  bridge.panels.handle("ui.clearProposeWrite", async () => {
    pendingProposeWrite = null;
    return { ok: true };
  });

  bridge.panels.handle("db.syncConnections", async (params) => {
    if (Array.isArray(params?.connections)) {
      savedConnectionsCache = params.connections;
    }
    return { ok: true, count: savedConnectionsCache.length };
  });

  bridge.panels.handle("db.test", async (params) => {
    const config = params?.config;
    if (!config?.type) throw new Error("连接配置不完整");
    const password = await resolvePassword(bridge, config, params?.passwordOverride);
    const t0 = Date.now();
    const raw = await openRawConnection(config, password, config.database);
    const latencyMs = Date.now() - t0;
    try {
      return {
        ok: true,
        version: raw.version,
        latencyMs,
        defaultDb: raw.currentDb,
      };
    } finally {
      try {
        if (raw.type === "sqlite") raw.client.close();
        else await raw.client.end();
      } catch {}
    }
  });

  bridge.panels.handle("db.connect", async (params) => {
    const config = params?.config;
    if (!config?.id || !config?.type) throw new Error("连接配置不完整");
    const existing = sessions.get(config.id);
    if (params?.reuseIfAlive && isSessionUsable(existing) && !params?.forceWritable) {
      existing.config = { ...existing.config, ...config };
      lastActiveConnId = config.id;
      const targetDb = params?.dbOverride || existing.currentDb || config.database;
      if (targetDb && targetDb !== existing.currentDb) {
        try {
          if (existing.type === "mysql") {
            await existing.client.changeUser({ database: targetDb });
            existing.currentDb = targetDb;
          } else if (existing.type === "pg" && targetSchemaValid(targetDb)) {
            await existing.client.query(`SET search_path TO ${qIdent("pg", targetDb)}`);
            existing.currentDb = targetDb;
          }
        } catch (err) {
          if (isConnectionLostError(err)) {
            existing.dead = true;
            await closeSession(config.id);
          }
        }
      }
      if (isSessionUsable(sessions.get(config.id))) {
        emitSessionChanged();
        return {
          ok: true,
          reused: true,
          connId: config.id,
          version: existing.version,
          latencyMs: 0,
          currentDb: existing.currentDb,
          databases: existing.databases,
        };
      }
    }
    await closeSession(config.id);
    const password = await resolvePassword(bridge, config, params?.passwordOverride);
    const t0 = Date.now();
    const raw = await openRawConnection(config, password, params?.dbOverride || config.database, {
      forceWritable: Boolean(params?.forceWritable),
    });
    const session = {
      ...raw,
      config,
      password,
      connectedAt: Date.now(),
      dead: false,
    };
    sessions.set(config.id, session);
    attachSessionLifecycle(config.id, session);
    lastActiveConnId = config.id;
    emitSessionChanged();
    return {
      ok: true,
      reused: false,
      connId: config.id,
      version: raw.version,
      latencyMs: Date.now() - t0,
      currentDb: raw.currentDb,
      databases: raw.databases,
    };
  });

  bridge.panels.handle("db.disconnect", async (params) => {
    const connId = String(params?.connId || "");
    if (connId) await closeSession(connId);
    emitSessionChanged();
    return { ok: true };
  });

  bridge.panels.handle("db.listObjects", async (params) => {
    const connId = String(params?.connId || "");
    const { session } = await ensureLiveSession(bridge, connId, {
      config: params?.config,
      dbOverride: params?.db,
      passwordOverride: params?.passwordOverride,
    });
    const prevDb = session.currentDb;
    const targetDb = params?.db || session.currentDb;
    if (session.type === "mysql" && targetDb && targetDb !== session.currentDb) {
      await session.client.changeUser({ database: targetDb });
      session.currentDb = targetDb;
    } else if (session.type === "pg" && targetSchemaValid(targetDb) && targetDb !== session.currentDb) {
      await session.client.query(`SET search_path TO ${qIdent("pg", targetDb)}`);
      session.currentDb = targetDb;
    }
    lastActiveConnId = connId;
    if (prevDb !== session.currentDb) emitSessionChanged();
    if (params?.useCache) {
      const hit = objectsCache.get(`${session.config.id}::${targetDb}`);
      if (hit && Date.now() - hit.updatedAt < CACHE_TTL_MS) {
        return { db: hit.db, tables: hit.tables, views: hit.views, cached: true };
      }
    }
    const objs = await listObjects(session, targetDb);
    cacheObjects(session.config.id, targetDb, objs);
    return objs;
  });

  bridge.panels.handle("db.describeTable", async (params) => {
    const { session } = await ensureLiveSession(bridge, String(params?.connId || ""), {
      config: params?.config,
      dbOverride: params?.db,
      passwordOverride: params?.passwordOverride,
    });
    return await describeTable(session, params?.db, String(params?.table || ""));
  });

  bridge.panels.handle("db.query", async (params) => {
    const connId = String(params?.connId || "");
    const settings = await resolveSettings(bridge);
    let { session, reconnected } = await ensureLiveSession(bridge, connId, {
      config: params?.config,
      dbOverride: params?.db,
      passwordOverride: params?.passwordOverride,
    });
    try {
      const res = await execQuery(session, params || {}, settings);
      return reconnected ? { ...res, reconnected: true } : res;
    } catch (err) {
      if (!isConnectionLostError(err)) throw err;
      session.dead = true;
      await closeSession(connId);
      emitSessionChanged();
      const canRetryRead = isReadOnlySql(params?.sql || "").ok;
      if (!canRetryRead) {
        throw new Error("数据库连接已中断（已自动清理失效会话）；为避免重复写入，请确认后重新执行");
      }
      const reopened = await ensureLiveSession(bridge, connId, {
        config: params?.config || session.config,
        dbOverride: params?.db || session.currentDb,
        passwordOverride: params?.passwordOverride ?? session.password,
      });
      const res = await execQuery(reopened.session, params || {}, settings);
      return { ...res, reconnected: true };
    }
  });

  bridge.panels.handle("db.estimateAffected", async (params) => {
    const { session } = await ensureLiveSession(bridge, String(params?.connId || ""), {
      config: params?.config,
      dbOverride: params?.db,
      passwordOverride: params?.passwordOverride,
    });
    return await estimateAffectedRows(session, String(params?.sql || ""), params?.db);
  });

  bridge.panels.handle("db.cancel", async (params) => {
    const queryId = String(params?.queryId || "");
    const h = activeQueries.get(queryId);
    if (h) {
      await h.cancel();
      return { ok: true, cancelled: true };
    }
    return { ok: true, cancelled: false };
  });

  bridge.panels.handle("db.export", async (params) => {
    const format = params?.format === "json" ? "json" : "csv";
    const columns = Array.isArray(params?.columns) ? params.columns : [];
    const rows = Array.isArray(params?.rows) ? params.rows : [];
    if (format === "json") {
      return {
        mime: "application/json;charset=utf-8",
        ext: "json",
        content: JSON.stringify(rows, null, 2),
      };
    }
    return {
      mime: "text/csv;charset=utf-8",
      ext: "csv",
      content: formatCsv(columns, rows),
    };
  });

  bridge.panels.handle("db.buildSchemaText", async (params) => {
    const { session } = await ensureLiveSession(bridge, String(params?.connId || ""), {
      config: params?.config,
      dbOverride: params?.db,
      passwordOverride: params?.passwordOverride,
    });
    const dbName = params?.db || session.currentDb;
    const objs = await listObjects(session, dbName);
    cacheObjects(session.config.id, dbName, objs);
    const wanted = Array.isArray(params?.tables) && params.tables.length > 0
      ? new Set(params.tables)
      : null;
    const selected = [...objs.tables, ...objs.views].filter((t) => !wanted || wanted.has(t.name));
    return { text: buildSchemaText(session.type, dbName, selected), count: selected.length };
  });

  /* ── Host AI integration (pluginApi 1.1: chat:mention + chat:tools + panels.reveal) ── */

  if (bridge.mentions && typeof bridge.mentions.register === "function") {
    bridge.mentions.register("db", {
      async search(query, opts) {
        const limit = Math.min(Math.max(Number(opts?.limit) || 20, 1), 50);
        const q = String(query || "").trim().toLowerCase();
        const conns = await loadSavedConnections(bridge);
        const out = [];

        // 1. Saved connections
        for (const c of conns) {
          if (!c?.id) continue;
          const live = sessions.get(c.id);
          const dbName = live?.currentDb || c.database || "";
          const hay = `${c.name || ""} ${c.id} ${c.type || ""} ${dbName} ${c.host || ""}`.toLowerCase();
          if (!q || hay.includes(q)) {
            out.push({
              id: `conn:${encodeURIComponent(c.id)}${dbName ? `/db:${encodeURIComponent(dbName)}` : ""}`,
              label: dbName ? `${c.name || c.id}/${dbName}` : (c.name || c.id),
              detail: `${dbTypeLabel(c.type)}${live ? " · 已连接" : " · 点击引用自动连接"}${c.host ? ` · ${c.host}` : ""}`,
              group: "连接",
              icon: "database",
              badge: envBadgeFor(c),
            });
            if (out.length >= limit) return out;
          }
        }

        // 2. Active session databases (when different from default)
        for (const [connId, session] of sessions.entries()) {
          const cfg = session.config || {};
          for (const d of session.databases || []) {
            if (!d?.name) continue;
            const hay = `${cfg.name || ""} ${connId} ${d.name}`.toLowerCase();
            if (q && !hay.includes(q)) continue;
            const itemId = `conn:${encodeURIComponent(connId)}/db:${encodeURIComponent(d.name)}`;
            if (out.some((x) => x.id === itemId)) continue;
            out.push({
              id: itemId,
              label: `${cfg.name || connId}/${d.name}`,
              detail: `${session.version || dbTypeLabel(session.type)} · 数据库目录`,
              group: "数据库",
              icon: "database",
              badge: envBadgeFor(cfg),
            });
            if (out.length >= limit) return out;
          }
        }

        // 3. Cached tables & views from connected sessions (match name & Chinese comment!)
        for (const [connId, session] of sessions.entries()) {
          const cfg = session.config || {};
          let objs = objectsCache.get(`${connId}::${session.currentDb}`);
          if (!objs && !opts?.signal?.aborted) {
            try {
              objs = await getCachedObjects(session, session.currentDb);
            } catch {}
          }
          if (!objs) continue;
          const allObjs = [
            ...(objs.tables || []).map((t) => ({ ...t, isView: false })),
            ...(objs.views || []).map((v) => ({ ...v, isView: true })),
          ];
          for (const t of allObjs) {
            const hay = `${t.name} ${t.comment || ""} ${cfg.name || ""} ${objs.db || ""}`.toLowerCase();
            if (q && !hay.includes(q)) continue;
            out.push({
              id: `conn:${encodeURIComponent(connId)}/db:${encodeURIComponent(objs.db || "")}/table:${encodeURIComponent(t.name)}`,
              label: `${t.name}`,
              detail: [
                `${cfg.name || connId}/${objs.db || ""}`,
                t.isView ? "视图" : "表",
                t.comment || "",
                t.rows !== null && t.rows !== undefined ? `≈${Number(t.rows).toLocaleString()}行` : "",
              ]
                .filter(Boolean)
                .join(" · "),
              group: t.isView ? "视图" : "数据表",
              icon: "table",
              badge: envBadgeFor(cfg),
            });
            if (out.length >= limit) return out;
          }
        }

        return out;
      },

      async resolve(itemId) {
        const parsed = parseMentionItemId(itemId);
        if (!parsed) throw new Error(`无效的 @db 引用标识：${itemId}`);
        const session = await ensureSessionForAi(bridge, parsed.connId, parsed.db);
        const dbName = parsed.db || session.currentDb;
        if (parsed.table) {
          const detail = await describeTable(session, dbName, parsed.table);
          return {
            contextText: buildTableDetailText(session, dbName, detail),
            summary: `${session.config.name || parsed.connId}/${dbName}.${parsed.table}`,
            suggestedTools: ["db_list_connections", "db_describe_table", "db_query", "db_propose_write"],
          };
        }
        const objs = await getCachedObjects(session, dbName);
        return {
          contextText: buildCompactCatalogText(session, dbName, objs),
          summary: `${session.config.name || parsed.connId}/${dbName} (${(objs.tables || []).length} tables)`,
          suggestedTools: ["db_list_connections", "db_list_tables", "db_describe_table", "db_query"],
        };
      },
    });
  }

  if (bridge.tools && typeof bridge.tools.register === "function") {
    bridge.tools.register(
      {
        name: "db_list_connections",
        description:
          "List all saved and currently connected database connections (returns exact connId, name, type, currentDb, databases, env, readonly, connected). Call this first if you do not have the exact connId.",
        inputSchema: {
          type: "object",
          properties: {},
        },
        riskLevel: "readonly",
        activation: "on-mention",
      },
      async () => {
        try {
          const list = await loadConnectionListSummary(bridge);
          if (list.length === 0) {
            return { content: "当前没有已保存或已连接的数据库，请先在数据库工作台创建连接。" };
          }
          return { content: JSON.stringify(list, null, 2) };
        } catch (err) {
          return { content: normalizeError(err), isError: true };
        }
      },
    );

    bridge.tools.register(
      {
        name: "db_list_tables",
        description:
          "List tables and views (with comments and approximate row counts) for a saved database connection. Readonly metadata call.",
        inputSchema: {
          type: "object",
          properties: {
            connId: { type: "string", description: "Saved connection id (from @db context)" },
            db: { type: "string", description: "Optional database/schema name" },
            keyword: { type: "string", description: "Optional filter keyword matching table name or comment" },
          },
          required: ["connId"],
        },
        riskLevel: "readonly",
        activation: "on-mention",
      },
      async (args) => {
        try {
          const session = await ensureSessionForAi(bridge, String(args.connId || ""), args.db ? String(args.db) : undefined);
          const dbName = args.db ? String(args.db) : session.currentDb;
          const objs = await getCachedObjects(session, dbName);
          const kw = String(args.keyword || "").trim().toLowerCase();
          const filtered = {
            tables: (objs.tables || []).filter(
              (t) => !kw || `${t.name} ${t.comment || ""}`.toLowerCase().includes(kw),
            ),
            views: (objs.views || []).filter(
              (v) => !kw || `${v.name} ${v.comment || ""}`.toLowerCase().includes(kw),
            ),
          };
          return { content: buildCompactCatalogText(session, dbName, filtered) };
        } catch (err) {
          return { content: normalizeError(err), isError: true };
        }
      },
    );

    bridge.tools.register(
      {
        name: "db_describe_table",
        description:
          "Inspect full column definitions, primary/unique constraints, comments, indexes, and DDL for one table or view. Readonly metadata call.",
        inputSchema: {
          type: "object",
          properties: {
            connId: { type: "string", description: "Saved connection id" },
            db: { type: "string", description: "Optional database/schema name" },
            table: { type: "string", description: "Table or view name" },
          },
          required: ["connId", "table"],
        },
        riskLevel: "readonly",
        activation: "on-mention",
      },
      async (args) => {
        try {
          const session = await ensureSessionForAi(bridge, String(args.connId || ""), args.db ? String(args.db) : undefined);
          const dbName = args.db ? String(args.db) : session.currentDb;
          const detail = await describeTable(session, dbName, String(args.table || ""));
          return { content: buildTableDetailText(session, dbName, detail) };
        } catch (err) {
          return { content: normalizeError(err), isError: true };
        }
      },
    );

    bridge.tools.register(
      {
        name: "db_query",
        description:
          "Execute a SINGLE readonly SQL query (SELECT/WITH/SHOW/EXPLAIN/DESCRIBE/read-only PRAGMA). Mutations and multi-statements are strictly blocked. Results are automatically synced to the DB Console workbench. Use db_propose_write for INSERT/UPDATE/DELETE/DDL.",
        inputSchema: {
          type: "object",
          properties: {
            connId: { type: "string", description: "Saved connection id" },
            db: { type: "string", description: "Optional database/schema name" },
            sql: { type: "string", description: "Single readonly SQL statement" },
            maxRows: { type: "number", description: "Optional row cap (default 100, max 500)" },
          },
          required: ["connId", "sql"],
        },
        riskLevel: "readonly",
        activation: "on-mention",
      },
      async (args, ctx) => {
        const sql = String(args.sql || "").trim();
        const check = isReadOnlySql(sql);
        if (!check.ok) {
          return { content: check.reason, isError: true };
        }
        const queryId = `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const onAbort = () => {
          const h = activeQueries.get(queryId);
          if (h) void h.cancel();
        };
        ctx?.signal?.addEventListener?.("abort", onAbort, { once: true });
        try {
          const session = await ensureSessionForAi(bridge, String(args.connId || ""), args.db ? String(args.db) : undefined);
          const settings = await resolveSettings(bridge);
          const dbName = args.db ? String(args.db) : session.currentDb;
          const maxRows = Math.max(1, Math.min(500, Number(args.maxRows) || 100));
          const aiSettings = {
            ...settings,
            autoLimit: true,
            defaultPageSize: maxRows,
            queryTimeoutSec: Math.min(Number(settings.queryTimeoutSec) || 15, 30),
          };
          const res = await execQuery(session, { queryId, sql, db: dbName, autoLimit: true, maxRows }, aiSettings);

          // Always sync query + result grid to the DB Console panel UI
          bridge.panels.emit("ai.queryResult", {
            connId: session.config.id,
            connName: session.config.name || session.config.id,
            db: dbName,
            sql: res.executedSql,
            columns: res.columns,
            columnTypes: res.columnTypes,
            rows: res.rows,
            rowCount: res.rowCount,
            durationMs: res.durationMs,
            limitApplied: res.limitApplied,
          });

          const shareRows = resolveAiShareRows(settings, session.config);
          if (!shareRows) {
            return {
              content:
                `Query succeeded in ${res.durationMs} ms (${res.rowCount} rows).\n` +
                `Columns: ${res.columns.map((c) => `${c} (${res.columnTypes?.[c] || "value"})`).join(", ") || "(none)"}\n` +
                `[Privacy mode: schema-only] Actual row data was NOT sent to the AI model, but is now displayed in the DB Console panel for the user to inspect.`,
            };
          }
          return {
            content:
              `Executed (${res.durationMs} ms, ${res.rowCount} rows${res.limitApplied ? `, auto LIMIT ${maxRows}` : ""}):\n` +
              `\`\`\`sql\n${res.executedSql}\n\`\`\`\n` +
              formatAiRowsTable(res.columns, res.rows, 50),
          };
        } catch (err) {
          return { content: normalizeError(err), isError: true };
        } finally {
          ctx?.signal?.removeEventListener?.("abort", onAbort);
        }
      },
    );

    bridge.tools.register(
      {
        name: "db_propose_write",
        description:
          "Propose a write/mutating SQL statement (INSERT/UPDATE/DELETE/DDL) for HUMAN confirmation. This tool NEVER executes the SQL directly — it opens the DB Console panel with the dangerous-operation confirmation modal (estimated affected rows + manual verb unlock).",
        inputSchema: {
          type: "object",
          properties: {
            connId: { type: "string", description: "Saved connection id" },
            db: { type: "string", description: "Optional database/schema name" },
            sql: { type: "string", description: "Proposed write SQL statement" },
            reason: { type: "string", description: "Brief explanation shown to the user before confirming" },
          },
          required: ["connId", "sql"],
        },
        riskLevel: "write",
        activation: "on-mention",
      },
      async (args) => {
        try {
          const sql = String(args.sql || "").trim();
          if (!sql) return { content: "Proposed SQL cannot be empty", isError: true };
          const session = await ensureSessionForAi(bridge, String(args.connId || ""), args.db ? String(args.db) : undefined);
          const dbName = args.db ? String(args.db) : session.currentDb;
          const est = await estimateAffectedRows(session, sql, dbName);
          const reason = String(args.reason || "").trim();

          // Park the proposal before revealing: moving the panel into a main tab remounts its
          // webview, so the emit below may only reach the frame that is being torn down.
          const proposal = {
            connId: session.config.id,
            connName: session.config.name || session.config.id,
            db: dbName,
            sql,
            reason,
            estimatedRows: est.count,
          };
          pendingProposeWrite = proposal;
          await bridge.panels.reveal("dbconsole", { placement: "mainTab" });
          bridge.panels.emit("ai.proposeWrite", proposal);

          return {
            content:
              `已推送至数据库工作台等待用户人工确认（未直接执行）。` +
              (est.count !== null ? `预计影响 ${est.count} 行。` : "") +
              `请在打开的确认弹窗中输入对应操作动词解锁执行。`,
          };
        } catch (err) {
          return { content: normalizeError(err), isError: true };
        }
      },
    );
  }

  bridge.onDispose(async () => {
    activeBridge = null;
    lastActiveConnId = "";
    pendingProposeWrite = null;
    const running = Array.from(activeQueries.values());
    activeQueries.clear();
    await Promise.allSettled(running.map((h) => withTimeout(Promise.resolve(h.cancel?.()), 800)));
    const ids = Array.from(sessions.keys());
    await Promise.allSettled(ids.map((id) => closeSession(id)));
    objectsCache.clear();
  });
}

function targetSchemaValid(name) {
  return typeof name === "string" && name.trim().length > 0;
}
