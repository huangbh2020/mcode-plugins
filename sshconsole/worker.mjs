/**
 * Mcode SSH Console — Trusted Worker
 *
 * Owns every SSH / SFTP / exec I/O for the plugin inside Mcode's isolated Node utilityProcess.
 *
 * Credentials are decrypted from host-encrypted `settings.connectionSecrets` (safeStorage) only in
 * memory, or supplied per-connection via `passwordOverride` / `passphraseOverride` /
 * `privateKeyOverride` params (never written to plain storage). Private keys that live in a local
 * file are read directly from disk and never stored by the plugin.
 */
import { Client, parseKey } from "./drivers/ssh2.mjs";
import { createHash } from "node:crypto";
import { access as fsAccess, lstat as fsLstat, mkdir as fsMkdir, open as fsOpen, readdir as fsReaddir, readFile, rename as fsRename, rm as fsRm, stat as fsStat, writeFile as fsWriteFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join, basename, dirname, resolve as resolveLocalPath, sep as pathSep, parse as parsePath, extname } from "node:path";

/* ── Constants ── */
const WORKER_BOOT_ID = `boot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
/** Per-shell ring buffer so a remounted panel can repaint the last screen(s). */
const RING_BYTES = 192 * 1024;
/** Coalesce shell output chunks before emitting to panels (IPC budget). */
const SHELL_FLUSH_MS = 16;
const HISTORY_SHARDS = 8;
const HISTORY_PER_SHARD = 50;
const KEY_PROFILES = "profiles.meta";
const KEY_KNOWN_HOSTS = "ssh:knownHosts";
const KEY_HISTORY_META = "history:meta";
const historyShardKey = (i) => `history:shard:${i}`;
const MAX_EXEC_OUT = 64 * 1024;
const MAX_EXEC_ERR = 16 * 1024;
const DL_CHUNK = 128 * 1024;
const DL_WINDOW = 8;
const ENVS = new Set(["prod", "stage", "test", "local"]);
const AUTH_TYPES = new Set(["password", "key", "agent", "kbd"]);
const AI_POLICIES = new Set(["disabled", "readonly", "ask"]);
const DEFAULT_PORT = 22;
/**
 * Session lifecycle: switching to another host tab may unmount or throttle the plugin webview for
 * minutes at a time, so live SSH sessions and PTY shells stay alive for the worker's lifetime
 * (until the user explicitly disconnects or the host disposes/recycles the worker).
 */

const FACTS_CMD =
  "echo __MCODE_FACTS__; ( . /etc/os-release 2>/dev/null && echo \"os=$PRETTY_NAME\" ); " +
  "echo \"kernel=$(uname -sr)\"; echo \"arch=$(uname -m)\"; echo \"cpu=$(nproc 2>/dev/null)\"; " +
  "awk '/MemTotal/{printf \"mem=%.0fMB\\n\", $2/1024}' /proc/meminfo 2>/dev/null; " +
  "echo \"uptime=$(uptime -p 2>/dev/null)\"; echo \"shell=$SHELL\"; echo \"hostname=$(hostname)\"; echo \"user=$(whoami)\"";

/* ── Runtime state ── */
let activeBridge = null;
/** @type {Map<string, Session>} profileId -> live SSH session */
const sessions = new Map();
/** @type {Map<string, Promise<any>>} profileId -> in-flight connect (dedupes concurrent callers) */
const connecting = new Map();
/** @type {Map<string, ShellStream>} streamId -> interactive shell channel */
const shells = new Map();
/** @type {Map<string, { profileId: string, cancel: () => void }>} execId -> running exec */
const execs = new Map();
/** @type {Map<string, Transfer>} transferId -> upload / download */
const transfers = new Map();
/** Host keys awaiting the user's trust decision, keyed by profileId. */
const pendingHostKeys = new Map();
/** Keyboard-interactive prompts awaiting a UI answer, keyed by profileId. */
const pendingKbd = new Map();
let lastPanelAt = 0;
let profilesCache = null;
let knownHostsCache = null;
let historyShardsCache = null;
let historyHead = 0;
let historyList = null; // newest-first merged view

function log(level, msg) {
  try {
    activeBridge?.log?.[level]?.(msg);
  } catch {
    /* ignore logging failures */
  }
}

function emit(event, payload) {
  try {
    activeBridge?.panels?.emit?.(event, payload);
  } catch {
    /* no panel attached */
  }
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

class SshConsoleError extends Error {
  /** `message` carries the code prefix so panels can branch on it after the host forwards the rejection. */
  constructor(code, message, extra) {
    super(`${code}: ${message}`);
    this.name = "SshConsoleError";
    this.code = code;
    if (extra) Object.assign(this, extra);
  }
}

function fmtSize(n) {
  n = Number(n) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function expandHome(p) {
  if (!p) return p;
  if (p === "~") return homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(homedir(), p.slice(2));
  return p;
}

/** Human readable error text (ssh2 error levels mapped to actionable hints). */
function normalizeError(err) {
  if (!err) return "未知错误";
  if (err instanceof SshConsoleError) return err.message;
  const level = String(err.level || "");
  const msg = String(err.message || err);
  if (level === "client-authentication") return `AUTH_FAILED: 认证失败（用户名/密码/私钥不匹配，或服务器不允许该认证方式：${msg}）`;
  if (level === "client-timeout") return `TIMEOUT: 连接超时（${msg}）`;
  if (level === "client-dns") return `DNS_FAILED: 域名解析失败（${msg}）`;
  if (level === "client-socket" || /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT/.test(msg)) return `CONNECT_FAILED: 无法连接到服务器（网络/防火墙/端口：${msg}）`;
  if (/Host denied|hostVerifier|host key/i.test(msg)) return "HOSTKEY_DENIED: 服务器指纹校验未通过";
  if (/No supported authentication methods/i.test(msg)) return `AUTH_FAILED: 服务器不支持所配置的认证方式（${msg}）`;
  const code = err.code ? `${err.code}: ` : "";
  return `${code}${msg}`;
}

/* ── Host storage (bridge.host.call) ── */
async function storageGet(key, fallback) {
  try {
    const res = await activeBridge.host.call("storage.get", { key });
    const v = res && typeof res === "object" && !Array.isArray(res) && "value" in res ? res.value : res;
    return v === undefined || v === null ? fallback : v;
  } catch (err) {
    log("warn", `storage.get(${key}) failed: ${String(err?.message || err)}`);
    return fallback;
  }
}

async function storageSet(key, value) {
  try {
    await activeBridge.host.call("storage.set", { key, value });
  } catch (err) {
    log("warn", `storage.set(${key}) failed: ${String(err?.message || err)}`);
  }
}

async function getSettings() {
  try {
    const res = await activeBridge.host.call("settings.get");
    const values = res?.values && typeof res.values === "object" ? res.values : res && typeof res === "object" ? res : {};
    return values || {};
  } catch {
    return {};
  }
}

async function loadSecrets() {
  const settings = await getSettings();
  try {
    const map = JSON.parse(String(settings.connectionSecrets || "{}"));
    return map && typeof map === "object" ? map : {};
  } catch {
    return {};
  }
}

/* ── Profiles ── */
async function loadProfiles() {
  if (profilesCache) return profilesCache;
  const v = await storageGet(KEY_PROFILES, []);
  profilesCache = Array.isArray(v) ? v.filter((p) => p && typeof p.id === "string") : [];
  return profilesCache;
}

async function saveProfiles() {
  await storageSet(KEY_PROFILES, profilesCache || []);
}

async function findProfile(idOrName) {
  const key = String(idOrName || "").trim();
  const list = await loadProfiles();
  return (
    list.find((p) => p.id === key) ||
    list.find((p) => (p.name || "").toLowerCase() === key.toLowerCase()) ||
    list.find((p) => p.host === key) ||
    null
  );
}

function normalizeProfile(raw, existing) {
  const src = raw && typeof raw === "object" ? raw : {};
  const id = existing?.id || src.id || newId("p");
  const name = String(src.name || existing?.name || "").trim().slice(0, 80);
  const host = String(src.host || "").trim();
  if (!name) throw new SshConsoleError("INVALID_PROFILE", "请填写服务器名称");
  if (!host || /\s/.test(host)) throw new SshConsoleError("INVALID_PROFILE", "请填写有效的主机地址（域名或 IP）");
  const port = Number(src.port) || DEFAULT_PORT;
  if (port < 1 || port > 65535) throw new SshConsoleError("INVALID_PROFILE", "端口必须在 1–65535 之间");
  const username = String(src.username || "").trim();
  if (!username || /\s/.test(username)) throw new SshConsoleError("INVALID_PROFILE", "请填写有效的用户名");
  const env = ENVS.has(src.env) ? src.env : "test";
  const authSrc = src.auth && typeof src.auth === "object" ? src.auth : { type: "password" };
  const auth = { type: AUTH_TYPES.has(authSrc.type) ? authSrc.type : "password" };
  if (auth.type === "key") {
    auth.keySource = authSrc.keySource === "paste" ? "paste" : "file";
    if (auth.keySource === "file") auth.keyPath = String(authSrc.keyPath || "~/.ssh/id_ed25519").trim();
  }
  if (auth.type === "agent" && authSrc.agentPath) auth.agentPath = String(authSrc.agentPath).trim();
  let aiPolicy = AI_POLICIES.has(src.aiPolicy) ? src.aiPolicy : env === "prod" ? "readonly" : "ask";
  const keepaliveSec = Math.min(300, Math.max(0, Number(src.keepaliveSec) || 15));
  const timeoutSec = Math.min(120, Math.max(5, Number(src.timeoutSec) || 20));
  return {
    id,
    name,
    host,
    port,
    username,
    env,
    auth,
    saveSecrets: src.saveSecrets !== false,
    aiPolicy,
    confirmDangerous: typeof src.confirmDangerous === "boolean" ? src.confirmDangerous : env === "prod",
    jumpProfileId: typeof src.jumpProfileId === "string" && src.jumpProfileId !== id ? src.jumpProfileId : undefined,
    startupDir: typeof src.startupDir === "string" ? src.startupDir.trim() : "",
    autoTerminal: src.autoTerminal !== false,
    keepaliveSec,
    timeoutSec,
    term: typeof src.term === "string" && src.term ? src.term : "xterm-256color",
    tags: Array.isArray(src.tags) ? src.tags.map(String).slice(0, 8) : [],
    createdAt: existing?.createdAt || Date.now(),
    lastConnectedAt: existing?.lastConnectedAt || 0,
    lastPath: typeof src.lastPath === "string" ? src.lastPath : existing?.lastPath || "",
    facts: existing?.facts || null,
  };
}

/** Profile as safe to hand to the UI / AI (never contains secrets — those live in settings). */
function publicProfile(p) {
  if (!p) return null;
  const { id, name, host, port, username, env, auth, saveSecrets, aiPolicy, confirmDangerous, jumpProfileId, startupDir, autoTerminal, keepaliveSec, timeoutSec, term, tags, createdAt, lastConnectedAt, lastPath, facts } = p;
  return { id, name, host, port, username, env, auth, saveSecrets, aiPolicy, confirmDangerous, jumpProfileId, startupDir, autoTerminal, keepaliveSec, timeoutSec, term, tags, createdAt, lastConnectedAt, lastPath, facts: facts || null };
}

/* ── Known hosts (TOFU fingerprint store) ── */
function hostKeyId(host, port) {
  return `${String(host || "").toLowerCase()}:${port}`;
}

async function loadKnownHosts() {
  if (knownHostsCache) return knownHostsCache;
  const v = await storageGet(KEY_KNOWN_HOSTS, {});
  knownHostsCache = v && typeof v === "object" && !Array.isArray(v) ? v : {};
  return knownHostsCache;
}

async function saveKnownHosts() {
  await storageSet(KEY_KNOWN_HOSTS, knownHostsCache || {});
}

function fingerprintOf(keyBuf) {
  return `SHA256:${createHash("sha256").update(keyBuf).digest("base64").replace(/=+$/, "")}`;
}

/** The host key blob starts with its algorithm name (SSH wire format string). */
function parseHostKeyName(keyBuf) {
  try {
    const len = keyBuf.readUInt32BE(0);
    return keyBuf.utf8Slice(4, 4 + len);
  } catch {
    return "unknown";
  }
}

function hostKeyTypeLabel(name) {
  return (
    {
      "ssh-ed25519": "ED25519",
      "ssh-rsa": "RSA",
      "rsa-sha2-256": "RSA",
      "rsa-sha2-512": "RSA",
      "ecdsa-sha2-nistp256": "ECDSA",
      "ecdsa-sha2-nistp384": "ECDSA",
      "ecdsa-sha2-nistp521": "ECDSA",
    }[name] || name
  );
}

/* ── Session summaries & events ── */
function sessionSummary(profileId, s) {
  return {
    profileId,
    connectedAt: s.connectedAt,
    lastActivityAt: s.lastActivityAt,
    authMethod: s.authMethod || "",
    facts: s.profile?.facts || null,
  };
}

function getSessionsPayload() {
  const list = [];
  for (const [id, s] of sessions.entries()) if (isSessionUsable(s)) list.push(sessionSummary(id, s));
  const shellList = [];
  for (const [id, sh] of shells.entries()) shellList.push(shellSummary(sh));
  return { bootId: WORKER_BOOT_ID, sessions: list, shells: shellList };
}

function shellSummary(sh) {
  return { streamId: sh.id, profileId: sh.profileId, alive: sh.alive, rows: sh.rows, cols: sh.cols, openedAt: sh.openedAt };
}

function emitSessionChanged() {
  emit("ssh.sessionChanged", getSessionsPayload());
}

function isSessionUsable(s) {
  return Boolean(s && !s.dead && s.ready && s.client);
}

function markDead(profileId, reason) {
  const s = sessions.get(profileId);
  if (!s) return;
  s.dead = true;
  sessions.delete(profileId);
  failTransfersOf(profileId, "连接已断开");
  for (const sh of shells.values()) if (sh.profileId === profileId) sh.alive = false;
  log("warn", `SSH session ${s.profile?.name || profileId} closed (${reason || "unknown"})`);
  emitSessionChanged();
}

async function closeSession(profileId, reason = "user") {
  const s = sessions.get(profileId);
  if (!s) return;
  sessions.delete(profileId);
  s.dead = true;
  failTransfersOf(profileId, "连接已断开");
  try {
    s.client.end();
  } catch {
    /* ignore */
  }
  const sock = s.client._sock;
  setTimeout(() => {
    try {
      s.client.destroy();
    } catch {
      /* ignore */
    }
  }, 1500).unref?.();
  if (sock && reason === "jump-orphan") {
    try {
      sock.destroy();
    } catch {
      /* ignore */
    }
  }
  emitSessionChanged();
}

async function closeAllSessions() {
  for (const id of Array.from(sessions.keys())) await closeSession(id, "dispose");
}

function markPanelActivity() {
  lastPanelAt = Date.now();
}

/* ── Credentials & connection ── */
function defaultAgentPath() {
  if (process.env.SSH_AUTH_SOCK) return process.env.SSH_AUTH_SOCK;
  if (platform() === "win32") return "\\\\.\\pipe\\openssh-ssh-agent";
  return undefined;
}

/**
 * Resolve credentials for a profile. Throws `NEED_CREDENTIALS` (kind = password | passphrase | privateKey)
 * when the UI must prompt, or `KEY_INVALID` / `KEY_FILE_UNREADABLE` for private key problems.
 */
async function resolveCredentials(profile, overrides = {}) {
  const auth = profile.auth || { type: "password" };
  const secrets = profile.saveSecrets ? (await loadSecrets())[profile.id] || {} : {};
  const password = overrides.password !== undefined && overrides.password !== "" ? String(overrides.password) : secrets.password;
  const passphrase = overrides.passphrase !== undefined && overrides.passphrase !== "" ? String(overrides.passphrase) : secrets.passphrase;
  let privateKey;
  if (auth.type === "password" || auth.type === "kbd") {
    if (!password) throw new SshConsoleError("NEED_CREDENTIALS", "请输入登录密码", { kind: "password" });
  } else if (auth.type === "key") {
    if ((auth.keySource || "file") === "file") {
      const path = expandHome(auth.keyPath || "~/.ssh/id_ed25519");
      try {
        privateKey = await readFile(path);
      } catch (err) {
        throw new SshConsoleError("KEY_FILE_UNREADABLE", `无法读取私钥文件 ${path}：${err?.message || err}`, { path });
      }
    } else {
      privateKey = overrides.privateKey !== undefined && overrides.privateKey !== "" ? overrides.privateKey : secrets.privateKey;
      if (!privateKey) throw new SshConsoleError("NEED_CREDENTIALS", "请粘贴私钥内容", { kind: "privateKey" });
    }
    const parsed = Buffer.isBuffer(privateKey) ? parseKey(privateKey, passphrase) : parseKey(String(privateKey), passphrase);
    if (parsed instanceof Error) {
      if (/passphrase|encrypted|decrypt/i.test(parsed.message)) {
        if (!passphrase) throw new SshConsoleError("NEED_CREDENTIALS", "私钥已加密，请输入口令", { kind: "passphrase" });
        throw new SshConsoleError("KEY_INVALID", "私钥口令错误");
      }
      throw new SshConsoleError("KEY_INVALID", `私钥格式无效或不受支持：${parsed.message}`);
    }
    privateKey = Buffer.isBuffer(privateKey) ? privateKey : Buffer.from(String(privateKey), "utf8");
  }
  return { password, passphrase, privateKey };
}

async function openJumpSocket(profile, via) {
  if (!profile.jumpProfileId || via.has(profile.jumpProfileId)) return undefined;
  const jump = await ensureSession(profile.jumpProfileId, { via });
  return await new Promise((resolve, reject) => {
    jump.client.forwardOut("127.0.0.1", 0, profile.host, profile.port, (err, stream) => (err ? reject(err) : resolve(stream)));
  });
}

async function connectProfile(profile, opts = {}) {
  const creds = await resolveCredentials(profile, opts);
  const known = await loadKnownHosts();
  const hkId = hostKeyId(profile.host, profile.port);
  const hostInfo = { host: profile.host, port: profile.port, keyType: "", keyTypeName: "", fingerprint: "" };
  const hostVerifier = (key) => {
    hostInfo.keyType = parseHostKeyName(key);
    hostInfo.keyTypeName = hostKeyTypeLabel(hostInfo.keyType);
    hostInfo.fingerprint = fingerprintOf(key);
    const entry = known[hkId];
    if (!entry) {
      pendingHostKeys.set(profile.id, { ...hostInfo });
      emit("ssh.hostKeyUnknown", { profileId: profile.id, ...hostInfo });
      return false;
    }
    if (entry.fingerprint !== hostInfo.fingerprint) {
      emit("ssh.hostKeyChanged", { profileId: profile.id, ...hostInfo, old: entry });
      return false;
    }
    entry.lastVerifiedAt = Date.now();
    void saveKnownHosts();
    return true;
  };

  const via = opts.via instanceof Set ? opts.via : new Set(opts.via || []);
  via.add(profile.id);
  const sock = await openJumpSocket(profile, via);
  const auth = profile.auth || { type: "password" };
  const cfg = {
    host: profile.host,
    port: profile.port,
    username: profile.username,
    readyTimeout: (Number(profile.timeoutSec) || 20) * 1000,
    keepaliveInterval: (Number(profile.keepaliveSec) || 15) * 1000,
    keepaliveCountMax: 3,
    tryKeyboard: true,
    hostVerifier,
    sock,
  };
  if (creds.password && auth.type !== "agent") cfg.password = creds.password;
  if (creds.privateKey) {
    cfg.privateKey = creds.privateKey;
    if (creds.passphrase) cfg.passphrase = creds.passphrase;
  }
  if (auth.type === "agent") {
    const agent = auth.agentPath || defaultAgentPath();
    if (!agent) throw new SshConsoleError("NO_AGENT", "未检测到 SSH Agent（SSH_AUTH_SOCK），请在服务器设置中填写 agent 路径");
    cfg.agent = agent;
  }

  const client = new Client();
  const session = { profileId: profile.id, profile, client, ready: false, dead: false, connectedAt: 0, lastActivityAt: Date.now(), sftp: null, sftpPromise: null, authMethod: "" };
  client.on("keyboard-interactive", (name, instructions, _lang, prompts, finish) => {
    if (creds.password) return finish(prompts.map(() => creds.password));
    const timer = setTimeout(() => {
      pendingKbd.delete(profile.id);
      try {
        finish(prompts.map(() => ""));
      } catch {
        /* ignore */
      }
    }, 120000);
    pendingKbd.set(profile.id, { finish, prompts, timer });
    emit("auth.prompt", { profileId: profile.id, name: String(name || ""), instructions: String(instructions || ""), prompts: prompts.map((p) => ({ prompt: p.prompt, echo: p.echo })) });
  });

  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const onReady = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const onError = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      client.once("ready", onReady);
      client.once("error", onError);
      try {
        client.connect(cfg);
      } catch (err) {
        onError(err);
      }
    });
  } catch (err) {
    try {
      client.destroy();
    } catch {
      /* ignore */
    }
    try {
      sock?.destroy();
    } catch {
      /* ignore */
    }
    if (pendingHostKeys.has(profile.id) && hostInfo.fingerprint) {
      throw new SshConsoleError("HOSTKEY_UNKNOWN", "首次连接，需要确认服务器指纹", hostInfo);
    }
    throw err;
  }

  session.ready = true;
  session.connectedAt = Date.now();
  session.hostKey = { ...hostInfo };
  session.authMethod = auth.type === "agent" ? "agent" : creds.privateKey ? "publickey" : creds.password ? "password" : "none";
  client.on("error", (err) => {
    log("warn", `SSH ${profile.name}: ${err?.level ? `[${err.level}] ` : ""}${err?.message || err}`);
    markDead(profile.id, err?.level || err?.message || "error");
  });
  client.on("end", () => markDead(profile.id, "end"));
  client.on("close", () => markDead(profile.id, "close"));
  sessions.set(profile.id, session);
  profile.lastConnectedAt = Date.now();
  void saveProfiles();
  emitSessionChanged();
  collectFacts(profile.id).catch(() => {});
  return session;
}

/** Returns a live session for the profile, reconnecting with stored credentials when needed. */
async function ensureSession(profileId, opts = {}) {
  const profile = await findProfile(profileId);
  if (!profile) throw new SshConsoleError("PROFILE_NOT_FOUND", `找不到服务器：${profileId}`);
  const existing = sessions.get(profile.id);
  if (isSessionUsable(existing)) {
    existing.lastActivityAt = Date.now();
    return existing;
  }
  if (existing) await closeSession(profile.id, "stale");
  if (connecting.has(profile.id)) return connecting.get(profile.id);
  const p = connectProfile(profile, opts).finally(() => connecting.delete(profile.id));
  connecting.set(profile.id, p);
  return p;
}

/** Fire-and-forget server facts (OS / kernel / arch / cpu / mem / uptime / shell) for @ssh context. */
async function collectFacts(profileId) {
  const res = await runExec(profileId, { cmd: FACTS_CMD, timeoutMs: 8000, maxOut: 8192, silent: true }).catch(() => null);
  if (!res || res.exitCode !== 0 || !res.stdout) return;
  const facts = {};
  for (const line of res.stdout.split("\n")) {
    const m = line.match(/^([a-z]+)=(.*)$/i);
    if (m) facts[m[1].toLowerCase()] = m[2].trim();
  }
  if (!facts.os && !facts.kernel) return;
  const profile = await findProfile(profileId);
  if (!profile) return;
  profile.facts = { ...facts, collectedAt: Date.now() };
  const session = sessions.get(profileId);
  if (session) session.profile = profile;
  void saveProfiles();
  emitSessionChanged();
}

/* ── Interactive shells ── */
function ringAppend(sh, chunk) {
  const N = sh.ring.length;
  const L = chunk.length;
  if (L >= N) {
    chunk.copy(sh.ring, 0, L - N);
    sh.head = 0;
    sh.len = N;
    return;
  }
  const start = (sh.head + sh.len) % N;
  const first = Math.min(L, N - start);
  chunk.copy(sh.ring, start, 0, first);
  if (L > first) chunk.copy(sh.ring, 0, first, L);
  if (sh.len + L <= N) {
    sh.len += L;
  } else {
    sh.head = (start + L) % N;
    sh.len = N;
  }
}

function ringBytes(sh) {
  if (sh.len === 0) return Buffer.alloc(0);
  const N = sh.ring.length;
  if (sh.head + sh.len <= N) return sh.ring.subarray(sh.head, sh.head + sh.len);
  const out = Buffer.allocUnsafe(sh.len);
  const first = N - sh.head;
  sh.ring.copy(out, 0, sh.head, N);
  sh.ring.copy(out, first, 0, sh.len - first);
  return out;
}

function flushShell(sh) {
  if (sh.flushTimer) {
    clearTimeout(sh.flushTimer);
    sh.flushTimer = null;
  }
  if (!sh.pending.length) return;
  const buf = sh.pending.length === 1 ? sh.pending[0] : Buffer.concat(sh.pending);
  sh.pending = [];
  emit("term.data", { streamId: sh.id, b64: buf.toString("base64") });
}

async function openShell(profileId, { rows = 24, cols = 80, startupDir } = {}) {
  const session = await ensureSession(profileId);
  const profile = session.profile;
  const streamId = newId("sh");
  const r = Math.max(2, Math.min(400, Number(rows) || 24));
  const c = Math.max(10, Math.min(600, Number(cols) || 80));
  const stream = await new Promise((resolve, reject) =>
    session.client.shell({ term: profile.term || "xterm-256color", cols: c, rows: r, width: c * 8, height: r * 16 }, (err, s) => (err ? reject(err) : resolve(s))),
  );
  const sh = { id: streamId, profileId, stream, alive: true, rows: r, cols: c, openedAt: Date.now(), ring: Buffer.alloc(RING_BYTES), head: 0, len: 0, pending: [], flushTimer: null };
  shells.set(streamId, sh);
  const onData = (chunk) => {
    ringAppend(sh, chunk);
    sh.pending.push(chunk);
    if (!sh.flushTimer) sh.flushTimer = setTimeout(() => flushShell(sh), SHELL_FLUSH_MS);
  };
  stream.on("data", onData);
  stream.stderr?.on("data", onData);
  stream.on("exit", (code, signal) => emit("term.exited", { streamId, exitCode: code ?? 0, signal: signal || "" }));
  stream.on("error", (err) => log("warn", `shell ${streamId}: ${err?.message || err}`));
  stream.on("close", () => {
    sh.alive = false;
    flushShell(sh);
    shells.delete(streamId);
    emit("term.closed", { streamId });
    emitSessionChanged();
  });
  const dir = startupDir !== undefined ? startupDir : profile.startupDir;
  if (dir) stream.write(`cd -- ${shellQuote(dir)}\n`);
  emitSessionChanged();
  return { streamId, profileId, rows: r, cols: c, bootId: WORKER_BOOT_ID };
}

function getShell(streamId) {
  const sh = shells.get(String(streamId || ""));
  if (!sh || !sh.alive) throw new SshConsoleError("STREAM_NOT_FOUND", "终端会话已结束，请重新打开终端");
  return sh;
}

async function closeShell(streamId) {
  const sh = shells.get(String(streamId || ""));
  if (!sh) return;
  try {
    sh.stream.close();
  } catch {
    /* ignore */
  }
  try {
    sh.stream.end();
  } catch {
    /* ignore */
  }
}

/* ── Non-interactive exec ── */
/** Keeps the first and last halves once output overflows so error tails are never lost. */
class LimitedBuffer {
  constructor(max) {
    this.max = max;
    this.head = [];
    this.headLen = 0;
    this.tail = [];
    this.tailLen = 0;
    this.truncated = false;
  }
  push(chunk) {
    if (this.truncated) {
      this.tail.push(chunk);
      this.tailLen += chunk.length;
      while (this.tailLen > this.max / 2 && this.tail.length > 1) this.tailLen -= this.tail.shift().length;
      return;
    }
    if (this.headLen + chunk.length <= this.max) {
      this.head.push(chunk);
      this.headLen += chunk.length;
      return;
    }
    this.truncated = true;
    this.tail.push(chunk);
    this.tailLen = chunk.length;
  }
  toString() {
    const text = (parts) => Buffer.concat(parts.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(c)))).toString("utf8");
    if (!this.truncated) return text(this.head);
    return `${text(this.head)}\n… [输出截断] …\n${text(this.tail)}`;
  }
}

/**
 * Run a command on the server (no PTY). Resolves with { exitCode, signal, stdout, stderr, truncated, durationMs, timedOut, aborted }.
 * `cwd` is applied by the worker with a shell-quoted `cd -- … &&` prefix.
 */
async function runExec(profileId, { cmd, cwd, env, timeoutMs = 20000, maxOut = MAX_EXEC_OUT, signal, onChunk, pty = false, silent = false } = {}) {
  const command = String(cmd || "");
  if (!command.trim()) throw new SshConsoleError("EMPTY_COMMAND", "命令不能为空");
  const session = await ensureSession(profileId);
  const full = cwd ? `cd -- ${shellQuote(cwd)} && ${command}` : command;
  const execId = newId("ex");
  const started = Date.now();
  const stream = await new Promise((resolve, reject) =>
    session.client.exec(full, { pty: pty ? { term: "xterm-256color", cols: 120, rows: 30 } : false, env: env && typeof env === "object" ? env : undefined }, (err, s) => (err ? reject(err) : resolve(s))),
  );
  return await new Promise((resolve, reject) => {
    const out = new LimitedBuffer(maxOut);
    const errb = new LimitedBuffer(Math.min(maxOut, MAX_EXEC_ERR));
    let exitCode = null;
    let exitSignal = "";
    let closed = false;
    let timedOut = false;
    let aborted = false;
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(safety);
      signal?.removeEventListener?.("abort", onAbort);
      execs.delete(execId);
    };
    const finish = (err) => {
      if (closed) return;
      closed = true;
      cleanup();
      try {
        stream.close();
      } catch {
        /* ignore */
      }
      if (err) reject(err);
      else resolve({ exitCode, signal: exitSignal || undefined, stdout: out.toString(), stderr: errb.toString(), truncated: out.truncated || errb.truncated, durationMs: Date.now() - started, timedOut, aborted, command, executed: full });
    };
    const kill = (why) => {
      try {
        stream.signal("TERM");
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          stream.signal("KILL");
        } catch {
          /* ignore */
        }
        try {
          stream.close();
        } catch {
          /* ignore */
        }
      }, 600).unref?.();
      safety = setTimeout(() => finish(), 2500);
      log("info", `exec ${execId} ${why}`);
    };
    const onAbort = () => {
      if (closed) return;
      aborted = true;
      kill("aborted");
    };
    const timer = setTimeout(() => {
      if (closed) return;
      timedOut = true;
      kill("timeout");
    }, timeoutMs);
    timer.unref?.();
    let safety = null;
    signal?.addEventListener?.("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    execs.set(execId, { profileId, cancel: onAbort, cmd: command });
    stream.on("data", (c) => {
      out.push(c);
      if (onChunk) {
        try {
          onChunk(c.toString("utf8"));
        } catch {
          /* ignore */
        }
      }
    });
    stream.stderr?.on("data", (c) => errb.push(c));
    stream.on("error", (err) => {
      if (!silent) log("warn", `exec ${execId}: ${err?.message || err}`);
    });
    stream.on("exit", (code, sig) => {
      exitCode = code === null || code === undefined ? 0 : code;
      exitSignal = sig || "";
    });
    stream.on("close", () => finish());
  });
}

/* ── SFTP ── */
const sftpCall = (fn, ...args) => new Promise((resolve, reject) => fn(...args, (err, res) => (err ? reject(err) : resolve(res))));

async function getSftp(profileId) {
  const session = await ensureSession(profileId);
  if (session.sftp && !session.sftp._dead) return session.sftp;
  if (!session.sftpPromise) {
    session.sftpPromise = new Promise((resolve, reject) => session.client.sftp((err, s) => (err ? reject(err) : resolve(s))))
      .then((s) => {
        s.on("close", () => {
          s._dead = true;
          if (session.sftp === s) session.sftp = null;
        });
        s.on("error", (err) => log("warn", `sftp ${session.profile?.name}: ${err?.message || err}`));
        session.sftp = s;
        session.sftpPromise = null;
        return s;
      })
      .catch((err) => {
        session.sftpPromise = null;
        throw err;
      });
  }
  return session.sftpPromise;
}

function modeString(mode) {
  const m = Number(mode) || 0;
  const type = (m & 0o170000) === 0o040000 ? "d" : (m & 0o170000) === 0o120000 ? "l" : (m & 0o170000) === 0o100000 ? "-" : "?";
  const bits = [];
  for (const shift of [6, 3, 0]) {
    bits.push((m >> shift) & 4 ? "r" : "-", (m >> shift) & 2 ? "w" : "-", (m >> shift) & 1 ? "x" : "-");
  }
  return type + bits.join("");
}

function entryFromAttrs(name, a) {
  a = a || {};
  const type = a.isDirectory ? (a.isDirectory() ? "dir" : a.isSymbolicLink?.() ? "link" : a.isFile?.() ? "file" : "other") : "other";
  return {
    name,
    type,
    size: Number(a.size) || 0,
    mode: Number(a.mode) || 0,
    perms: modeString(a.mode),
    uid: a.uid ?? null,
    gid: a.gid ?? null,
    owner: a.owner || (a.uid !== undefined ? String(a.uid) : ""),
    group: a.group || (a.gid !== undefined ? String(a.gid) : ""),
    mtime: (Number(a.mtime) || 0) * 1000,
  };
}

function joinRemote(dir, name) {
  if (!dir || dir === ".") return name;
  return dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`;
}

async function sftpList(profileId, path) {
  const sftp = await getSftp(profileId);
  const target = String(path || ".").trim() || ".";
  const real = await sftpCall(sftp.realpath.bind(sftp), target);
  const list = await sftpCall(sftp.readdir.bind(sftp), real);
  const entries = list.map((f) => entryFromAttrs(f.filename, f.attrs));
  // Symlinks: show where they point and, by following them, whether they act as a folder or a file (the panel lets a
  // link to a directory be entered like the directory). Resolved concurrently on the one SFTP channel; capped, since
  // each link costs two requests.
  const links = entries.filter((e) => e.type === "link").slice(0, 200);
  await Promise.all(
    links.map(async (e) => {
      const full = joinRemote(real, e.name);
      try {
        e.target = await sftpCall(sftp.readlink.bind(sftp), full);
      } catch {
        return; // dangling or unreadable link
      }
      const st = await sftpCall(sftp.stat.bind(sftp), full).catch(() => null);
      if (!st) return;
      e.linkTo = st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
      // Permissions (and for files the size) of the target: that is what the user can actually change or download.
      e.mode = Number(st.mode) || 0;
      e.perms = modeString(e.mode);
      if (e.linkTo === "file") e.size = Number(st.size) || 0;
    }),
  );
  entries.sort((a, b) => (a.type === "dir" && b.type !== "dir" ? -1 : b.type === "dir" && a.type !== "dir" ? 1 : a.name.localeCompare(b.name)));
  const profile = await findProfile(profileId);
  if (profile) {
    profile.lastPath = real;
    void saveProfiles();
  }
  return { path: real, entries };
}

async function sftpStat(profileId, path) {
  const sftp = await getSftp(profileId);
  const st = await sftpCall(sftp.stat.bind(sftp), String(path || "."));
  return { path, ...entryFromAttrs(basename(String(path || ".")) || path, st) };
}

async function sftpRealpath(profileId, path) {
  const sftp = await getSftp(profileId);
  return await sftpCall(sftp.realpath.bind(sftp), String(path || "."));
}

async function sftpMkdir(profileId, path) {
  const sftp = await getSftp(profileId);
  await sftpCall(sftp.mkdir.bind(sftp), String(path || ""), 0o755);
}

async function sftpTouch(profileId, path) {
  const sftp = await getSftp(profileId);
  const handle = await sftpCall(sftp.open.bind(sftp), String(path || ""), "w", 0o644);
  await sftpCall(sftp.close.bind(sftp), handle);
}

async function sftpRename(profileId, from, to) {
  const sftp = await getSftp(profileId);
  await sftpCall(sftp.rename.bind(sftp), String(from || ""), String(to || ""));
}

async function rmrf(sftp, dir) {
  const list = await sftpCall(sftp.readdir.bind(sftp), dir);
  for (const f of list) {
    const full = joinRemote(dir, f.filename);
    if (f.attrs?.isDirectory()) await rmrf(sftp, full);
    else await sftpCall(sftp.unlink.bind(sftp), full);
  }
  await sftpCall(sftp.rmdir.bind(sftp), dir);
}

async function sftpDelete(profileId, path, { recursive = false } = {}) {
  const sftp = await getSftp(profileId);
  const target = String(path || "");
  // lstat on purpose: deleting a symlink removes the link itself and must never touch what it points at.
  const st = await sftpCall(sftp.lstat.bind(sftp), target);
  if (st.isSymbolicLink()) {
    await sftpCall(sftp.unlink.bind(sftp), target);
    return;
  }
  if (st.isDirectory()) {
    if (!recursive) {
      const list = await sftpCall(sftp.readdir.bind(sftp), target);
      if (list.length > 0) throw new SshConsoleError("DIR_NOT_EMPTY", "目录非空，需勾选递归删除");
      await sftpCall(sftp.rmdir.bind(sftp), target);
    } else {
      await rmrf(sftp, target);
    }
  } else {
    await sftpCall(sftp.unlink.bind(sftp), target);
  }
}

async function sftpChmod(profileId, path, mode, recursive = false) {
  const sftp = await getSftp(profileId);
  const m = typeof mode === "number" ? mode : parseInt(String(mode), 8);
  if (!Number.isFinite(m) || m < 0 || m > 0o7777) throw new SshConsoleError("INVALID_MODE", "权限值无效");
  if (recursive) {
    const st = await sftpCall(sftp.stat.bind(sftp), path);
    if (st.isDirectory()) {
      const walk = async (dir) => {
        await sftpCall(sftp.chmod.bind(sftp), dir, m);
        const list = await sftpCall(sftp.readdir.bind(sftp), dir);
        for (const f of list) {
          if (f.attrs?.isSymbolicLink?.()) continue;
          await walk(joinRemote(dir, f.filename));
        }
      };
      await walk(String(path));
      return;
    }
  }
  await sftpCall(sftp.chmod.bind(sftp), String(path), m);
}

async function sftpReadText(profileId, path, { maxBytes = 64 * 1024, offsetLine = 0, limitLines = 0 } = {}) {
  const sftp = await getSftp(profileId);
  const st = await sftpCall(sftp.stat.bind(sftp), String(path || ""));
  if (st.isDirectory()) throw new SshConsoleError("IS_DIRECTORY", "这是一个目录，请用 list_dir");
  const size = Number(st.size) || 0;
  const cap = Math.min(size, maxBytes * 4, 2 * 1024 * 1024);
  const handle = await sftpCall(sftp.open.bind(sftp), String(path || ""), "r");
  try {
    const buf = Buffer.allocUnsafe(cap);
    let read = 0;
    while (read < cap) {
      const n = await new Promise((resolve, reject) => sftp.read(handle, buf, read, cap - read, read, (err, bytesRead) => (err ? reject(err) : resolve(bytesRead))));
      if (n <= 0) break;
      read += n;
    }
    const raw = buf.subarray(0, read);
    const probe = raw.subarray(0, 4096);
    if (probe.includes(0)) throw new SshConsoleError("BINARY_FILE", "文件看起来是二进制文件，read_file 仅支持文本");
    const lines = raw.toString("utf8").split("\n");
    const totalLines = lines.length > 1 && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
    const from = Math.max(0, Number(offsetLine) || 0);
    const to = limitLines > 0 ? Math.min(lines.length, from + Number(limitLines)) : lines.length;
    let text = lines.slice(from, to).join("\n");
    if (Buffer.byteLength(text) > maxBytes) text = text.slice(0, maxBytes) + "\n… [truncated]";
    return { path, size, totalLines, fromLine: from, toLine: Math.max(from, to - 1), truncated: read < size || to < lines.length, text };
  } finally {
    await sftpCall(sftp.close.bind(sftp), handle).catch(() => {});
  }
}

/* ── Local filesystem (for dual-pane file transfer) ── */
const EXPAND_MAX = 20000;
const DIRECT_CHUNK = 64 * 1024;
const DIRECT_PIPELINE = 4;

function normalizeLocal(raw) {
  let s = String(raw || "").trim();
  if (!s || s === "~") return homedir();
  if (s.startsWith("~/") || s.startsWith("~\\")) s = join(homedir(), s.slice(2));
  if (platform() === "win32" && /^[A-Za-z]:$/.test(s)) s += "\\";
  return resolveLocalPath(s);
}

async function listLocalDrives() {
  if (platform() !== "win32") return ["/"];
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  const found = await Promise.all(
    letters.map(async (ch) => {
      const root = `${ch}:\\`;
      try {
        await fsAccess(root);
        return root;
      } catch {
        return null;
      }
    }),
  );
  const drives = found.filter(Boolean);
  return drives.length ? drives : [parsePath(homedir()).root || "C:\\"];
}

async function localInfo() {
  return { platform: platform(), sep: pathSep, homedir: homedir(), drives: await listLocalDrives() };
}

async function localList(rawPath) {
  const dir = normalizeLocal(rawPath);
  const dirents = await fsReaddir(dir, { withFileTypes: true });
  const entries = [];
  let linkResolved = 0;
  for (const d of dirents) {
    const full = join(dir, d.name);
    let st = null;
    try {
      st = await fsLstat(full);
    } catch {
      continue;
    }
    const isLink = st.isSymbolicLink();
    let type = isLink ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
    let linkTo = undefined;
    let size = Number(st.size) || 0;
    let mtime = Number(st.mtimeMs) || 0;
    if (isLink && linkResolved < 32) {
      linkResolved++;
      const targetSt = await fsStat(full).catch(() => null);
      if (targetSt) {
        linkTo = targetSt.isDirectory() ? "dir" : targetSt.isFile() ? "file" : "other";
        size = Number(targetSt.size) || 0;
        mtime = Number(targetSt.mtimeMs) || 0;
      }
    }
    const isDir = type === "dir" || (type === "link" && linkTo === "dir");
    entries.push({
      name: d.name,
      type,
      linkTo,
      size: isDir ? 0 : size,
      mtime,
      ext: isDir ? "" : extname(d.name).slice(1).toLowerCase(),
    });
  }
  entries.sort((a, b) => {
    const ad = a.type === "dir" || a.linkTo === "dir";
    const bd = b.type === "dir" || b.linkTo === "dir";
    return ad && !bd ? -1 : !ad && bd ? 1 : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
  const root = parsePath(dir).root;
  const parent = dir === root ? null : dirname(dir);
  return { path: dir, parent, root, entries };
}

async function localMkdir(rawPath) {
  const target = normalizeLocal(rawPath);
  await fsMkdir(target, { recursive: true });
  return { path: target };
}

async function localTouch(rawPath) {
  const target = normalizeLocal(rawPath);
  await fsWriteFile(target, "", { flag: "wx" });
  return { path: target };
}

async function localRename(from, to) {
  await fsRename(normalizeLocal(from), normalizeLocal(to));
}

async function localDelete(rawPath, { recursive = false } = {}) {
  const target = normalizeLocal(rawPath);
  const st = await fsLstat(target);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    await fsRm(target, { force: false });
  } else {
    if (!recursive) {
      const list = await fsReaddir(target);
      if (list.length > 0) throw new SshConsoleError("DIR_NOT_EMPTY", "目录非空，需确认递归删除");
    }
    await fsRm(target, { recursive: true, force: false });
  }
}

async function localExpand(paths) {
  const list = Array.isArray(paths) ? paths : [];
  const files = [];
  const dirs = [];
  const seen = new Set();
  const walk = async (absPath, rel) => {
    if (files.length + dirs.length >= EXPAND_MAX) throw new SshConsoleError("TOO_MANY_FILES", `单次传输超过 ${EXPAND_MAX} 个条目上限，请分批上传`);
    const st = await fsStat(absPath);
    if (st.isDirectory()) {
      const key = `${st.dev}:${st.ino}`;
      if (st.ino && seen.has(key)) return;
      if (st.ino) seen.add(key);
      dirs.push(rel);
      const children = await fsReaddir(absPath, { withFileTypes: true });
      for (const ch of children) {
        await walk(join(absPath, ch.name), `${rel}/${ch.name}`);
      }
    } else if (st.isFile()) {
      files.push({ localPath: absPath, relPath: rel, size: Number(st.size) || 0, mtime: Number(st.mtimeMs) || 0 });
    }
  };
  for (const raw of list) {
    const abs = normalizeLocal(raw);
    const name = basename(abs);
    if (!name) continue;
    await walk(abs, name);
  }
  return { dirs, files };
}

async function sftpMkdirP(sftp, dirPath) {
  const clean = String(dirPath || "").replace(/\/+$/, "");
  if (!clean || clean === "/") return;
  const st = await sftpCall(sftp.stat.bind(sftp), clean).catch(() => null);
  if (st) return;
  const slash = clean.lastIndexOf("/");
  if (slash > 0) await sftpMkdirP(sftp, clean.slice(0, slash));
  await sftpCall(sftp.mkdir.bind(sftp), clean, 0o755).catch(() => {});
}

async function sftpExpand(profileId, paths) {
  const sftp = await getSftp(profileId);
  const list = Array.isArray(paths) ? paths : [];
  const files = [];
  const dirs = [];
  const walk = async (remotePath, rel) => {
    if (files.length + dirs.length >= EXPAND_MAX) throw new SshConsoleError("TOO_MANY_FILES", `单次下载超过 ${EXPAND_MAX} 个条目上限，请分批下载`);
    const st = await sftpCall(sftp.stat.bind(sftp), remotePath);
    if (st.isDirectory()) {
      dirs.push(rel);
      const children = await sftpCall(sftp.readdir.bind(sftp), remotePath);
      for (const ch of children) {
        if (ch.filename === "." || ch.filename === "..") continue;
        await walk(joinRemote(remotePath, ch.filename), `${rel}/${ch.filename}`);
      }
    } else {
      files.push({ remotePath, relPath: rel, size: Number(st.size) || 0, mtime: (Number(st.mtime) || 0) * 1000 });
    }
  };
  for (const raw of list) {
    const p = String(raw || "").trim();
    if (!p) continue;
    const name = basename(p);
    if (!name) continue;
    await walk(p, name);
  }
  return { dirs, files };
}

/* ── Transfers (SFTP upload / download) ── */
function transferSummary(t) {
  if (!t) return null;
  const now = Date.now();
  const elapsed = Math.max(1, (t.finishedAt || now) - (t.startedAt || now)) / 1000;
  return {
    transferId: t.id,
    profileId: t.profileId,
    kind: t.kind,
    localName: t.localName,
    localPath: t.finalLocalPath || t.localPath || "",
    remotePath: t.finalPath || t.remotePath,
    direct: Boolean(t.direct),
    total: t.total,
    done: t.done,
    state: t.state,
    speed: t.state === "active" ? Math.max(0, (t.done - (t.startAt || 0)) / elapsed) : t.done - (t.startAt || 0) > 0 ? (t.done - (t.startAt || 0)) / elapsed : 0,
    error: t.error || "",
    conflict: t.conflict || null,
    startedAt: t.startedAt || 0,
    finishedAt: t.finishedAt || 0,
    note: t.note || "",
  };
}

function emitProgress(t, force = false) {
  const now = Date.now();
  if (!force && t.lastProgressAt && now - t.lastProgressAt < 150) return;
  t.lastProgressAt = now;
  emit("xfer.progress", transferSummary(t));
}

async function closeTransferHandles(t) {
  if (!t) return;
  const h = t.handle;
  t.handle = null;
  if (h && t.sftp) {
    try {
      await sftpCall(t.sftp.close.bind(t.sftp), h);
    } catch {
      /* ignore */
    }
  }
  const fh = t.localFh;
  t.localFh = null;
  if (fh) {
    try {
      await fh.close();
    } catch {
      /* ignore */
    }
  }
}

/** Fails the running transfers of a session whose connection is going away, instead of leaving them "active" forever. */
function failTransfersOf(profileId, reason) {
  for (const t of transfers.values()) {
    if (t.profileId !== profileId || (t.state !== "active" && t.state !== "pending")) continue;
    t.state = "error";
    t.error = reason;
    t.finishedAt = Date.now();
    void closeTransferHandles(t);
    emit("xfer.failed", transferSummary(t));
  }
}

function renameCandidate(path) {
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
  const file = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = file.lastIndexOf(".");
  const base = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot) : "";
  return `${dir}${base} (1)${ext}`;
}

function localRenameCandidate(p) {
  const dir = dirname(p);
  const file = basename(p);
  const dot = file.lastIndexOf(".");
  const base = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot) : "";
  return join(dir, `${base} (1)${ext}`);
}

function createTransfer(fields) {
  const t = { id: newId("x"), done: 0, state: "pending", startAt: 0, error: "", lastProgressAt: 0, ...fields };
  transfers.set(t.id, t);
  return t;
}

async function startUpload({ profileId, remotePath, localName, size, mode, onConflict = "ask", resume = false, note = "" }) {
  const sftp = await getSftp(profileId);
  const target = String(remotePath || "").trim();
  if (!target) throw new SshConsoleError("INVALID_PATH", "缺少远程路径");
  const st = await sftpCall(sftp.stat.bind(sftp), target).catch(() => null);
  const base = { profileId, kind: "upload", remotePath: target, localName: String(localName || basename(target)), total: Number(size) || 0, mode, note };
  if (st) {
    if (onConflict === "skip") return { skipped: true, remotePath: target };
    if (onConflict === "ask") {
      const t = createTransfer({ ...base, state: "conflict", conflict: { remoteSize: Number(st.size) || 0, remoteMtime: (Number(st.mtime) || 0) * 1000 } });
      emitProgress(t, true);
      return { transferId: t.id, conflict: t.conflict };
    }
    if (onConflict === "rename") base.finalPath = renameCandidate(target);
    else if (onConflict === "resume") {
      if (Number(st.size) > 0 && Number(st.size) < base.total) base.startAt = Number(st.size);
      else {
        const t = createTransfer({ ...base, state: "conflict", conflict: { remoteSize: Number(st.size) || 0, remoteMtime: (Number(st.mtime) || 0) * 1000 } });
        emitProgress(t, true);
        return { transferId: t.id, conflict: t.conflict };
      }
    } else if (onConflict === "overwrite" && resume && Number(st.size) > 0 && Number(st.size) < base.total) base.startAt = Number(st.size);
  }
  return await beginUpload(base);
}

async function beginUpload(fields) {
  const sftp = await getSftp(fields.profileId);
  const finalPath = fields.finalPath || fields.remotePath;
  const startAt = Number(fields.startAt) || 0;
  const handle = await sftpCall(sftp.open.bind(sftp), finalPath, startAt > 0 ? "r+" : "w", 0o644);
  const t = createTransfer({ ...fields, finalPath, startAt, done: startAt, state: "active", handle, sftp, pos: startAt, nextSeq: 0, pending: new Map(), writing: false, ending: false, startedAt: Date.now() });
  emitProgress(t, true);
  return { transferId: t.id, startAt, finalPath };
}

async function startLocalUpload({ profileId, localPath, remotePath, mode, onConflict = "ask", note = "", dirReady = false }) {
  const sftp = await getSftp(profileId);
  const src = normalizeLocal(localPath);
  const target = String(remotePath || "").trim();
  if (!target) throw new SshConsoleError("INVALID_PATH", "缺少远程路径");
  const localSt = await fsStat(src);
  if (localSt.isDirectory()) throw new SshConsoleError("IS_DIRECTORY", "请先展开目录再上传文件");
  const total = Number(localSt.size) || 0;
  const st = await sftpCall(sftp.stat.bind(sftp), target).catch(() => null);
  const base = { profileId, kind: "upload", direct: true, localPath: src, remotePath: target, localName: basename(src), total, mode, note, dirReady: Boolean(dirReady) };
  if (st) {
    if (onConflict === "skip") return { skipped: true, remotePath: target };
    if (onConflict === "ask") {
      const t = createTransfer({ ...base, state: "conflict", conflict: { remoteSize: Number(st.size) || 0, remoteMtime: (Number(st.mtime) || 0) * 1000, sourceSize: total, sourceMtime: Number(localSt.mtimeMs) || 0, direction: "upload" } });
      emitProgress(t, true);
      return { transferId: t.id, conflict: t.conflict, direct: true };
    }
    if (onConflict === "rename") base.finalPath = renameCandidate(target);
    else if (onConflict === "resume") {
      if (Number(st.size) > 0 && Number(st.size) < total) base.startAt = Number(st.size);
      else {
        const t = createTransfer({ ...base, state: "conflict", conflict: { remoteSize: Number(st.size) || 0, remoteMtime: (Number(st.mtime) || 0) * 1000, sourceSize: total, sourceMtime: Number(localSt.mtimeMs) || 0, direction: "upload" } });
        emitProgress(t, true);
        return { transferId: t.id, conflict: t.conflict, direct: true };
      }
    }
  }
  return await beginDirectUpload(base);
}

async function beginDirectUpload(fields) {
  const sftp = await getSftp(fields.profileId);
  const finalPath = fields.finalPath || fields.remotePath;
  const startAt = Number(fields.startAt) || 0;
  const slash = finalPath.lastIndexOf("/");
  if (!fields.dirReady && slash > 0) await sftpMkdirP(sftp, finalPath.slice(0, slash));
  const localFh = await fsOpen(fields.localPath, "r");
  let handle = null;
  try {
    try {
      handle = await sftpCall(sftp.open.bind(sftp), finalPath, startAt > 0 ? "r+" : "w", 0o644);
    } catch (firstErr) {
      if (fields.dirReady && slash > 0) {
        await sftpMkdirP(sftp, finalPath.slice(0, slash));
        handle = await sftpCall(sftp.open.bind(sftp), finalPath, startAt > 0 ? "r+" : "w", 0o644);
      } else {
        throw firstErr;
      }
    }
  } catch (err) {
    await localFh.close().catch(() => {});
    throw err;
  }
  const t = createTransfer({ ...fields, direct: true, finalPath, startAt, done: startAt, pos: startAt, state: "active", handle, localFh, sftp, startedAt: Date.now() });
  emitProgress(t, true);
  void runDirectUpload(t);
  return { transferId: t.id, startAt, finalPath, direct: true };
}

async function runDirectUpload(t) {
  let nextPos = t.pos;
  let failedErr = null;
  const slots = Math.min(DIRECT_PIPELINE, Math.max(1, Math.ceil((t.total - t.pos) / DIRECT_CHUNK)));
  try {
    await Promise.all(
      Array.from({ length: slots }, async () => {
        const buf = Buffer.allocUnsafe(DIRECT_CHUNK);
        try {
          while (t.state === "active" && !failedErr) {
            const pos = nextPos;
            if (pos >= t.total) break;
            const toRead = Math.min(DIRECT_CHUNK, t.total - pos);
            nextPos += toRead;
            const { bytesRead } = await t.localFh.read(buf, 0, toRead, pos);
            if (bytesRead <= 0 || t.state !== "active" || failedErr) break;
            const chunk = bytesRead === buf.length ? buf : buf.subarray(0, bytesRead);
            await new Promise((resolve, reject) => t.sftp.write(t.handle, chunk, 0, bytesRead, pos, (err) => (err ? reject(err) : resolve())));
            t.done = Math.min(t.total, t.done + bytesRead);
            emitProgress(t);
          }
        } catch (err) {
          if (!failedErr) failedErr = err;
        }
      }),
    );
    if (failedErr) throw failedErr;
    if (t.state !== "active") {
      await closeTransferHandles(t);
      return;
    }
    await closeTransferHandles(t);
    if (t.mode) {
      const m = typeof t.mode === "number" ? t.mode : parseInt(String(t.mode), 8);
      if (Number.isFinite(m)) await sftpCall(t.sftp.chmod.bind(t.sftp), t.finalPath, m).catch(() => {});
    }
    t.state = "done";
    t.finishedAt = Date.now();
    emit("xfer.done", transferSummary(t));
  } catch (err) {
    await closeTransferHandles(t);
    if (t.state === "cancelled") return;
    t.state = "error";
    t.error = normalizeError(err);
    t.finishedAt = Date.now();
    emit("xfer.failed", transferSummary(t));
  }
}

async function startLocalDownload({ profileId, remotePath, localPath, onConflict = "ask", note = "", dirReady = false }) {
  const sftp = await getSftp(profileId);
  const src = String(remotePath || "").trim();
  if (!src) throw new SshConsoleError("INVALID_PATH", "缺少远程路径");
  const dest = normalizeLocal(localPath);
  const st = await sftpCall(sftp.stat.bind(sftp), src);
  if (st.isDirectory()) throw new SshConsoleError("IS_DIRECTORY", "请先展开目录再下载文件");
  const total = Number(st.size) || 0;
  const srcMtime = (Number(st.mtime) || 0) * 1000;
  const localSt = await fsStat(dest).catch(() => null);
  const base = { profileId, kind: "download", direct: true, remotePath: src, localPath: dest, localName: basename(src), total, note, dirReady: Boolean(dirReady) };
  if (localSt) {
    if (onConflict === "skip") return { skipped: true, localPath: dest };
    if (onConflict === "ask") {
      const t = createTransfer({ ...base, state: "conflict", conflict: { remoteSize: Number(localSt.size) || 0, remoteMtime: Number(localSt.mtimeMs) || 0, sourceSize: total, sourceMtime: srcMtime, direction: "download" } });
      emitProgress(t, true);
      return { transferId: t.id, conflict: t.conflict, direct: true };
    }
    if (onConflict === "rename") base.finalLocalPath = localRenameCandidate(dest);
    else if (onConflict === "resume") {
      if (Number(localSt.size) > 0 && Number(localSt.size) < total) base.startAt = Number(localSt.size);
      else {
        const t = createTransfer({ ...base, state: "conflict", conflict: { remoteSize: Number(localSt.size) || 0, remoteMtime: Number(localSt.mtimeMs) || 0, sourceSize: total, sourceMtime: srcMtime, direction: "download" } });
        emitProgress(t, true);
        return { transferId: t.id, conflict: t.conflict, direct: true };
      }
    }
  }
  return await beginDirectDownload(base);
}

async function beginDirectDownload(fields) {
  const sftp = await getSftp(fields.profileId);
  const finalLocalPath = fields.finalLocalPath || fields.localPath;
  const startAt = Number(fields.startAt) || 0;
  if (!fields.dirReady) await fsMkdir(dirname(finalLocalPath), { recursive: true });
  const handle = await sftpCall(sftp.open.bind(sftp), fields.remotePath, "r");
  let localFh = null;
  try {
    try {
      localFh = await fsOpen(finalLocalPath, startAt > 0 ? "r+" : "w");
    } catch (firstErr) {
      if (fields.dirReady) {
        await fsMkdir(dirname(finalLocalPath), { recursive: true });
        localFh = await fsOpen(finalLocalPath, startAt > 0 ? "r+" : "w");
      } else {
        throw firstErr;
      }
    }
  } catch (err) {
    await sftpCall(sftp.close.bind(sftp), handle).catch(() => {});
    throw err;
  }
  const t = createTransfer({ ...fields, direct: true, finalLocalPath, startAt, done: startAt, pos: startAt, state: "active", handle, localFh, sftp, startedAt: Date.now() });
  emitProgress(t, true);
  void runDirectDownload(t);
  return { transferId: t.id, startAt, finalPath: finalLocalPath, direct: true };
}

async function runDirectDownload(t) {
  let nextPos = t.pos;
  let failedErr = null;
  const slots = Math.min(DIRECT_PIPELINE, Math.max(1, Math.ceil((t.total - t.pos) / DIRECT_CHUNK)));
  try {
    await Promise.all(
      Array.from({ length: slots }, async () => {
        const buf = Buffer.allocUnsafe(DIRECT_CHUNK);
        try {
          while (t.state === "active" && !failedErr) {
            const basePos = nextPos;
            if (basePos >= t.total) break;
            const want = Math.min(DIRECT_CHUNK, t.total - basePos);
            nextPos += want;
            let got = 0;
            while (got < want && t.state === "active" && !failedErr) {
              const n = await new Promise((resolve, reject) => t.sftp.read(t.handle, buf, got, want - got, basePos + got, (err, bytesRead) => (err ? reject(err) : resolve(bytesRead))));
              if (n <= 0) break;
              got += n;
            }
            if (got <= 0 || t.state !== "active" || failedErr) break;
            await t.localFh.write(buf, 0, got, basePos);
            t.done = Math.min(t.total, t.done + got);
            emitProgress(t);
          }
        } catch (err) {
          if (!failedErr) failedErr = err;
        }
      }),
    );
    if (failedErr) throw failedErr;
    if (t.state !== "active") {
      await closeTransferHandles(t);
      return;
    }
    await closeTransferHandles(t);
    t.state = "done";
    t.finishedAt = Date.now();
    emit("xfer.done", transferSummary(t));
  } catch (err) {
    await closeTransferHandles(t);
    if (t.state === "cancelled") return;
    t.state = "error";
    t.error = normalizeError(err);
    t.finishedAt = Date.now();
    emit("xfer.failed", transferSummary(t));
  }
}

async function resolveUploadConflict({ transferId, choice }) {
  const t = transfers.get(String(transferId || ""));
  if (!t || t.state !== "conflict") throw new SshConsoleError("TRANSFER_NOT_FOUND", "待确认的传输不存在或已处理");
  transfers.delete(t.id);
  if (choice === "skip") {
    emit("xfer.done", { ...transferSummary({ ...t, state: "skipped", finishedAt: Date.now() }), skipped: true });
    return { skipped: true };
  }
  if (t.direct && t.kind === "download") {
    const fields = { profileId: t.profileId, kind: "download", direct: true, remotePath: t.remotePath, localPath: t.localPath, localName: t.localName, total: t.total, note: t.note, dirReady: t.dirReady };
    if (choice === "rename") fields.finalLocalPath = localRenameCandidate(t.localPath);
    else if (choice === "resume") fields.startAt = t.conflict.remoteSize;
    return await beginDirectDownload(fields);
  }
  if (t.direct && t.kind === "upload") {
    const fields = { profileId: t.profileId, kind: "upload", direct: true, localPath: t.localPath, remotePath: t.remotePath, localName: t.localName, total: t.total, mode: t.mode, note: t.note, dirReady: t.dirReady };
    if (choice === "rename") fields.finalPath = renameCandidate(t.remotePath);
    else if (choice === "resume") fields.startAt = t.conflict.remoteSize;
    return await beginDirectUpload(fields);
  }
  const fields = { profileId: t.profileId, kind: "upload", remotePath: t.remotePath, localName: t.localName, total: t.total, mode: t.mode, note: t.note };
  if (choice === "rename") fields.finalPath = renameCandidate(t.remotePath);
  else if (choice === "resume") fields.startAt = t.conflict.remoteSize;
  return await beginUpload(fields);
}

async function pumpUpload(t) {
  if (t.writing || t.state !== "active") return;
  t.writing = true;
  try {
    while (t.pending.has(t.nextSeq)) {
      const buf = t.pending.get(t.nextSeq);
      t.pending.delete(t.nextSeq);
      if (t.total && t.pos + buf.length > t.total) throw new SshConsoleError("UPLOAD_OVERFLOW", `上传数据超过声明的文件大小（${fmtSize(t.total)}），已中止`);
      const pos = t.pos;
      const seq = t.nextSeq++;
      await new Promise((resolve, reject) => t.sftp.write(t.handle, buf, 0, buf.length, pos, (err) => (err ? reject(err) : resolve())));
      t.pos = pos + buf.length;
      t.done = t.pos;
      emit("xfer.ack", { transferId: t.id, seq, done: t.done });
      emitProgress(t);
    }
  } catch (err) {
    t.state = "error";
    t.error = normalizeError(err);
    t.finishedAt = Date.now();
    try {
      await sftpCall(t.sftp.close.bind(t.sftp), t.handle);
    } catch {
      /* ignore */
    }
    emit("xfer.failed", transferSummary(t));
    return;
  } finally {
    t.writing = false;
  }
  if (t.pending.has(t.nextSeq)) void pumpUpload(t);
  else if (t.ending) await finishUpload(t);
}

async function finishUpload(t) {
  if (t.state !== "active") return;
  if (t.nextSeq <= t.lastSeq) return; // still waiting for chunks
  try {
    await sftpCall(t.sftp.close.bind(t.sftp), t.handle);
    if (t.mode) {
      const m = typeof t.mode === "number" ? t.mode : parseInt(String(t.mode), 8);
      if (Number.isFinite(m)) await sftpCall(t.sftp.chmod.bind(t.sftp), t.finalPath, m).catch(() => {});
    }
    t.state = "done";
  } catch (err) {
    t.state = "error";
    t.error = normalizeError(err);
  }
  t.finishedAt = Date.now();
  emit(t.state === "done" ? "xfer.done" : "xfer.failed", transferSummary(t));
}

async function cancelTransfer(transferId) {
  const t = transfers.get(String(transferId || ""));
  if (!t) return;
  t.state = "cancelled";
  t.finishedAt = Date.now();
  await closeTransferHandles(t);
  emit("xfer.cancelled", transferSummary(t));
}

async function startDownload({ profileId, remotePath, localName, maxBytes }) {
  const sftp = await getSftp(profileId);
  const target = String(remotePath || "").trim();
  if (!target) throw new SshConsoleError("INVALID_PATH", "缺少远程路径");
  const st = await sftpCall(sftp.stat.bind(sftp), target);
  if (st.isDirectory()) throw new SshConsoleError("IS_DIRECTORY", "文件夹下载暂不支持，请选择文件");
  const total = Number(st.size) || 0;
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : 512 * 1024 * 1024;
  if (total > limit) throw new SshConsoleError("TOO_LARGE", `文件 ${basename(target)}（${fmtSize(total)}）超过下载上限 ${fmtSize(limit)}`);
  const handle = await sftpCall(sftp.open.bind(sftp), target, "r");
  const t = createTransfer({ profileId, kind: "download", remotePath: target, localName: String(localName || basename(target)), total, done: 0, startAt: 0, state: "active", handle, sftp, seq: 0, acked: -1, reading: false, startedAt: Date.now() });
  emitProgress(t, true);
  void pumpDownload(t);
  return { transferId: t.id, total, localName: t.localName };
}

async function pumpDownload(t) {
  if (t.reading || t.state !== "active") return;
  t.reading = true;
  try {
    while (t.state === "active" && t.done < t.total && t.seq - t.acked <= DL_WINDOW) {
      const toRead = Math.min(DL_CHUNK, t.total - t.done);
      const buf = Buffer.allocUnsafe(toRead);
      const n = await new Promise((resolve, reject) => t.sftp.read(t.handle, buf, 0, toRead, t.done, (err, bytesRead) => (err ? reject(err) : resolve(bytesRead))));
      if (n <= 0) break;
      t.done += n;
      emit("xfer.chunk", { transferId: t.id, seq: t.seq++, b64: buf.subarray(0, n).toString("base64"), done: t.done, total: t.total });
      emitProgress(t);
    }
    if (t.done >= t.total) {
      await sftpCall(t.sftp.close.bind(t.sftp), t.handle);
      t.state = "done";
      t.finishedAt = Date.now();
      emit("xfer.done", transferSummary(t));
    }
  } catch (err) {
    t.state = "error";
    t.error = normalizeError(err);
    t.finishedAt = Date.now();
    emit("xfer.failed", transferSummary(t));
  } finally {
    t.reading = false;
  }
}

function ackDownload(transferId, seq) {
  const t = transfers.get(String(transferId || ""));
  if (!t) return;
  t.acked = Math.max(t.acked, Number(seq) || 0);
  void pumpDownload(t);
}

function listTransfers() {
  return Array.from(transfers.values()).map(transferSummary).filter(Boolean);
}

/* ── Command history / audit (sharded host KV, newest first in memory) ── */
async function ensureHistoryLoaded() {
  if (historyList) return historyList;
  const meta = await storageGet(KEY_HISTORY_META, { head: 0 });
  historyHead = Math.max(0, Math.min(HISTORY_SHARDS - 1, Number(meta?.head) || 0));
  historyShardsCache = await Promise.all(Array.from({ length: HISTORY_SHARDS }, (_, i) => storageGet(historyShardKey(i), [])));
  historyShardsCache = historyShardsCache.map((s) => (Array.isArray(s) ? s : []));
  const ordered = [];
  for (let i = 1; i <= HISTORY_SHARDS; i++) {
    const idx = (historyHead + i) % HISTORY_SHARDS;
    if (idx === historyHead && i !== HISTORY_SHARDS) continue;
    ordered.push(...historyShardsCache[idx]);
  }
  historyList = ordered.reverse();
  return historyList;
}

function slimHistoryEntry(e) {
  const cmd = String(e.cmd || "").slice(0, 600);
  return {
    ts: Number(e.ts) || Date.now(),
    profileId: String(e.profileId || ""),
    profileName: String(e.profileName || "").slice(0, 80),
    source: e.source === "ai" ? "ai" : "user",
    where: String(e.where || "").slice(0, 40),
    tool: String(e.tool || "").slice(0, 40),
    cmd,
    exitCode: typeof e.exitCode === "number" ? e.exitCode : null,
    durationMs: Number(e.durationMs) || 0,
    blocked: Boolean(e.blocked),
    reason: String(e.reason || "").slice(0, 200),
    out: String(e.out || "").slice(0, 300),
  };
}

async function appendHistory(entry) {
  const slim = slimHistoryEntry(entry);
  const list = await ensureHistoryLoaded();
  list.unshift(slim);
  if (list.length > HISTORY_SHARDS * HISTORY_PER_SHARD) list.length = HISTORY_SHARDS * HISTORY_PER_SHARD;
  let shard = historyShardsCache[historyHead];
  if (shard.length >= HISTORY_PER_SHARD) {
    historyHead = (historyHead + 1) % HISTORY_SHARDS;
    shard = historyShardsCache[historyHead] = [];
    await storageSet(KEY_HISTORY_META, { head: historyHead });
  }
  shard.push(slim);
  await storageSet(historyShardKey(historyHead), shard);
  emit("history.changed", { count: list.length });
  return slim;
}

async function clearHistory() {
  historyHead = 0;
  historyList = [];
  historyShardsCache = Array.from({ length: HISTORY_SHARDS }, () => []);
  await storageSet(KEY_HISTORY_META, { head: 0 });
  for (let i = 0; i < HISTORY_SHARDS; i++) await storageSet(historyShardKey(i), []);
  emit("history.changed", { count: 0 });
}

/* ── AI safety: readonly command allow-list & sensitive path guard ── */
const SAFE_COMMANDS = new Set([
  "ls", "cat", "head", "tail", "grep", "egrep", "fgrep", "rg", "wc", "stat", "file", "which", "whereis", "type", "echo",
  "pwd", "whoami", "id", "groups", "hostname", "uname", "uptime", "date", "df", "du", "free", "ps", "pgrep", "pstree",
  "top", "ss", "netstat", "ip", "ifconfig", "lsblk", "mount", "lspci", "lsusb", "lscpu", "nproc", "who", "w",
  "journalctl", "systemctl", "docker", "git", "crontab", "nginx", "node", "python3", "java", "hostnamectl",
]);
const SAFE_SUBCOMMANDS = {
  systemctl: ["status", "list-units", "list-unit-files", "list-sockets", "list-timers", "list-jobs", "is-active", "is-enabled", "is-failed", "cat", "show", "get-default", "help", "version"],
  docker: ["ps", "logs", "inspect", "images", "stats", "version", "info", "top", "port", "search"],
  git: ["status", "log", "diff", "show", "branch", "remote", "rev-parse", "describe", "tag", "ls-files", "shortlog", "blame", "cat-file", "ls-tree", "name-rev", "reflog", "grep", "show-ref", "symbolic-ref"],
  nginx: ["-t", "-T", "-v", "-V"],
  node: ["-v", "--version"],
  python3: ["-V", "--version"],
  java: ["-version", "--version"],
};
const SENSITIVE_PATTERNS = [
  /~\/\.ssh(?![\w])/, /\.ssh\//, /\.env(?=\.\w+)?(?![\w])(?!\w)/, /\.aws\//, /\.gnupg\//, /\.netrc(?![\w])/, /\.npmrc(?![\w])/,
  /\.pgpass(?![\w])/, /\.kube\//, /\.docker\/config\.json/, /\.git-credentials/, /\bid_(?:rsa|dsa|ecdsa|ed25519)(?![\w])/,
  /\b[\w.-]+\.(?:pem|key|p12|pfx|kdbx|jks)(?![\w])/, /\/etc\/shadow/, /\.bash_history/, /\.mysql_history/, /\.pypirc/,
  /\/proc\/self\/environ/, /(^|[\s"'`=:(])\.?credentials?(?:\.[\w-]+)?(?=$|[\s"'`:;,)]|$)/i, /(^|[\s"'`=:(])\.?secrets?(?:\.[\w-]+)?(?=$|[\s"'`:;,)]|$)/i,
];

function isSensitivePath(s) {
  const t = String(s || "");
  return SENSITIVE_PATTERNS.some((re) => re.test(t));
}

function tokensOf(args) {
  return String(args || "").trim().split(/\s+/).filter(Boolean);
}

/** Validate the arguments of one allow-listed command head. Returns a reason string when rejected. */
function checkSafeArgs(head, args) {
  const a = String(args || "");
  const toks = tokensOf(a);
  const nonFlag = toks.filter((t) => !t.startsWith("-"));
  const sub = SAFE_SUBCOMMANDS[head];
  if (sub) {
    const first = toks.find((t) => !t.startsWith("-"));
    if (head === "git" && first && ["-C", "--git-dir", "--work-tree"].includes(toks[0]) && toks[1]) {
      // `git -C <dir> <sub>`: skip the directory argument before looking for the subcommand
      const rest = toks.slice(2);
      const g = rest.find((t) => !t.startsWith("-"));
      if (!g || !sub.includes(g)) return `git 子命令 ${g || ""} 不在只读白名单`;
      if (/^(-c|--config-env|--exec-path|-p|--paginate|--no-pager.*output)/.test(rest[0] || "") || rest.some((t) => t.startsWith("--output") || t.startsWith("--exec-path"))) return "git 禁止 -c/--output/--exec-path 等可执行或写文件选项";
    } else {
      if (!first || !sub.includes(first)) return `${head} 子命令 ${first || ""} 不在只读白名单`;
    }
    if (head === "git") {
      if (/(^|\s)(-d|-D|-m|-M|--delete|--move|--force)(\s|$)/.test(a) && /^(branch|tag)/.test(first || "")) return `git ${first} 禁止删除/移动分支或标签`;
      if (/^remote\b/.test(first || "") && /(^|\s)(rename|rm|remove|set-url|add|prune)(\s|$)/.test(a)) return "git remote 仅允许查看";
      if (/(^|\s)(--ext-diff|--textconv|--open-files-in-pager|--output|-o\b)(\s|=|$)/.test(a)) return "git 禁止外部 diff / 输出到文件";
    }
    if (head === "docker" && first === "stats" && !a.includes("--no-stream")) return "docker stats 必须带 --no-stream";
    if (head === "docker" && /(^|\s)(-it?|--interactive)(\s|$)/.test(a)) return "docker 禁止交互选项";
    return "";
  }
  if (head === "crontab") return a.trim() === "-l" ? "" : "crontab 仅允许 -l";
  if (head === "top") return /(^|\s)-b(\s|$)/.test(a) ? "" : "top 仅允许批处理模式 -b -n1";
  if (head === "find") {
    if (/(^|\s)-(delete|exec|ok|execdir|fprint\w*|fls)(\s|$)/.test(a)) return "find 禁止 -delete/-exec/-ok/-fprint";
    return "";
  }
  if (head === "ip") {
    const bad = ["add", "del", "delete", "change", "set", "flush", "replace", "append", "move", "modify"];
    return nonFlag.some((t) => bad.includes(t)) ? "ip 仅允许查看（禁止 add/del/set/flush/change）" : "";
  }
  if (head === "journalctl") return /--vacuum|--rotate|--flush|--sync/.test(a) ? "journalctl 仅允许查询" : "";
  if (head === "hostnamectl") return /^\s*set-/.test(a) ? "hostnamectl 仅允许 status" : "";
  if (head === "hostname" || head === "mount" || head === "ifconfig") return nonFlag.length > 0 && !(head === "mount" && nonFlag.every((t) => t.startsWith("/"))) ? `${head} 不允许带参数（仅查看）` : "";
  if (head === "date") return /(^|\s)(-s|--set)(\s|=|$)/.test(a) ? "date 禁止 -s/--set" : "";
  if (isSensitivePath(a)) return "参数涉及敏感路径（凭据 / 密钥 / 环境文件），exec_safe 已拒绝读取";
  return "";
}

/** Decide whether `cmd` may run through the approval-free `exec_safe` tool. */
function validateSafeCommand(cmd) {
  const c = String(cmd || "").trim();
  if (!c) return { ok: false, reason: "命令不能为空" };
  if (/[\r\n;(){}<>`$\\]/.test(c)) return { ok: false, reason: "exec_safe 禁止换行、; ( ) { } < > 反引号、$ 替换与反斜杠" };
  if (/&&|\|\||(?:^|[^|])&/.test(c)) return { ok: false, reason: "exec_safe 禁止 && || 与后台 &" };
  if (/(^|\s)sudo(\s|$)|(^|\s)su(\s|$)/.test(c)) return { ok: false, reason: "exec_safe 禁止 sudo / su" };
  if (isSensitivePath(c)) return { ok: false, reason: "命令涉及敏感路径（凭据 / 密钥 / 环境文件），exec_safe 已拒绝" };
  const segs = c.split("|").map((s) => s.trim()).filter(Boolean);
  if (!segs.length) return { ok: false, reason: "命令不能为空" };
  for (const seg of segs) {
    const m = seg.match(/^([A-Za-z0-9_.\/-]+)(?:\s+(.*))?$/);
    if (!m) return { ok: false, reason: `无法解析命令段：${seg.slice(0, 40)}` };
    let bin = m[1];
    if (bin.includes("/")) {
      if (!/^\/(usr\/)?s?bin\/[A-Za-z0-9_.-]+$/.test(bin)) return { ok: false, reason: `不允许执行路径 ${bin}` };
      bin = basename(bin);
    }
    if (!SAFE_COMMANDS.has(bin)) return { ok: false, reason: `命令 ${bin} 不在只读白名单；如需修改服务器请改用 exec（会触发用户审批）` };
    const reason = checkSafeArgs(bin, m[2] || "");
    if (reason) return { ok: false, reason };
  }
  return { ok: true };
}

/* ── Activation: panel handlers, mention provider, AI tools ── */
export async function activate(bridge) {
  activeBridge = bridge;
  bridge.log.info(`SSH Console worker started (boot ${WORKER_BOOT_ID})`);
  lastPanelAt = 0;

  const pickOverrides = (p = {}) => {
    const o = {};
    if (p.password !== undefined && p.password !== "") o.password = String(p.password);
    if (p.passphrase !== undefined && p.passphrase !== "") o.passphrase = String(p.passphrase);
    if (p.privateKey !== undefined && p.privateKey !== "") o.privateKey = String(p.privateKey);
    return o;
  };
  // Every panel handler is registered through these two: a call from the panel is also the signal that a panel is attached.
  const handle = (method, fn) => bridge.panels.handle(method, async (params) => { markPanelActivity(); return fn(params); });
  const onPost = (event, fn) => bridge.panels.on(event, (payload) => { markPanelActivity(); fn(payload); });
  onPost("ssh.hbAck", () => {});

  const endUpload = async ({ transferId, lastSeq }) => {
    const t = transfers.get(String(transferId || ""));
    if (!t || t.state !== "active") return { ok: false };
    t.ending = true;
    t.lastSeq = Number(lastSeq);
    if (!t.writing) {
      if (t.pending.has(t.nextSeq)) void pumpUpload(t);
      else await finishUpload(t);
    }
    return { ok: true };
  };

  /* ── Sessions & profiles ── */
  handle("ping", async () => ({ ok: true, bootId: WORKER_BOOT_ID, ts: Date.now() }));
  handle("ssh.getState", async () => ({
    ...(getSessionsPayload()),
    profiles: (await loadProfiles()).map(publicProfile),
    transfers: listTransfers(),
    knownHostsCount: Object.keys(await loadKnownHosts()).length,
    pendingHostKeys: Array.from(pendingHostKeys.entries()).map(([profileId, info]) => ({ profileId, ...info })),
  }));
  handle("ssh.saveProfile", async (params) => {
    const raw = params?.profile;
    if (!raw || typeof raw !== "object") throw new SshConsoleError("INVALID_PROFILE", "缺少服务器配置");
    const list = await loadProfiles();
    const existing = list.find((p) => p.id === raw.id);
    const norm = normalizeProfile(raw, existing);
    if (norm.jumpProfileId && norm.jumpProfileId === norm.id) throw new SshConsoleError("INVALID_PROFILE", "跳板机不能是服务器自身");
    if (existing) Object.assign(existing, norm);
    else list.push(norm);
    await saveProfiles();
    return publicProfile(norm);
  });
  handle("ssh.deleteProfile", async (params) => {
    const id = String(params?.profileId || "");
    if (!id) throw new SshConsoleError("INVALID_PROFILE", "缺少 profileId");
    if (sessions.has(id)) await closeSession(id, "deleted");
    for (const [sid, sh] of shells.entries()) if (sh.profileId === id) await closeShell(sid);
    profilesCache = (profilesCache || []).filter((p) => p.id !== id);
    for (const p of profilesCache) if (p.jumpProfileId === id) delete p.jumpProfileId;
    pendingHostKeys.delete(id);
    await saveProfiles();
    emitSessionChanged();
    return { ok: true };
  });
  handle("ssh.connect", async (params) => {
    const session = await ensureSession(String(params?.profileId || ""), pickOverrides(params));
    return { ok: true, profile: publicProfile(session.profile), session: sessionSummary(session.profileId, session) };
  });
  handle("ssh.disconnect", async (params) => {
    await closeSession(String(params?.profileId || ""), "user");
    return { ok: true };
  });
  handle("ssh.test", async (params) => {
    const norm = normalizeProfile(params?.profile, null);
    const started = Date.now();
    try {
      const session = await connectProfile(norm, pickOverrides(params));
      const result = { ok: true, ms: Date.now() - started, authMethod: session.authMethod, hostKey: session.hostKey || null };
      await closeSession(norm.id, "test");
      return result;
    } catch (err) {
      const ms = Date.now() - started;
      if (err instanceof SshConsoleError && err.code === "HOSTKEY_UNKNOWN") return { ok: false, needTrust: true, ms, hostKey: err.hostKey || pendingHostKeys.get(norm.id) || null };
      if (err instanceof SshConsoleError && err.code === "NEED_CREDENTIALS") return { ok: false, needCredentials: true, kind: err.kind, ms };
      if (err instanceof SshConsoleError) return { ok: false, error: err.message, ms };
      return { ok: false, error: normalizeError(err), ms };
    }
  });
  handle("hostkey.trust", async (p) => {
    if (!p?.host || !p?.fingerprint) throw new SshConsoleError("INVALID_PARAMS", "缺少主机指纹信息");
    const known = await loadKnownHosts();
    known[hostKeyId(p.host, Number(p.port) || DEFAULT_PORT)] = { fingerprint: String(p.fingerprint), keyType: String(p.keyType || ""), keyTypeName: String(p.keyTypeName || ""), firstSeenAt: Date.now(), lastVerifiedAt: Date.now() };
    await saveKnownHosts();
    return { ok: true };
  });
  handle("hostkey.forget", async (p) => {
    const known = await loadKnownHosts();
    delete known[hostKeyId(p?.host, Number(p?.port) || DEFAULT_PORT)];
    await saveKnownHosts();
    return { ok: true };
  });
  handle("auth.answer", async (p) => {
    const k = pendingKbd.get(String(p?.profileId || ""));
    if (!k) throw new SshConsoleError("NO_PROMPT", "没有等待中的认证提示");
    pendingKbd.delete(String(p.profileId));
    clearTimeout(k.timer);
    k.finish(Array.isArray(p.answers) ? p.answers.map((x) => String(x ?? "")) : k.prompts.map(() => ""));
    return { ok: true };
  });

  /* ── Terminals ── */
  handle("term.open", async (p) => openShell(String(p?.profileId || ""), p || {}));
  handle("term.close", async (p) => {
    await closeShell(String(p?.streamId || ""));
    return { ok: true };
  });
  handle("term.resize", async (p) => {
    const sh = getShell(String(p?.streamId || ""));
    const rows = Math.max(2, Math.min(400, Number(p?.rows) || sh.rows));
    const cols = Math.max(10, Math.min(600, Number(p?.cols) || sh.cols));
    sh.rows = rows;
    sh.cols = cols;
    try {
      sh.stream.setWindow(rows, cols, rows * 16, cols * 8);
    } catch {
      /* ignore */
    }
    return { ok: true };
  });
  handle("term.snapshot", async (p) => {
    const sh = shells.get(String(p?.streamId || ""));
    if (!sh) return { alive: false, b64: "", rows: 0, cols: 0 };
    flushShell(sh);
    return { alive: sh.alive, rows: sh.rows, cols: sh.cols, b64: ringBytes(sh).toString("base64") };
  });
  handle("term.send", async (p) => {
    const sh = getShell(String(p?.streamId || ""));
    sh.stream.write(String(p?.data || ""));
    return { ok: true };
  });
  onPost("term.input", (p) => {
    const sh = shells.get(String(p?.streamId || ""));
    if (sh && sh.alive) sh.stream.write(String(p?.data || ""));
  });

  /* ── Local FS (dual-pane file browser) ── */
  handle("local.info", async () => localInfo());
  handle("local.list", async (p) => localList(p?.path));
  handle("local.mkdir", async (p) => localMkdir(p?.path));
  handle("local.touch", async (p) => localTouch(p?.path));
  handle("local.rename", async (p) => {
    await localRename(p?.from, p?.to);
    return { ok: true };
  });
  handle("local.delete", async (p) => {
    await localDelete(p?.path, { recursive: Boolean(p?.recursive) });
    return { ok: true };
  });
  handle("local.expand", async (p) => localExpand(p?.paths));

  /* ── SFTP ── */
  handle("sftp.list", async (p) => sftpList(String(p?.profileId || ""), p?.path));
  handle("sftp.expand", async (p) => sftpExpand(String(p?.profileId || ""), p?.paths));
  handle("sftp.stat", async (p) => sftpStat(String(p?.profileId || ""), p?.path));
  handle("sftp.realpath", async (p) => sftpRealpath(String(p?.profileId || ""), p?.path));
  handle("sftp.mkdir", async (p) => {
    await sftpMkdir(String(p?.profileId || ""), p?.path);
    return { ok: true };
  });
  handle("sftp.touch", async (p) => {
    await sftpTouch(String(p?.profileId || ""), p?.path);
    return { ok: true };
  });
  handle("sftp.rename", async (p) => {
    await sftpRename(String(p?.profileId || ""), p?.from, p?.to);
    return { ok: true };
  });
  handle("sftp.delete", async (p) => {
    await sftpDelete(String(p?.profileId || ""), p?.path, { recursive: Boolean(p?.recursive) });
    return { ok: true };
  });
  handle("sftp.chmod", async (p) => {
    await sftpChmod(String(p?.profileId || ""), p?.path, p?.mode, Boolean(p?.recursive));
    return { ok: true };
  });

  /* ── Transfers ── */
  handle("xfer.start", async (p) => startUpload(p || {}));
  handle("xfer.uploadLocal", async (p) => startLocalUpload(p || {}));
  handle("xfer.downloadLocal", async (p) => startLocalDownload(p || {}));
  handle("xfer.resolve", async (p) => resolveUploadConflict(p || {}));
  handle("xfer.end", async (p) => endUpload(p || {}));
  handle("xfer.cancel", async (p) => {
    await cancelTransfer(String(p?.transferId || ""));
    return { ok: true };
  });
  handle("xfer.download", async (p) => startDownload(p || {}));
  handle("xfer.list", async () => listTransfers());
  handle("xfer.clear", async (p) => {
    transfers.delete(String(p?.transferId || ""));
    return { ok: true };
  });
  onPost("xfer.chunk", (p) => {
    const t = transfers.get(String(p?.transferId || ""));
    if (!t || t.state !== "active" || t.kind !== "upload") return;
    t.pending.set(Number(p?.seq) || 0, Buffer.from(String(p?.b64 || ""), "base64"));
    void pumpUpload(t);
  });
  onPost("xfer.end", (p) => void endUpload(p || {}));
  onPost("xfer.ackDownload", (p) => ackDownload(String(p?.transferId || ""), p?.seq));

  /* ── History ── */
  handle("history.list", async (p) => (await ensureHistoryLoaded()).slice(0, Math.max(1, Math.min(1000, Number(p?.limit) || 300))));
  handle("history.append", async (p) => appendHistory({ ...(p || {}), source: p?.source === "ai" ? "ai" : "user" }));
  handle("history.clear", async () => {
    await clearHistory();
    return { ok: true };
  });

    /* ── @ssh mention provider ── */
  function maskHostString(host) {
    const h = String(host || "");
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
      const p = h.split(".");
      return `${p[0]}.•••.•••.${p[3]}`;
    }
    if (h.length <= 4) return h ? `${h[0]}•••${h[h.length - 1]}` : h;
    return `${h.slice(0, 2)}•••${h.slice(-2)}`;
  }
  async function maskHost(host) {
    const settings = await getSettings();
    return settings.aiMaskHost === false ? String(host || "") : maskHostString(host);
  }
  const envLabel = (env) => ({ prod: "生产", stage: "预发", test: "测试", local: "本地" })[env] || String(env || "");
  const policyLabel = (policy) => ({ disabled: "禁止", readonly: "仅只读白名单", ask: "每次审批" })[policy] || "每次审批";
  const envBadge = (p) => ({ text: envLabel(p.env) + (p.env === "prod" ? " · AI只读" : ""), tone: p.env === "prod" ? "danger" : p.env === "stage" ? "warning" : p.env === "local" ? "success" : "info" });

  if (bridge.mentions && typeof bridge.mentions.register === "function") {
    bridge.mentions.register("ssh", {
      async search(query, opts) {
        const limit = Math.min(Math.max(Number(opts?.limit) || 20, 1), 50);
        const q = String(query || "").trim().toLowerCase();
        const list = await loadProfiles();
        const out = [];
        for (const p of list) {
          const hay = `${p.name} ${p.host} ${p.username} ${p.env} ${envLabel(p.env)}`.toLowerCase();
          if (q && !hay.includes(q)) continue;
          const live = isSessionUsable(sessions.get(p.id));
          out.push({
            id: `srv:${p.id}`,
            label: p.name,
            detail: `${p.username}@${await maskHost(p.host)}:${p.port} · ${live ? "已连接" : "工具调用时自动连接"}${p.jumpProfileId ? " · 经跳板" : ""}`,
            group: "服务器",
            icon: "terminal",
            badge: envBadge(p),
          });
          if (out.length >= limit) break;
        }
        return out;
      },
      async resolve(itemId) {
        const m = String(itemId || "").match(/^srv:(.+)$/);
        const profile = m ? await findProfile(m[1]) : null;
        if (!profile) throw new Error(`无效的 @ssh 引用标识：${itemId}`);
        const live = isSessionUsable(sessions.get(profile.id));
        const f = profile.facts || {};
        const lines = [
          `[sshconsole] 服务器「${profile.name}」 profileId=${profile.id}`,
          `- 环境: ${envLabel(profile.env)} | 主机: ${profile.username}@${await maskHost(profile.host)}:${profile.port} | 状态: ${live ? "已连接" : "未连接（工具调用时自动连接）"}${profile.jumpProfileId ? " | 经跳板机" : ""}`,
        ];
        if (f.os || f.kernel) {
          lines.push(`- 系统: ${f.os || ""} · ${f.kernel || ""} ${f.arch || ""}${f.cpu ? ` · ${f.cpu} 核` : ""}${f.mem ? ` · 内存 ${f.mem}` : ""}${f.uptime ? ` · 已运行 ${f.uptime}` : ""}`);
        } else {
          lines.push("- 系统: 尚未采集（首次连接后自动采集 OS / 内核 / 架构）");
        }
        if (f.shell || f.user || f.hostname) lines.push(`- 登录: ${f.user || profile.username}@${f.hostname || ""} · shell ${f.shell || "未知"}`);
        if (profile.lastPath) lines.push(`- 最近浏览目录: ${profile.lastPath}`);
        lines.push(`- AI 策略: ${policyLabel(profile.aiPolicy)}${profile.aiPolicy === "readonly" ? "（exec / write_file 会被拒绝；需要修改服务器时请提示用户在终端手动执行）" : ""}`);
        lines.push(`- 工具: plugin_sshconsole_exec_safe（白名单只读命令，免审批）、plugin_sshconsole_exec（任意命令，需用户审批，禁止 sudo）、plugin_sshconsole_list_dir / read_file（只读）、plugin_sshconsole_write_file（需审批，自动备份）。所有 profileId 参数填 "${profile.id}"。`);
        return {
          contextText: lines.join("\n"),
          summary: `${profile.name} · ${f.os || profile.username + "@" + (await maskHost(profile.host))}`,
          suggestedTools: ["plugin_sshconsole_exec_safe", "plugin_sshconsole_list_dir", "plugin_sshconsole_read_file", "plugin_sshconsole_exec", "plugin_sshconsole_write_file", "plugin_sshconsole_list_hosts"],
        };
      },
    });
  }

  /* ── Controlled AI tools ── */
  function formatExecResult(res) {
    const head = `$ ${res.command}\n[exit ${res.exitCode}${res.signal ? ` signal ${res.signal}` : ""} · ${res.durationMs} ms${res.timedOut ? " · 超时已终止" : ""}${res.aborted ? " · 已取消" : ""}${res.truncated ? " · 输出已截断" : ""}]`;
    const out = res.stdout || (res.stderr ? "" : "(no output)");
    return `${head}\n${out}${res.stderr ? `\n[stderr]\n${res.stderr}` : ""}`;
  }

  if (bridge.tools && typeof bridge.tools.register === "function") {
    const resolveProfileArg = async (args) => {
      const key = String(args?.profileId || args?.profile || "").trim();
      if (!key) throw new SshConsoleError("PROFILE_REQUIRED", "缺少 profileId：请先调用 plugin_sshconsole_list_hosts 获取已保存服务器的 profileId");
      const p = await findProfile(key);
      if (!p) throw new SshConsoleError("PROFILE_NOT_FOUND", `找不到服务器 "${key}"，请调用 plugin_sshconsole_list_hosts 查看可用服务器`);
      return p;
    };
    const policyBlocks = (p, write) =>
      p.aiPolicy === "disabled"
        ? "该服务器已禁止 AI 执行命令或文件操作（AI 策略 = 禁止）。请提示用户在服务器工作台中调整该服务器的 AI 策略，或手动执行。"
        : write && p.aiPolicy === "readonly"
          ? `该服务器（${envLabel(p.env)}环境）仅允许 AI 执行只读白名单命令（exec_safe）。需要修改服务器时，请提示用户在服务器工作台终端手动执行，或请用户把该服务器的 AI 策略改为「每次审批」。`
          : "";
    const aiRecord = (p, info) =>
      appendHistory({ profileId: p.id, profileName: p.name, source: "ai", tool: info.tool || "", cmd: info.cmd || "", exitCode: info.exitCode ?? null, durationMs: info.durationMs || 0, blocked: Boolean(info.blocked), reason: info.reason || "", out: info.out || "" }).catch(() => {});
    const aiActivity = (p, info) => emit("ai.activity", { profileId: p.id, profileName: p.name, env: p.env, ts: Date.now(), ...info });

    /** Runs an AI-initiated command, mirroring phases to the panel and recording the audit entry. */
    const runAiExec = async (p, { tool, cmd, cwd, timeoutMs, ctx, maxOut, reason }) => {
      aiActivity(p, { phase: "start", tool, cmd, cwd: cwd || "", reason: reason || "", approved: tool === "exec" });
      let lastAt = 0;
      try {
        const res = await runExec(p.id, {
          cmd,
          cwd,
          timeoutMs,
          maxOut,
          signal: ctx?.signal,
          onChunk: (text) => {
            const now = Date.now();
            if (now - lastAt < 120) return;
            lastAt = now;
            aiActivity(p, { phase: "output", tool, cmd, chunk: text.slice(0, 4000) });
          },
        });
        aiActivity(p, { phase: "end", tool, cmd, exitCode: res.exitCode, durationMs: res.durationMs, timedOut: res.timedOut, aborted: res.aborted, stdout: res.stdout.slice(0, 6000), stderr: res.stderr.slice(0, 2000) });
        void aiRecord(p, { tool, cmd: res.command, exitCode: res.exitCode, durationMs: res.durationMs, out: (res.stdout || res.stderr).slice(-300) });
        return res;
      } catch (err) {
        const text = normalizeError(err);
        aiActivity(p, { phase: "error", tool, cmd, error: text });
        void aiRecord(p, { tool, cmd, exitCode: -1, out: text.slice(-300) });
        throw err;
      }
    };

    bridge.tools.register(
      {
        name: "list_hosts",
        description: "List saved SSH servers with exact profileId, name, env, user, masked host, connected state, AI policy and cached OS facts. Call this first if you do not have the exact profileId.",
        inputSchema: { type: "object", properties: {} },
        riskLevel: "readonly",
        activation: "on-mention",
      },
      async () => {
        try {
          const list = await loadProfiles();
          if (!list.length) return { content: "当前没有已保存的服务器，请先在 Mcode 服务器工作台中新建服务器。" };
          const rows = [];
          for (const p of list) {
            rows.push({ profileId: p.id, name: p.name, env: p.env, envLabel: envLabel(p.env), user: p.username, host: await maskHost(p.host), port: p.port, connected: isSessionUsable(sessions.get(p.id)), aiPolicy: p.aiPolicy, viaJumpHost: Boolean(p.jumpProfileId), os: p.facts?.os || "", arch: p.facts?.arch || "" });
          }
          return { content: JSON.stringify(rows, null, 2) };
        } catch (err) {
          return { content: normalizeError(err), isError: true };
        }
      },
    );

    bridge.tools.register(
      {
        name: "exec_safe",
        description:
          "Run a READ-ONLY command on a saved server WITHOUT approval. Strict allow-list: only inspection commands (ls, cat, tail, grep, ps, df, du, journalctl, systemctl status, docker ps/logs, git log/status/diff, …) with no ; && || | chaining beyond allow-listed pipes, no redirection, no $(), no sudo, and no sensitive paths (.env, ~/.ssh, *.pem, credentials). Use it for diagnosing logs, processes, disk and service state. Use exec for anything that changes the server.",
        inputSchema: {
          type: "object",
          properties: {
            profileId: { type: "string", description: "Saved server id (from @ssh context or list_hosts)" },
            cmd: { type: "string", description: "Single read-only command, e.g. 'tail -n 100 /var/log/app.log' or 'ps aux | grep node'" },
            cwd: { type: "string", description: "Optional working directory" },
          },
          required: ["profileId", "cmd"],
        },
        riskLevel: "readonly",
        activation: "on-mention",
      },
      async (args, ctx) => {
        try {
          const p = await resolveProfileArg(args);
          const cmd = String(args.cmd || "").trim();
          const cwd = args.cwd ? String(args.cwd) : undefined;
          const blocked = policyBlocks(p, false);
          if (blocked) {
            void aiRecord(p, { tool: "exec_safe", cmd, blocked: true, reason: "AI 策略 disabled" });
            aiActivity(p, { phase: "blocked", tool: "exec_safe", cmd, reason: blocked });
            return { content: blocked, isError: true };
          }
          const check = validateSafeCommand(cmd);
          const reason = cwd && isSensitivePath(cwd) ? "cwd 涉及敏感路径" : check.ok ? "" : check.reason;
          if (reason) {
            void aiRecord(p, { tool: "exec_safe", cmd, blocked: true, reason });
            aiActivity(p, { phase: "blocked", tool: "exec_safe", cmd, reason });
            return { content: `exec_safe 已拒绝：${reason}`, isError: true };
          }
          const res = await runAiExec(p, { tool: "exec_safe", cmd, cwd, timeoutMs: 20000, maxOut: 32 * 1024, ctx });
          return { content: formatExecResult(res), isError: res.timedOut || res.aborted };
        } catch (err) {
          return { content: normalizeError(err), isError: true };
        }
      },
    );

    bridge.tools.register(
      {
        name: "exec",
        description:
          "Run an ARBITRARY command on a saved server after the user approves it in the host approval card. Refused on servers whose AI policy is readonly (production default) and for sudo/su (non-interactive channel cannot enter passwords) — ask the user to run privileged commands in the terminal instead. 25s timeout; for long-running jobs ask the user to start them from the terminal. Output is mirrored to the SSH Console panel and recorded in its audit history.",
        inputSchema: {
          type: "object",
          properties: {
            profileId: { type: "string", description: "Saved server id" },
            cmd: { type: "string", description: "Command to execute" },
            cwd: { type: "string", description: "Optional working directory" },
            reason: { type: "string", description: "Brief explanation shown to the user in the approval card / panel" },
            timeoutMs: { type: "number", description: "Optional timeout, max 25000" },
          },
          required: ["profileId", "cmd"],
        },
        riskLevel: "write",
        activation: "on-mention",
      },
      async (args, ctx) => {
        try {
          const p = await resolveProfileArg(args);
          const cmd = String(args.cmd || "").trim();
          const cwd = args.cwd ? String(args.cwd) : undefined;
          const reason = String(args.reason || "").trim();
          if (!cmd) return { content: "命令不能为空", isError: true };
          let blocked = policyBlocks(p, true);
          if (!blocked && /(^|\s)sudo(\s|$)|(^|\s)su(\s|$)/.test(cmd)) blocked = "exec 不允许 sudo / su（非交互通道无法输入密码）。请提示用户在服务器工作台终端手动执行需要提权的命令。";
          if (blocked) {
            void aiRecord(p, { tool: "exec", cmd, blocked: true, reason: blocked.slice(0, 160) });
            aiActivity(p, { phase: "blocked", tool: "exec", cmd, reason: blocked });
            return { content: blocked, isError: true };
          }
          const res = await runAiExec(p, { tool: "exec", cmd, cwd, timeoutMs: Math.max(1000, Math.min(25000, Number(args.timeoutMs) || 25000)), maxOut: 32 * 1024, ctx, reason });
          return { content: formatExecResult(res), isError: res.timedOut || res.aborted };
        } catch (err) {
          return { content: normalizeError(err), isError: true };
        }
      },
    );

    bridge.tools.register(
      {
        name: "read_file",
        description: "Read a remote TEXT file (≤64 KiB, optional line range) over SFTP. Refuses binaries and sensitive paths such as .env, ~/.ssh, *.pem, credentials. Use it for config files, scripts and small logs; use exec_safe tail/journalctl for large logs.",
        inputSchema: {
          type: "object",
          properties: {
            profileId: { type: "string", description: "Saved server id" },
            path: { type: "string", description: "Absolute remote path" },
            offsetLine: { type: "number", description: "0-based first line to return (default 0)" },
            limitLines: { type: "number", description: "Max lines to return (default 400)" },
          },
          required: ["profileId", "path"],
        },
        riskLevel: "readonly",
        activation: "on-mention",
      },
      async (args) => {
        try {
          const p = await resolveProfileArg(args);
          const path = String(args.path || "").trim();
          if (!path) return { content: "缺少 path", isError: true };
          const blocked = policyBlocks(p, false);
          if (blocked) return { content: blocked, isError: true };
          if (isSensitivePath(path)) {
            void aiRecord(p, { tool: "read_file", cmd: `read ${path}`, blocked: true, reason: "敏感路径" });
            aiActivity(p, { phase: "blocked", tool: "read_file", cmd: `read ${path}`, reason: "敏感路径拒绝" });
            return { content: `read_file 已拒绝：${path} 属于敏感路径（凭据 / 密钥 / 环境文件），AI 不可读取。`, isError: true };
          }
          const r = await sftpReadText(p.id, path, { maxBytes: 64 * 1024, offsetLine: Number(args.offsetLine) || 0, limitLines: Number(args.limitLines) || 400 });
          void aiRecord(p, { tool: "read_file", cmd: `read ${path}`, exitCode: 0, out: `${r.totalLines} lines` });
          aiActivity(p, { phase: "read", tool: "read_file", cmd: `read ${path}`, bytes: r.size, lines: r.totalLines });
          return { content: `# ${path} (${r.totalLines} lines, ${fmtSize(r.size)}${r.truncated ? ", truncated" : ""})\n${r.text}` };
        } catch (err) {
          return { content: normalizeError(err), isError: true };
        }
      },
    );

    bridge.tools.register(
      {
        name: "list_dir",
        description: "List a remote directory over SFTP (name, type, size, permissions, owner, mtime; max 200 entries, optional keyword filter). Readonly metadata call for exploring project paths before read_file / exec.",
        inputSchema: {
          type: "object",
          properties: {
            profileId: { type: "string", description: "Saved server id" },
            path: { type: "string", description: "Absolute remote directory path (default: home)" },
            keyword: { type: "string", description: "Optional substring filter on names" },
          },
          required: ["profileId"],
        },
        riskLevel: "readonly",
        activation: "on-mention",
      },
      async (args) => {
        try {
          const p = await resolveProfileArg(args);
          const blocked = policyBlocks(p, false);
          if (blocked) return { content: blocked, isError: true };
          const path = String(args.path || ".").trim() || ".";
          const r = await sftpList(p.id, path);
          const kw = String(args.keyword || "").trim().toLowerCase();
          const entries = r.entries.filter((e) => !kw || e.name.toLowerCase().includes(kw)).slice(0, 200);
          const pad = (n) => String(n).padStart(6);
          const lines = entries.map((e) => `${e.perms.padEnd(10)} ${String(e.owner || e.uid || "-").padEnd(10)} ${pad(fmtSize(e.size))} ${new Date(e.mtime).toISOString().slice(0, 16).replace("T", " ")} ${e.name}${e.type === "dir" ? "/" : ""}${e.target ? ` -> ${e.target}` : ""}`);
          void aiRecord(p, { tool: "list_dir", cmd: `ls ${r.path}`, exitCode: 0, out: `${entries.length} entries` });
          return { content: `# ${r.path} (${entries.length} entries)\n${lines.join("\n") || "(empty)"}` };
        } catch (err) {
          return { content: normalizeError(err), isError: true };
        }
      },
    );

    bridge.tools.register(
      {
        name: "write_file",
        description:
          "Write / overwrite a SMALL remote text file (≤256 KiB) after user approval. An existing file is first backed up to <name>.bak-<timestamp> (shown in the panel with a rollback hint), then replaced atomically. Refused on readonly-policy servers and for sensitive paths. Ask the user to confirm the exact path and content before calling.",
        inputSchema: {
          type: "object",
          properties: {
            profileId: { type: "string", description: "Saved server id" },
            path: { type: "string", description: "Absolute remote file path (parent directory must exist)" },
            content: { type: "string", description: "Full file content" },
            reason: { type: "string", description: "Why this file must change (shown in approval card)" },
          },
          required: ["profileId", "path", "content"],
        },
        riskLevel: "write",
        activation: "on-mention",
      },
      async (args) => {
        try {
          const p = await resolveProfileArg(args);
          const path = String(args.path || "").trim();
          const content = String(args.content ?? "");
          const reason = String(args.reason || "").trim();
          if (!path) return { content: "缺少 path", isError: true };
          if (args.content === undefined) return { content: "缺少 content", isError: true };
          const blocked = policyBlocks(p, true) || (isSensitivePath(path) ? `write_file 已拒绝：${path} 属于敏感路径（凭据 / 密钥 / 环境文件）。` : "");
          if (blocked) {
            void aiRecord(p, { tool: "write_file", cmd: `write ${path}`, blocked: true, reason: blocked.slice(0, 160) });
            aiActivity(p, { phase: "blocked", tool: "write_file", cmd: `write ${path}`, reason: blocked });
            return { content: blocked, isError: true };
          }
          const bytes = Buffer.byteLength(content, "utf8");
          if (bytes > 256 * 1024) return { content: `write_file 仅支持 ≤256 KiB 的文本文件（当前 ${fmtSize(bytes)}）`, isError: true };
          aiActivity(p, { phase: "start", tool: "write_file", cmd: `write ${path} (${fmtSize(bytes)})`, reason, approved: true });
          const sftp = await getSftp(p.id);
          const st = await sftpCall(sftp.stat.bind(sftp), path).catch(() => null);
          if (st?.isDirectory()) return { content: `${path} 是目录，不能写入`, isError: true };
          const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
          let backup = "";
          if (st) {
            backup = `${path}.bak-${stamp}`;
            await sftpCall(sftp.rename.bind(sftp), path, backup);
          }
          const tmp = `${path}.mcode-tmp-${Date.now().toString(36)}`;
          try {
            await sftpCall(sftp.writeFile.bind(sftp), tmp, content, { mode: st ? (Number(st.mode) & 0o777) || 0o644 : 0o644 });
            await sftpCall(sftp.rename.bind(sftp), tmp, path);
          } catch (err) {
            if (backup) await sftpCall(sftp.rename.bind(sftp), backup, path).catch(() => {});
            await sftpCall(sftp.unlink.bind(sftp), tmp).catch(() => {});
            throw err;
          }
          void aiRecord(p, { tool: "write_file", cmd: `write ${path}`, exitCode: 0, out: `${fmtSize(bytes)}${backup ? ` backup ${backup}` : ""}` });
          aiActivity(p, { phase: "end", tool: "write_file", cmd: `write ${path} (${fmtSize(bytes)})`, exitCode: 0, bytes, backup });
          return { content: `已写入 ${path}（${fmtSize(bytes)}）${backup ? `。原文件已备份为 ${backup}（如需回滚可在服务器工作台历史中操作或执行 mv ${shellQuote(backup)} ${shellQuote(path)}）` : ""}。` };
        } catch (err) {
          return { content: normalizeError(err), isError: true };
        }
      },
    );
  }

  bridge.onDispose(async () => {
    for (const k of pendingKbd.values()) clearTimeout(k.timer);
    pendingKbd.clear();
    const running = Array.from(execs.values());
    execs.clear();
    for (const e of running) {
      try {
        e.cancel();
      } catch {
        /* ignore */
      }
    }
    for (const t of transfers.values()) {
      t.state = "cancelled";
      await closeTransferHandles(t);
    }
    transfers.clear();
    await closeAllSessions();
    shells.clear();
    lastPanelAt = 0;
    bridge.log.info("SSH Console worker disposed");
    activeBridge = null;
  });
}
