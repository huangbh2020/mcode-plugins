/// <reference path="../schemas/plugin-types.d.ts" />
/**
 * Mcode SSH Console v1.0 — Frontend (zero npm dependencies beyond the bundled xterm.js vendor file)
 *
 * Runs inside Mcode's isolated sandboxed webview. Every SSH/SFTP byte flows through worker.mjs via
 * `mcode.plugin.request/post`; this file only renders UI, streams terminal I/O and manages panel state.
 */
import { Terminal, FitAddon, SearchAddon, WebLinksAddon } from "./vendor/xterm.js";

type Env = "prod" | "stage" | "test" | "local";
type AuthType = "password" | "key" | "agent" | "kbd";
type AiPolicy = "disabled" | "readonly" | "ask";

interface Profile {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  env: Env;
  auth: { type: AuthType; keySource?: "file" | "paste"; keyPath?: string; agentPath?: string };
  saveSecrets: boolean;
  aiPolicy: AiPolicy;
  confirmDangerous: boolean;
  jumpProfileId?: string;
  startupDir: string;
  autoTerminal: boolean;
  keepaliveSec: number;
  timeoutSec: number;
  term: string;
  lastConnectedAt?: number;
  lastPath?: string;
  facts?: Record<string, string> | null;
  createdAt?: number;
}
interface SessionInfo { profileId: string; connectedAt: number; lastActivityAt: number; authMethod: string; facts?: Record<string, string> | null }
interface ShellInfo { streamId: string; profileId: string; alive: boolean; rows: number; cols: number; openedAt: number }
interface FileEntry { name: string; type: "dir" | "file" | "link" | "other"; size: number; mode: number; perms: string; uid: number | null; gid: number | null; owner: string; group: string; mtime: number; target?: string; linkTo?: "dir" | "file" | "other" }
interface LocalEntry { name: string; type: "dir" | "file" | "link" | "other"; size: number; mtime: number; ext: string; linkTo?: "dir" | "file" | "other" }
interface ConflictInfo { remoteSize: number; remoteMtime: number; sourceSize?: number; sourceMtime?: number; direction?: "upload" | "download" }
interface TransferInfo { transferId: string; profileId: string; kind: "upload" | "download"; localName: string; localPath?: string; remotePath: string; direct?: boolean; total: number; done: number; state: string; speed: number; error: string; conflict?: ConflictInfo | null; startedAt: number; finishedAt: number; note?: string }
interface HistoryEntry { ts: number; profileId: string; profileName: string; source: "user" | "ai"; where: string; tool: string; cmd: string; exitCode: number | null; durationMs: number; blocked: boolean; reason: string; out: string }
interface HostKeyInfo { host: string; port: number; keyType: string; keyTypeName: string; fingerprint: string; old?: { fingerprint: string; keyTypeName?: string; firstSeenAt?: number } }
interface TermTab { id: string; streamId: string | null; profileId: string; title: string; label?: string; status: "opening" | "open" | "exited"; page: HTMLDivElement | null; term: Terminal | null; fit: FitAddon | null; search: SearchAddon | null; openedAt: number; lastExit?: string; needsSnapshot?: boolean; cachedScroll?: string; lastStreamId?: string }
interface UploadJob { id: string; profileId: string; file: File; localName: string; remotePath: string; size: number; transferId: string; state: "queued" | "active" | "conflict" | "done" | "skipped" | "error" | "cancelled"; seq: number; offset: number; unacked: Set<number>; startAt: number; note: string; error?: string; ended?: boolean; pumping?: boolean; createdAt: number }
interface DirectTransferJob { id: string; profileId: string; kind: "upload" | "download"; localPath: string; remotePath: string; localName: string; size: number; transferId: string; state: "queued" | "active" | "conflict" | "done" | "skipped" | "error" | "cancelled"; note: string; error?: string; dirReady?: boolean; createdAt: number }
interface SecretsMap { [profileId: string]: { password?: string; passphrase?: string; privateKey?: string } }

const $ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector(s) as T | null;
const $$ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => Array.from(r.querySelectorAll(s)) as T[];
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
const uid = (p = "id") => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const nowT = () => new Date().toTimeString().slice(0, 8);
const fmtSize = (b: number | null | undefined) => { const n = Number(b) || 0; if (n < 1024) return `${n} B`; if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`; if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`; return `${(n / 1073741824).toFixed(2)} GB`; };
const fmtDur = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)}m ${Math.floor((ms % 60000) / 1000)}s`);
const fmtClock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const ss = s % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${m}:${String(ss).padStart(2, "0")}`; };
const fmtMtime = (ms: number) => { const d = new Date(ms); const p = (n: number) => String(n).padStart(2, "0"); if (d.getFullYear() !== new Date().getFullYear()) return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const ENV_LABEL: Record<Env, string> = { prod: "生产", stage: "预发", test: "测试", local: "本地" };
const POLICY_LABEL: Record<AiPolicy, string> = { disabled: "禁止", readonly: "仅只读白名单", ask: "每次审批" };
const AUTH_LABEL: Record<AuthType, string> = { password: "密码", key: "私钥", agent: "Agent", kbd: "键盘交互" };
const LS_PREFIX = "sshconsole:";
const KEY_LAYOUT = "ui:layout";
const KEY_ACTIVE = "ui:last";
const UPLOAD_CHUNK = 64 * 1024;
const UPLOAD_WINDOW = 4;
const CODE_EXT = /\.(js|mjs|cjs|ts|tsx|jsx|json|ya?ml|toml|ini|conf|cfg|sh|bash|zsh|py|rb|go|rs|java|kt|c|cpp|h|hpp|cs|php|sql|html|css|scss|vue|xml|tf|mod|service|timer|lock|gradle|properties|env\.example)$/i;
const ARCHIVE_EXT = /\.(zip|tar|gz|tgz|bz2|xz|7z|rar|jar|war|ear|deb|rpm|apk|iso|img|whl)$/i;
const SECRET_FILE = /^(\.env(\..+)?|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(pem|key|p12|pfx|kdbx)|\.netrc|\.npmrc|\.pgpass|\.git-credentials|authorized_keys|known_hosts|credentials(\..+)?)$/i;

const ICONS: Record<string, string> = {
  server: '<rect x="2" y="3" width="20" height="7" rx="2"/><rect x="2" y="14" width="20" height="7" rx="2"/><path d="M6 6.5h.01M6 17.5h.01"/>',
  terminal: '<path d="m4 17 6-5-6-5"/><path d="M12 19h8"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  fileCode: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="m10 13-2 2 2 2M14 17l2-2-2-2"/>',
  archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><path d="M10 12h4"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5M12 3v12"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  chevD: '<path d="m6 9 6 6 6-6"/>',
  chevR: '<path d="m9 18 6-6-6-6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  key: '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/>',
  route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
  cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/>',
  activity: '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
  sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  plug: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 1 1 1-12.77.04"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  arrowUp: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  home: '<path d="M3 11 12 3l9 8"/><path d="M5 10v10h14V10"/>',
  sort: '<path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="m21 8-4-4-4 4"/><path d="M17 16V4"/>',
  folderOpen: '<path d="m6 14 1.45-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2"/>',
  login: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="m10 17 5-5-5-5"/><path d="M19 12H9"/>',
  eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  filePlus: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M12 12v6M9 15h6"/>',
  folderPlus: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M12 10v6M9 13h6"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  eyeOff: '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
  scrollText: '<path d="M15 12h-5"/><path d="M15 8h-5"/><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 0 1 1-1"/><circle cx="17" cy="17" r="2"/>',
};
const icon = (n: string, cls = "ic", extra = "") => `<svg class="${cls}${extra ? " " + extra : ""}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICONS[n] || ""}</svg>`;

/* ── State ── */
/* ── State ── */
const state = {
  profiles: [] as Profile[],
  sessions: new Map<string, SessionInfo>(),
  shells: new Map<string, ShellInfo>(),
  bootId: "",
  activeProfileId: "",
  view: "term" as "term" | "files",
  tabs: [] as TermTab[],
  activeTabId: "",
  dock: "none" as "none" | "xfer" | "hist",
  hfilter: "all" as "all" | "user" | "ai",
  histQuery: "",
  hist: [] as HistoryEntry[],
  /* Remote file pane */
  cwd: "",
  entries: [] as FileEntry[],
  sel: null as string | null,
  remoteSel: new Set<string>(),
  remoteAnchor: null as string | null,
  showHidden: true,
  fileQuery: "",
  fileLoading: false,
  sort: { key: "name" as SortKey, desc: false },
  navBack: [] as NavStep[],
  navFwd: [] as NavStep[],
  remoteTreeOpen: true,
  remoteTreeExpanded: new Set<string>(["/"]),
  remoteTreeChildren: new Map<string, string[]>(),
  /* Local file pane */
  localPlatform: "win32",
  localSep: "\\",
  localHome: "",
  localDrives: [] as string[],
  localCwd: "",
  localParent: null as string | null,
  localRoot: "",
  localEntries: [] as LocalEntry[],
  localSel: new Set<string>(),
  localAnchor: null as string | null,
  localShowHidden: true,
  localQuery: "",
  localLoading: false,
  localSort: { key: "name" as SortKey, desc: false },
  localNavBack: [] as NavStep[],
  localNavFwd: [] as NavStep[],
  localPathEditing: false,
  localTreeOpen: true,
  localTreeExpanded: new Set<string>(),
  localTreeChildren: new Map<string, string[]>(),
  /** Per-server file pane state so switching servers or host tabs preserves cwd, localCwd, history, filter, selection and scroll. */
  fileStates: {} as Record<string, { cwd: string; localCwd?: string; sel: string | null; fileQuery: string; navBack: NavStep[]; navFwd: NavStep[]; top: number }>,
  /** Guard preventing premature snapshot writes while init() is restoring saved UI state. */
  uiRestoring: true,
  /** True while the remote path bar shows its text input. */
  pathEditing: false,
  transfers: new Map<string, TransferInfo>(),
  uploads: new Map<string, UploadJob>(),
  downloads: new Map<string, { info: TransferInfo; parts: Map<number, Uint8Array> }>(),
  uploadQueue: [] as UploadJob[],
  uploading: 0,
  directJobs: new Map<string, DirectTransferJob>(),
  directQueue: [] as DirectTransferJob[],
  directRunning: 0,
  xferFilter: "all" as "all" | "active" | "done" | "error",
  xferConcurrency: 6,
  xferBatch: null as { total: number; done: number; error: number; skipped: number; cancelled: number; kind?: "upload" | "download"; singleName?: string; singleSize?: number } | null,
  settings: { confirmDangerousCommand: true, aiDefaultPolicy: "auto" as "auto" | AiPolicy, aiMaskHost: true, scrollbackLines: 10000, copyOnSelect: false, keepaliveSec: 15, maxDownloadMiB: 512 },
  placement: "mainTab" as "mainTab" | "sidebar",
  layout: "wide" as "wide" | "medium" | "narrow",
  connecting: new Set<string>(),
  /** Why the last connection attempt failed, per server: shown in the terminal card until the next attempt. */
  lastError: {} as Record<string, { at: number; text: string }>,
  /** When the user last disconnected a server by hand: the card offers "重新连接" instead of "连接". */
  disconnectedAt: {} as Record<string, number>,
  lastActivityAt: 0,
  editingId: null as string | null,
  pendingHostKey: null as (HostKeyInfo & { profileId: string; after?: () => void }) | null,
  snifferEnabled: true,
  aiShown: new Set<string>(),
  kbdPayload: null as { profileId: string; name: string; instructions: string; prompts: Array<{ prompt: string; echo: boolean }> } | null,
};
/* ── Host API & storage helpers ── */
const hasMcode = () => typeof window !== "undefined" && Boolean(window.mcode);
function log(level: "info" | "warn" | "error", msg: string) { try { window.mcode?.log?.[level]?.(msg); } catch { /* ignore */ } }
function lsGet<T>(key: string): T | null { try { const raw = window.localStorage.getItem(LS_PREFIX + key); return raw === null ? null : (JSON.parse(raw) as T); } catch { return null; } }
function lsSet(key: string, value: unknown): void { try { window.localStorage.setItem(LS_PREFIX + key, JSON.stringify(value)); } catch { /* ignore */ } }
async function storageGet<T>(key: string, fallback: T): Promise<T> {
  if (hasMcode()) {
    try { const val = await window.mcode.storage.get<T>(key); if (val !== null && val !== undefined) { lsSet(key, val); return val; } } catch (err) { log("warn", `storage.get(${key}) failed: ${String(err)}`); }
  }
  const local = lsGet<T>(key);
  return local !== null && local !== undefined ? local : fallback;
}
async function storageSet(key: string, value: unknown): Promise<void> {
  lsSet(key, value);
  if (!hasMcode()) return;
  try { await window.mcode.storage.set(key, value); } catch (err) { log("warn", `storage.set(${key}) failed: ${String(err)}`); }
}
async function req<T = unknown>(method: string, params?: unknown): Promise<T> { return (await window.mcode.plugin.request(method, params as never)) as T; }
function post(event: string, payload?: unknown): void { void window.mcode.plugin.post(event, payload); }
function parseErr(err: unknown): { code: string; message: string; raw: string } {
  const raw = String((err as Error)?.message || err || "").replace(/^Error:\s*/, "");
  const m = raw.match(/^([A-Z][A-Z_]+):\s*([\s\S]*)$/);
  return m ? { code: m[1], message: m[2], raw } : { code: "", message: raw, raw };
}
function errText(err: unknown): string { const e = parseErr(err); return e.code && /^(AUTH_FAILED|TIMEOUT|DNS_FAILED|CONNECT_FAILED|HOSTKEY_DENIED|NEED_CREDENTIALS|KEY_INVALID|KEY_FILE_UNREADABLE)$/.test(e.code) ? e.message : e.message || "操作失败"; }

/* ── Secrets (host safeStorage via settings.connectionSecrets) ── */
async function loadSecretsMap(): Promise<SecretsMap> {
  if (!hasMcode()) return {};
  try { const raw = await window.mcode.settings.get<string>("connectionSecrets"); const parsed = JSON.parse(String(raw || "{}")); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as SecretsMap) : {}; } catch { return {}; }
}
async function saveSecretsMap(map: SecretsMap): Promise<void> {
  if (!hasMcode()) return;
  try { await window.mcode.settings.set({ connectionSecrets: JSON.stringify(map) }); } catch (err) { log("warn", `saveSecrets failed: ${String(err)}`); showToast("凭据加密保存失败，服务器信息已保留", "err"); }
}

/* ── UI helpers ── */
function showToast(msg: string, tone: "" | "ok" | "err" | "warn" | "ai" = "", action?: { label: string; onClick: () => void }, opts?: { key?: string }) {
  const wrap = $("#toastWrap"); if (!wrap) return;
  if (opts?.key) {
    wrap.querySelectorAll<HTMLElement>(`.toast[data-tkey="${opts.key}"]`).forEach((old) => old.remove());
  }
  const el = document.createElement("div");
  el.className = `toast ${tone}`;
  if (opts?.key) el.dataset.tkey = opts.key;
  el.innerHTML = `${icon(tone === "err" ? "alert" : tone === "ai" ? "sparkles" : tone === "warn" ? "alert" : "check", "ic-sm", "ti")}<span>${esc(msg)}</span>${action ? `<button class="act" type="button">${esc(action.label)}</button>` : ""}`;
  if (action) ($(".act", el) as HTMLButtonElement).addEventListener("click", () => { action.onClick(); el.remove(); });
  wrap.appendChild(el);
  setTimeout(() => { el.style.transition = "opacity .25s"; el.style.opacity = "0"; setTimeout(() => el.remove(), 260); }, action ? 8000 : 3800);
  while (wrap.children.length > 4) wrap.firstElementChild?.remove();
}
const openModal = (id: string) => { const el = document.getElementById(id); if (el) el.classList.add("open"); };
const closeModal = (id: string) => { const el = document.getElementById(id); if (el) el.classList.remove("open"); };
const isModalOpen = (id: string) => document.getElementById(id)?.classList.contains("open") || false;
function anyModalOpen() { return $$(".modal-backdrop.open").length > 0; }
function askText(title: string, label: string, value = "", sub = ""): Promise<string | null> {
  return new Promise((resolve) => {
    $("#pmTitle")!.textContent = title; $("#pmSub")!.textContent = sub; $("#pmLabel")!.textContent = label;
    const inp = $("#pmValue") as HTMLInputElement; inp.value = value;
    const done = (v: string | null) => { closeModal("promptModal"); inp.onkeydown = null; ok.onclick = null; cancel.onclick = null; resolve(v); };
    const ok = $("#pmOk") as HTMLButtonElement; const cancel = $$("#promptModal [data-close]")[0] as HTMLButtonElement;
    ok.onclick = () => done(inp.value.trim());
    cancel.onclick = () => done(null);
    inp.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); done(inp.value.trim()); } };
    openModal("promptModal"); setTimeout(() => { inp.focus(); inp.select(); }, 30);
  });
}
function askConfirm(title: string, body: string, opts: { sub?: string; okLabel?: string; danger?: boolean } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    $("#cmTitle")!.textContent = title; $("#cmSub")!.textContent = opts.sub || ""; $("#cmBody")!.innerHTML = body;
    const ok = $("#cmOk") as HTMLButtonElement; ok.textContent = opts.okLabel || "确定"; ok.className = `btn ${opts.danger === false ? "primary" : "danger"}`;
    const card = $("#cmCard") as HTMLElement; card.classList.toggle("danger-modal", opts.danger !== false);
    const done = (v: boolean) => { closeModal("confirmModal"); ok.onclick = null; cancel.onclick = null; resolve(v); };
    const cancel = $$("#confirmModal [data-close]")[0] as HTMLButtonElement;
    ok.onclick = () => done(true); cancel.onclick = () => done(false);
    openModal("confirmModal"); setTimeout(() => ok.focus(), 30);
  });
}
function bufToB64(buf: ArrayBuffer | Uint8Array): string {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < u8.length; i += 0x8000) out += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + 0x8000)));
  return btoa(out);
}
function b64ToU8(b64: string): Uint8Array { const bin = atob(b64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; }
function copyText(text: string) { try { navigator.clipboard.writeText(text).then(() => showToast("已复制到剪贴板", "ok")).catch(() => fallbackCopy(text)); } catch { fallbackCopy(text); } }
function fallbackCopy(text: string) { const ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select(); try { document.execCommand("copy"); showToast("已复制到剪贴板", "ok"); } catch { showToast("复制失败", "err"); } ta.remove(); }
const profileById = (id: string) => state.profiles.find((p) => p.id === id) || null;
const activeProfile = () => profileById(state.activeProfileId);
const isConnected = (id: string) => Boolean(state.sessions.get(id));
const stateClass = (id: string) => (state.connecting.has(id) ? "busy" : isConnected(id) ? "on" : "off");
const shellQuote = (s: string) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const parentPath = (p: string) => { const parts = p.split("/").filter(Boolean); parts.pop(); return "/" + parts.join("/"); };
const joinPath = (dir: string, name: string) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);
const basename = (p: string) => p.split("/").filter(Boolean).pop() || p;

/* ── Rendering: servers / header / overlay ── */
const sshCommand = (p: Profile) => `ssh -p ${p.port} ${p.username}@${p.host}`;
const connLabel = (id: string) => (state.connecting.has(id) ? "连接中" : isConnected(id) ? "已连接" : "未连接");
function serverRowInner(p: Profile, cls: string): string {
  return `<span class="srv-dot ${p.env}"></span><span class="${cls === "div" ? "label" : "nm"}">${esc(p.name)}</span>
    ${p.jumpProfileId ? `<span class="jump-ic" title="经跳板机 ${esc(profileById(p.jumpProfileId)?.name || p.jumpProfileId)}">${icon("route", "ic-xs")}</span>` : ""}
    ${cls === "div" ? `<span class="env-tag ${p.env}">${ENV_LABEL[p.env]}</span>` : ""}
    <span class="conn-state ${stateClass(p.id)}" title="${connLabel(p.id)}"></span>
    ${cls === "button" ? `<span class="addr">${esc(p.username)}@${esc(p.host)} · ${ENV_LABEL[p.env]}</span>` : `<span class="nav-actions">${!isConnected(p.id) && !state.connecting.has(p.id) ? `<button class="nav-mini-btn go" data-act="connect" type="button" tabindex="-1" title="连接">${icon("plug", "ic-xs")}</button>` : ""}<button class="nav-mini-btn" data-act="edit" type="button" tabindex="-1" title="编辑">${icon("pencil", "ic-xs")}</button><button class="nav-mini-btn del" data-act="del" type="button" tabindex="-1" title="删除">${icon("trash", "ic-xs")}</button></span>`}`;
}
function serverRow(p: Profile, cls: string) {
  const active = p.id === state.activeProfileId && cls === "div";
  const tip = `${p.username}@${p.host}:${p.port} · ${ENV_LABEL[p.env]} · ${connLabel(p.id)}&#10;${cls === "div" ? "单击选中 · 双击连接" : "单击选中，再点击「连接」"}`;
  return `<${cls} class="${cls === "div" ? "nav-item" : "recent-item"}${active ? " active" : ""}${state.connecting.has(p.id) ? " connecting" : ""}" data-srv="${esc(p.id)}" ${cls === "div" ? `role="button" tabindex="0" aria-selected="${active}"` : 'type="button"'} title="${tip}">${serverRowInner(p, cls)}</${cls}>`;
}
/** Row markup cache: lets renderServers() touch a row's children only when that server's state really changed. */
const navSigs = new WeakMap<HTMLElement, string>();
function renderServers() {
  const list = $("#srvList");
  if (list) {
    const ids = state.profiles.map((p) => p.id);
    const rows = $$<HTMLElement>(".nav-item", list);
    // Rebuild only when the set of servers changes. A re-render between the two clicks of a double-click would detach
    // the row and the browser would never dispatch `dblclick`, so selection alone only toggles classes in place.
    if (rows.length !== ids.length || rows.some((el, i) => el.dataset.srv !== ids[i])) list.innerHTML = state.profiles.length ? state.profiles.map((p) => serverRow(p, "div")).join("") : `<div class="nav-empty">还没有服务器。点击右上角 <b>+</b> 新建一台 Linux 服务器。</div>`;
    for (const p of state.profiles) {
      const row = list.querySelector<HTMLElement>(`.nav-item[data-srv="${CSS.escape(p.id)}"]`);
      if (!row) continue;
      const sig = `${isConnected(p.id)}|${state.connecting.has(p.id)}|${p.name}|${p.env}|${p.jumpProfileId || ""}|${p.username}|${p.host}|${p.port}`;
      if (navSigs.get(row) !== sig) {
        navSigs.set(row, sig);
        row.innerHTML = serverRowInner(p, "div");
        row.title = `${p.username}@${p.host}:${p.port} · ${ENV_LABEL[p.env]} · ${connLabel(p.id)}\n单击选中 · 双击连接`;
        row.classList.toggle("connecting", state.connecting.has(p.id));
      }
      row.classList.toggle("active", p.id === state.activeProfileId);
      row.setAttribute("aria-selected", String(p.id === state.activeProfileId));
    }
  }
  const recent = [...state.profiles].sort((a, b) => (b.lastConnectedAt || 0) - (a.lastConnectedAt || 0)).slice(0, 5);
  $("#recentList")!.innerHTML = recent.length ? recent.map((p) => serverRow(p, "button")).join("") : `<div class="nav-empty" style="text-align:left">暂无服务器，先新建一台吧</div>`;
  $("#pickerList")!.innerHTML = state.profiles.length ? state.profiles.map((p) => serverRow(p, "button")).join("") : `<div class="nav-empty">暂无服务器</div>`;
  document.documentElement.dataset.state = state.activeProfileId ? "connected" : "empty";
}
function renderHeader() {
  const p = activeProfile();
  const main = $("#mainCol")!;
  main.classList.toggle("is-prod", p?.env === "prod");
  main.classList.toggle("is-stage", p?.env === "stage");
  $("#pbEnv")!.textContent = p?.env === "prod" ? "生产环境" : "预发环境";
  const live = p !== null && isConnected(p.id);
  const busy = p !== null && state.connecting.has(p.id);
  const connect = $<HTMLButtonElement>("#btnConnect")!;
  // The connect action is always a deliberate click: labeled and primary while offline, hidden once connected.
  connect.classList.toggle("show", Boolean(p) && !live);
  connect.classList.toggle("busy", busy);
  connect.disabled = busy;
  connect.title = busy ? "正在连接…" : "连接到该服务器（双击左侧服务器同样可以连接）";
  $("span", connect)!.textContent = busy ? "连接中…" : p && state.lastError[p.id] ? "重试" : "连接";
  ($("svg", connect) as SVGSVGElement | null)?.classList.toggle("spin", busy);
  if (p) {
    $("#srvName")!.textContent = p.name; $("#pickerLabel")!.textContent = p.name; $("#pickerLabel")!.title = p.name;
    $("#srvAddr")!.textContent = `${p.username}@${p.host}:${p.port}`;
    const env = $("#srvEnv")!; env.textContent = ENV_LABEL[p.env]; env.className = `env-tag ${p.env}`;
    $("#pickerDot")!.className = `srv-dot ${p.env}`;
    const st = $("#srvState")!; st.className = `conn-state ${stateClass(p.id)}`; st.title = connLabel(p.id);
    const s = state.sessions.get(p.id);
    const f = p.facts || {};
    $("#srvFacts")!.innerHTML = [
      f.os ? `${icon("globe", "ic-xs")}${esc(f.os)}` : "",
      f.arch ? `${icon("cpu", "ic-xs")}${esc(f.arch)}${f.cpu ? ` · ${esc(f.cpu)} 核` : ""}${f.mem ? ` · ${esc(f.mem)}` : ""}` : "",
      s ? `${icon("activity", "ic-xs")}已连接 ${fmtClock(Date.now() - s.connectedAt)}` : busy ? `${icon("activity", "ic-xs")}连接中…` : "",
    ].filter(Boolean).map((x) => `<span class="fact-chip">${x}</span>`).join("");
    $("#pbAiPolicy")!.textContent = POLICY_LABEL[p.aiPolicy];
    $("#pbConfirm")!.textContent = p.confirmDangerous ? "高危命令需二次确认" : "高危命令二次确认已关闭";
    $("#pbHostKey")!.textContent = s?.authMethod ? `(${s.authMethod})` : "";
    ($("#btnDisconnect") as HTMLButtonElement).disabled = !s;
    ($("#btnSettings") as HTMLButtonElement).disabled = false;
  } else {
    $("#srvName")!.textContent = "—"; $("#pickerLabel")!.textContent = "选择服务器"; $("#srvAddr")!.textContent = ""; $("#srvEnv")!.textContent = ""; $("#srvFacts")!.innerHTML = "";
    $("#srvState")!.className = "conn-state off"; $("#srvState")!.title = "未连接"; $("#pickerDot")!.className = "srv-dot";
  }
  renderStatus();
}
function showOverlay(text: string, kind: "" | "err" = "", connectLabel = "连接", sub = "") {
  const ov = $("#termOverlay")!; ov.classList.add("show");
  const t = $("#termOverlayText")!; t.textContent = text; t.className = kind;
  $("#termOverlaySub")!.textContent = sub;
  const btn = $("#btnConnectNow") as HTMLButtonElement; btn.textContent = connectLabel; btn.disabled = false;
  $("#termOverlay")!.querySelector(".card")!.classList.toggle("no-connect", !connectLabel);
  syncTermEmptyHint();
}
function hideOverlay() { $("#termOverlay")!.classList.remove("show"); syncTermEmptyHint(); }
function refreshOverlay() {
  const p = activeProfile();
  if (!p) { hideOverlay(); return; }
  if (isConnected(p.id)) { hideOverlay(); return; }
  if (isModalOpen("hostKeyModal") || isModalOpen("hostKeyChangedModal")) { showOverlay("连接已暂停", "", "", "请在弹窗中核对服务器指纹"); return; }
  if (state.connecting.has(p.id)) { showOverlay("正在连接…", "", "", `${p.username}@${p.host}:${p.port}`); return; }
  const how = state.layout === "wide" ? "双击左侧服务器，或点击「连接」" : "点击「连接」";
  const hint = p.saveSecrets ? `${how} · 凭据仅在连接时解密` : `${how} · 未保存凭据，连接时需要输入`;
  const err = state.lastError[p.id];
  if (err && Date.now() - err.at < 30 * 60000) { showOverlay("连接失败", "err", "重试", err.text); return; }
  if (state.disconnectedAt[p.id]) { showOverlay("已断开连接", "", "重新连接", hint); return; }
  showOverlay("未连接", "", "连接", hint);
}
/** Briefly highlight the connect buttons: used when an action needs a connection the user has not opened yet. */
function pulseConnect() {
  for (const sel of ["#btnConnect", "#btnConnectNow"]) {
    const el = $(sel); if (!el) continue;
    el.classList.remove("pulse"); void el.offsetWidth; el.classList.add("pulse");
    window.setTimeout(() => el.classList.remove("pulse"), 1600);
  }
}
function captureCurrentServerFileState() {
  if (!state.activeProfileId) return;
  state.fileStates[state.activeProfileId] = {
    cwd: state.cwd,
    localCwd: state.localCwd,
    sel: state.sel,
    fileQuery: state.fileQuery,
    navBack: state.navBack.slice(-40),
    navFwd: state.navFwd.slice(-40),
    top: $("#fileList")?.scrollTop || 0,
  };
}
async function selectServer(id: string) {
  const p = profileById(id); if (!p) return;
  if (state.activeProfileId === id) return;
  captureCurrentServerFileState();
  state.activeProfileId = id;
  const savedFs = state.fileStates[id];
  state.sel = savedFs?.sel ?? null;
  state.remoteSel.clear();
  if (state.sel) state.remoteSel.add(state.sel);
  state.remoteAnchor = state.sel;
  state.fileQuery = savedFs?.fileQuery ?? "";
  const fsInp = $<HTMLInputElement>("#fileSearch");
  if (fsInp) fsInp.value = state.fileQuery;
  state.cwd = ""; state.entries = []; state.fileLoading = false;
  state.remoteTreeExpanded = new Set(["/"]);
  state.remoteTreeChildren.clear();
  state.navBack = savedFs?.navBack ? savedFs.navBack.slice() : [];
  state.navFwd = savedFs?.navFwd ? savedFs.navFwd.slice() : [];
  lsSet(KEY_ACTIVE, { id });
  renderServers(); renderHeader(); renderTabs(); renderFiles(); renderStatus();
  setDock(state.dock);
  const curTab = activeTab();
  if (!curTab || curTab.profileId !== id) {
    const tab = state.tabs.find((t) => t.profileId === id && t.status === "open") || state.tabs.find((t) => t.profileId === id);
    if (tab) setActiveTab(tab.id, false, false);
  }
  refreshOverlay();
  if (isConnected(id)) {
    const paths = lsGet<Record<string, string>>("paths") || {};
    const targetPath = savedFs?.cwd || paths[id] || p.lastPath || ".";
    void loadFiles(targetPath, true, { sel: savedFs?.sel ?? null, scroll: "keep", top: savedFs?.top || 0 });
  }
  const localPaths = lsGet<Record<string, string>>("localPaths") || {};
  const targetLocal = savedFs?.localCwd || localPaths[id] || state.localCwd || state.localHome;
  if (targetLocal && targetLocal !== state.localCwd) void loadLocalFiles(targetLocal, true);
  else if (!state.localCwd) void ensureLocalLoaded();
  scheduleUiSave();
}
async function disconnectProfile(id: string) {
  const p = profileById(id); if (!p) return;
  try { await req("ssh.disconnect", { profileId: id }); } catch { /* ignore */ }
  state.sessions.delete(id); state.connecting.delete(id);
  state.disconnectedAt[id] = Date.now(); delete state.lastError[id];
  renderServers(); renderHeader(); renderTabs(); renderFiles(); renderStatus(); refreshOverlay();
  showToast(`已断开 ${p.name}`, "ok");
}
async function forgetHostKey(p: Profile) {
  try { await req("hostkey.forget", { host: p.host, port: p.port }); showToast(`已忘记 ${p.host} 的指纹，下次连接将重新确认`, "ok"); }
  catch (err) { showToast(errText(err), "err"); }
}
/* ── Rendering: terminal tabs & workspace view mode ── */
function activeTab() { return state.tabs.find((t) => t.id === state.activeTabId) || null; }
function setView(view: "term" | "files") {
  state.view = view;
  document.documentElement.dataset.view = view;
  $("#tabFiles")?.classList.toggle("active", view === "files");
  $("#btnFilesToggle")?.classList.toggle("active", view === "files");
  renderTabs();
  if (view === "files") {
    void ensureLocalLoaded();
    const p = activeProfile();
    if (p && isConnected(p.id) && !state.cwd && !state.fileLoading) void loadFiles(p.lastPath || ".", true);
    renderLocalFiles();
    renderFiles();
  } else {
    const t = activeTab();
    if (t?.page) requestAnimationFrame(() => { try { t.fit?.fit(); } catch { /* ignore */ } t.term?.focus(); });
  }
  persistLayoutDebounced();
  scheduleUiSave();
}
function renderTabs() {
  const host = $("#termTabs")!;
  const inTerm = state.view === "term";
  $("#tabFiles")?.classList.toggle("active", !inTerm);
  $("#btnFilesToggle")?.classList.toggle("active", !inTerm);
  host.innerHTML = state.tabs.map((t) => {
    const p = profileById(t.profileId);
    const label = t.label || `${p ? shortName(p) : t.profileId}${countLabel(t)}`;
    return `<button class="term-tab ${inTerm && t.id === state.activeTabId ? "active" : ""}${t.label ? " preview" : ""}" type="button" data-tab="${esc(t.id)}" title="${esc(t.label ? `${p?.name || ""} · 预览 ${t.label}` : p?.name || "")}${t.lastExit ? " · " + esc(t.lastExit) : ""}">
      ${icon(t.label ? "scrollText" : "terminal", "ic-xs")}<span class="tt-label">${esc(label)}</span>${t.status === "exited" ? `<span class="exited" title="已退出">●</span>` : ""}<span class="tab-x" data-tabx="${esc(t.id)}" title="关闭">${icon("x", "ic-xs")}</span>
    </button>`;
  }).join("");
  for (const t of state.tabs) if (t.page) t.page.style.display = t.id === state.activeTabId ? "block" : "none";
  syncTermEmptyHint();
  $("#sbSize")!.textContent = activeTab() ? `${activeTab()!.term?.cols ?? "—"} × ${activeTab()!.term?.rows ?? "—"}` : "—";
}
/** "No terminals yet" hint: only an alternative to a connected-but-empty workbench, never something behind a card. */
function syncTermEmptyHint() {
  let hint = $("#termEmptyHint");
  if (state.tabs.length) { if (hint) hint.style.display = "none"; return; }
  if (!hint) {
    hint = document.createElement("div"); hint.id = "termEmptyHint"; hint.className = "term-empty-hint";
    hint.innerHTML = `${icon("terminal", "ic")}<span></span>`;
    $("#termWrap")!.insertBefore(hint, $("#termOverlay"));
  }
  const p = activeProfile();
  const show = p !== null && isConnected(p.id) && !$("#termOverlay")!.classList.contains("show");
  hint.style.display = show ? "flex" : "none";
  if (show) $("span", hint)!.innerHTML = `已连接，暂无终端 · 点击 <b>+</b> 或按 <kbd>Ctrl+Shift+T</kbd> 新建`;
}
const shortName = (p: Profile) => p.name.length > 16 ? p.name.slice(0, 15) + "…" : p.name;
function countLabel(t: TermTab) { const same = state.tabs.filter((x) => x.profileId === t.profileId); return same.length > 1 ? ` ${same.indexOf(t) + 1}` : ""; }
function setActiveTab(id: string, focus = true, switchToTerm = true) {
  state.activeTabId = id;
  if (switchToTerm && state.view !== "term") {
    state.view = "term";
    document.documentElement.dataset.view = "term";
    persistLayoutDebounced();
  }
  renderTabs(); persistTabs();
  const t = activeTab();
  if (state.view === "term" && t?.page) {
    requestAnimationFrame(() => { try { t.fit?.fit(); } catch { /* ignore */ } if (focus) t.term?.focus(); });
  }
  renderStatus();
}

/* ── Rendering: dual-pane local & remote files (FileZilla-style) ── */
type SortKey = "name" | "size" | "type" | "mtime";
interface NavStep { path: string; sel: string | null; top: number }
type ScrollMode = "keep" | "top" | "sel";
const BINARY_EXT = /\.(zip|tar|gz|tgz|bz2|xz|7z|rar|jar|war|ear|class|deb|rpm|apk|iso|img|whl|exe|dll|so|dylib|bin|db|sqlite|png|jpe?g|gif|webp|ico|bmp|pdf|docx?|xlsx?|pptx?|woff2?|ttf|otf|mp[34]|mov|avi|mkv|wasm)$/i;
const SORT_LABEL: Record<SortKey, string> = { name: "名称", size: "大小", type: "类型", mtime: "修改时间" };
const TYPE_MAP: Record<string, string> = {
  js: "JS 文件", mjs: "JS 文件", cjs: "JS 文件", ts: "TS 文件", tsx: "TSX 文件", jsx: "JSX 文件",
  css: "CSS 样式", scss: "SCSS 样式", less: "LESS 样式", html: "HTML 文件", htm: "HTML 文件",
  json: "JSON 文件", xml: "XML 文件", yml: "YAML 配置", yaml: "YAML 配置", toml: "TOML 配置",
  svg: "SVG 图像", png: "PNG 图像", jpg: "JPEG 图像", jpeg: "JPEG 图像", gif: "GIF 图像", webp: "WebP 图像", ico: "图标",
  eot: "EOT 字体", woff: "WOFF 字体", woff2: "WOFF2 字体", ttf: "TTF 字体", otf: "OTF 字体",
  zip: "ZIP 压缩包", tar: "TAR 归档", gz: "GZIP 压缩包", tgz: "TGZ 压缩包", "7z": "7Z 压缩包", rar: "RAR 压缩包",
  jar: "JAR 包", war: "WAR 包", sh: "Shell 脚本", bash: "Shell 脚本", bat: "批处理", ps1: "PowerShell",
  log: "日志文件", txt: "文本文件", md: "Markdown", sql: "SQL 脚本", py: "Python", go: "Go 源码", rs: "Rust 源码", java: "Java 源码",
  pdf: "PDF 文档", env: "环境配置", conf: "配置文件", ini: "配置文件", cfg: "配置文件", pem: "证书/密钥", key: "密钥文件",
};
function fileTypeLabel(name: string, type: string, linkTo?: string): string {
  if (type === "dir" || (type === "link" && linkTo === "dir")) return "文件夹";
  if (type === "link") return "符号链接";
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) {
    const ext = name.slice(dot + 1).toLowerCase();
    return TYPE_MAP[ext] || `${ext.toUpperCase()} 文件`;
  }
  return "文件";
}
const isDirEntry = (e: { type: string; linkTo?: string }) => e.type === "dir" || (e.type === "link" && e.linkTo === "dir");
const canPreview = (e: FileEntry) => e.size <= 5 * 1024 * 1024 && !BINARY_EXT.test(e.name);
function fileKind(e: { name: string; type: string }) { if (e.type !== "file") return ""; if (SECRET_FILE.test(e.name)) return "secret"; if (ARCHIVE_EXT.test(e.name)) return "archive"; if (CODE_EXT.test(e.name)) return "code"; return ""; }
function sortBySpec<T extends { name: string; type: string; linkTo?: string; size: number; mtime: number }>(items: T[], spec: { key: SortKey; desc: boolean }): T[] {
  const m = spec.desc ? -1 : 1;
  const cmp = (a: T, b: T) => {
    if (spec.key === "size") return m * ((a.size || 0) - (b.size || 0)) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    if (spec.key === "mtime") return m * ((a.mtime || 0) - (b.mtime || 0)) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    if (spec.key === "type") return m * fileTypeLabel(a.name, a.type, a.linkTo).localeCompare(fileTypeLabel(b.name, b.type, b.linkTo), "zh") || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    return m * a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  };
  return [...items.filter(isDirEntry).sort(cmp), ...items.filter((e) => !isDirEntry(e)).sort(cmp)];
}
function visibleEntries(): FileEntry[] {
  const q = state.fileQuery.trim().toLowerCase();
  const items = state.entries.filter((e) => (state.showHidden || !e.name.startsWith(".")) && (!q || e.name.toLowerCase().includes(q)));
  return sortBySpec(items, state.sort);
}
function visibleLocalEntries(): LocalEntry[] {
  const q = state.localQuery.trim().toLowerCase();
  const items = state.localEntries.filter((e) => (state.localShowHidden || !e.name.startsWith(".")) && (!q || e.name.toLowerCase().includes(q)));
  return sortBySpec(items, state.localSort);
}
function fmtMtimeFull(ms: number) {
  if (!ms) return "";
  const d = new Date(ms); const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function fmtBytesExact(n: number) { return Number(n || 0).toLocaleString("zh-CN"); }
function formatPaneSummary<T extends { name: string; type: string; linkTo?: string; size: number }>(items: T[], sel: Set<string>): { left: string; right: string } {
  const totalDirs = items.filter(isDirEntry).length;
  const totalFiles = items.length - totalDirs;
  const totalBytes = items.reduce((s, e) => s + (isDirEntry(e) ? 0 : Number(e.size) || 0), 0);
  if (sel.size > 0) {
    const picked = items.filter((e) => sel.has(e.name));
    const pDirs = picked.filter(isDirEntry).length;
    const pFiles = picked.length - pDirs;
    const pBytes = picked.reduce((s, e) => s + (isDirEntry(e) ? 0 : Number(e.size) || 0), 0);
    const parts: string[] = [];
    if (pFiles) parts.push(`${pFiles} 个文件`);
    if (pDirs) parts.push(`${pDirs} 个目录`);
    const left = `已选择 ${parts.join("和") || `${sel.size} 项`}${pFiles ? ` · 大小 ${fmtSize(pBytes)}` : ""}`;
    return { left, right: `共 ${items.length} 项` };
  }
  return { left: `${totalFiles} 个文件和 ${totalDirs} 个目录 · 大小总计 ${fmtSize(totalBytes)}`, right: "" };
}
function entryIcon(e: { name: string; type: string; linkTo?: string }) {
  const kind = fileKind(e);
  return e.type === "dir" ? icon("folder", "ic-sm", "fi")
    : e.type === "link" ? icon("link", "ic-sm", "fi link")
    : kind === "code" ? icon("fileCode", "ic-sm", "fi code")
    : kind === "archive" ? icon("archive", "ic-sm", "fi archive")
    : kind === "secret" ? icon("file", "ic-sm", "fi secret")
    : icon("file", "ic-sm", "fi");
}
function fileEmpty(ic: string, text: string, sub = ""): string {
  return `<div class="file-empty">${icon(ic, "ic")}<div>${text}${sub ? `<br /><span>${sub}</span>` : ""}</div></div>`;
}
function renderSortHeaders(headSel: string, attr: string, spec: { key: SortKey; desc: boolean }) {
  for (const btn of $$<HTMLButtonElement>(`${headSel} .th-btn`)) {
    const k = btn.dataset[attr] as SortKey;
    const base = k === "name" ? "文件名" : k === "size" ? "文件大小" : k === "type" ? "文件类型" : "最近修改";
    const active = spec.key === k;
    btn.classList.toggle("active", active);
    btn.textContent = active ? `${base} ${spec.desc ? "▾" : "▴"}` : base;
  }
}

/* ── Local path helpers & tree ── */
const isWinLocal = () => state.localPlatform === "win32";
function joinLocal(dir: string, name: string): string {
  const sep = state.localSep || (isWinLocal() ? "\\" : "/");
  if (!dir) return name;
  return dir.endsWith("\\") || dir.endsWith("/") ? dir + name : dir + sep + name;
}
function localBaseName(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts.pop() || p;
}
function localSplitAncestors(p: string): Array<{ label: string; path: string }> {
  if (!p) return [];
  if (isWinLocal()) {
    const m = p.match(/^([A-Za-z]:)(?:\\(.*))?$/);
    if (!m) return [{ label: p, path: p }];
    const root = `${m[1].toUpperCase()}\\`;
    const out = [{ label: root, path: root }];
    const rest = (m[2] || "").split(/[\\/]/).filter(Boolean);
    let cur = root;
    for (const seg of rest) {
      cur = joinLocal(cur, seg);
      out.push({ label: seg, path: cur });
    }
    return out;
  }
  const out = [{ label: "/", path: "/" }];
  const parts = p.split("/").filter(Boolean);
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    out.push({ label: seg, path: cur });
  }
  return out;
}
function sameLocalPath(a: string, b: string): boolean {
  if (!a || !b) return false;
  const na = a.replace(/[\\/]+$/, "") || a;
  const nb = b.replace(/[\\/]+$/, "") || b;
  return isWinLocal() ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}
function localRow(e: LocalEntry): string {
  const dir = isDirEntry(e);
  const sel = state.localSel.has(e.name);
  const typ = fileTypeLabel(e.name, e.type, e.linkTo);
  const tip = `${e.name}${dir ? "" : ` · ${fmtSize(e.size)} (${fmtBytesExact(e.size)} 字节)`} · ${typ} · ${fmtMtimeFull(e.mtime)}\n${dir ? "双击进入目录" : "双击上传到右侧远程目录 · 可多选拖拽上传"}`;
  return `<div class="file-row local-cols ${dir ? "dir" : "file"}${sel ? " selected" : ""}" draggable="true" data-side="local" data-name="${esc(e.name)}" data-type="${e.type}" data-linkto="${e.linkTo || ""}" title="${esc(tip)}">
    <span class="c-name">${entryIcon(e)}<span class="nm">${esc(e.name)}</span></span>
    <span class="c-size">${dir ? "" : fmtSize(e.size)}</span>
    <span class="c-type">${esc(typ)}</span>
    <span class="c-mtime">${fmtMtimeFull(e.mtime)}</span>
  </div>`;
}
function remoteRow(e: FileEntry): string {
  const dir = isDirEntry(e);
  const kind = fileKind(e);
  const sel = state.remoteSel.has(e.name);
  const typ = fileTypeLabel(e.name, e.type, e.linkTo);
  const owner = e.owner ? (e.group ? `${e.owner}:${e.group}` : e.owner) : "";
  const tip = `${e.name} · ${e.perms} · ${owner}${dir ? "" : ` · ${fmtSize(e.size)} (${fmtBytesExact(e.size)} 字节)`} · ${fmtMtimeFull(e.mtime)}${e.target ? "\n→ " + e.target : ""}\n${dir ? "双击或按 Enter 进入目录" : "双击下载到左侧本地目录 · 右键可 tail 预览 / 改权限"}`;
  return `<div class="file-row remote-cols ${dir ? "dir" : "file"}${sel ? " selected" : ""}" draggable="true" data-side="remote" data-name="${esc(e.name)}" data-type="${e.type}" data-linkto="${e.linkTo || ""}" title="${esc(tip)}">
    <span class="c-name">${entryIcon(e)}<span class="nm">${esc(e.name)}</span>${kind === "secret" ? `<span class="lock-ic" title="敏感文件：AI 工具不可读取">${icon("lock", "ic-xs")}</span>` : ""}${e.target ? `<span class="lk">→ ${esc(e.target)}</span>` : ""}</span>
    <span class="c-size">${dir ? "" : fmtSize(e.size)}</span>
    <span class="c-type">${esc(typ)}</span>
    <span class="c-mtime">${fmtMtimeFull(e.mtime)}</span>
    <span class="c-perms">${esc(e.perms || "")}</span>
    <span class="c-owner">${esc(owner)}</span>
  </div>`;
}

function renderLocalTree() {
  const host = $("#localTree"); if (!host) return;
  const roots = state.localDrives.length ? state.localDrives : (state.localRoot ? [state.localRoot] : []);
  if (!roots.length) { host.innerHTML = `<div class="tree-empty">正在读取本地磁盘…</div>`; return; }
  const out: string[] = [];
  const walk = (p: string, label: string, depth: number) => {
    const expanded = state.localTreeExpanded.has(p);
    const active = sameLocalPath(p, state.localCwd);
    const children = state.localTreeChildren.get(p);
    const empty = expanded && children !== undefined && children.length === 0;
    out.push(`<div class="tree-row${active ? " active" : ""}" style="padding-left:${6 + depth * 14}px" data-ltree="${esc(p)}" title="${esc(p)}">
      <span class="tree-twisty${expanded ? " open" : ""}${empty ? " empty" : ""}" data-ltwisty="${esc(p)}">${icon("chevR", "ic-xs")}</span>
      ${icon(expanded ? "folderOpen" : "folder", "ic-sm", "tree-ic")}
      <span class="tree-lbl">${esc(label)}</span>
    </div>`);
    if (expanded && children) {
      for (const ch of children) {
        if (!state.localShowHidden && ch.startsWith(".")) continue;
        walk(joinLocal(p, ch), ch, depth + 1);
      }
    }
  };
  for (const r of roots) walk(r, r, 0);
  host.innerHTML = out.join("");
}
async function ensureLocalTreeChildren(dirPath: string) {
  if (state.localTreeChildren.has(dirPath)) return;
  try {
    const r = await req<{ path: string; entries: LocalEntry[] }>("local.list", { path: dirPath });
    const dirs = r.entries.filter(isDirEntry).map((e) => e.name);
    state.localTreeChildren.set(dirPath, dirs);
    if (r.path !== dirPath) state.localTreeChildren.set(r.path, dirs);
  } catch {
    state.localTreeChildren.set(dirPath, []);
  }
}
async function toggleLocalTreeNode(dirPath: string) {
  if (state.localTreeExpanded.has(dirPath)) {
    state.localTreeExpanded.delete(dirPath);
    renderLocalTree();
    return;
  }
  state.localTreeExpanded.add(dirPath);
  await ensureLocalTreeChildren(dirPath);
  renderLocalTree();
}
async function syncLocalTreeToPath(dirPath: string) {
  const ancestors = localSplitAncestors(dirPath);
  for (const a of ancestors) state.localTreeExpanded.add(a.path);
  await Promise.all(ancestors.map((a) => ensureLocalTreeChildren(a.path)));
  renderLocalTree();
  requestAnimationFrame(() => { $("#localTree .tree-row.active")?.scrollIntoView({ block: "center" }); });
}

function renderRemoteTree() {
  const host = $("#remoteTree"); if (!host) return;
  const p = activeProfile();
  if (!p || !isConnected(p.id)) { host.innerHTML = `<div class="tree-empty">连接后加载远程目录树</div>`; return; }
  const out: string[] = [];
  const walk = (dir: string, label: string, depth: number) => {
    const expanded = state.remoteTreeExpanded.has(dir);
    const active = dir === state.cwd;
    const children = state.remoteTreeChildren.get(dir);
    const empty = expanded && children !== undefined && children.length === 0;
    out.push(`<div class="tree-row${active ? " active" : ""}" style="padding-left:${6 + depth * 14}px" data-rtree="${esc(dir)}" title="${esc(dir)}">
      <span class="tree-twisty${expanded ? " open" : ""}${empty ? " empty" : ""}" data-rtwisty="${esc(dir)}">${icon("chevR", "ic-xs")}</span>
      ${icon(expanded ? "folderOpen" : "folder", "ic-sm", "tree-ic")}
      <span class="tree-lbl">${esc(label)}</span>
    </div>`);
    if (expanded && children) {
      for (const ch of children) {
        if (!state.showHidden && ch.startsWith(".")) continue;
        walk(joinPath(dir, ch), ch, depth + 1);
      }
    }
  };
  walk("/", "/", 0);
  host.innerHTML = out.join("");
}
async function ensureRemoteTreeChildren(dirPath: string) {
  const p = activeProfile(); if (!p || !isConnected(p.id)) return;
  if (state.remoteTreeChildren.has(dirPath)) return;
  try {
    const r = await req<{ path: string; entries: FileEntry[] }>("sftp.list", { profileId: p.id, path: dirPath });
    if (state.activeProfileId !== p.id) return;
    state.remoteTreeChildren.set(dirPath, r.entries.filter(isDirEntry).map((e) => e.name));
  } catch {
    state.remoteTreeChildren.set(dirPath, []);
  }
}
async function toggleRemoteTreeNode(dirPath: string) {
  if (state.remoteTreeExpanded.has(dirPath)) {
    state.remoteTreeExpanded.delete(dirPath);
    renderRemoteTree();
    return;
  }
  state.remoteTreeExpanded.add(dirPath);
  await ensureRemoteTreeChildren(dirPath);
  renderRemoteTree();
}
async function syncRemoteTreeToPath(dirPath: string) {
  if (!dirPath) return;
  const parts = dirPath.split("/").filter(Boolean);
  const ancestors = ["/"];
  let cur = "";
  for (const seg of parts) { cur += "/" + seg; ancestors.push(cur); }
  for (const a of ancestors) state.remoteTreeExpanded.add(a);
  await Promise.all(ancestors.map((a) => ensureRemoteTreeChildren(a)));
  renderRemoteTree();
  requestAnimationFrame(() => { $("#remoteTree .tree-row.active")?.scrollIntoView({ block: "center" }); });
}

function renderLocalCrumb() {
  const crumb = $("#localPathCrumb")!;
  crumb.classList.toggle("ready", Boolean(state.localCwd));
  if (!state.localCwd) { crumb.innerHTML = `<span class="loading">${state.localLoading ? "加载中…" : "…"}</span>`; crumb.title = ""; return; }
  crumb.title = `${state.localCwd}\n点击路径段跳转 · 点击空白处输入本地路径（Ctrl+L）`;
  const segs = localSplitAncestors(state.localCwd);
  const sep = isWinLocal() ? "\\" : "/";
  const render = (n: number) => {
    const start = Math.max(1, segs.length - n);
    const root = `<span class="seg root${segs.length === 1 ? " cur" : " click"}" data-lnav="${esc(segs[0].path)}">${esc(segs[0].label)}</span>`;
    const ellip = start > 1 ? `<span class="seg ellip" data-lmore="1" title="显示全部上级目录">…</span><span class="sep">${sep}</span>` : "";
    const rest = segs.slice(start).map((s, i) => {
      const last = start + i === segs.length - 1;
      return `${i > 0 || start === 1 && !isWinLocal() ? `<span class="sep">${sep}</span>` : i > 0 ? `<span class="sep">${sep}</span>` : ""}<span class="seg ${last ? "cur" : "click"}" data-lnav="${esc(s.path)}">${esc(s.label)}</span>`;
    }).join("");
    return root + (segs.length > 1 && isWinLocal() && start > 1 ? "" : "") + ellip + rest;
  };
  let n = Math.max(1, segs.length - 1);
  crumb.innerHTML = render(n);
  while (n > 1 && crumb.scrollWidth > crumb.clientWidth + 1) { n--; crumb.innerHTML = render(n); }
}
function renderLocalFiles() {
  const list = $("#localFileList"); if (!list) return;
  const p = activeProfile();
  const live = p !== null && isConnected(p.id);
  const dis = (sel: string, d: boolean) => { const el = $<HTMLButtonElement>(sel); if (el) el.disabled = d; };
  dis("#btnLocalBack", !state.localNavBack.length);
  dis("#btnLocalForward", !state.localNavFwd.length);
  dis("#btnLocalUp", !state.localParent);
  const upBtn = $<HTMLButtonElement>("#btnLocalUpload");
  if (upBtn) {
    upBtn.disabled = !live || state.localSel.size === 0;
    const span = $("span", upBtn);
    if (span) span.textContent = state.localSel.size > 0 ? `上传 ${state.localSel.size} 项 →` : "上传到远程";
  }
  $("#btnLocalRefresh")?.classList.toggle("spinning", state.localLoading);
  $("#btnLocalHidden")?.classList.toggle("active", state.localShowHidden);
  $("#btnLocalTreeToggle")?.classList.toggle("active", state.localTreeOpen);
  $("#localSplit")?.classList.toggle("tree-collapsed", !state.localTreeOpen);
  const driveSel = $<HTMLSelectElement>("#localDriveSel");
  if (driveSel) {
    if (isWinLocal() && state.localDrives.length > 1) {
      driveSel.style.display = "";
      const sig = state.localDrives.join("|");
      if (driveSel.dataset.sig !== sig) {
        driveSel.dataset.sig = sig;
        driveSel.innerHTML = state.localDrives.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("");
      }
      if (state.localRoot) driveSel.value = state.localRoot;
    } else driveSel.style.display = "none";
  }
  if (!state.localPathEditing) renderLocalCrumb();
  $("#localDropPath")!.textContent = state.localCwd || "";
  renderSortHeaders("#localThead", "lsort", state.localSort);
  const items = visibleLocalEntries();
  if (!state.localCwd && state.localLoading) {
    list.innerHTML = `<div class="file-loading">${icon("refresh", "ic", "spin")}加载中…</div>`;
  } else {
    const top = list.scrollTop;
    const parentHtml = state.localParent ? `<div class="file-row local-cols dir parent-row" data-side="local" data-parent="1" title="返回上级目录 (Backspace)"><span class="c-name">${icon("folder", "ic-sm", "fi")}<span class="nm">..</span></span><span class="c-size"></span><span class="c-type">上级目录</span><span class="c-mtime"></span></div>` : "";
    const rowsHtml = items.map(localRow).join("");
    list.innerHTML = parentHtml + (rowsHtml || (!parentHtml ? fileEmpty("folder", state.localQuery.trim() ? "没有匹配的文件" : "空目录") : ""));
    list.scrollTop = top;
  }
  const sum = formatPaneSummary(items, state.localSel);
  $("#localSummary")!.textContent = sum.left;
  $("#localSel")!.textContent = sum.right;
}
function updateLocalSelection() {
  const list = $("#localFileList"); if (!list) return;
  for (const row of $$<HTMLElement>(".file-row[data-name]", list)) row.classList.toggle("selected", state.localSel.has(row.dataset.name!));
  const items = visibleLocalEntries();
  const sum = formatPaneSummary(items, state.localSel);
  $("#localSummary")!.textContent = sum.left;
  $("#localSel")!.textContent = sum.right;
  const p = activeProfile();
  const live = p !== null && isConnected(p.id);
  const upBtn = $<HTMLButtonElement>("#btnLocalUpload");
  if (upBtn) {
    upBtn.disabled = !live || state.localSel.size === 0;
    const span = $("span", upBtn);
    if (span) span.textContent = state.localSel.size > 0 ? `上传 ${state.localSel.size} 项 →` : "上传到远程";
  }
}
let localReq = 0;
let localInfoLoaded = false;
async function ensureLocalLoaded() {
  if (!localInfoLoaded) {
    try {
      const info = await req<{ platform: string; sep: string; homedir: string; drives: string[] }>("local.info");
      state.localPlatform = info.platform;
      state.localSep = info.sep;
      state.localHome = info.homedir;
      state.localDrives = info.drives || [];
      localInfoLoaded = true;
    } catch (err) {
      log("warn", `local.info failed: ${String(err)}`);
      return;
    }
  }
  if (!state.localCwd && !state.localLoading) {
    const p = activeProfile();
    const saved = p ? state.fileStates[p.id]?.localCwd : "";
    const localPaths = lsGet<Record<string, string>>("localPaths") || {};
    const target = saved || (p && localPaths[p.id]) || lsGet<string>("lastLocalPath") || state.localHome;
    if (target) await loadLocalFiles(target, true);
  }
}
async function loadLocalFiles(path: string, silent = false, opts: { sel?: string | null; scroll?: ScrollMode; top?: number } = {}) {
  const list = $("#localFileList"); if (!list) return;
  const keepSel = new Set(state.localSel), keepTop = list.scrollTop, prevCwd = state.localCwd;
  const reqId = ++localReq;
  if (!silent) state.localLoading = true;
  cancelLocalPathEdit();
  renderLocalFiles();
  try {
    const r = await req<{ path: string; parent: string | null; root: string; entries: LocalEntry[] }>("local.list", { path });
    if (reqId !== localReq) return;
    const same = sameLocalPath(r.path, prevCwd);
    state.localCwd = r.path;
    state.localParent = r.parent;
    state.localRoot = r.root;
    state.localEntries = r.entries;
    state.localLoading = false;
    state.localTreeChildren.set(r.path, r.entries.filter(isDirEntry).map((e) => e.name));
    state.localSel.clear();
    if (opts.sel !== undefined) {
      if (opts.sel && r.entries.some((e) => e.name === opts.sel)) { state.localSel.add(opts.sel); state.localAnchor = opts.sel; }
      else state.localAnchor = null;
    } else if (same) {
      for (const s of keepSel) if (r.entries.some((e) => e.name === s)) state.localSel.add(s);
    } else {
      state.localAnchor = null;
    }
    lsSet("lastLocalPath", r.path);
    if (state.activeProfileId) {
      const localPaths = lsGet<Record<string, string>>("localPaths") || {};
      localPaths[state.activeProfileId] = r.path;
      lsSet("localPaths", localPaths);
    }
    renderLocalFiles();
    const mode: ScrollMode = opts.scroll || (same ? "keep" : "top");
    if (mode === "sel" && state.localAnchor) list.querySelector(`.file-row[data-name="${CSS.escape(state.localAnchor)}"]`)?.scrollIntoView({ block: "nearest" });
    else list.scrollTop = mode === "keep" ? (opts.top !== undefined ? opts.top : keepTop) : 0;
    void syncLocalTreeToPath(r.path);
    captureCurrentServerFileState();
    scheduleUiSave();
  } catch (err) {
    if (reqId !== localReq) return;
    state.localLoading = false; renderLocalFiles();
    if (!silent) showToast(`读取本地目录失败：${errText(err)}`, "err");
  }
}
const localNavStep = (): NavStep => ({ path: state.localCwd, sel: state.localAnchor, top: $("#localFileList")?.scrollTop || 0 });
function goLocalPath(path: string, opts: { sel?: string | null; scroll?: ScrollMode } = {}) {
  if (!sameLocalPath(path, state.localCwd) && state.localCwd) { state.localNavBack.push(localNavStep()); if (state.localNavBack.length > 60) state.localNavBack.shift(); state.localNavFwd = []; }
  void loadLocalFiles(path, false, { sel: opts.sel === undefined ? null : opts.sel, scroll: opts.scroll || "top" });
}
async function stepLocalHistory(dir: "back" | "fwd") {
  const from = dir === "back" ? state.localNavBack : state.localNavFwd, to = dir === "back" ? state.localNavFwd : state.localNavBack;
  const step = from.pop(); if (!step) return;
  to.push(localNavStep());
  await loadLocalFiles(step.path, false, { sel: step.sel, scroll: step.sel ? "sel" : "keep", top: step.top });
}
const goLocalBack = () => stepLocalHistory("back");
const goLocalForward = () => stepLocalHistory("fwd");
function goLocalUp() { if (!state.localParent) return; goLocalPath(state.localParent, { sel: localBaseName(state.localCwd), scroll: "sel" }); }
const goLocalHome = () => { if (state.localHome) goLocalPath(state.localHome, { sel: null, scroll: "top" }); };
const refreshLocalFiles = () => { if (state.localCwd) { state.localTreeChildren.delete(state.localCwd); return loadLocalFiles(state.localCwd); } return ensureLocalLoaded(); };
function beginLocalPathEdit() {
  if (!state.localCwd || state.localPathEditing) return;
  state.localPathEditing = true;
  const crumb = $("#localPathCrumb")!;
  crumb.classList.add("editing");
  crumb.innerHTML = `<input id="localPathInput" class="path-input" spellcheck="false" autocomplete="off" placeholder="输入本地路径，Enter 跳转" value="${esc(state.localCwd)}" />`;
  const inp = $<HTMLInputElement>("#localPathInput")!;
  inp.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); const v = inp.value.trim(); state.localPathEditing = false; crumb.classList.remove("editing"); if (v) goLocalPath(v, { sel: null, scroll: "top" }); else renderLocalCrumb(); }
    else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); cancelLocalPathEdit(); $("#localFileList")?.focus({ preventScroll: true }); }
  });
  inp.addEventListener("blur", () => { if (state.localPathEditing) cancelLocalPathEdit(); });
  inp.focus(); inp.select();
}
function cancelLocalPathEdit() {
  if (!state.localPathEditing) return;
  state.localPathEditing = false;
  $("#localPathCrumb")?.classList.remove("editing");
  renderLocalCrumb();
}
async function openLocalEntry(e: LocalEntry) {
  const full = joinLocal(state.localCwd, e.name);
  if (isDirEntry(e)) { goLocalPath(full); return; }
  const p = activeProfile();
  if (!p || !isConnected(p.id)) { showToast("请先连接服务器后再上传", "warn"); return; }
  await enqueueLocalUploads([full]);
}
function setLocalSort(key: SortKey) {
  const desc = state.localSort.key === key ? !state.localSort.desc : false;
  state.localSort = { key, desc };
  renderLocalFiles();
  persistLayoutDebounced();
}

/* ── Remote crumb, list & navigation ── */
function renderCrumb() {
  const crumb = $("#pathCrumb")!;
  const p = activeProfile();
  crumb.classList.toggle("ready", p !== null && isConnected(p.id));
  if (!p || !isConnected(p.id)) { crumb.innerHTML = `<span class="ph">${p ? "连接后浏览远程文件" : "…"}</span>`; crumb.title = ""; return; }
  if (state.cwd === "") { crumb.innerHTML = `<span class="loading">${state.fileLoading ? "加载中…" : "—"}</span>`; crumb.title = ""; return; }
  crumb.title = `${state.cwd}\n点击路径段跳转 · 点击空白处输入路径（Ctrl+L）· Tab 补全`;
  const parts = state.cwd.split("/").filter(Boolean);
  const render = (n: number) => {
    const start = parts.length - n;
    const root = `<span class="seg root${parts.length ? "" : " cur"}" data-nav="/">/</span>`;
    const ellip = start > 0 ? `<span class="seg ellip" data-more="1" title="显示全部上级目录">…</span><span class="sep">/</span>` : "";
    const segs = parts.slice(start).map((seg, i) => { const idx = start + i; const last = idx === parts.length - 1; return `${i > 0 ? `<span class="sep">/</span>` : ""}<span class="seg ${last ? "cur" : "click"}" data-nav="${esc("/" + parts.slice(0, idx + 1).join("/"))}">${esc(seg)}</span>`; }).join("");
    return root + ellip + segs;
  };
  let n = parts.length;
  crumb.innerHTML = render(n);
  while (n > 1 && crumb.scrollWidth > crumb.clientWidth + 1) { n--; crumb.innerHTML = render(n); }
}
function renderFiles() {
  const list = $("#fileList")!; const p = activeProfile();
  const live = p !== null && isConnected(p.id);
  const dis = (sel: string, d: boolean) => { const el = $<HTMLButtonElement>(sel); if (el) el.disabled = d; };
  dis("#btnUpload", !live); dis("#btnUploadDir", !live); dis("#btnNewDir", !live); dis("#btnNewFile", !live); dis("#btnCdHere", !live);
  dis("#btnRefresh", !live); dis("#btnHome", !live); dis("#btnUp", !live || state.cwd === "/");
  dis("#btnBack", !live || !state.navBack.length); dis("#btnForward", !live || !state.navFwd.length);
  dis("#fileSort", !live);
  const dlBtn = $<HTMLButtonElement>("#btnRemoteDownload");
  if (dlBtn) {
    dlBtn.disabled = !live || state.remoteSel.size === 0;
    const span = $("span", dlBtn);
    if (span) span.textContent = state.remoteSel.size > 0 ? `← 下载 ${state.remoteSel.size} 项` : "下载到本地";
  }
  const upBtn = $<HTMLButtonElement>("#btnLocalUpload");
  if (upBtn) upBtn.disabled = !live || state.localSel.size === 0;
  $("#fileCol")!.classList.toggle("is-offline", !live);
  $("#btnRefresh")!.classList.toggle("spinning", state.fileLoading);
  $("#btnRemoteTreeToggle")?.classList.toggle("active", state.remoteTreeOpen);
  $("#remoteSplit")?.classList.toggle("tree-collapsed", !state.remoteTreeOpen);
  if (!state.pathEditing) renderCrumb();
  $("#btnHidden")!.classList.toggle("active", state.showHidden);
  $("#btnHidden")!.title = state.showHidden ? "隐藏隐藏文件" : "显示隐藏文件";
  $("#dropPath")!.textContent = state.cwd || "";
  renderSortHeaders("#remoteThead", "rsort", state.sort);
  renderRemoteTree();
  if (!p || !live) {
    list.innerHTML = !p ? "" : state.connecting.has(p.id) ? fileEmpty("activity", "正在连接…") : fileEmpty("server", "未连接", "连接后可浏览远程文件，左侧本地目录可随时浏览");
    $("#fileSummary")!.textContent = ""; $("#fileSel")!.textContent = "";
    return;
  }
  const items = visibleEntries();
  if (state.cwd === "" && state.fileLoading) list.innerHTML = `<div class="file-loading">${icon("refresh", "ic", "spin")}加载中…</div>`;
  else {
    const top = list.scrollTop;
    const parentHtml = state.cwd && state.cwd !== "/" ? `<div class="file-row remote-cols dir parent-row" data-side="remote" data-parent="1" title="返回上级目录 (Backspace)"><span class="c-name">${icon("folder", "ic-sm", "fi")}<span class="nm">..</span></span><span class="c-size"></span><span class="c-type">上级目录</span><span class="c-mtime"></span><span class="c-perms"></span><span class="c-owner"></span></div>` : "";
    const rowsHtml = items.map(remoteRow).join("");
    list.innerHTML = parentHtml + (rowsHtml || (!parentHtml ? fileEmpty("folder", state.fileQuery.trim() ? "没有匹配的文件" : "空目录") : ""));
    list.scrollTop = top;
  }
  const sum = formatPaneSummary(items, state.remoteSel);
  $("#fileSummary")!.textContent = sum.left;
  $("#fileSel")!.textContent = sum.right;
  const sortBtn = $("#fileSort")!;
  sortBtn.textContent = `${SORT_LABEL[state.sort.key]} ${state.sort.desc ? "▾" : "▴"}`;
  sortBtn.title = `排序：按${SORT_LABEL[state.sort.key]}${state.sort.desc ? "降序" : "升序"}（点击更改）`;
}
function updateFileSelection() {
  const list = $("#fileList")!;
  for (const row of $$<HTMLElement>(".file-row[data-name]", list)) row.classList.toggle("selected", state.remoteSel.has(row.dataset.name!));
  const items = visibleEntries();
  const sum = formatPaneSummary(items, state.remoteSel);
  $("#fileSummary")!.textContent = sum.left;
  $("#fileSel")!.textContent = sum.right;
  const p = activeProfile();
  const live = p !== null && isConnected(p.id);
  const dlBtn = $<HTMLButtonElement>("#btnRemoteDownload");
  if (dlBtn) {
    dlBtn.disabled = !live || state.remoteSel.size === 0;
    const span = $("span", dlBtn);
    if (span) span.textContent = state.remoteSel.size > 0 ? `← 下载 ${state.remoteSel.size} 项` : "下载到本地";
  }
}
function selectFileRow(side: "local" | "remote", name: string, ev: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }) {
  const list = $(side === "local" ? "#localFileList" : "#fileList")!;
  const names = $$<HTMLElement>(".file-row[data-name]", list).map((r) => r.dataset.name!);
  const sel = side === "local" ? state.localSel : state.remoteSel;
  const anchor = side === "local" ? state.localAnchor : state.remoteAnchor;
  if (ev.shiftKey && anchor && names.includes(anchor)) {
    const a = names.indexOf(anchor), b = names.indexOf(name);
    if (!(ev.ctrlKey || ev.metaKey)) sel.clear();
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    for (let i = lo; i <= hi; i++) sel.add(names[i]);
  } else if (ev.ctrlKey || ev.metaKey) {
    if (sel.has(name)) sel.delete(name); else sel.add(name);
    if (side === "local") state.localAnchor = name; else state.remoteAnchor = name;
  } else {
    sel.clear();
    sel.add(name);
    if (side === "local") state.localAnchor = name; else state.remoteAnchor = name;
  }
  if (side === "remote") {
    state.sel = state.remoteSel.has(name) ? name : ([...state.remoteSel][0] || null);
    updateFileSelection();
    scheduleUiSave();
  } else {
    updateLocalSelection();
  }
}
function selectAllRows(side: "local" | "remote") {
  const list = $(side === "local" ? "#localFileList" : "#fileList")!;
  const names = $$<HTMLElement>(".file-row[data-name]", list).map((r) => r.dataset.name!);
  const sel = side === "local" ? state.localSel : state.remoteSel;
  sel.clear();
  for (const n of names) sel.add(n);
  if (side === "local") { state.localAnchor = names[0] || null; updateLocalSelection(); }
  else { state.remoteAnchor = names[0] || null; state.sel = names[0] || null; updateFileSelection(); }
}
function scrollSelIntoView(side: "local" | "remote" = "remote") {
  const list = $(side === "local" ? "#localFileList" : "#fileList")!;
  const name = side === "local" ? state.localAnchor : state.sel;
  if (name) list.querySelector(`.file-row[data-name="${CSS.escape(name)}"]`)?.scrollIntoView({ block: "nearest" });
}
function selectedEntry() { return state.entries.find((e) => e.name === state.sel) || null; }
function selectedLocalEntries(): LocalEntry[] { return state.localEntries.filter((e) => state.localSel.has(e.name)); }
function selectedRemoteEntries(): FileEntry[] { return state.entries.filter((e) => state.remoteSel.has(e.name)); }
function moveSel(delta: number, extend = false, side: "local" | "remote" = "remote") {
  const list = $(side === "local" ? "#localFileList" : "#fileList")!;
  const rows = $$<HTMLElement>(".file-row[data-name]", list); if (!rows.length) return;
  const curName = side === "local" ? state.localAnchor : state.sel;
  let idx = rows.findIndex((r) => r.dataset.name === curName);
  idx = idx < 0 ? (delta > 0 ? -1 : rows.length) : idx;
  idx = Math.max(0, Math.min(rows.length - 1, idx + delta));
  const nextName = rows[idx].dataset.name!;
  if (extend) {
    const sel = side === "local" ? state.localSel : state.remoteSel;
    sel.add(nextName);
    if (side === "local") { state.localAnchor = nextName; updateLocalSelection(); }
    else { state.sel = nextName; state.remoteAnchor = nextName; updateFileSelection(); }
  } else {
    selectFileRow(side, nextName, {});
  }
  scrollSelIntoView(side);
}
function setSort(key: SortKey, desc: boolean) { state.sort = { key, desc }; renderFiles(); if (state.sel) scrollSelIntoView("remote"); persistLayoutDebounced(); }
let filesReq = 0;
async function loadFiles(path: string, silent = false, opts: { sel?: string | null; scroll?: ScrollMode; top?: number } = {}) {
  const p = activeProfile(); if (!p || !isConnected(p.id)) { renderFiles(); return; }
  const list = $("#fileList")!;
  const keepSel = new Set(state.remoteSel), keepTop = list.scrollTop, prevCwd = state.cwd;
  const reqId = ++filesReq;
  if (!silent) state.fileLoading = true;
  cancelPathEdit();
  renderFiles();
  try {
    const r = await req<{ path: string; entries: FileEntry[] }>("sftp.list", { profileId: p.id, path });
    if (reqId !== filesReq || state.activeProfileId !== p.id) return;
    const same = r.path === prevCwd;
    state.cwd = r.path; state.entries = r.entries; state.fileLoading = false;
    state.remoteTreeChildren.set(r.path, r.entries.filter(isDirEntry).map((e) => e.name));
    state.remoteSel.clear();
    if (opts.sel !== undefined) {
      state.sel = opts.sel && r.entries.some((e) => e.name === opts.sel) ? opts.sel : null;
      if (state.sel) state.remoteSel.add(state.sel);
      state.remoteAnchor = state.sel;
    } else if (same) {
      for (const s of keepSel) if (r.entries.some((e) => e.name === s)) state.remoteSel.add(s);
      state.sel = [...state.remoteSel][0] || null;
      state.remoteAnchor = state.sel;
    } else {
      state.sel = null; state.remoteAnchor = null;
    }
    const paths = lsGet<Record<string, string>>("paths") || {}; paths[p.id] = r.path; lsSet("paths", paths);
    renderFiles();
    const mode: ScrollMode = opts.scroll || (same ? "keep" : "top");
    if (mode === "sel" && state.sel) scrollSelIntoView("remote");
    else list.scrollTop = mode === "keep" ? (opts.top !== undefined ? opts.top : keepTop) : 0;
    void syncRemoteTreeToPath(r.path);
    captureCurrentServerFileState();
    scheduleUiSave();
  } catch (err) {
    if (reqId !== filesReq || state.activeProfileId !== p.id) return;
    state.fileLoading = false; renderFiles();
    if (!silent) showToast(`读取目录失败：${errText(err)}`, "err");
  }
}
/* Navigation: back / forward keep where you came from (directory, selection, scroll offset). */
const navStep = (): NavStep => ({ path: state.cwd, sel: state.sel, top: $("#fileList")!.scrollTop });
function goPath(path: string, opts: { sel?: string | null; scroll?: ScrollMode } = {}) {
  if (path !== state.cwd && state.cwd) { state.navBack.push(navStep()); if (state.navBack.length > 60) state.navBack.shift(); state.navFwd = []; }
  void loadFiles(path, false, { sel: opts.sel === undefined ? null : opts.sel, scroll: opts.scroll || "top" });
}
async function stepHistory(dir: "back" | "fwd") {
  const from = dir === "back" ? state.navBack : state.navFwd, to = dir === "back" ? state.navFwd : state.navBack;
  const step = from.pop(); if (!step) return;
  to.push(navStep());
  await loadFiles(step.path, false, { sel: step.sel, scroll: step.sel ? "sel" : "keep", top: step.top });
}
const goBack = () => stepHistory("back");
const goForward = () => stepHistory("fwd");
function goUp() { if (!state.cwd || state.cwd === "/") return; goPath(parentPath(state.cwd), { sel: basename(state.cwd), scroll: "sel" }); }
const goHome = () => goPath(".", { sel: null, scroll: "top" });
const refreshFiles = () => { if (!isConnected(state.activeProfileId)) return Promise.resolve(); if (state.cwd) state.remoteTreeChildren.delete(state.cwd); return loadFiles(state.cwd); };
async function openEntry(e: FileEntry) {
  const p = activeProfile(); if (!p || !isConnected(p.id)) return;
  const full = joinPath(state.cwd, e.name);
  if (e.type === "link" && !e.linkTo) {
    try {
      const st = await req<FileEntry>("sftp.stat", { profileId: p.id, path: full });
      e.linkTo = st.type === "dir" ? "dir" : st.type === "file" ? "file" : "other";
      const cur = state.entries.find((x) => x.name === e.name); if (cur) cur.linkTo = e.linkTo;
      renderFiles();
    } catch (err) { showToast(`无法读取链接目标：${errText(err)}`, "err"); return; }
  }
  if (isDirEntry(e)) { goPath(full); return; }
  if (state.localCwd) await enqueueLocalDownloads([full]);
  else if (canPreview(e)) void tailInTerminal(e);
  else void startDownload(e);
}
/* Click the path bar to type a path (Enter jumps, Tab completes against the remote directory). */
const expandTilde = (v: string) => (v === "~" ? "." : v.startsWith("~/") ? v.slice(2) : v);
function beginPathEdit() {
  const p = activeProfile(); if (!p || !isConnected(p.id) || state.pathEditing) return;
  state.pathEditing = true;
  const crumb = $("#pathCrumb")!;
  crumb.classList.add("editing");
  crumb.innerHTML = `<input id="pathInput" class="path-input" spellcheck="false" autocomplete="off" placeholder="输入远程路径，Enter 跳转 · Tab 补全" value="${esc(state.cwd || "/")}" />`;
  const inp = $<HTMLInputElement>("#pathInput")!;
  inp.addEventListener("keydown", onPathKey);
  inp.addEventListener("blur", () => { if (state.pathEditing) cancelPathEdit(); });
  inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length);
}
function cancelPathEdit() {
  if (!state.pathEditing) return;
  state.pathEditing = false;
  $("#pathCrumb")!.classList.remove("editing");
  renderCrumb();
}
async function onPathKey(ev: KeyboardEvent) {
  const inp = ev.target as HTMLInputElement;
  if (ev.key === "Enter") {
    ev.preventDefault();
    const target = expandTilde(inp.value.trim()) || "/";
    state.pathEditing = false;
    goPath(target, { sel: null, scroll: "top" });
  } else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); cancelPathEdit(); $("#fileList")!.focus({ preventScroll: true }); }
  else if (ev.key === "Tab") {
    ev.preventDefault();
    const at = inp.selectionStart ?? inp.value.length;
    const head = inp.value.slice(0, at), tail = inp.value.slice(at);
    const done = await completePath(head);
    if (state.pathEditing && inp.isConnected) { inp.value = done + tail; const pos = done.length; inp.setSelectionRange(pos, pos); }
  }
}
async function completePath(value: string): Promise<string> {
  const p = activeProfile(); if (!p) return value;
  const slash = value.lastIndexOf("/");
  const dirPart = slash >= 0 ? value.slice(0, slash + 1) : "";
  const prefix = slash >= 0 ? value.slice(slash + 1) : value;
  const dir = expandTilde(dirPart || ".");
  let entries: FileEntry[];
  try {
    entries = state.cwd && (dirPart === state.cwd + "/" || (state.cwd === "/" && dirPart === "/")) ? state.entries : (await req<{ entries: FileEntry[] }>("sftp.list", { profileId: p.id, path: dir })).entries;
  } catch { return value; }
  const names = entries.filter((e) => e.name.startsWith(prefix) && (prefix.startsWith(".") || !e.name.startsWith("."))).map((e) => e.name).sort((a, b) => a.localeCompare(b));
  if (!names.length) return value;
  let out = names[0];
  if (names.length > 1) { let i = 0; while (i < out.length && names.every((n) => n[i] === out[i])) i++; out = out.slice(0, i); }
  const hit = entries.find((e) => e.name === out);
  return dirPart + out + (names.length === 1 && hit && (isDirEntry(hit) || (hit.type === "link" && !hit.linkTo)) ? "/" : "");
}
/* ── Rendering: transfers / history / dock / status ── */
const directJobByTid = new Map<string, DirectTransferJob>();
const uploadJobByTid = new Map<string, UploadJob>();
function findDirectJob(id: string): DirectTransferJob | undefined {
  return state.directJobs.get(id) || directJobByTid.get(id);
}
function findUploadJob(id: string): UploadJob | undefined {
  return state.uploads.get(id) || uploadJobByTid.get(id);
}

const XFER_ROW_H = 46;
const XFER_STATE_RANK: Record<string, number> = { conflict: 0, active: 1, error: 2, queued: 3, cancelled: 4, done: 5, skipped: 6 };
let xferRenderTimer = 0;
let xferScrollRaf = 0;
let xferScrollIdleTimer = 0;
let xferScrollingUntil = 0;
let xferNeedsRefreshAfterScroll = false;
let xferBarSig = "";
let xferFilteredRows: Array<TransferInfo & { queued?: boolean }> = [];
let xferRowPool: HTMLDivElement[] = [];
let xferDomReady = false;
let xferBarEl: HTMLDivElement | null = null;
let xferListWrapEl: HTMLDivElement | null = null;
let xferSpacerEl: HTMLDivElement | null = null;
let xferViewportEl: HTMLDivElement | null = null;
let xferEmptyEl: HTMLDivElement | null = null;

function ensureXferDom() {
  if (xferDomReady) return;
  const dock = $("#dockXfer")!;
  dock.innerHTML = `<div class="xfer-bar" id="xferBar" style="display:none"></div><div class="xfer-list-wrap" id="xferListWrap" style="display:none"><div class="xfer-spacer" id="xferSpacer"><div class="xfer-viewport" id="xferViewport"></div></div></div><div class="xfer-empty" id="xferEmpty">暂无传输 · 在「文件传输」视图中拖拽文件或点击「上传/下载」</div>`;
  xferBarEl = $<HTMLDivElement>("#xferBar", dock);
  xferListWrapEl = $<HTMLDivElement>("#xferListWrap", dock);
  xferSpacerEl = $<HTMLDivElement>("#xferSpacer", dock);
  xferViewportEl = $<HTMLDivElement>("#xferViewport", dock);
  xferEmptyEl = $<HTMLDivElement>("#xferEmpty", dock);
  xferRowPool = [];
  xferBarSig = "";
  xferListWrapEl?.addEventListener("scroll", () => {
    xferScrollingUntil = Date.now() + 220;
    if (!xferScrollRaf) {
      xferScrollRaf = requestAnimationFrame(() => {
        xferScrollRaf = 0;
        renderXferViewport();
      });
    }
    if (xferScrollIdleTimer) window.clearTimeout(xferScrollIdleTimer);
    xferScrollIdleTimer = window.setTimeout(() => {
      xferScrollIdleTimer = 0;
      if (xferNeedsRefreshAfterScroll) {
        xferNeedsRefreshAfterScroll = false;
        renderXfer({ forceList: true });
      }
    }, 240);
  }, { passive: true });
  if (xferListWrapEl && typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      if (state.dock === "xfer") renderXferViewport();
    }).observe(xferListWrapEl);
  }
  xferDomReady = true;
}

function scheduleRenderXfer() {
  if (xferRenderTimer) return;
  xferRenderTimer = window.setTimeout(() => { xferRenderTimer = 0; renderXfer(); }, 200);
}
function allXferRows(): Array<TransferInfo & { queued?: boolean }> {
  const rows: Array<TransferInfo & { queued?: boolean }> = [];
  for (const t of state.transfers.values()) rows.push(t);
  for (const j of state.uploads.values()) {
    if (!j.transferId && (j.state === "queued" || j.state === "error" || j.state === "cancelled")) {
      rows.push({ transferId: j.id, profileId: j.profileId, kind: "upload", localName: j.localName, remotePath: j.remotePath, total: j.size, done: 0, state: j.state, speed: 0, error: j.error || "", startedAt: j.createdAt || 0, finishedAt: 0, note: j.note, queued: j.state === "queued" });
    }
  }
  for (const j of state.directJobs.values()) {
    if (!j.transferId && (j.state === "queued" || j.state === "error" || j.state === "cancelled")) {
      rows.push({ transferId: j.id, profileId: j.profileId, kind: j.kind, localName: j.localName, localPath: j.localPath, remotePath: j.remotePath, direct: true, total: j.size, done: 0, state: j.state, speed: 0, error: j.error || "", startedAt: j.createdAt || 0, finishedAt: 0, note: j.note, queued: j.state === "queued" });
    }
  }
  return rows.sort((a, b) => {
    const ra = XFER_STATE_RANK[a.state] ?? 9;
    const rb = XFER_STATE_RANK[b.state] ?? 9;
    if (ra !== rb) return ra - rb;
    return (b.startedAt || 0) - (a.startedAt || 0);
  });
}
function canRetryTransfer(t: TransferInfo): boolean {
  if (t.state !== "error" && t.state !== "cancelled") return false;
  if (findDirectJob(t.transferId)) return true;
  if (findUploadJob(t.transferId)) return true;
  if (t.kind === "download" && !t.direct && t.profileId && t.remotePath) return true;
  return false;
}
function buildXferRowInner(t: TransferInfo, pct: number, retryable: boolean): string {
  const live = t.state === "active";
  const remain = live && t.speed > 0 ? `剩余 ${Math.max(0, (t.total - t.done) / t.speed).toFixed(0)} s` : "";
  const st = t.state === "done" ? "✓ 已完成" : t.state === "error" ? "失败" : t.state === "cancelled" ? "已取消" : t.state === "skipped" ? "已跳过" : t.state === "conflict" ? "等待处理冲突" : t.state === "queued" ? "排队中" : "";
  const isUp = t.kind === "upload";
  const fromLabel = isUp ? (t.localPath || t.localName) : t.remotePath;
  const toLabel = isUp ? t.remotePath : (t.localPath || t.localName);
  const statusSpan = t.error
    ? `<span class="err" title="${esc(t.error)}">${st ? st + " · " : ""}${esc(t.error)}</span>`
    : live
      ? `<span class="sp">${t.speed ? (t.speed / 1048576).toFixed(1) + " MB/s" : "…"}</span>${remain ? `<span>${remain}</span>` : ""}`
      : `<span class="sp">${st}${t.state === "done" && t.finishedAt && t.startedAt ? " · " + fmtDur(t.finishedAt - t.startedAt) : ""}</span>`;
  return `<span class="xd" title="${isUp ? "上传：本地 → 远程" : "下载：远程 → 本地"}">${icon(isUp ? "upload" : "download")}</span>
    <div style="min-width:0"><div class="xf-name"><span class="nm" title="${esc(fromLabel)}">${esc(t.localName)}</span>${icon("arrowRight", "ic-xs")}<span class="to" title="${esc(toLabel)}">${esc(toLabel)}</span></div>
    <div class="xf-meta"><span>${fmtSize(t.done)} / ${fmtSize(t.total)}</span>${t.note ? `<span>${esc(t.note)}</span>` : ""}${statusSpan}${t.state === "conflict" ? `<button class="btn-secondary-sm" data-xact="resolve" type="button" style="padding:1px 7px">处理</button>` : ""}</div></div>
    <div class="right"><div class="progress ${t.state === "done" ? "done" : t.state === "error" ? "error" : ""}"><i style="width:${pct}%"></i></div><span class="pct ${live ? "" : "st"}">${live ? pct + "%" : ""}</span>
    <span class="xf-acts">${live || t.state === "conflict" || t.state === "queued" ? `<button class="icon-btn" data-xact="cancel" type="button" title="取消">${icon("x", "ic-xs")}</button>` : `${retryable ? `<button class="btn-retry-sm" data-xact="retry" type="button" title="重新传输">${icon("refresh", "ic-xs")}重传</button>` : ""}<button class="icon-btn" data-xact="clear" type="button" title="清除">${icon("trash", "ic-xs")}</button>`}</span></div>`;
}
function renderXferViewport() {
  if (!xferDomReady || !xferListWrapEl || !xferViewportEl) return;
  const rows = xferFilteredRows;
  if (!rows.length) {
    for (const el of xferRowPool) { el.style.display = "none"; el.dataset.xid = ""; el.dataset.sig = ""; }
    return;
  }
  const scrollTop = xferListWrapEl.scrollTop;
  const viewH = xferListWrapEl.clientHeight || 220;
  const start = Math.max(0, Math.floor(scrollTop / XFER_ROW_H) - 4);
  const end = Math.min(rows.length, Math.ceil((scrollTop + viewH) / XFER_ROW_H) + 5);
  const needed = end - start;
  while (xferRowPool.length < needed) {
    const div = document.createElement("div");
    div.className = "xfer-row";
    div.style.display = "none";
    xferViewportEl.appendChild(div);
    xferRowPool.push(div);
  }
  for (let slot = 0; slot < needed; slot++) {
    const idx = start + slot;
    const raw = rows[idx];
    const t = state.transfers.get(raw.transferId) || raw;
    const el = xferRowPool[slot];
    const y = idx * XFER_ROW_H;
    if (el.dataset.y !== String(y)) {
      el.dataset.y = String(y);
      el.style.transform = `translateY(${y}px)`;
    }
    const pct = t.total ? Math.min(100, Math.round((t.done / t.total) * 100)) : (t.state === "done" ? 100 : 0);
    const retryable = canRetryTransfer(t);
    const speedBucket = t.state === "active" ? Math.round((t.speed || 0) / 20480) : 0;
    const sig = `${t.transferId}|${t.state}|${pct}|${t.done}|${t.total}|${speedBucket}|${t.error || ""}|${retryable ? 1 : 0}|${t.finishedAt ? 1 : 0}`;
    if (el.dataset.sig !== sig) {
      el.dataset.sig = sig;
      el.dataset.xid = t.transferId;
      el.className = `xfer-row ${t.kind === "upload" ? "up" : "down"}${t.state === "error" ? " is-err" : ""}`;
      el.innerHTML = buildXferRowInner(t, pct, retryable);
    }
    if (el.style.display === "none") el.style.display = "";
  }
  for (let slot = needed; slot < xferRowPool.length; slot++) {
    const el = xferRowPool[slot];
    if (el.style.display !== "none") {
      el.style.display = "none";
      el.dataset.xid = "";
      el.dataset.sig = "";
    }
  }
}
function computeXferStats() {
  let total = 0, doneCnt = 0, errCnt = 0, activeCnt = 0, queuedCnt = 0, cancelCnt = 0, skipCnt = 0;
  let totalBytes = 0, doneBytes = 0, totalSpeed = 0;
  const countOne = (st: string, tot: number, dn: number, spd: number) => {
    total++;
    if (st === "done") doneCnt++;
    else if (st === "error") errCnt++;
    else if (st === "active" || st === "conflict") activeCnt++;
    else if (st === "queued") queuedCnt++;
    else if (st === "cancelled") cancelCnt++;
    else if (st === "skipped") skipCnt++;
    if (st !== "cancelled" && st !== "skipped") {
      totalBytes += tot || 0;
      doneBytes += st === "done" ? (tot || dn || 0) : Math.min(tot || dn || 0, dn || 0);
    }
    if (st === "active") totalSpeed += spd || 0;
  };
  for (const t of state.transfers.values()) countOne(t.state, t.total, t.done, t.speed);
  for (const j of state.uploads.values()) if (!j.transferId && (j.state === "queued" || j.state === "error" || j.state === "cancelled")) countOne(j.state, j.size, 0, 0);
  for (const j of state.directJobs.values()) if (!j.transferId && (j.state === "queued" || j.state === "error" || j.state === "cancelled")) countOne(j.state, j.size, 0, 0);
  return { total, doneCnt, errCnt, activeCnt, queuedCnt, cancelCnt, skipCnt, inFlightCnt: activeCnt + queuedCnt, totalBytes, doneBytes, totalSpeed };
}
function renderXfer(opts?: { forceList?: boolean }) {
  if (xferRenderTimer) { window.clearTimeout(xferRenderTimer); xferRenderTimer = 0; }
  const s = computeXferStats();
  const cnt = $("#xferCount")!;
  if (s.inFlightCnt > 0) {
    cnt.textContent = String(s.inFlightCnt);
    cnt.classList.add("live");
    cnt.classList.remove("has-err");
  } else if (s.errCnt > 0) {
    cnt.textContent = String(s.errCnt);
    cnt.classList.remove("live");
    cnt.classList.add("has-err");
  } else {
    cnt.textContent = "0";
    cnt.classList.remove("live", "has-err");
  }
  renderDockHead();
  if (state.dock !== "xfer") return;

  ensureXferDom();
  const barEl = xferBarEl!, wrapEl = xferListWrapEl!, spacerEl = xferSpacerEl!, emptyEl = xferEmptyEl!;
  if (!s.total) {
    barEl.style.display = "none";
    wrapEl.style.display = "none";
    emptyEl.style.display = "";
    emptyEl.textContent = "暂无传输 · 在「文件传输」视图中拖拽文件或点击「上传/下载」";
    xferFilteredRows = [];
    xferBarSig = "";
    renderXferViewport();
    return;
  }

  const overallPct = s.totalBytes > 0 ? Math.min(100, Math.round((s.doneBytes / s.totalBytes) * 100)) : Math.round(((s.doneCnt + s.skipCnt) / s.total) * 100);
  const overallCls = s.inFlightCnt === 0 && s.errCnt === 0 && s.doneCnt > 0 ? "done" : s.errCnt > 0 ? "has-err" : "";
  const speedStr = s.totalSpeed > 0 ? (s.totalSpeed / 1048576).toFixed(1) : "";
  const barSig = `${state.xferFilter}|${s.total}|${s.doneCnt}|${s.errCnt}|${s.activeCnt}|${s.queuedCnt}|${s.cancelCnt}|${s.skipCnt}|${overallPct}|${fmtSize(s.doneBytes)}|${fmtSize(s.totalBytes)}|${speedStr}`;
  barEl.style.display = "";
  if (barSig !== xferBarSig) {
    xferBarSig = barSig;
    barEl.innerHTML = `<div class="xfer-stats">
        <span class="xfer-stat" title="本次队列文件总数">总计 <b id="xferStatTotal">${s.total}</b></span>
        <span class="xfer-stat ok" title="传输成功数">成功 <b id="xferStatDone">${s.doneCnt}</b></span>
        <span class="xfer-stat err" title="传输失败数">失败 <b id="xferStatErr">${s.errCnt}</b></span>
        ${s.inFlightCnt ? `<span class="xfer-stat live">进行中 <b>${s.activeCnt}</b>${s.queuedCnt ? ` · 排队 <b>${s.queuedCnt}</b>` : ""}</span>` : ""}
        <div class="xfer-overall ${overallCls}" title="总进度 ${overallPct}%"><i style="width:${overallPct}%"></i></div>
        <span class="xfer-stat">${fmtSize(s.doneBytes)} / ${fmtSize(s.totalBytes)}${speedStr ? ` · <b>${speedStr} MB/s</b>` : ""}</span>
      </div>
      <div class="filter-pills">
        <button class="pill ${state.xferFilter === "all" ? "active" : ""}" data-xfilter="all" type="button">全部 ${s.total}</button>
        <button class="pill ${state.xferFilter === "active" ? "active" : ""}" data-xfilter="active" type="button">进行中 ${s.inFlightCnt}</button>
        <button class="pill ok ${state.xferFilter === "done" ? "active" : ""}" data-xfilter="done" type="button">成功 ${s.doneCnt + s.skipCnt}</button>
        <button class="pill err ${state.xferFilter === "error" ? "active" : ""}" data-xfilter="error" type="button">失败 ${s.errCnt + s.cancelCnt}</button>
      </div>
      <span class="spacer"></span>
      ${s.errCnt > 0 ? `<button class="btn-retry-sm" id="btnXferRetryAll" type="button" title="重新上传/下载所有失败项">${icon("refresh", "ic-xs")}重传失败 (${s.errCnt})</button>` : ""}
      ${s.doneCnt + s.skipCnt + s.cancelCnt > 0 ? `<button class="btn-secondary-sm" id="btnXferClearDone" type="button">清除已完成</button>` : ""}`;
  }

  // Defer re-sorting while the user is actively scrolling so rows never jump under their pointer.
  if (!opts?.forceList && Date.now() < xferScrollingUntil) {
    xferNeedsRefreshAfterScroll = true;
    renderXferViewport();
    return;
  }

  const allRows = allXferRows();
  xferFilteredRows = allRows.filter((r) => {
    if (state.xferFilter === "active") return r.state === "active" || r.state === "queued" || r.state === "conflict";
    if (state.xferFilter === "done") return r.state === "done" || r.state === "skipped";
    if (state.xferFilter === "error") return r.state === "error" || r.state === "cancelled";
    return true;
  });

  if (!xferFilteredRows.length) {
    wrapEl.style.display = "none";
    emptyEl.style.display = "";
    emptyEl.textContent = "当前筛选下暂无传输记录";
    renderXferViewport();
    return;
  }

  emptyEl.style.display = "none";
  wrapEl.style.display = "";
  const totalH = xferFilteredRows.length * XFER_ROW_H;
  if (spacerEl.style.height !== `${totalH}px`) spacerEl.style.height = `${totalH}px`;
  if (wrapEl.scrollTop > totalH) wrapEl.scrollTop = Math.max(0, totalH - (wrapEl.clientHeight || 200));
  renderXferViewport();
}
function upsertTransfer(t: Partial<TransferInfo> & { transferId: string }) {
  const prev = state.transfers.get(t.transferId);
  const merged: TransferInfo = { ...(prev || { profileId: "", kind: "upload", localName: "", remotePath: "", total: 0, done: 0, state: "pending", speed: 0, error: "", startedAt: 0, finishedAt: 0 }), ...t, kind: t.kind || prev?.kind || "upload" };
  state.transfers.set(t.transferId, merged);
  const job = uploadJobByTid.get(t.transferId);
  if (job && typeof t.state === "string" && t.state !== "active" && t.state !== "conflict") { job.state = t.state as UploadJob["state"]; if (t.error !== undefined) job.error = t.error; }
  const dj = directJobByTid.get(t.transferId);
  if (dj && typeof t.state === "string" && t.state !== "active" && t.state !== "conflict") { dj.state = t.state as DirectTransferJob["state"]; if (t.error !== undefined) dj.error = t.error; }
  if (merged.state === "conflict") renderXfer({ forceList: true });
  else scheduleRenderXfer();
}
function removeTransfer(id: string) {
  state.transfers.delete(id);
  const j = findUploadJob(id);
  if (j) { if (j.transferId) uploadJobByTid.delete(j.transferId); state.uploads.delete(j.id); }
  const dj = findDirectJob(id);
  if (dj) { if (dj.transferId) directJobByTid.delete(dj.transferId); state.directJobs.delete(dj.id); }
  renderXfer({ forceList: true });
}
function clearDoneTransfers() {
  const doneStates = new Set(["done", "skipped", "cancelled"]);
  for (const [id, t] of Array.from(state.transfers.entries())) if (doneStates.has(t.state)) state.transfers.delete(id);
  for (const [id, j] of Array.from(state.uploads.entries())) if (doneStates.has(j.state)) { if (j.transferId) uploadJobByTid.delete(j.transferId); state.uploads.delete(id); }
  for (const [id, j] of Array.from(state.directJobs.entries())) if (doneStates.has(j.state)) { if (j.transferId) directJobByTid.delete(j.transferId); state.directJobs.delete(id); }
  renderXfer({ forceList: true });
}
async function loadHistory() {
  try { state.hist = await req<HistoryEntry[]>("history.list", { limit: 300 }); } catch { /* ignore */ }
  renderHist();
}
function renderHist() {
  const q = state.histQuery.trim().toLowerCase();
  const list = state.hist.filter((h) => (state.hfilter === "all" || h.source === state.hfilter) && (!q || h.cmd.toLowerCase().includes(q) || h.profileName.toLowerCase().includes(q) || (h.tool || "").includes(q)));
  const srcTag = (h: HistoryEntry) => h.source === "user" ? `<span class="src-tag me ${h.blocked ? "blocked" : ""}">你 · ${esc(h.where || "终端")}${h.blocked ? " · 已拦截" : ""}</span>` : `<span class="src-tag ai ${h.blocked ? "blocked" : ""}">AI · ${esc(h.tool || "工具")}${h.blocked ? " · 已拦截" : h.tool === "exec" || h.tool === "write_file" ? " ✓已审批" : ""}</span>`;
  $("#dockHist")!.innerHTML = `
    <div class="hist-tools">
      <div class="filter-pills">${([["all", "全部"], ["user", "我的"], ["ai", "AI"]] as const).map(([k, l]) => `<button class="pill ${state.hfilter === k ? "active" : ""}" data-hfilter="${k}" type="button">${l}</button>`).join("")}</div>
      <div class="file-search">${icon("search", "ic-xs")}<input id="histSearch" placeholder="搜索命令 / 服务器" value="${esc(state.histQuery)}" /></div>
      <span style="flex:1"></span>
      <button class="btn-secondary-sm" type="button" id="histClear">${icon("trash", "ic-xs")}清空审计</button>
    </div>
    <table class="hist"><thead><tr><th style="width:66px">时间</th><th style="width:160px">来源</th><th>命令</th><th style="width:58px">退出</th><th style="width:54px">耗时</th><th style="width:150px"></th></tr></thead>
    <tbody>${list.length ? list.map((h, i) => `<tr><td class="tm">${new Date(h.ts).toTimeString().slice(0, 8)}</td><td>${srcTag(h)}</td><td><code>${esc(h.cmd)}</code>${h.profileId !== state.activeProfileId ? `<div style="font-size:10.5px;color:var(--content-faint)">${esc(h.profileName)}</div>` : ""}</td>
      <td>${h.blocked ? `<span class="exit-n">blocked</span>` : `<span class="${h.exitCode === 0 ? "exit-0" : "exit-n"}">${h.exitCode ?? "—"}</span>`}</td><td class="dur">${h.durationMs ? fmtDur(h.durationMs) : "—"}</td>
      <td>${h.blocked ? `<span style="font-size:10.5px;color:var(--content-faint)">${esc(h.reason || "已拦截")}</span>` : `<button class="row-act" data-hact="fill" data-hi="${i}" type="button">回填</button><button class="row-act" data-hact="copy" data-hi="${i}" type="button">复制</button>${h.tool === "write_file" && /backup (\S+)/.test(h.out) ? `<button class="row-act" data-hact="rollback" data-hi="${i}" type="button">回滚</button>` : ""}`}</td></tr>`).join("")
      : `<tr><td colspan="6" style="text-align:center;color:var(--content-faint);padding:30px 0">${q ? "没有匹配的记录" : "暂无记录"}</td></tr>`}</tbody></table>`;
  $("#histCount")!.textContent = String(state.hist.length);
  $("#aiCount")!.textContent = String(state.hist.filter((h) => h.source === "ai").length);
  const aiToday = state.hist.filter((h) => h.source === "ai" && Date.now() - h.ts < 86400000).length;
  $("#sbAi")!.textContent = aiToday ? `AI 今日 ${aiToday} 次 · 全部可审计` : "";
}
function renderDockHead() {
  const head = $("#dockHead")!;
  const d = state.dock;
  if (head.dataset.renderedDock !== d) {
    head.dataset.renderedDock = d;
    if (d === "none") { head.innerHTML = ""; return; }
    const concHtml = d === "xfer"
      ? `<label class="dock-conc" title="同时传输的文件并发数">并发 <select id="xferConcSel">${[2, 4, 6, 8, 12].map((n) => `<option value="${n}"${state.xferConcurrency === n ? " selected" : ""}>${n}</option>`).join("")}</select></label>`
      : "";
    head.innerHTML = `<span style="font-size:11px;color:var(--content-faint);padding:0 8px 5px">${d === "xfer" ? "传输队列 · 64 KiB × 4路流水线" : "命令历史 · 全量审计（含 AI 调用）"}</span><span class="spacer"></span>${concHtml}<button class="dock-tab active" data-dockswap="1" type="button" title="切换 传输 / 历史">${icon("chevD", "ic-xs")}</button><button class="dock-tab" data-docktab="none" type="button" title="关闭坞">${icon("x", "ic-xs")}</button>`;
  } else if (d === "xfer") {
    const sel = $<HTMLSelectElement>("#xferConcSel");
    if (sel && sel.value !== String(state.xferConcurrency)) sel.value = String(state.xferConcurrency);
  }
}
function setDock(d: "none" | "xfer" | "hist") {
  state.dock = d;
  document.documentElement.dataset.dock = d;
  $("#tabXfer")!.classList.toggle("active", d === "xfer");
  $("#tabHist")!.classList.toggle("active", d === "hist");
  renderDockHead();
  if (d === "xfer") {
    renderXfer({ forceList: true });
    requestAnimationFrame(() => renderXferViewport());
  }
  persistLayoutDebounced();
  requestAnimationFrame(() => fitActive());
}
let statusTimer = 0;
function renderStatus() {
  const p = activeProfile();
  const s = p ? state.sessions.get(p.id) : undefined;
  const dot = $("#sbStateDot")!; dot.className = `conn-state ${p ? stateClass(p.id) : "off"}`;
  const st = $("#sbState")!;
  st.className = s ? "ok" : p && state.connecting.has(p.id) ? "" : "";
  st.textContent = s ? `已连接 ${fmtClock(Date.now() - s.connectedAt)}` : p ? (state.connecting.has(p.id) ? "连接中…" : "未连接") : "未选择服务器";
  const shell = p?.facts?.shell;
  $("#sbShell")!.textContent = p ? `${shell ? basename(shell).replace(/\.exe$/, "") : "shell"} · utf-8` : "—";
  $("#sbHostKey")!.innerHTML = s ? `${icon("shield", "ic-xs")}指纹已校验` : "";
  const last = state.lastActivityAt;
  $("#sbLast")!.textContent = last ? `最后活动 ${Math.round((Date.now() - last) / 1000)} 秒前` : "";
  const t = activeTab();
  if (t?.term) $("#sbSize")!.textContent = `${t.term.cols} × ${t.term.rows}`;
}

/* ── Terminal manager (xterm.js) ── */
const TERM_FONT = `"JetBrains Mono", "Cascadia Code", Consolas, "Courier New", monospace`;
const TERM_THEME = { background: "#14171c", foreground: "#d6dce6", cursor: "#d6dce6", cursorAccent: "#14171c", selectionBackground: "rgba(120,150,200,0.35)", black: "#1f2430", red: "#f28b82", green: "#8bd980", yellow: "#fdd66a", blue: "#7cc7ff", magenta: "#d2a6ff", cyan: "#6fe3e1", white: "#d6dce6", brightBlack: "#7d8798", brightRed: "#ff9d93", brightGreen: "#a6f0a0", brightYellow: "#ffe59a", brightBlue: "#a0d8ff", brightMagenta: "#e0c0ff", brightCyan: "#93f3f1", brightWhite: "#ffffff" };
const streamToTab = new Map<string, string>();
const pendingData = new Map<string, Uint8Array[]>();
const sniffers = new Map<string, Sniffer>();
const escAnsi = (s: string) => s.replace(/\x1b/g, "␛");
interface Sniffer { buf: string; unknown: boolean; pasting: boolean; held: string | null; feed(data: string, send: (d: string) => void): boolean }

function createTerminal(tab: TermTab): Terminal {
  const term = new Terminal({ cursorBlink: true, cursorStyle: "bar", fontSize: 13, fontFamily: TERM_FONT, theme: TERM_THEME, scrollback: Math.max(1000, Math.min(50000, state.settings.scrollbackLines || 10000)), allowProposedApi: true, rightClickSelectsWord: true, drawBoldTextInBrightColors: false, macOptionIsMeta: true });
  const fit = new FitAddon();
  const search = new SearchAddon();
  term.loadAddon(fit);
  term.loadAddon(search);
  try { term.loadAddon(new WebLinksAddon((_e, uri) => copyText(uri))); } catch { /* optional */ }
  tab.term = term; tab.fit = fit; tab.search = search;
  term.open(tab.page!);
  term.onResize((sz) => { if (tab.streamId) post("term.resize", { streamId: tab.streamId, rows: sz.rows, cols: sz.cols }); $("#sbSize")!.textContent = `${sz.cols} × ${sz.rows}`; });
  term.onData((data) => handleTermInput(tab, data));
  term.onSelectionChange(() => { if (state.settings.copyOnSelect && term.hasSelection()) void navigator.clipboard?.writeText(term.getSelection()).catch(() => undefined); });
  term.attachCustomKeyEventHandler((ev) => keyHandler(tab, ev));
  tab.page!.addEventListener("contextmenu", (ev) => { ev.preventDefault(); void pasteToTerm(tab); });
  return term;
}
function ensureTerminal(tab: TermTab): Terminal {
  if (tab.term) return tab.term;
  const term = createTerminal(tab);
  requestAnimationFrame(() => { try { tab.fit?.fit(); } catch { /* ignore */ } });
  void (async () => {
    if (tab.needsSnapshot && tab.streamId) {
      tab.needsSnapshot = false;
      try { const snap = await req<{ alive: boolean; b64: string }>("term.snapshot", { streamId: tab.streamId }); if (snap?.b64) term.write(b64ToU8(snap.b64)); } catch { /* ignore */ }
    }
    const q = pendingData.get(tab.id);
    if (q?.length) { pendingData.delete(tab.id); for (const chunk of q) term.write(chunk); }
    term.focus();
  })();
  return term;
}
function keyHandler(tab: TermTab, ev: KeyboardEvent): boolean {
  if (ev.type !== "keydown") return true;
  const ctrl = ev.ctrlKey || ev.metaKey;
  const k = ev.key.toLowerCase();
  if (ctrl && ev.shiftKey && k === "t") { ev.preventDefault(); void openNewTab(tab.profileId); return false; }
  if (ctrl && ev.shiftKey && k === "w") { ev.preventDefault(); void closeTab(tab.id); return false; }
  if (ctrl && ev.key === "Tab") { ev.preventDefault(); cycleTab(ev.shiftKey ? -1 : 1); return false; }
  if (ctrl && !ev.shiftKey && k === "f") { ev.preventDefault(); openSearch(); return false; }
  if (ctrl && ev.shiftKey && k === "c") { if (tab.term?.hasSelection()) { ev.preventDefault(); copyText(tab.term.getSelection()); return false; } return true; }
  if (ctrl && ev.shiftKey && k === "v") { ev.preventDefault(); void pasteToTerm(tab); return false; }
  if (k === "insert") {
    if (ctrl && !ev.shiftKey) { if (tab.term?.hasSelection()) { ev.preventDefault(); copyText(tab.term.getSelection()); return false; } }
    else if (ev.shiftKey && !ctrl) { ev.preventDefault(); void pasteToTerm(tab); return false; }
  }
  if (ev.key === "Escape" && $("#termSearch")!.classList.contains("open")) { closeSearch(); return false; }
  return true;
}
async function pasteToTerm(tab: TermTab) {
  if (!tab.streamId) return;
  try { const text = await navigator.clipboard.readText(); if (text) sendToTerm(tab, text); }
  catch { showToast("浏览器未授予剪贴板读取权限，请用右键菜单粘贴或 Ctrl+Shift+V", "warn"); }
}
function sendToTerm(tab: TermTab, data: string) { if (!tab.streamId) return; post("term.input", { streamId: tab.streamId, data }); state.lastActivityAt = Date.now(); }
function handleTermInput(tab: TermTab, data: string) {
  if (!tab.streamId) return;
  const p = profileById(tab.profileId);
  if (p && state.snifferEnabled && p.confirmDangerous && state.settings.confirmDangerousCommand) {
    let sn = sniffers.get(tab.id);
    if (!sn) { sn = createSniffer(tab, p); sniffers.set(tab.id, sn); }
    if (sn.feed(data, (d) => sendToTerm(tab, d))) return;
    return;
  }
  sendToTerm(tab, data);
}
function createSniffer(tab: TermTab, p: Profile): Sniffer {
  const s: Sniffer = { buf: "", unknown: false, pasting: false, held: null,
    feed(data, send) {
      let out = "";
      let i = 0;
      while (i < data.length) {
        const ch = data[i];
        if (ch === "\x1b") {
          const m = data.slice(i).match(/^\x1b\[[0-9;?]*[A-Za-z~]/);
          const seq = m ? m[0] : data[i + 1] ? "\x1b" + data[i + 1] : "\x1b";
          if (seq === "\x1b[200~") { s.pasting = true; s.unknown = true; }
          else if (seq === "\x1b[201~") { s.pasting = false; }
          else if (!s.pasting) s.unknown = true;
          out += seq; i += seq.length; continue;
        }
        if (s.pasting) { out += ch; i++; continue; }
        const code = ch.charCodeAt(0);
        if (ch === "\r" || ch === "\n") {
          const line = s.buf; const unk = s.unknown; s.buf = ""; s.unknown = false;
          if (!unk && line.trim() && analyzeRisk(line).length) {
            if (out) send(out);
            s.held = data.slice(i);
            queueMicrotask(() => confirmDangerous(tab, p, line, () => { const rest = s.held || "\r"; s.held = null; send(rest); }, () => { s.held = null; }));
            return true;
          }
          if (!unk && line.trim()) recordUserCommand(tab, p, line);
          out += ch; i++; continue;
        }
        if (ch === "\x7f") { s.buf = s.buf.slice(0, -1); out += ch; i++; continue; }
        if (code === 0x15 || code === 0x17) { s.buf = ""; out += ch; i++; continue; }
        if (code === 0x03 || code === 0x04) { s.buf = ""; s.unknown = false; out += ch; i++; continue; }
        if (code < 0x20) { s.unknown = true; out += ch; i++; continue; }
        if (code >= 0x20 && s.buf.length < 4096) s.buf += ch;
        out += ch; i++;
      }
      send(out);
      return true;
    },
  };
  return s;
}
const FS_TOUCHING = /\b(rm|rmdir|mv|cp|mkdir|touch|ln|tar|unzip|zip|chmod|chown|install|wget|curl|git\s+(checkout|pull|clone|clean))\b/;
function recordUserCommand(tab: TermTab, p: Profile, cmd: string, blocked = false, reason = "") {
  void req("history.append", { profileId: p.id, profileName: p.name, source: "user", where: tab.title, tool: "", cmd, exitCode: null, durationMs: 0, blocked, reason, out: "" }).catch(() => undefined);
  // Commands that touch the filesystem deserve a quiet file-list refresh (debounced, only for the active server)
  if (!blocked && p.id === state.activeProfileId && FS_TOUCHING.test(cmd)) scheduleFilesRefresh();
}
async function openNewTab(profileId = state.activeProfileId, opts: { cwd?: string; focus?: boolean; label?: string } = {}) {
  const p = profileById(profileId);
  if (!p) { showToast("请先选择一台服务器", "warn"); return null; }
  // Connections are always the user's own call: the terminal buttons never dial out on their own.
  if (!isConnected(profileId)) { showToast(`请先连接「${p.name}」（双击服务器或点击「连接」）`, "warn"); pulseConnect(); return null; }
  const page = document.createElement("div");
  page.className = "term-page";
  $("#termHost")!.appendChild(page);
  const tab: TermTab = { id: uid("tab"), streamId: null, profileId, title: `shell-${state.tabs.filter((t) => t.profileId === profileId).length + 1}`, label: opts.label, status: "opening", page, term: null, fit: null, search: null, openedAt: Date.now() };
  state.tabs.push(tab);
  setActiveTab(tab.id, opts.focus !== false);
  const term = ensureTerminal(tab);
  term.write(`\x1b[90m⟶ ${esc(p.username)}@${esc(p.host)} · ${ENV_LABEL[p.env]}${p.env === "prod" ? "（高危命令需二次确认）" : ""}\x1b[0m\r\n`);
  try {
    tab.fit?.fit();
    const r = await req<{ streamId: string }>("term.open", { profileId, rows: term.rows || 24, cols: term.cols || 80, startupDir: opts.cwd });
    tab.streamId = r.streamId; tab.status = "open";
    streamToTab.set(r.streamId, tab.id);
    state.lastActivityAt = Date.now();
    renderTabs(); renderStatus(); persistTabs();
    term.focus();
    return tab;
  } catch (err) {
    tab.status = "exited"; tab.lastExit = "打开失败";
    term.write(`\r\n\x1b[31m打开终端失败：${escAnsi(errText(err))}\x1b[0m\r\n\x1b[90m按 Ctrl+Shift+W 关闭此标签\x1b[0m\r\n`);
    renderTabs(); persistTabs();
    return tab;
  }
}
async function closeTab(id: string) {
  const idx = state.tabs.findIndex((t) => t.id === id); if (idx < 0) return;
  const tab = state.tabs[idx];
  if (tab.streamId) { void req("term.close", { streamId: tab.streamId }).catch(() => undefined); streamToTab.delete(tab.streamId); }
  pendingData.delete(tab.id); sniffers.delete(tab.id);
  try { tab.term?.dispose(); } catch { /* ignore */ }
  tab.page?.remove();
  state.tabs.splice(idx, 1);
  if (state.activeTabId === id) { const next = state.tabs[Math.min(idx, state.tabs.length - 1)]; state.activeTabId = next ? next.id : ""; if (next) setActiveTab(next.id); }
  renderTabs(); renderStatus(); persistTabs();
}
function cycleTab(dir: 1 | -1) {
  if (!state.tabs.length) return;
  const idx = Math.max(0, state.tabs.findIndex((t) => t.id === state.activeTabId));
  const next = state.tabs[(idx + dir + state.tabs.length) % state.tabs.length];
  setActiveTab(next.id);
}
/** Brings a real shell of that server to the front (preview tabs running `tail` don't count), opening one if needed. */
function ensureTabFor(profileId: string) { const live = state.tabs.filter((x) => x.profileId === profileId && x.status === "open"); const t = live.find((x) => !x.label) || live[0]; if (t) setActiveTab(t.id); else void openNewTab(profileId); }
function fitActive() { const t = activeTab(); if (!t || !t.term) return; try { t.fit?.fit(); } catch { /* ignore */ } }
function tabForStream(streamId: string): TermTab | null { const id = streamToTab.get(streamId); return id ? state.tabs.find((t) => t.id === id) || null : null; }
function writeTerm(tab: TermTab, bytes: Uint8Array) {
  if (tab.term && !tab.needsSnapshot) tab.term.write(bytes);
  else { const q = pendingData.get(tab.id) || []; q.push(bytes); if (q.length > 400) q.shift(); pendingData.set(tab.id, q); }
  state.lastActivityAt = Date.now();
  appendScrollback(tab, bytes);
}
const scrollTimers = new Map<string, number>();
const scrollTails = new Map<string, Uint8Array>();
function appendScrollback(tab: TermTab, bytes: Uint8Array) {
  if (!tab.streamId) return;
  const cur = scrollTails.get(tab.streamId);
  const next = cur ? mergeTail(cur, bytes, 256 * 1024) : bytes.length > 256 * 1024 ? bytes.slice(bytes.length - 256 * 1024) : bytes;
  scrollTails.set(tab.streamId, next);
  if (scrollTimers.has(tab.streamId)) return;
  const sid = tab.streamId;
  const t = window.setTimeout(() => { scrollTimers.delete(sid); const tail = scrollTails.get(sid); if (tail) lsSet("scroll:" + sid, bufToB64(tail)); }, 2000);
  scrollTimers.set(sid, t);
}
function mergeTail(a: Uint8Array, b: Uint8Array, max: number) { const all = new Uint8Array(a.length + b.length); all.set(a, 0); all.set(b, a.length); return all.length > max ? all.slice(all.length - max) : all; }
function persistTabs() {
  lsSet("tabs", { activeTabId: state.activeTabId, bootId: state.bootId, tabs: state.tabs.slice(0, 12).map((t) => ({ id: t.id, streamId: t.streamId, lastStreamId: t.lastStreamId, profileId: t.profileId, title: t.title, label: t.label, status: t.status, openedAt: t.openedAt })) });
}
async function restoreTabs() {
  const saved = lsGet<{ activeTabId?: string; tabs?: Array<Partial<TermTab>> }>("tabs");
  if (!saved?.tabs?.length) return;
  for (const st of saved.tabs) {
    const p = profileById(st.profileId || ""); if (!p || !st.id) continue;
    const page = document.createElement("div"); page.className = "term-page"; $("#termHost")!.appendChild(page);
    const tab: TermTab = { id: st.id, streamId: st.streamId || null, profileId: p.id, title: st.title || "shell", label: st.label, status: "exited", page, term: null, fit: null, search: null, openedAt: st.openedAt || Date.now() };
    const shell = tab.streamId ? state.shells.get(tab.streamId) : null;
    if (shell?.alive) { tab.status = "open"; tab.needsSnapshot = true; streamToTab.set(tab.streamId!, tab.id); }
    else { tab.lastStreamId = st.lastStreamId || st.streamId || undefined; tab.streamId = null; tab.lastExit = "会话已结束"; const cached = tab.lastStreamId ? lsGet<string>("scroll:" + tab.lastStreamId) : null; if (cached) tab.cachedScroll = cached; }
    state.tabs.push(tab);
  }
  // Prefer the saved active tab, but fall back to a live tab so a dead one never hides a restored session.
  const savedActive = state.tabs.find((t) => t.id === saved.activeTabId);
  const target = savedActive && savedActive.status === "open" ? savedActive : state.tabs.find((t) => t.status === "open") || savedActive || state.tabs[0];
  if (target) {
    setActiveTab(target.id, false, false);
    ensureTerminal(target);
    if (target.status !== "open") explainRestored(target);
  }
  renderTabs();
}
function explainRestored(tab: TermTab) {
  if (!tab.term) return;
  if (tab.cachedScroll) { try { tab.term.write(b64ToU8(tab.cachedScroll)); } catch { /* ignore */ } }
  tab.term.write(`\r\n\x1b[90m[会话已结束：面板关闭后连接会自动断开。双击服务器或点击「连接」重新连接]\x1b[0m\r\n`);
}
/* openSearch / closeSearch */
function openSearch() { $("#termSearch")!.classList.add("open"); $("#termSearchInput")!.focus(); }
function closeSearch() { $("#termSearch")!.classList.remove("open"); ($("#termSearchInput") as HTMLInputElement).value = ""; $("#termSearchResult")!.textContent = ""; activeTab()?.term?.focus(); }

/* ── Dangerous command confirmation (terminal line sniffer) ── */
const RISKS: Array<[RegExp, string, string]> = [
  [/(^|\s)sudo(\s|$)/, "sudo 提权", "danger"], [/\brm\s+-[a-zA-Z]*[rR]/, "递归删除 rm -r", "danger"], [/\brm\s+-[a-zA-Z]*f/, "强制删除 rm -f", "warn"],
  [/\brm\s+-\S+\s+(\/|\/\*|~|\*|\.)(\s|$)/, "目标为根 / 家目录 / 通配", "danger"], [/\b(mkfs(\.\w+)?|dd\s+if=)/, "磁盘写入 / 格式化", "danger"],
  [/\b(shutdown|reboot|poweroff|halt\b|init\s+[06])\b/, "关机 / 重启", "danger"], [/\bsystemctl\s+(stop|disable|mask|restart)\b/, "停止 / 禁用 / 重启系统服务", "danger"],
  [/\bchmod\b[^|;&]*-R/, "递归修改权限", "warn"], [/\bchmod\b[^|;&]*777/, "权限过宽 777", "danger"], [/>\s*\/dev\/(sd|nvme|vd|mmcblk)/, "直接写入块设备", "danger"],
  [/\bgit\s+push\b[^|;&]*(--force(?!\-with\-lease)|\s-f\b)/, "强制推送", "warn"], [/\b(userdel|usermod|passwd|chpasswd)\b/, "账户变更", "danger"],
  [/\bcrontab\s+-r\b/, "删除计划任务", "danger"], [/\b(iptables\s+-F|ufw\s+(disable|reset)|firewall-cmd\s+--panic-on)/, "防火墙变更", "danger"],
  [/\b(truncate|shred)\b/, "数据销毁", "danger"], [/:\(\)\s*\{/, "Fork 炸弹特征", "danger"], [/\b(kill\s+-9|pkill|killall)\b/, "批量终止进程", "warn"],
  [/\b(docker\s+(rm|rmi|system\s+prune)|kubectl\s+delete)\b/, "删除容器 / 资源", "danger"],
];
const HARD_BLOCK = /\b(mkfs(\.\w+)?|dd\s+if=|shutdown|reboot|poweroff)\b|:\(\)\s*\{|>\s*\/dev\/(sd|nvme)/;
const analyzeRisk = (cmd: string) => RISKS.filter(([re]) => re.test(cmd)).map(([, label, level]) => ({ label, level }));
function highlight(cmd: string) { const re = /(sudo|rm\s+-\S+|mkfs\.\w+|dd\s+if=\S+|shutdown|reboot|poweroff|systemctl\s+(?:stop|disable|mask|restart)\s+\S+|chmod\s+-R|chmod[^|;&]*777|git\s+push[^|;&]*--force|userdel|usermod|passwd|crontab\s+-r|iptables\s+-F|truncate|shred|docker\s+(?:rm|rmi)|kubectl\s+delete)/g; return esc(cmd).replace(re, (m) => `<mark>${m}</mark>`); }
let dangerCancel: (() => void) | null = null;
function confirmDangerous(tab: TermTab, p: Profile, line: string, proceed: () => void, cancel: () => void) {
  const risks = analyzeRisk(line);
  const hard = p.env === "prod" && HARD_BLOCK.test(line);
  $("#dgSub")!.textContent = `${p.name} · ${p.username}@${p.host} · 来自 ${tab.title} · ${ENV_LABEL[p.env]}环境`;
  $("#dgCmd")!.innerHTML = `<span class="u">${esc(p.username)}@${esc(shortName(p))}</span>:<span class="p">~</span># ${highlight(line)}`;
  $("#dgRisks")!.innerHTML = risks.map((r) => `<span class="risk-chip ${r.level}">${icon("alert", "ic-xs")}${esc(r.label)}</span>`).join("") + (hard ? `<span class="risk-chip">${icon("ban", "ic-xs")}生产环境硬性禁止</span>` : "");
  const verb = line.trim().split(/\s+/)[0];
  $("#dgVerb")!.textContent = verb;
  const inp = $("#dgUnlock") as HTMLInputElement; inp.value = ""; inp.placeholder = hard ? "生产环境禁止执行此命令" : verb; inp.disabled = hard;
  const ok = $("#dgConfirm") as HTMLButtonElement; ok.disabled = true; ok.textContent = hard ? "生产环境禁止执行" : "执行一次";
  inp.oninput = () => { ok.disabled = inp.value.trim() !== verb; };
  dangerCancel = cancel;
  ok.onclick = () => { closeModal("dangerModal"); dangerCancel = null; proceed(); recordUserCommand(tab, p, line); };
  openModal("dangerModal");
  if (!hard) setTimeout(() => inp.focus(), 40);
}
$("#dgCancel")!.addEventListener("click", () => { closeModal("dangerModal"); const c = dangerCancel; dangerCancel = null; c?.(); });

/* ── Connect flow & auth modals ── */
function askCredentials(p: Profile, title: string): Promise<{ password?: string; passphrase?: string; privateKey?: string } | null> {
  return new Promise((resolve) => {
    $("#credTitle")!.textContent = title || "输入凭据";
    $("#credSub")!.textContent = `${p.name} · ${p.username}@${p.host}:${p.port} · 凭据仅在本次连接中使用，不会保存`;
    const needPass = p.auth.type === "password" || p.auth.type === "kbd";
    const needKey = p.auth.type === "key" && p.auth.keySource === "paste";
    const needPhrase = p.auth.type === "key";
    $("#credPasswordRow")!.style.display = needPass ? "" : "none";
    $("#credPassphraseRow")!.style.display = needPhrase ? "" : "none";
    $("#credPrivateKeyRow")!.style.display = needKey ? "" : "none";
    const pw = $("#credPassword") as HTMLInputElement, ph = $("#credPassphrase") as HTMLInputElement, pk = $("#credPrivateKey") as HTMLTextAreaElement;
    pw.value = ""; ph.value = ""; pk.value = "";
    const done = (v: { password?: string; passphrase?: string; privateKey?: string } | null) => { closeModal("credModal"); ok.onclick = null; cancel.onclick = null; resolve(v); };
    const ok = $("#btnCredOk") as HTMLButtonElement; const cancel = $$("#credModal [data-close]")[0] as HTMLButtonElement;
    ok.onclick = () => { const v: { password?: string; passphrase?: string; privateKey?: string } = {}; if (needPass) v.password = pw.value; if (needPhrase) v.passphrase = ph.value; if (needKey) v.privateKey = pk.value; if (needPass && !v.password) { pw.focus(); return; } if (needKey && !v.privateKey) { pk.focus(); return; } done(v); };
    cancel.onclick = () => done(null);
    pw.onkeydown = ph.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); ok.click(); } };
    openModal("credModal");
    setTimeout(() => (needKey ? pk : pw).focus(), 40);
  });
}
async function connectProfile(profileId: string, opts: { password?: string; passphrase?: string; privateKey?: string; openTerminal?: boolean; cwd?: string } = {}): Promise<boolean> {
  const p = profileById(profileId); if (!p) return false;
  if (isConnected(profileId)) { if (opts.openTerminal !== false) ensureTabFor(profileId); return true; }
  if (state.connecting.has(profileId)) return false;
  state.connecting.add(profileId);
  delete state.lastError[profileId]; delete state.disconnectedAt[profileId];
  renderServers(); renderHeader(); renderFiles(); refreshOverlay();
  const finish = () => { state.connecting.delete(profileId); renderServers(); renderHeader(); renderFiles(); refreshOverlay(); };
  try {
    const r = await req<{ ok: boolean; profile: Profile; session: SessionInfo }>("ssh.connect", { profileId, password: opts.password, passphrase: opts.passphrase, privateKey: opts.privateKey });
    state.sessions.set(profileId, r.session);
    const i = state.profiles.findIndex((x) => x.id === profileId);
    if (i >= 0) state.profiles[i] = { ...state.profiles[i], ...r.profile };
    state.lastActivityAt = Date.now();
    finish();
    showToast(`已连接 ${p.name}（${r.session.authMethod}）`, "ok");
    if (state.activeProfileId === profileId) void loadFiles(opts.cwd || p.lastPath || ".", true);
    if (opts.openTerminal !== false && p.autoTerminal) void openNewTab(profileId, { cwd: opts.cwd });
    return true;
  } catch (err) {
    const e = parseErr(err);
    if (e.code === "NEED_CREDENTIALS") {
      finish();
      const values = await askCredentials(p, "请输入登录凭据");
      if (!values) return false;
      return await connectProfile(profileId, { ...opts, ...values });
    }
    // Remember why it failed so the terminal card can show the reason next to its "重试" button.
    if (e.code !== "HOSTKEY_UNKNOWN" && e.code !== "HOSTKEY_DENIED") state.lastError[profileId] = { at: Date.now(), text: e.message || "未知错误" };
    finish();
    if (e.code === "HOSTKEY_UNKNOWN" || e.code === "HOSTKEY_DENIED") { if (!isModalOpen("hostKeyModal") && !isModalOpen("hostKeyChangedModal")) showToast("服务器指纹校验未通过，连接已阻止", "err"); return false; }
    log("warn", `connect ${p.name}: ${e.raw}`);
    showToast(`连接 ${p.name} 失败：${e.message}`, "err");
    return false;
  }
}
function onHostKeyUnknown(payload: HostKeyInfo & { profileId: string }) {
  state.pendingHostKey = { ...payload, after: () => void connectProfile(payload.profileId, { openTerminal: true }) };
  $("#hkHost")!.textContent = `${payload.host}:${payload.port}`;
  $("#hkKeyType")!.textContent = `${payload.keyTypeName || payload.keyType || "未知"} (${payload.keyType || "?"})`;
  $("#hkFingerprint")!.textContent = payload.fingerprint;
  openModal("hostKeyModal");
}
function onHostKeyChanged(payload: HostKeyInfo & { profileId: string; old?: HostKeyInfo["old"] }) {
  const p = profileById(payload.profileId);
  state.pendingHostKey = { ...payload, after: () => void connectProfile(payload.profileId, { openTerminal: true }) };
  $("#hkcHost")!.textContent = `${p?.name || payload.host} (${payload.host}:${payload.port})`;
  $("#hkcOld")!.textContent = `${payload.old?.keyTypeName || ""}\n${payload.old?.fingerprint || "—"}`;
  $("#hkcNew")!.textContent = `${payload.keyTypeName || ""}\n${payload.fingerprint}`;
  const inp = $("#hkcUnlock") as HTMLInputElement; inp.value = ""; inp.placeholder = payload.host;
  const ok = $("#btnHkcTrust") as HTMLButtonElement; ok.disabled = true;
  inp.oninput = () => { ok.disabled = inp.value.trim() !== payload.host; };
  openModal("hostKeyChangedModal");
  setTimeout(() => inp.focus(), 40);
}
const hostKeyParams = (pk: HostKeyInfo) => ({ host: pk.host, port: pk.port, fingerprint: pk.fingerprint, keyType: pk.keyType || "", keyTypeName: pk.keyTypeName || "" });
async function trustHostKey() {
  const pk = state.pendingHostKey; if (!pk) { closeModal("hostKeyModal"); return; }
  try { await req("hostkey.trust", hostKeyParams(pk)); closeModal("hostKeyModal"); state.pendingHostKey = null; showToast("已信任并写入指纹库（后续变更将阻断）", "ok"); pk.after?.(); }
  catch (err) { showToast(`保存指纹失败：${errText(err)}`, "err"); }
}
async function trustChangedHostKey() {
  const pk = state.pendingHostKey; if (!pk) { closeModal("hostKeyChangedModal"); return; }
  try { await req("hostkey.trust", hostKeyParams(pk)); closeModal("hostKeyChangedModal"); state.pendingHostKey = null; showToast("已信任新指纹并更新指纹库", "ok"); pk.after?.(); }
  catch (err) { showToast(`保存指纹失败：${errText(err)}`, "err"); }
}
let kbdOpen = false;
function onAuthPrompt(payload: { profileId: string; name: string; instructions: string; prompts: Array<{ prompt: string; echo: boolean }> }) {
  const p = profileById(payload.profileId);
  $("#kbdName")!.textContent = payload.name || "服务器要求额外验证";
  $("#kbdInstr")!.textContent = [p?.name, payload.instructions].filter(Boolean).join(" · ");
  $("#kbdPrompts")!.innerHTML = (payload.prompts || []).map((pr, i) => `<div class="field"><label>${esc(pr.prompt || `提示 ${i + 1}`)}</label><input type="${pr.echo ? "text" : "password"}" data-kbd="${i}" autocomplete="off" /></div>`).join("");
  state.kbdPayload = payload;
  kbdOpen = true;
  openModal("kbdModal");
  const first = $<HTMLInputElement>("#kbdPrompts input"); setTimeout(() => first?.focus(), 40);
}
async function answerKbd(cancel = false) {
  if (!kbdOpen) return;
  kbdOpen = false;
  const payload = state.kbdPayload;
  closeModal("kbdModal");
  if (!payload) return;
  const answers = cancel ? [] : $$<HTMLInputElement>("#kbdPrompts input").map((i) => i.value);
  try { await req("auth.answer", { profileId: payload.profileId, answers }); } catch (err) { log("warn", `auth.answer failed: ${errText(err)}`); }
}

/* ── Profile modal ── */
const activeAuthTab = () => $<HTMLButtonElement>("#pfAuthTabs .auth-tab.active")?.dataset.auth as AuthType || "password";
const activeEnv = () => $<HTMLButtonElement>("#pfEnv button.active")?.dataset.env as Env || "test";
const activePolicy = () => $<HTMLButtonElement>("#pfAiPolicy button.active")?.dataset.policy as AiPolicy || "ask";
const segSelect = (group: HTMLElement, btn: HTMLElement) => { $$("button", group).forEach((b) => b.classList.toggle("active", b === btn)); };
function parseQuick(v: string): boolean {
  const m = String(v || "").trim().match(/^(?:ssh:\/\/)?([A-Za-z_][\w.-]*)@([\w.-]+)(?::(\d+))?\/?$/);
  if (!m) return false;
  ($("#pfUser") as HTMLInputElement).value = m[1]; ($("#pfHost") as HTMLInputElement).value = m[2]; if (m[3]) ($("#pfPort") as HTMLInputElement).value = m[3];
  if (!($("#pfName") as HTMLInputElement).value) ($("#pfName") as HTMLInputElement).value = m[2];
  return true;
}
function applyEnvDefaults(env: Env, isNew: boolean) {
  if (isNew) { segSelect($("#pfEnv")!, $<HTMLButtonElement>(`#pfEnv button[data-env="${env}"]`)!); }
  segSelect($("#pfAiPolicy")!, $<HTMLButtonElement>(`#pfAiPolicy button[data-policy="${env === "prod" ? "readonly" : "ask"}"]`)!);
  ($("#pfConfirmDangerous") as HTMLInputElement).checked = env === "prod";
}
function openProfileModal(p?: Profile) {
  state.editingId = p?.id || null;
  $("#pfTitle")!.textContent = p ? "编辑服务器" : "新建服务器";
  ($("#pfQuick") as HTMLInputElement).value = "";
  ($("#pfName") as HTMLInputElement).value = p?.name || "";
  ($("#pfHost") as HTMLInputElement).value = p?.host || "";
  ($("#pfPort") as HTMLInputElement).value = String(p?.port || 22);
  ($("#pfUser") as HTMLInputElement).value = p?.username || "";
  segSelect($("#pfEnv")!, $<HTMLButtonElement>(`#pfEnv button[data-env="${p?.env || "test"}"]`)!);
  const authType = p?.auth.type || "password";
  $$("#pfAuthTabs .auth-tab").forEach((b) => b.classList.toggle("active", b.dataset.auth === authType));
  $$(".auth-pane").forEach((pane) => pane.classList.toggle("active", pane.dataset.pane === authType));
  $("#pfPasswordRow")!.style.display = authType === "password" || authType === "kbd" ? "" : "none";
  $("#pfPasswordLabel")!.textContent = authType === "kbd" ? "密码（keyboard-interactive 自动应答）" : "密码";
  const keySrc = p?.auth.keySource || "file";
  $<HTMLInputElement>('input[name="pfKeySrc"][value="file"]')!.checked = keySrc === "file"; $<HTMLInputElement>('input[name="pfKeySrc"][value="paste"]')!.checked = keySrc === "paste";
  syncKeySourceCards();
  ($("#pfKeyPath") as HTMLInputElement).value = p?.auth.keyPath || "~/.ssh/id_ed25519";
  ($("#pfPrivateKey") as HTMLTextAreaElement).value = "";
  ($("#pfPassphrase") as HTMLInputElement).value = "";
  ($("#pfAgentPath") as HTMLInputElement).value = p?.auth.agentPath || "";
  ($("#pfPassword") as HTMLInputElement).value = "";
  segSelect($("#pfAiPolicy")!, $<HTMLButtonElement>(`#pfAiPolicy button[data-policy="${p?.aiPolicy || "ask"}"]`)!);
  ($("#pfConfirmDangerous") as HTMLInputElement).checked = p ? p.confirmDangerous : false;
  $<HTMLInputElement>('input[name="pfSave"][value="save"]')!.checked = p?.saveSecrets !== false; $<HTMLInputElement>('input[name="pfSave"][value="nosave"]')!.checked = p?.saveSecrets === false;
  syncSaveCards();
  ($("#pfJump") as HTMLSelectElement).innerHTML = `<option value="">不使用</option>` + state.profiles.filter((x) => x.id !== p?.id).map((x) => `<option value="${esc(x.id)}" ${p?.jumpProfileId === x.id ? "selected" : ""}>${esc(x.name)} · ${esc(x.username)}@${esc(x.host)}:${x.port}</option>`).join("");
  ($("#pfStartupDir") as HTMLInputElement).value = p?.startupDir || "";
  ($("#pfAutoTerm") as HTMLInputElement).checked = p ? p.autoTerminal : true;
  ($("#pfKeepalive") as HTMLInputElement).value = String(p?.keepaliveSec || 15);
  ($("#pfTimeout") as HTMLInputElement).value = String(p?.timeoutSec || 20);
  const tr = $("#pfTestResult")!; tr.className = "test-result"; tr.textContent = "";
  // New server: "保存并连接" is the primary action. Editing an existing one: plain "保存" is.
  $("#btnPfSave")!.classList.toggle("primary", !p);
  $("#btnPfSaveOnly")!.classList.toggle("primary", Boolean(p));
  void loadSecretsMap().then((map) => { const s = map[p?.id || ""]; const ph = $("#pfPassword") as HTMLInputElement; ph.placeholder = s?.password ? "已保存（留空保持不变）" : "登录密码"; ($("#pfPassphrase") as HTMLInputElement).placeholder = s?.passphrase ? "已保存（留空保持不变）" : "私钥未加密则留空"; ($("#pfPrivateKey") as HTMLTextAreaElement).placeholder = s?.privateKey ? "已保存（留空保持不变）" : "-----BEGIN OPENSSH PRIVATE KEY-----"; });
  openModal("profileModal");
  setTimeout(() => { (p ? $<HTMLInputElement>("#pfName") : $<HTMLInputElement>("#pfQuick"))?.focus(); }, 40);
}
function syncKeySourceCards() { const paste = $<HTMLInputElement>('input[name="pfKeySrc"][value="paste"]')!.checked; $$("#profileModal .radio-card").slice(0, 2).forEach((c) => c.classList.toggle("active", (c.querySelector("input") as HTMLInputElement).checked)); $("#pfKeyPathRow")!.style.display = paste ? "none" : ""; $("#pfPrivateKeyRow")!.style.display = paste ? "" : "none"; }
function syncSaveCards() { $$("#profileModal .radio-card").slice(2, 4).forEach((c) => c.classList.toggle("active", (c.querySelector("input") as HTMLInputElement).checked)); }
function readProfileForm() {
  const authType = activeAuthTab();
  const auth: Profile["auth"] = { type: authType };
  if (authType === "key") { auth.keySource = $<HTMLInputElement>('input[name="pfKeySrc"][value="paste"]')!.checked ? "paste" : "file"; if (auth.keySource === "file") auth.keyPath = ($("#pfKeyPath") as HTMLInputElement).value.trim() || "~/.ssh/id_ed25519"; }
  if (authType === "agent" && ($("#pfAgentPath") as HTMLInputElement).value.trim()) auth.agentPath = ($("#pfAgentPath") as HTMLInputElement).value.trim();
  const secrets: { password?: string; passphrase?: string; privateKey?: string } = {};
  if ((authType === "password" || authType === "kbd") && ($("#pfPassword") as HTMLInputElement).value) secrets.password = ($("#pfPassword") as HTMLInputElement).value;
  if (authType === "key") { if (($("#pfPassphrase") as HTMLInputElement).value) secrets.passphrase = ($("#pfPassphrase") as HTMLInputElement).value; if (auth.keySource === "paste" && ($("#pfPrivateKey") as HTMLTextAreaElement).value.trim()) secrets.privateKey = ($("#pfPrivateKey") as HTMLTextAreaElement).value.trim(); }
  const jump = ($("#pfJump") as HTMLSelectElement).value;
  const profile: Partial<Profile> & { id?: string } = {
    id: state.editingId || undefined, name: ($("#pfName") as HTMLInputElement).value.trim(), host: ($("#pfHost") as HTMLInputElement).value.trim(), port: Number(($("#pfPort") as HTMLInputElement).value) || 22, username: ($("#pfUser") as HTMLInputElement).value.trim(),
    env: activeEnv(), auth, saveSecrets: $<HTMLInputElement>('input[name="pfSave"][value="save"]')!.checked, aiPolicy: activePolicy(), confirmDangerous: ($("#pfConfirmDangerous") as HTMLInputElement).checked,
    jumpProfileId: jump || undefined, startupDir: ($("#pfStartupDir") as HTMLInputElement).value.trim(), autoTerminal: ($("#pfAutoTerm") as HTMLInputElement).checked, keepaliveSec: Number(($("#pfKeepalive") as HTMLInputElement).value) || 15, timeoutSec: Number(($("#pfTimeout") as HTMLInputElement).value) || 20,
  };
  return { profile, secrets };
}
async function saveProfileAndConnect(connectAfter: boolean) {
  const { profile, secrets } = readProfileForm();
  if (!profile.name) { showToast("请填写服务器名称", "warn"); $("#pfName")!.focus(); return; }
  if (!profile.host) { showToast("请填写主机地址", "warn"); $("#pfHost")!.focus(); return; }
  if (!profile.username) { showToast("请填写用户名", "warn"); $("#pfUser")!.focus(); return; }
  const btns = [$("#btnPfSave") as HTMLButtonElement, $("#btnPfSaveOnly") as HTMLButtonElement];
  btns.forEach((b) => (b.disabled = true));
  try {
    const saved = await req<Profile>("ssh.saveProfile", { profile });
    const map = await loadSecretsMap();
    if (saved.saveSecrets) {
      const entry = { ...(map[saved.id] || {}) };
      if (saved.auth.type === "password" || saved.auth.type === "kbd") { if (secrets.password) entry.password = secrets.password; } else delete entry.password;
      if (saved.auth.type === "key") { if (secrets.passphrase) entry.passphrase = secrets.passphrase; if (saved.auth.keySource === "paste") { if (secrets.privateKey) entry.privateKey = secrets.privateKey; } else { delete entry.privateKey; } } else { delete entry.privateKey; delete entry.passphrase; }
      map[saved.id] = entry;
    } else delete map[saved.id];
    await saveSecretsMap(map);
    closeModal("profileModal");
    await refreshState();
    await selectServer(saved.id);
    // Saving is not connecting: the server is only dialed when the user chose "保存并连接".
    if (connectAfter) {
      const overrides = saved.saveSecrets ? {} : { password: secrets.password, passphrase: secrets.passphrase, privateKey: secrets.privateKey };
      void connectProfile(saved.id, { ...overrides, openTerminal: true });
      showToast(saved.saveSecrets ? `已保存 ${saved.name}，正在连接…` : `已保存 ${saved.name}（凭据不落盘）`, "ok");
    } else showToast(`已保存 ${saved.name}`, "ok");
  } catch (err) {
    showToast(`保存失败：${errText(err)}`, "err");
  } finally { btns.forEach((b) => (b.disabled = false)); }
}
async function testProfileFromForm() {
  const { profile, secrets } = readProfileForm();
  if (!profile.host || !profile.username) { showToast("请先填写主机与用户名", "warn"); return; }
  const tr = $("#pfTestResult")!; tr.className = "test-result show"; tr.textContent = "正在测试连接…";
  const btn = $("#btnPfTest") as HTMLButtonElement; btn.disabled = true;
  try {
    const r = await req<{ ok: boolean; ms: number; needTrust?: boolean; needCredentials?: boolean; error?: string; hostKey?: HostKeyInfo | null; authMethod?: string }>("ssh.test", { profile: { ...profile, saveSecrets: Boolean(profile.saveSecrets && profile.id) }, ...secrets });
    if (r.ok) {
      const hk = r.hostKey;
      tr.className = "test-result show";
      tr.innerHTML = `${icon("check", "ic-xs")} ${r.ms} ms · ${esc(r.authMethod || "")}${hk ? ` · <span class="fp">${esc(hk.keyTypeName || hk.keyType)} ${esc(hk.fingerprint.slice(0, 24))}…</span>` : ""}`;
    } else if (r.needTrust && r.hostKey) {
      tr.className = "test-result show"; tr.textContent = "首次连接：请在弹窗中确认服务器指纹";
      onHostKeyUnknown({ ...r.hostKey, profileId: profile.id || "" });
      state.pendingHostKey = { ...r.hostKey, profileId: profile.id || "", after: () => void testProfileFromForm() };
    } else if (r.needCredentials) {
      tr.className = "test-result show bad"; tr.textContent = "请填写密码 / 口令 / 私钥后再测试";
      ($("#pfPassword") as HTMLInputElement | null)?.focus();
    } else {
      tr.className = "test-result show bad"; tr.textContent = r.error || "连接失败";
    }
  } catch (err) { tr.className = "test-result show bad"; tr.textContent = errText(err); }
  finally { btn.disabled = false; }
}
async function deleteProfileFlow(p: Profile) {
  const ok = await askConfirm("删除服务器", `<b>${esc(p.name)}</b>（${esc(p.username)}@${esc(p.host)}:${p.port}）将被删除，已保存的凭据与终端会话一并清除。此操作不可恢复。`, { sub: "", okLabel: "删除", danger: true });
  if (!ok) return;
  try {
    await req("ssh.deleteProfile", { profileId: p.id });
    const map = await loadSecretsMap(); delete map[p.id]; await saveSecretsMap(map);
    for (const t of state.tabs.filter((x) => x.profileId === p.id)) await closeTab(t.id);
    await refreshState();
    delete state.lastError[p.id]; delete state.disconnectedAt[p.id];
    if (state.activeProfileId === p.id) { const next = state.profiles[0]; if (next) await selectServer(next.id); else { state.activeProfileId = ""; renderServers(); renderHeader(); renderTabs(); renderFiles(); refreshOverlay(); renderStatus(); } }
    showToast(`已删除 ${p.name}`, "ok");
  } catch (err) { showToast(`删除失败：${errText(err)}`, "err"); }
}
async function refreshState(skipRender = false) {
  try {
    const s = await req<{ bootId: string; profiles: Profile[]; sessions: SessionInfo[]; shells: ShellInfo[]; transfers: TransferInfo[] }>("ssh.getState", {});
    const bootChanged = state.bootId && state.bootId !== s.bootId;
    state.bootId = s.bootId;
    state.profiles = s.profiles;
    state.sessions = new Map(s.sessions.map((x) => [x.profileId, x]));
    state.shells = new Map(s.shells.map((x) => [x.streamId, x]));
    if (bootChanged) for (const t of state.tabs) if (t.streamId && !state.shells.get(t.streamId)?.alive) { t.streamId = null; t.status = "exited"; t.lastExit = "会话已结束"; }
    for (const t of s.transfers || []) if (!state.transfers.has(t.transferId)) state.transfers.set(t.transferId, t);
    if (!skipRender) {
      renderServers(); renderHeader(); renderTabs(); renderFiles(); renderStatus(); renderXfer();
    }
  } catch (err) { log("warn", `getState failed: ${errText(err)}`); }
}

/* ── Files pane actions (remote & local) ── */
async function deleteRemoteEntries(entries: FileEntry[]) {
  const p = activeProfile(); if (!p || !isConnected(p.id) || !entries.length) return;
  if (entries.length === 1) {
    const entry = entries[0];
    const full = joinPath(state.cwd, entry.name);
    const isLink = entry.type === "link";
    let recursive = false;
    if (isDirEntry(entry)) {
      const body = isLink
        ? `<b>${esc(full)}</b> 是一个符号链接，只会删除链接本身，不会影响它指向的目录。`
        : `<b>${esc(full)}</b> 及其内的全部内容将从服务器删除，不可恢复。`;
      if (!(await askConfirm(isLink ? "删除符号链接" : "删除文件夹", body, { okLabel: "删除", danger: true }))) return;
      recursive = !isLink;
    } else {
      const body = isLink
        ? `<b>${esc(full)}</b> 是一个符号链接，只会删除链接本身，不会影响它指向的文件。`
        : `<b>${esc(full)}</b> 将从服务器删除（${fmtSize(entry.size)}），不可恢复。`;
      if (!(await askConfirm(isLink ? "删除符号链接" : "删除文件", body, { okLabel: "删除", danger: true }))) return;
    }
    await req("sftp.delete", { profileId: p.id, path: full, recursive });
    state.remoteSel.delete(entry.name);
    if (state.sel === entry.name) state.sel = null;
    state.remoteTreeChildren.delete(state.cwd);
    await loadFiles(state.cwd, true, { sel: null });
    showToast(`已删除 ${entry.name}`, "ok");
    return;
  }
  const hasDir = entries.some((e) => e.type === "dir");
  const preview = entries.slice(0, 6).map((e) => `<code>${esc(e.name)}</code>`).join("、") + (entries.length > 6 ? ` 等共 ${entries.length} 项` : "");
  if (!(await askConfirm(`批量删除 ${entries.length} 项`, `将从服务器删除 ${preview}${hasDir ? "（包含目录将递归删除）" : ""}，不可恢复。`, { okLabel: `删除 ${entries.length} 项`, danger: true }))) return;
  let okCnt = 0;
  for (const e of entries) {
    try {
      await req("sftp.delete", { profileId: p.id, path: joinPath(state.cwd, e.name), recursive: e.type === "dir" });
      okCnt++;
    } catch (err) {
      showToast(`删除 ${e.name} 失败：${errText(err)}`, "err");
    }
  }
  state.remoteSel.clear(); state.sel = null;
  state.remoteTreeChildren.delete(state.cwd);
  await loadFiles(state.cwd, true, { sel: null });
  if (okCnt) showToast(`已删除 ${okCnt} 项`, "ok");
}
async function fileAction(act: string, entry: FileEntry) {
  const p = activeProfile(); if (!p || !isConnected(p.id)) { showToast("请先连接服务器", "warn"); return; }
  const full = joinPath(state.cwd, entry.name);
  try {
    if (act === "open") { await openEntry(entry); return; }
    if (act === "download") { await startDownload(entry); return; }
    if (act === "downloadLocal") {
      const picked = state.remoteSel.has(entry.name) && state.remoteSel.size > 1 ? selectedRemoteEntries() : [entry];
      await enqueueLocalDownloads(picked.map((e) => joinPath(state.cwd, e.name)));
      return;
    }
    if (act === "rename") {
      const name = await askText("重命名", "新名称", entry.name, full);
      if (!name || name === entry.name) return;
      if (name.includes("/") || name === "." || name === "..") { showToast("名称不能包含 /，也不能是 . 或 ..", "warn"); return; }
      await req("sftp.rename", { profileId: p.id, from: full, to: joinPath(state.cwd, name) });
      state.remoteTreeChildren.delete(state.cwd);
      await loadFiles(state.cwd, true, { sel: name, scroll: "sel" });
    } else if (act === "perm") {
      openPermModal(entry);
    } else if (act === "delete") {
      const picked = state.remoteSel.has(entry.name) && state.remoteSel.size > 1 ? selectedRemoteEntries() : [entry];
      await deleteRemoteEntries(picked);
    }
  } catch (err) { showToast(`操作失败：${errText(err)}`, "err"); }
}
async function createNew(kind: "dir" | "file") {
  const p = activeProfile(); if (!p || !isConnected(p.id)) { showToast("请先连接服务器", "warn"); return; }
  const name = await askText(kind === "dir" ? "新建远程文件夹" : "新建远程文件", "名称", "", `将创建在 ${state.cwd}`);
  if (!name) return;
  if (name.includes("/") || name === "." || name === "..") { showToast("名称不能包含 /，也不能是 . 或 ..", "warn"); return; }
  try {
    await req(kind === "dir" ? "sftp.mkdir" : "sftp.touch", { profileId: p.id, path: joinPath(state.cwd, name) });
    state.remoteTreeChildren.delete(state.cwd);
    await loadFiles(state.cwd, true, { sel: name, scroll: "sel" });
  } catch (err) { showToast(`创建失败：${errText(err)}`, "err"); }
}
async function deleteLocalEntries(entries: LocalEntry[]) {
  if (!state.localCwd || !entries.length) return;
  if (entries.length === 1) {
    const entry = entries[0];
    const full = joinLocal(state.localCwd, entry.name);
    const isDir = isDirEntry(entry) && entry.type !== "link";
    const body = isDir
      ? `<b>${esc(full)}</b> 及其内的全部内容将从本机永久删除，不可恢复。`
      : `<b>${esc(full)}</b> 将从本机永久删除${entry.type === "file" ? `（${fmtSize(entry.size)}）` : ""}，不可恢复。`;
    if (!(await askConfirm(isDir ? "删除本地文件夹" : "删除本地文件", body, { okLabel: "删除", danger: true }))) return;
    await req("local.delete", { path: full, recursive: isDir });
    state.localSel.delete(entry.name);
    state.localTreeChildren.delete(state.localCwd);
    await loadLocalFiles(state.localCwd, true, { sel: null });
    showToast(`已删除 ${entry.name}`, "ok");
    return;
  }
  const hasDir = entries.some((e) => e.type === "dir");
  const preview = entries.slice(0, 6).map((e) => `<code>${esc(e.name)}</code>`).join("、") + (entries.length > 6 ? ` 等共 ${entries.length} 项` : "");
  if (!(await askConfirm(`批量删除 ${entries.length} 个本地项`, `将从本机永久删除 ${preview}${hasDir ? "（包含文件夹将递归删除）" : ""}，不可恢复。`, { okLabel: `删除 ${entries.length} 项`, danger: true }))) return;
  let okCnt = 0;
  for (const e of entries) {
    try {
      await req("local.delete", { path: joinLocal(state.localCwd, e.name), recursive: e.type === "dir" });
      okCnt++;
    } catch (err) {
      showToast(`删除 ${e.name} 失败：${errText(err)}`, "err");
    }
  }
  state.localSel.clear(); state.localAnchor = null;
  state.localTreeChildren.delete(state.localCwd);
  await loadLocalFiles(state.localCwd, true, { sel: null });
  if (okCnt) showToast(`已删除 ${okCnt} 项`, "ok");
}
async function localFileAction(act: string, entry: LocalEntry) {
  if (!state.localCwd) return;
  const full = joinLocal(state.localCwd, entry.name);
  try {
    if (act === "open") { await openLocalEntry(entry); return; }
    if (act === "upload") {
      const picked = state.localSel.has(entry.name) && state.localSel.size > 1 ? selectedLocalEntries() : [entry];
      await enqueueLocalUploads(picked.map((e) => joinLocal(state.localCwd, e.name)));
      return;
    }
    if (act === "rename") {
      const name = await askText("重命名本地项", "新名称", entry.name, full);
      if (!name || name === entry.name) return;
      if (/[\\/]/.test(name) || name === "." || name === "..") { showToast("名称不能包含路径分隔符，也不能是 . 或 ..", "warn"); return; }
      await req("local.rename", { from: full, to: joinLocal(state.localCwd, name) });
      state.localTreeChildren.delete(state.localCwd);
      await loadLocalFiles(state.localCwd, true, { sel: name, scroll: "sel" });
    } else if (act === "delete") {
      const picked = state.localSel.has(entry.name) && state.localSel.size > 1 ? selectedLocalEntries() : [entry];
      await deleteLocalEntries(picked);
    }
  } catch (err) { showToast(`本地操作失败：${errText(err)}`, "err"); }
}
async function createLocalNew(kind: "dir" | "file") {
  if (!state.localCwd) { await ensureLocalLoaded(); if (!state.localCwd) return; }
  const name = await askText(kind === "dir" ? "新建本地文件夹" : "新建本地文件", "名称", "", `将创建在 ${state.localCwd}`);
  if (!name) return;
  if (/[\\/]/.test(name) || name === "." || name === "..") { showToast("名称不能包含路径分隔符，也不能是 . 或 ..", "warn"); return; }
  try {
    await req(kind === "dir" ? "local.mkdir" : "local.touch", { path: joinLocal(state.localCwd, name) });
    state.localTreeChildren.delete(state.localCwd);
    await loadLocalFiles(state.localCwd, true, { sel: name, scroll: "sel" });
  } catch (err) { showToast(`创建失败：${errText(err)}`, "err"); }
}
function openPermModal(entry: FileEntry) {
  const p = activeProfile(); if (!p) return;
  const full = joinPath(state.cwd, entry.name);
  $("#permPath")!.textContent = `${full} · ${entry.perms} · ${entry.owner}${entry.group ? ":" + entry.group : ""}${entry.type === "link" ? " · 符号链接：修改的是它指向的目标" : ""}`;
  ($("#permOct") as HTMLInputElement).value = "0" + (entry.mode & 0o777).toString(8).padStart(3, "0");
  ($("#permRecursive") as HTMLInputElement).checked = false;
  $("#permRecursive")!.closest("label")!.style.display = entry.type === "dir" ? "" : "none";
  syncPerm(true);
  ($("#btnPermApply") as HTMLButtonElement).onclick = async () => {
    try { await req("sftp.chmod", { profileId: p.id, path: full, mode: ($("#permOct") as HTMLInputElement).value, recursive: ($("#permRecursive") as HTMLInputElement).checked }); closeModal("permModal"); await loadFiles(state.cwd, true); showToast(`已应用 chmod ${($("#permOct") as HTMLInputElement).value}`, "ok"); }
    catch (err) { showToast(`chmod 失败：${errText(err)}`, "err"); }
  };
  openModal("permModal");
}
const permInputs = $$<HTMLInputElement>("#permTable input");
const symOf = (v: number) => [0, 1, 2].map((g) => ["r", "w", "x"].map((ch, i) => ((v >> (g * 3 + (2 - i))) & 1) ? ch : "-").join("")).join("");
function syncPerm(fromOct: boolean) {
  let v = 0;
  if (fromOct) { v = parseInt(($("#permOct") as HTMLInputElement).value, 8) || 0; permInputs.forEach((c) => { c.checked = !!(v & Number(c.dataset.b)); }); }
  else { permInputs.forEach((c) => { if (c.checked) v += Number(c.dataset.b); }); ($("#permOct") as HTMLInputElement).value = "0" + v.toString(8).padStart(3, "0"); }
  $("#permSym")!.textContent = "-" + symOf(v);
  ($("#btnPermApply") as HTMLButtonElement).textContent = `应用 chmod ${($("#permOct") as HTMLInputElement).value}`;
}
permInputs.forEach((c) => c.addEventListener("change", () => syncPerm(false)));
$("#permOct")!.addEventListener("input", () => syncPerm(true));
async function cdInTerminal(path: string) {
  const p = activeProfile(); if (!p || !isConnected(p.id)) return;
  const tab = state.tabs.find((t) => t.profileId === p.id && t.status === "open" && !t.label) || (await openNewTab(p.id, { focus: true }));
  if (tab?.streamId) { setActiveTab(tab.id); sendToTerm(tab, `cd -- ${shellQuote(path)}\n`); tab.term?.focus(); }
}
/** Preview a remote file in its own terminal tab (`tail`), or follow a log with `tail -f`. */
async function tailInTerminal(entry: FileEntry, follow = false) {
  const p = activeProfile(); if (!p || !isConnected(p.id)) return;
  const tab = await openNewTab(p.id, { focus: true, label: entry.name });
  if (tab?.streamId) sendToTerm(tab, `${follow ? "tail -n 50 -f" : "tail -n 200"} -- ${shellQuote(joinPath(state.cwd, entry.name))}\n`);
}
/* ── Upload & Direct Transfer engine ── */
let conflictAllChoice: string | null = null;
let conflictPromptLock: Promise<void> = Promise.resolve();
const directDoneWaiters = new Map<string, () => void>();
let xferNeedsRemoteRefresh = false;
let xferNeedsLocalRefresh = false;

function isXferBusy(): boolean {
  return state.directRunning > 0 || state.directQueue.length > 0 || state.uploading > 0 || state.uploadQueue.length > 0;
}
function trackBatchStart(count: number, kind?: "upload" | "download", singleName?: string, singleSize?: number) {
  if (state.xferBatch) {
    state.xferBatch.total += count;
    state.xferBatch.singleName = undefined;
  } else if (count >= 1) {
    state.xferBatch = { total: count, done: 0, error: 0, skipped: 0, cancelled: 0, kind, singleName: count === 1 ? singleName : undefined, singleSize: count === 1 ? singleSize : undefined };
  }
}
function recordBatchOutcome(kind: "done" | "error" | "skipped" | "cancelled") {
  if (!state.xferBatch) return;
  state.xferBatch[kind]++;
}
function maybeFinishBatch() {
  if (isXferBusy()) return;
  for (const t of state.transfers.values()) if (t.state === "active" || t.state === "conflict") return;
  if (xferNeedsRemoteRefresh) { xferNeedsRemoteRefresh = false; scheduleFilesRefresh(); }
  if (xferNeedsLocalRefresh) { xferNeedsLocalRefresh = false; scheduleLocalRefresh(); }
  if (!state.xferBatch) return;
  const b = state.xferBatch;
  state.xferBatch = null;
  const verb = b.kind === "download" ? "下载" : "上传";
  if (b.error > 0) {
    showToast(b.total === 1 && b.singleName ? `${verb} ${b.singleName} 失败（可在传输队列重传）` : `批量传输完成：成功 ${b.done}，失败 ${b.error}${b.skipped ? `，跳过 ${b.skipped}` : ""}（可点击重传）`, b.done > 0 ? "warn" : "err", undefined, { key: "xfer" });
  } else if (b.done > 0 || b.skipped > 0) {
    if (b.total === 1 && b.done === 1 && b.singleName) {
      showToast(`${verb}完成：${b.singleName}${b.singleSize ? `（${fmtSize(b.singleSize)}）` : ""}`, "ok", undefined, { key: "xfer" });
    } else if (b.done > 0) {
      showToast(`批量传输完成：成功 ${b.done} 个文件${b.skipped ? `（跳过 ${b.skipped}）` : ""}`, "ok", undefined, { key: "xfer" });
    }
  }
  renderXfer({ forceList: true });
}
async function mkdirParallel(dirs: string[], makeOne: (d: string) => Promise<void>, conc: number) {
  if (!dirs.length) return;
  const byDepth = new Map<number, string[]>();
  for (const d of dirs) {
    const depth = d.split("/").filter(Boolean).length;
    let arr = byDepth.get(depth);
    if (!arr) { arr = []; byDepth.set(depth, arr); }
    arr.push(d);
  }
  const depths = Array.from(byDepth.keys()).sort((a, b) => a - b);
  const limit = Math.max(4, Math.min(conc, 8));
  for (const depth of depths) {
    const list = byDepth.get(depth)!;
    let idx = 0;
    const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
      while (idx < list.length) {
        const d = list[idx++];
        await makeOne(d).catch(() => undefined);
      }
    });
    await Promise.all(workers);
  }
}

async function enqueueLocalUploads(localPaths: string[], targetRemoteDir?: string) {
  const p = activeProfile(); if (!p || !isConnected(p.id)) { showToast("请先连接服务器", "warn"); return; }
  const remoteDir = targetRemoteDir || state.cwd || ".";
  if (!localPaths.length) return;
  try {
    const exp = await req<{ dirs: string[]; files: Array<{ localPath: string; relPath: string; size: number }> }>("local.expand", { paths: localPaths });
    await mkdirParallel(exp.dirs, (d) => req("sftp.mkdir", { profileId: p.id, path: joinPath(remoteDir, d) }).then(() => undefined), state.xferConcurrency);
    if (!exp.files.length) {
      if (exp.dirs.length) { showToast(`已创建 ${exp.dirs.length} 个远程目录`, "ok"); scheduleFilesRefresh(); }
      return;
    }
    conflictAllChoice = null;
    const now = Date.now();
    trackBatchStart(exp.files.length, "upload", exp.files.length === 1 ? localBaseName(exp.files[0].localPath) : undefined, exp.files.length === 1 ? exp.files[0].size : undefined);
    for (let i = 0; i < exp.files.length; i++) {
      const f = exp.files[i];
      const note = f.relPath.includes("/") ? f.relPath.split("/").slice(0, -1).join("/") + "/" : "";
      const job: DirectTransferJob = {
        id: uid("dj"), profileId: p.id, kind: "upload",
        localPath: f.localPath, remotePath: joinPath(remoteDir, f.relPath),
        localName: localBaseName(f.localPath), size: f.size, transferId: "", state: "queued", note,
        dirReady: true, createdAt: now + i,
      };
      state.directJobs.set(job.id, job);
      state.directQueue.push(job);
    }
    setDock("xfer");
    showToast(`已加入上传队列：${exp.files.length} 个文件（并发 ${state.xferConcurrency}）`, "ok", undefined, { key: "xfer" });
    void pumpDirectQueue();
  } catch (err) {
    showToast(`准备上传失败：${errText(err)}`, "err");
  }
}

async function enqueueLocalDownloads(remotePaths: string[], targetLocalDir?: string) {
  const p = activeProfile(); if (!p || !isConnected(p.id)) { showToast("请先连接服务器", "warn"); return; }
  const localDir = targetLocalDir || state.localCwd;
  if (!localDir) { showToast("请先打开左侧本地目录", "warn"); return; }
  if (!remotePaths.length) return;
  try {
    const exp = await req<{ dirs: string[]; files: Array<{ remotePath: string; relPath: string; size: number }> }>("sftp.expand", { profileId: p.id, paths: remotePaths });
    await mkdirParallel(exp.dirs, (d) => {
      const localSub = d.split("/").reduce((acc, seg) => joinLocal(acc, seg), localDir);
      return req("local.mkdir", { path: localSub }).then(() => undefined);
    }, state.xferConcurrency);
    if (!exp.files.length) {
      if (exp.dirs.length) { showToast(`已创建 ${exp.dirs.length} 个本地目录`, "ok"); scheduleLocalRefresh(); }
      return;
    }
    conflictAllChoice = null;
    const now = Date.now();
    trackBatchStart(exp.files.length, "download", exp.files.length === 1 ? basename(exp.files[0].remotePath) : undefined, exp.files.length === 1 ? exp.files[0].size : undefined);
    for (let i = 0; i < exp.files.length; i++) {
      const f = exp.files[i];
      const localTarget = f.relPath.split("/").reduce((acc, seg) => joinLocal(acc, seg), localDir);
      const note = f.relPath.includes("/") ? f.relPath.split("/").slice(0, -1).join("/") + "/" : "";
      const job: DirectTransferJob = {
        id: uid("dj"), profileId: p.id, kind: "download",
        localPath: localTarget, remotePath: f.remotePath,
        localName: basename(f.remotePath), size: f.size, transferId: "", state: "queued", note,
        dirReady: true, createdAt: now + i,
      };
      state.directJobs.set(job.id, job);
      state.directQueue.push(job);
    }
    setDock("xfer");
    showToast(`已加入下载队列：${exp.files.length} 个文件（并发 ${state.xferConcurrency}）`, "ok", undefined, { key: "xfer" });
    void pumpDirectQueue();
  } catch (err) {
    showToast(`准备下载失败：${errText(err)}`, "err");
  }
}

function waitDirectTransfer(transferId: string): Promise<void> {
  const cur = state.transfers.get(transferId);
  if (cur && (cur.state === "done" || cur.state === "error" || cur.state === "cancelled" || cur.state === "skipped")) return Promise.resolve();
  return new Promise((resolve) => {
    directDoneWaiters.set(transferId, resolve);
  });
}

async function pumpDirectQueue() {
  const conc = Math.max(1, Math.min(12, state.xferConcurrency || 6));
  while (state.directRunning < conc && state.directQueue.length) {
    const job = state.directQueue.shift()!;
    if (job.state !== "queued") continue;
    state.directRunning++;
    void runDirectJob(job).finally(() => {
      state.directRunning--;
      void pumpDirectQueue();
      if (state.directRunning === 0 && !state.directQueue.length) { maybeFinishBatch(); renderXfer(); }
    });
  }
  scheduleRenderXfer();
}

async function runDirectJob(job: DirectTransferJob) {
  try {
    job.state = "active";
    job.error = "";
    const method = job.kind === "upload" ? "xfer.uploadLocal" : "xfer.downloadLocal";
    const r = await req<{ transferId?: string; conflict?: ConflictInfo; skipped?: boolean; startAt?: number; finalPath?: string }>(method, {
      profileId: job.profileId, localPath: job.localPath, remotePath: job.remotePath,
      onConflict: conflictAllChoice || "ask", note: job.note, dirReady: Boolean(job.dirReady),
    });
    if (r.skipped || !r.transferId) { job.state = "skipped"; recordBatchOutcome("skipped"); scheduleRenderXfer(); return; }
    job.transferId = r.transferId;
    directJobByTid.set(r.transferId, job);
    if (r.conflict) {
      job.state = "conflict";
      upsertTransfer({ transferId: r.transferId, profileId: job.profileId, kind: job.kind, direct: true, localName: job.localName, localPath: job.localPath, remotePath: job.remotePath, total: job.size, done: 0, state: "conflict", speed: 0, error: "", conflict: r.conflict, startedAt: 0, finishedAt: 0, note: job.note });
      const choice = await askConflict({ localName: job.localName, remotePath: job.remotePath, localPath: job.localPath, size: job.size, kind: job.kind }, r.conflict);
      if (!choice) { job.state = "cancelled"; recordBatchOutcome("cancelled"); await req("xfer.cancel", { transferId: r.transferId }).catch(() => undefined); upsertTransfer({ transferId: r.transferId, state: "cancelled", finishedAt: Date.now() }); return; }
      const r2 = await req<{ transferId?: string; startAt?: number; finalPath?: string; skipped?: boolean }>("xfer.resolve", { transferId: r.transferId, choice });
      if (r2.skipped || !r2.transferId) { job.state = "skipped"; recordBatchOutcome("skipped"); removeTransfer(r.transferId); state.transfers.delete(r.transferId); renderXfer(); return; }
      if ((job.state as string) === "cancelled") { await req("xfer.cancel", { transferId: r2.transferId }).catch(() => undefined); return; }
      directJobByTid.delete(r.transferId);
      state.transfers.delete(r.transferId);
      job.transferId = r2.transferId;
      directJobByTid.set(r2.transferId, job);
      if (job.kind === "upload" && r2.finalPath) job.remotePath = r2.finalPath;
      if (job.kind === "download" && r2.finalPath) job.localPath = r2.finalPath;
      job.state = "active";
    }
    await waitDirectTransfer(job.transferId);
  } catch (err) {
    job.state = "error"; job.error = errText(err);
    recordBatchOutcome("error");
    if (job.transferId) upsertTransfer({ transferId: job.transferId, state: "error", error: job.error, finishedAt: Date.now() }); else scheduleRenderXfer();
    if (!state.xferBatch && state.dock !== "xfer") showToast(`${job.kind === "upload" ? "上传" : "下载"} ${job.localName} 失败：${job.error}`, "err", undefined, { key: "xfer" });
  }
}

function enqueueUploads(items: Array<{ file: File; relPath: string }>, targetRemoteDir?: string) {
  const p = activeProfile(); if (!p || !isConnected(p.id)) { showToast("请先连接服务器", "warn"); return; }
  if (!items.length) return;
  const remoteDir = targetRemoteDir || state.cwd || ".";
  conflictAllChoice = null;
  const now = Date.now();
  trackBatchStart(items.length, "upload", items.length === 1 ? items[0].file.name : undefined, items.length === 1 ? items[0].file.size : undefined);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const job: UploadJob = { id: uid("job"), profileId: p.id, file: it.file, localName: it.file.name, remotePath: joinPath(remoteDir, it.relPath), size: it.file.size, transferId: "", state: "queued", seq: 0, offset: 0, unacked: new Set(), startAt: 0, note: it.relPath.includes("/") ? it.relPath.split("/").slice(0, -1).join("/") + "/" : "", createdAt: now + i };
    state.uploads.set(job.id, job); state.uploadQueue.push(job);
  }
  setDock("xfer");
  showToast(`已加入上传队列：${items.length} 个文件（并发 ${state.xferConcurrency}）`, "ok", undefined, { key: "xfer" });
  void pumpQueue();
}
async function pumpQueue() {
  const conc = Math.max(1, Math.min(12, state.xferConcurrency || 6));
  while (state.uploading < conc && state.uploadQueue.length) {
    const job = state.uploadQueue.shift()!;
    if (job.state !== "queued") continue;
    state.uploading++;
    void runUpload(job).finally(() => {
      state.uploading--;
      void pumpQueue();
      if (state.uploading === 0 && !state.uploadQueue.length) { maybeFinishBatch(); renderXfer(); }
    });
  }
  scheduleRenderXfer();
}
async function runUpload(job: UploadJob) {
  const p = profileById(job.profileId);
  try {
    const dir = job.remotePath.split("/").slice(0, -1).join("/") || "/";
    const base = state.cwd;
    if (p && dir !== base && (dir + "/").startsWith(base === "/" ? "/" : base + "/")) {
      let cur = base;
      for (const seg of dir.slice(base === "/" ? 1 : base.length).split("/").filter(Boolean)) { cur = joinPath(cur === "/" ? "" : cur, seg); await req("sftp.mkdir", { profileId: p.id, path: cur }).catch(() => undefined); }
    }
    job.state = "active";
    job.error = "";
    const r = await req<{ transferId?: string; conflict?: ConflictInfo; skipped?: boolean; startAt?: number }>("xfer.start", { profileId: job.profileId, remotePath: job.remotePath, localName: job.localName, size: job.size, onConflict: conflictAllChoice || "ask" });
    if (r.skipped || !r.transferId) { job.state = "skipped"; recordBatchOutcome("skipped"); scheduleRenderXfer(); return; }
    job.transferId = r.transferId;
    uploadJobByTid.set(r.transferId, job);
    if (r.conflict) {
      job.state = "conflict";
      upsertTransfer({ transferId: r.transferId, profileId: job.profileId, kind: "upload", localName: job.localName, remotePath: job.remotePath, total: job.size, done: 0, state: "conflict", speed: 0, error: "", conflict: r.conflict, startedAt: 0, finishedAt: 0, note: job.note });
      const choice = await askConflict({ localName: job.localName, remotePath: job.remotePath, size: job.size, kind: "upload" }, r.conflict);
      if (!choice) { job.state = "cancelled"; recordBatchOutcome("cancelled"); await req("xfer.cancel", { transferId: r.transferId }).catch(() => undefined); upsertTransfer({ transferId: r.transferId, state: "cancelled", finishedAt: Date.now() }); return; }
      const r2 = await req<{ transferId: string; startAt: number; finalPath: string; skipped?: boolean }>("xfer.resolve", { transferId: r.transferId, choice });
      if (r2.skipped || !r2.transferId) { job.state = "skipped"; recordBatchOutcome("skipped"); removeTransfer(r.transferId); state.transfers.delete(r.transferId); renderXfer(); return; }
      if ((job.state as string) === "cancelled") { await req("xfer.cancel", { transferId: r2.transferId }).catch(() => undefined); return; }
      uploadJobByTid.delete(r.transferId);
      job.transferId = r2.transferId; job.remotePath = r2.finalPath; job.startAt = r2.startAt || 0;
      uploadJobByTid.set(r2.transferId, job);
      job.state = "active";
      state.transfers.delete(r.transferId);
    } else job.startAt = r.startAt || 0;
    job.offset = job.startAt; job.seq = 0; job.unacked.clear(); job.ended = false;
    upsertTransfer({ transferId: job.transferId, profileId: job.profileId, kind: "upload", localName: job.localName, remotePath: job.remotePath, total: job.size, done: job.offset, state: "active", speed: 0, error: "", startedAt: Date.now(), finishedAt: 0, note: job.note });
    await pumpChunks(job);
  } catch (err) {
    job.state = "error"; job.error = errText(err);
    recordBatchOutcome("error");
    if (job.transferId) upsertTransfer({ transferId: job.transferId, state: "error", error: job.error, finishedAt: Date.now() }); else scheduleRenderXfer();
    if (!state.xferBatch && state.dock !== "xfer") showToast(`上传 ${job.localName} 失败：${job.error}`, "err", undefined, { key: "xfer" });
  }
}

function retryTransfer(id: string, opts?: { silent?: boolean }): boolean {
  const dj = findDirectJob(id);
  if (dj) {
    if (!isConnected(dj.profileId)) { if (!opts?.silent) showToast("请先连接服务器后再重传", "warn"); return false; }
    if (dj.transferId) {
      const w = directDoneWaiters.get(dj.transferId); if (w) { directDoneWaiters.delete(dj.transferId); w(); }
      directJobByTid.delete(dj.transferId);
      state.transfers.delete(dj.transferId);
    }
    dj.transferId = "";
    dj.state = "queued";
    dj.error = "";
    dj.dirReady = false;
    dj.createdAt = Date.now();
    const qi = state.directQueue.indexOf(dj); if (qi >= 0) state.directQueue.splice(qi, 1);
    state.directQueue.push(dj);
    if (!opts?.silent) { trackBatchStart(1, dj.kind, dj.localName, dj.size); void pumpDirectQueue(); renderXfer({ forceList: true }); showToast(`已重新加入队列：${dj.localName}`, "ok", undefined, { key: "xfer" }); }
    return true;
  }
  const job = findUploadJob(id);
  if (job) {
    if (!isConnected(job.profileId)) { if (!opts?.silent) showToast("请先连接服务器后再重传", "warn"); return false; }
    if (job.transferId) { uploadJobByTid.delete(job.transferId); state.transfers.delete(job.transferId); }
    job.transferId = "";
    job.state = "queued";
    job.error = "";
    job.seq = 0; job.offset = 0; job.unacked.clear(); job.startAt = 0; job.ended = false; job.pumping = false;
    job.createdAt = Date.now();
    const qi = state.uploadQueue.indexOf(job); if (qi >= 0) state.uploadQueue.splice(qi, 1);
    state.uploadQueue.push(job);
    if (!opts?.silent) { trackBatchStart(1, "upload", job.localName, job.size); void pumpQueue(); renderXfer({ forceList: true }); showToast(`已重新加入队列：${job.localName}`, "ok", undefined, { key: "xfer" }); }
    return true;
  }
  const t = state.transfers.get(id);
  if (t && t.kind === "download" && !t.direct && t.profileId && t.remotePath) {
    if (!isConnected(t.profileId)) { if (!opts?.silent) showToast("请先连接服务器后再重传", "warn"); return false; }
    state.transfers.delete(id);
    void req<{ transferId: string; total: number; localName: string }>("xfer.download", { profileId: t.profileId, remotePath: t.remotePath, localName: t.localName, maxBytes: state.settings.maxDownloadMiB * 1048576 })
      .then((r) => {
        state.downloads.set(r.transferId, { info: { transferId: r.transferId, profileId: t.profileId, kind: "download", localName: r.localName, remotePath: t.remotePath, total: r.total, done: 0, state: "active", speed: 0, error: "", startedAt: Date.now(), finishedAt: 0 }, parts: new Map() });
        renderXfer({ forceList: true });
      })
      .catch((err) => showToast(`重传下载失败：${errText(err)}`, "err", undefined, { key: "xfer" }));
    return true;
  }
  return false;
}
function retryAllFailed() {
  const failed = allXferRows().filter((r) => r.state === "error");
  if (!failed.length) return;
  conflictAllChoice = null;
  let retried = 0;
  let disconnected = 0;
  for (const r of failed) {
    if (retryTransfer(r.transferId, { silent: true })) retried++;
    else if (r.profileId && !isConnected(r.profileId)) disconnected++;
  }
  if (retried > 0) {
    trackBatchStart(retried);
    void pumpDirectQueue();
    void pumpQueue();
    renderXfer({ forceList: true });
    showToast(`已将 ${retried} 个失败任务重新加入队列`, "ok", undefined, { key: "xfer" });
  } else if (disconnected > 0) {
    showToast("请先连接对应服务器后再重传", "warn");
  }
}
async function pumpChunks(job: UploadJob) {
  // Re-entrancy guard: acks arrive while a slice() is awaiting; the running loop re-checks the window after every await.
  if (job.pumping) return;
  job.pumping = true;
  try {
    while (job.state === "active" && !job.ended && job.unacked.size < UPLOAD_WINDOW && job.offset < job.size) {
      const start = job.offset;
      const end = Math.min(job.size, start + UPLOAD_CHUNK);
      const buf = await job.file.slice(start, end).arrayBuffer();
      if (job.state !== "active") return;
      post("xfer.chunk", { transferId: job.transferId, seq: job.seq, b64: bufToB64(buf) });
      job.unacked.add(job.seq); job.seq++; job.offset = end;
    }
    if (job.state === "active" && !job.ended && !job.unacked.size && job.offset >= job.size) { job.ended = true; post("xfer.end", { transferId: job.transferId, lastSeq: job.seq - 1 }); }
  } finally {
    job.pumping = false;
  }
}
function askConflict(job: { localName: string; remotePath: string; localPath?: string; size: number; kind?: "upload" | "download" }, c: ConflictInfo): Promise<string | null> {
  // Serialize conflict dialogs so concurrent transfers never clobber the modal handlers.
  const run = async (): Promise<string | null> => {
    if (conflictAllChoice && !(conflictAllChoice === "resume" && (c.remoteSize === 0 || c.remoteSize >= job.size))) {
      return conflictAllChoice;
    }
    const isDown = (c.direction || job.kind) === "download";
    return await new Promise((resolve) => {
      const targetDir = isDown
        ? (job.localPath ? job.localPath.replace(/[\\/][^\\/]+$/, "") : state.localCwd)
        : (job.remotePath.split("/").slice(0, -1).join("/") || "/");
      $("#cfDir")!.textContent = `${isDown ? "下载到" : "上传到"} ${targetDir}`;
      const tl = $("#cfTargetLabel"), sl = $("#cfSourceLabel");
      if (tl) tl.textContent = isDown ? "本地（已存在）" : "远程（已存在）";
      if (sl) sl.textContent = isDown ? "远程（源文件）" : "本地（源文件）";
      $("#cfRemoteName")!.textContent = isDown ? (job.localPath ? localBaseName(job.localPath) : job.localName) : (job.remotePath.split("/").pop() || job.remotePath);
      $("#cfRemoteMeta")!.textContent = `${fmtSize(c.remoteSize)} · ${fmtMtime(c.remoteMtime)}`;
      $("#cfLocalName")!.textContent = job.localName;
      $("#cfLocalMeta")!.textContent = `${fmtSize(job.size)} · ${isDown ? "远程文件" : "本地文件"}`;
      ($("#cfResume") as HTMLInputElement).disabled = !(c.remoteSize > 0 && c.remoteSize < job.size);
      $("#cfResume")!.closest("label")!.classList.toggle("disabled", c.remoteSize === 0 || c.remoteSize >= job.size);
      $("#cfResumeHint")!.textContent = c.remoteSize < job.size ? `从目标已有 ${fmtSize(c.remoteSize)} 处继续写入` : "目标文件不小于源文件，无法续传";
      $("#cfRenameHint")!.textContent = `${isDown ? "保存为" : "上传为"} ${job.localName.replace(/(\.[^.]+)?$/, (m) => ` (1)${m || ""}`)}`;
      $<HTMLInputElement>('input[name="cf"][value="overwrite"]')!.checked = true;
      $$("#cfOptions .radio-card").forEach((rc) => rc.classList.toggle("active", (rc.querySelector("input") as HTMLInputElement).checked));
      ($("#cfAll") as HTMLInputElement).checked = conflictAllChoice !== null;
      const done = (v: string | null) => { closeModal("conflictModal"); ok.onclick = null; cancel.onclick = null; resolve(v); };
      const ok = $("#btnCfOk") as HTMLButtonElement; const cancel = $("#cfCancel") as HTMLButtonElement;
      ok.onclick = () => { const v = ($<HTMLInputElement>('input[name="cf"]:checked')?.value as string) || "overwrite"; if (($("#cfAll") as HTMLInputElement).checked) conflictAllChoice = v; done(v); };
      cancel.onclick = () => {
        conflictAllChoice = null;
        for (const j of state.uploadQueue) j.state = "cancelled";
        state.uploadQueue = [];
        for (const j of state.directQueue) j.state = "cancelled";
        state.directQueue = [];
        done(null);
      };
      openModal("conflictModal"); setTimeout(() => ok.focus(), 40);
    });
  };
  const next = conflictPromptLock.then(run, run);
  conflictPromptLock = next.then(() => undefined, () => undefined);
  return next;
}
async function collectDropItems(dt: DataTransfer): Promise<Array<{ file: File; relPath: string }>> {
  const out: Array<{ file: File; relPath: string }> = [];
  const items = dt.items ? Array.from(dt.items) : [];
  const readEntry = (entry: any, rel: string): Promise<void> => new Promise((res) => {
    if (!entry) return res();
    if (entry.isFile) { entry.file((f: File) => { out.push({ file: f, relPath: rel }); res(); }, () => res()); return; }
    if (entry.isDirectory) {
      const reader = entry.createReader(); const all: any[] = [];
      const readBatch = () => reader.readEntries(async (ents: any[]) => { if (!ents.length) { for (const e of all) await readEntry(e, `${rel}/${e.name}`); res(); } else { all.push(...ents); readBatch(); } }, () => res());
      readBatch(); return;
    }
    res();
  });
  let entries: any[] = [];
  try { entries = await Promise.all(items.map((it) => (typeof it.webkitGetAsEntry === "function" ? it.webkitGetAsEntry() : null))); } catch { entries = []; }
  if (entries.some(Boolean)) { for (const e of entries) if (e) await readEntry(e, e.name); }
  else for (const f of Array.from(dt.files)) out.push({ file: f, relPath: f.name });
  return out;
}
async function pickAndUpload(folder: boolean) {
  const input = $<HTMLInputElement>(folder ? "#dirInput" : "#fileInput")!;
  input.value = "";
  input.onchange = async () => {
    const files = Array.from(input.files || []);
    if (!files.length) return;
    if (folder) {
      const items = files.map((f) => ({ file: f, relPath: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name }));
      enqueueUploads(items);
    } else enqueueUploads(files.map((f) => ({ file: f, relPath: f.name })));
  };
  input.click();
}

/* ── Download engine (browser save-as fallback) ── */
function triggerDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = name; a.style.display = "none";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}
async function startDownload(entry: FileEntry) {
  const p = activeProfile(); if (!p || !isConnected(p.id)) { showToast("请先连接服务器", "warn"); return; }
  const remotePath = joinPath(state.cwd, entry.name);
  try {
    const r = await req<{ transferId: string; total: number; localName: string }>("xfer.download", { profileId: p.id, remotePath, localName: entry.name, maxBytes: state.settings.maxDownloadMiB * 1048576 });
    state.downloads.set(r.transferId, { info: { transferId: r.transferId, profileId: p.id, kind: "download", localName: r.localName, remotePath, total: r.total, done: 0, state: "active", speed: 0, error: "", startedAt: Date.now(), finishedAt: 0 }, parts: new Map() });
    setDock("xfer"); renderXfer();
  } catch (err) { showToast(`下载失败：${errText(err)}`, "err"); }
}
function finishDownload(transferId: string, ok: boolean) {
  const d = state.downloads.get(transferId); if (!d) return;
  state.downloads.delete(transferId);
  if (ok) {
    const seqs = [...d.parts.keys()].sort((a, b) => a - b);
    const blob = new Blob(seqs.map((s) => d.parts.get(s)!), { type: "application/octet-stream" });
    triggerDownload(blob, d.info.localName);
    showToast(`已下载 ${d.info.localName}（${fmtSize(d.info.total)}）`, "ok", undefined, { key: "xfer" });
  }
}

/* ── AI activity mirror ── */
let histReloadTimer = 0;
function scheduleHistoryReload() { window.clearTimeout(histReloadTimer); histReloadTimer = window.setTimeout(() => void loadHistory(), 400); }
let filesRefreshTimer = 0;
function scheduleFilesRefresh() { window.clearTimeout(filesRefreshTimer); filesRefreshTimer = window.setTimeout(() => { if (state.activeProfileId && isConnected(state.activeProfileId)) { if (state.cwd) state.remoteTreeChildren.delete(state.cwd); void loadFiles(state.cwd, true); } }, 600); }
let localRefreshTimer = 0;
function scheduleLocalRefresh() { window.clearTimeout(localRefreshTimer); localRefreshTimer = window.setTimeout(() => { if (state.localCwd) { state.localTreeChildren.delete(state.localCwd); void loadLocalFiles(state.localCwd, true); } }, 600); }
const grey = (s: string) => `\x1b[90m${String(s || "").replace(/\x1b/g, "").split("\n").slice(0, 40).join("\n").slice(0, 6000)}\x1b[0m`;
/** AI activity is mirrored into a real shell of that server, never into a file preview tab. */
function aiTabFor(profileId: string): TermTab | null { const live = state.tabs.filter((t) => t.profileId === profileId && t.status === "open" && !t.label); const a = activeTab(); return live.includes(a as TermTab) ? a : live[0] || null; }
function onAiActivity(a: Record<string, any>) {
  scheduleHistoryReload();
  const tool = String(a.tool || ""), cmd = String(a.cmd || ""), reason = String(a.reason || "");
  const tab = a.profileId ? aiTabFor(String(a.profileId)) : null;
  const key = `${a.profileId}|${tool}|${cmd}`;
  const openAction = { label: "打开终端", onClick: () => { if (a.profileId) void openNewTab(String(a.profileId)); } };
  const phase = String(a.phase || "");
  if (phase === "blocked") {
    if (tab?.term) { tab.term.write(`\r\n\x1b[35mAI\x1b[0m \x1b[2m${esc(tool)}\x1b[0m ${esc(cmd)} \x1b[31m已拦截\x1b[0m \x1b[90m${esc(String(a.reason || "").slice(0, 200))}\x1b[0m\r\n`); }
    else showToast(`AI 对「${a.profileName || "服务器"}」的请求被拦截：${String(a.reason || "").slice(0, 80)}`, "err", a.profileId ? openAction : undefined);
    return;
  }
  if (phase === "start") {
    state.aiShown.delete(key);
    if (tab?.term) tab.term.write(`\r\n\x1b[35mAI\x1b[0m \x1b[2m${esc(tool)}${a.approved ? " ✓已审批" : " · 自动放行"}\x1b[0m ${esc(cmd)}${reason ? `\x1b[90m  # ${esc(reason.slice(0, 120))}\x1b[0m` : ""}\r\n`);
    else if (tool === "exec" || tool === "write_file") showToast(`AI 正在「${a.profileName || "服务器"}」执行：${cmd.slice(0, 80)}`, "ai", a.profileId ? openAction : undefined);
    return;
  }
  if (phase === "output" && tab?.term && !state.aiShown.has(key) && a.chunk) { state.aiShown.add(key); tab.term.write(`${grey(a.chunk)}\r\n`); return; }
  if (phase === "read") { if (tab?.term) tab.term.write(`\r\n\x1b[35mAI\x1b[0m \x1b[2mread_file\x1b[0m ${esc(cmd)} \x1b[90m(${a.lines ?? "?"} lines, ${fmtSize(a.bytes)})\x1b[0m\r\n`); return; }
  if (phase === "end") {
    if (tab?.term) {
      if (!state.aiShown.has(key) && a.stdout) tab.term.write(`${grey(a.stdout)}\r\n`);
      tab.term.write(`\x1b[90m  ${a.exitCode === 0 ? "\x1b[32m" : "\x1b[31m"}exit ${a.exitCode ?? "?"}\x1b[0m\x1b[90m · ${fmtDur(Number(a.durationMs) || 0)}${a.timedOut ? " · 超时已终止" : ""}${a.aborted ? " · 已取消" : ""}${a.backup ? ` · 备份 ${esc(String(a.backup).split("/").pop() || "")}` : ""}\x1b[0m\r\n`);
    } else if (tool === "exec" || tool === "write_file") showToast(`AI 在「${a.profileName || "服务器"}」执行完成：${cmd.slice(0, 60)}（exit ${a.exitCode ?? "?"}）`, a.exitCode === 0 ? "ai" : "warn", a.profileId ? openAction : undefined);
    return;
  }
  if (phase === "error") {
    if (tab?.term) tab.term.write(`\x1b[31m  ${esc(String(a.error || "执行失败").slice(0, 300))}\x1b[0m\r\n`);
    else showToast(`AI 在「${a.profileName || "服务器"}」执行出错：${String(a.error || "").slice(0, 100)}`, "err", a.profileId ? openAction : undefined);
  }
}

/* ── Session payload from worker ── */
function applySessionPayload(p: { bootId: string; sessions: SessionInfo[]; shells: ShellInfo[] }) {
  const bootChanged = Boolean(state.bootId && state.bootId !== p.bootId);
  state.bootId = p.bootId;
  state.sessions = new Map((p.sessions || []).map((x) => [x.profileId, x]));
  state.shells = new Map((p.shells || []).map((x) => [x.streamId, x]));
  if (bootChanged) {
    for (const t of state.tabs) if (t.streamId && !state.shells.get(t.streamId)?.alive) { streamToTab.delete(t.streamId); t.streamId = null; t.status = "exited"; t.lastExit = "会话已结束（后台已重启）"; }
    for (const j of state.uploads.values()) if (j.state === "active") { j.state = "error"; j.error = "后台进程已重启"; }
    for (const j of state.directJobs.values()) if (j.state === "active") { j.state = "error"; j.error = "后台进程已重启"; }
    for (const id of Array.from(state.transfers.keys())) { const t = state.transfers.get(id)!; if (t.state === "active") state.transfers.set(id, { ...t, state: "error", error: "后台进程已重启" }); }
    showToast("后台进程已重启，之前的终端会话已结束", "warn");
  }
  const p0 = activeProfile();
  if (p0) {
    const s = state.sessions.get(p0.id);
    if (s?.facts) { const i = state.profiles.findIndex((x) => x.id === p0.id); if (i >= 0) state.profiles[i] = { ...state.profiles[i], facts: s.facts }; }
    if (s && !state.entries.length && !state.fileLoading && state.cwd === "") void loadFiles(p0.lastPath || ".", true);
  }
  renderServers(); renderHeader(); renderTabs(); renderFiles(); renderStatus(); refreshOverlay(); renderXfer();
}
function onTransferFinished(ev: string, p: TransferInfo) {
  const st = ev === "xfer.done" ? (p.state === "skipped" ? "skipped" : "done") : ev === "xfer.cancelled" ? "cancelled" : "error";
  const dj = directJobByTid.get(p.transferId);
  if (dj) { dj.state = st as DirectTransferJob["state"]; dj.error = p.error || ""; }
  const waiter = directDoneWaiters.get(p.transferId);
  if (waiter) { directDoneWaiters.delete(p.transferId); waiter(); }
  if (st === "done" || st === "error" || st === "skipped" || st === "cancelled") recordBatchOutcome(st);
  const quiet = Boolean(state.xferBatch) || state.dock === "xfer" || isXferBusy();
  if (p.kind === "download") {
    if (p.direct) {
      if (st === "done") {
        if (!quiet) showToast(`下载完成 ${p.localName}${p.total ? `（${fmtSize(p.total)}）` : ""}`, "ok", undefined, { key: "xfer" });
        if (isXferBusy()) xferNeedsLocalRefresh = true; else scheduleLocalRefresh();
      } else if (st === "error" && !quiet) showToast(`下载 ${p.localName} 失败：${p.error || "未知错误"}`, "err", undefined, { key: "xfer" });
    } else {
      finishDownload(p.transferId, st === "done");
      if (st !== "done" && !quiet) showToast(`下载 ${p.localName} 失败：${p.error || "已取消"}`, st === "error" ? "err" : "warn", undefined, { key: "xfer" });
    }
  } else {
    const job = uploadJobByTid.get(p.transferId);
    if (job) { job.state = st as UploadJob["state"]; job.error = p.error || ""; }
    if (st === "done") {
      if (!quiet) showToast(`上传完成 ${p.localName}${p.total ? `（${fmtSize(p.total)}）` : ""}`, "ok", undefined, { key: "xfer" });
      if (isXferBusy()) xferNeedsRemoteRefresh = true; else scheduleFilesRefresh();
    } else if (st === "error" && !quiet) showToast(`上传 ${p.localName} 失败：${p.error}`, "err", undefined, { key: "xfer" });
  }
  if (st === "skipped") { removeTransfer(p.transferId); maybeFinishBatch(); return; }
  upsertTransfer({ ...p, state: st, finishedAt: p.finishedAt || Date.now() });
  maybeFinishBatch();
}

/* ── UI Session Snapshot & Layout (survives host tab switches & sidebar ↔ mainTab remounts) ── */
const KEY_UI_STATE = "uiState.v1";
interface SshUiSnapshot {
  v: 1;
  bootId: string;
  savedAt: number;
  activeProfileId: string;
  view?: "term" | "files";
  hfilter: "all" | "user" | "ai";
  histQuery: string;
  fileStates: Record<string, { cwd: string; localCwd?: string; sel: string | null; fileQuery: string; navBack: NavStep[]; navFwd: NavStep[]; top: number }>;
  termSearchOpen: boolean;
  termSearchQuery: string;
  scroll: { srvList: number; dockHist: number; dockXfer: number };
}
let uiSaveTimer = 0;
function saveUiSnapshot() {
  if (state.uiRestoring) return;
  if (uiSaveTimer) { window.clearTimeout(uiSaveTimer); uiSaveTimer = 0; }
  captureCurrentServerFileState();
  const snap: SshUiSnapshot = {
    v: 1,
    bootId: state.bootId,
    savedAt: Date.now(),
    activeProfileId: state.activeProfileId,
    view: state.view,
    hfilter: state.hfilter,
    histQuery: state.histQuery,
    fileStates: state.fileStates,
    termSearchOpen: $("#termSearch")?.classList.contains("open") || false,
    termSearchQuery: $<HTMLInputElement>("#termSearchInput")?.value || "",
    scroll: {
      srvList: $("#srvList")?.scrollTop || 0,
      dockHist: $("#dockHist")?.scrollTop || 0,
      dockXfer: xferListWrapEl?.scrollTop || 0,
    },
  };
  lsSet(KEY_UI_STATE, snap);
}
function scheduleUiSave() {
  if (state.uiRestoring) return;
  if (uiSaveTimer) window.clearTimeout(uiSaveTimer);
  uiSaveTimer = window.setTimeout(() => { uiSaveTimer = 0; saveUiSnapshot(); }, 150);
}
function readUiSnapshot(): SshUiSnapshot | null {
  const raw = lsGet<Partial<SshUiSnapshot>>(KEY_UI_STATE);
  if (!raw || raw.v !== 1) return null;
  return raw as SshUiSnapshot;
}
function flushUiState() {
  if (state.uiRestoring) return;
  persistTabs();
  saveUiSnapshot();
  void persistLayout();
}
let layoutSaveTimer = 0;
function persistLayoutDebounced() { window.clearTimeout(layoutSaveTimer); layoutSaveTimer = window.setTimeout(() => void persistLayout(), 400); }
async function persistLayout() {
  const s = document.documentElement.style;
  await storageSet(KEY_LAYOUT, {
    navW: s.getPropertyValue("--nav-w"),
    dockH: s.getPropertyValue("--dock-h"),
    dualSplit: s.getPropertyValue("--dual-split"),
    localTreeH: s.getPropertyValue("--local-tree-h"),
    remoteTreeH: s.getPropertyValue("--remote-tree-h"),
    localTreeOpen: state.localTreeOpen,
    remoteTreeOpen: state.remoteTreeOpen,
    showHidden: state.showHidden,
    localShowHidden: state.localShowHidden,
    dock: state.dock,
    sort: state.sort,
    localSort: state.localSort,
    view: state.view,
    xferConcurrency: state.xferConcurrency,
  });
}
async function restoreLayout() {
  const l = await storageGet<Record<string, unknown> | null>(KEY_LAYOUT, null);
  if (!l) return;
  const s = document.documentElement.style;
  if (l.navW) s.setProperty("--nav-w", String(l.navW));
  if (l.dockH) s.setProperty("--dock-h", String(l.dockH));
  if (l.dualSplit) s.setProperty("--dual-split", String(l.dualSplit));
  if (l.localTreeH) s.setProperty("--local-tree-h", String(l.localTreeH));
  if (l.remoteTreeH) s.setProperty("--remote-tree-h", String(l.remoteTreeH));
  state.localTreeOpen = l.localTreeOpen !== false;
  state.remoteTreeOpen = l.remoteTreeOpen !== false;
  state.showHidden = l.showHidden !== false;
  state.localShowHidden = l.localShowHidden !== false;
  const conc = Number(l.xferConcurrency);
  if ([2, 4, 6, 8, 12].includes(conc)) state.xferConcurrency = conc;
  const validSort = (k: unknown): k is SortKey => k === "name" || k === "size" || k === "type" || k === "mtime";
  const sort = l.sort as { key?: string; desc?: boolean } | undefined;
  if (sort && validSort(sort.key)) state.sort = { key: sort.key, desc: Boolean(sort.desc) };
  const lsort = l.localSort as { key?: string; desc?: boolean } | undefined;
  if (lsort && validSort(lsort.key)) state.localSort = { key: lsort.key, desc: Boolean(lsort.desc) };
  if (l.dock === "xfer" || l.dock === "hist" || l.dock === "none") setDock(l.dock);
  if (l.view === "files" || l.view === "term") {
    state.view = l.view;
    document.documentElement.dataset.view = l.view;
  }
}
function computeLayout() {
  const w = $("#appShell")?.clientWidth || window.innerWidth;
  const layout = w >= 1040 ? "wide" : w >= 700 ? "medium" : "narrow";
  if (layout !== state.layout) { state.layout = layout; document.documentElement.dataset.layout = layout; refreshOverlay(); requestAnimationFrame(fitActive); }
}
function toggleFilesPane() {
  setView(state.view === "files" ? "term" : "files");
}
function initResizers() {
  const dragX = (handle: HTMLElement | null, onStart: () => number, apply: (startVal: number, dx: number) => void) => {
    if (!handle) return;
    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startVal = onStart();
      handle.classList.add("dragging"); document.body.style.cursor = "col-resize"; document.body.style.userSelect = "none";
      const move = (ev: MouseEvent) => apply(startVal, ev.clientX - startX);
      const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); handle.classList.remove("dragging"); document.body.style.cursor = ""; document.body.style.userSelect = ""; persistLayoutDebounced(); };
      window.addEventListener("mousemove", move); window.addEventListener("mouseup", up);
    });
  };
  const dragY = (handle: HTMLElement | null, container: HTMLElement | null, cssVar: string) => {
    if (!handle || !container) return;
    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const startY = e.clientY;
      const rect = container.getBoundingClientRect();
      const treeEl = container.querySelector<HTMLElement>(".fp-tree-wrap");
      const startH = treeEl ? treeEl.getBoundingClientRect().height : rect.height * 0.36;
      handle.classList.add("dragging"); document.body.style.cursor = "row-resize"; document.body.style.userSelect = "none";
      const move = (ev: MouseEvent) => {
        const pct = Math.max(15, Math.min(72, ((startH + (ev.clientY - startY)) / Math.max(1, rect.height)) * 100));
        document.documentElement.style.setProperty(cssVar, `${pct.toFixed(1)}%`);
      };
      const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); handle.classList.remove("dragging"); document.body.style.cursor = ""; document.body.style.userSelect = ""; persistLayoutDebounced(); };
      window.addEventListener("mousemove", move); window.addEventListener("mouseup", up);
    });
  };
  const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
  dragX($("#resizerNav"), () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--nav-w")) || 204, (startVal, dx) => {
    document.documentElement.style.setProperty("--nav-w", `${clamp(startVal + dx, 150, 340)}px`);
  });
  dragX($("#resizerDual"), () => {
    const lp = $("#localPane"), dp = $("#dualPanes");
    return lp && dp ? (lp.getBoundingClientRect().width / Math.max(1, dp.getBoundingClientRect().width)) * 100 : 50;
  }, (startPct, dx) => {
    const dp = $("#dualPanes"); if (!dp) return;
    const pct = clamp(startPct + (dx / Math.max(1, dp.getBoundingClientRect().width)) * 100, 24, 76);
    document.documentElement.style.setProperty("--dual-split", `${pct.toFixed(1)}%`);
  });
  dragY($("#localVSplit"), $("#localSplit"), "--local-tree-h");
  dragY($("#remoteVSplit"), $("#remoteSplit"), "--remote-tree-h");
  const dock = $("#dock")!;
  new ResizeObserver(() => { const h = dock.getBoundingClientRect().height; if (h > 60 && Math.abs(h - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--dock-h")) || 0)) > 2) { document.documentElement.style.setProperty("--dock-h", `${Math.round(h)}px`); persistLayoutDebounced(); } }).observe(dock);
}

/* ── Context menus (servers, local & remote files, sort) ── */
interface MenuItem { label: string; icon?: string; danger?: boolean; disabled?: boolean; checked?: boolean; hint?: string; on: () => void }
type MenuRow = MenuItem | "-";
let ctxMenuEl: HTMLDivElement | null = null;
let ctxMenuCleanup: (() => void) | null = null;
function closeMenu() { ctxMenuEl?.remove(); ctxMenuEl = null; ctxMenuCleanup?.(); ctxMenuCleanup = null; }
/** Opens a small popup menu at a point, or flush with the bottom-right corner of an anchor element. */
function openMenu(items: Array<MenuRow | null | undefined | false>, at: { x: number; y: number } | HTMLElement): void {
  closeMenu();
  const rows = items.filter(Boolean) as MenuRow[];
  if (!rows.length) return;
  const el = document.createElement("div");
  el.className = "ctx-menu";
  el.innerHTML = rows.map((it, i) => (it === "-" ? `<div class="sep"></div>` : `<button type="button" data-mi="${i}" class="${it.danger ? "danger" : ""}"${it.disabled ? " disabled" : ""}><span class="mi">${it.checked ? icon("check", "ic-xs") : it.icon ? icon(it.icon, "ic-xs") : ""}</span><span class="lb">${esc(it.label)}</span>${it.hint ? `<span class="hint">${esc(it.hint)}</span>` : ""}</button>`)).join("");
  document.body.appendChild(el);
  ctxMenuEl = el;
  let x: number, y: number;
  if (at instanceof HTMLElement) {
    const r = at.getBoundingClientRect();
    x = r.right - el.offsetWidth; y = r.bottom + 4;
    if (y + el.offsetHeight > window.innerHeight - 6) y = r.top - el.offsetHeight - 4;
  } else { x = at.x; y = at.y; }
  el.style.left = `${Math.max(6, Math.min(x, window.innerWidth - el.offsetWidth - 6))}px`;
  el.style.top = `${Math.max(6, Math.min(y, window.innerHeight - el.offsetHeight - 6))}px`;
  el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-mi]");
    if (!b) return;
    const it = rows[Number(b.dataset.mi)];
    closeMenu();
    if (it && it !== "-" && !it.disabled) it.on();
  });
  const outside = (e: Event) => { if (!ctxMenuEl?.contains(e.target as Node)) closeMenu(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); closeMenu(); } };
  const dismiss = () => closeMenu();
  document.addEventListener("mousedown", outside, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", dismiss);
  window.addEventListener("resize", dismiss);
  ctxMenuCleanup = () => { document.removeEventListener("mousedown", outside, true); document.removeEventListener("keydown", onKey, true); window.removeEventListener("blur", dismiss); window.removeEventListener("resize", dismiss); };
}
function serverMenu(p: Profile, at: { x: number; y: number } | HTMLElement) {
  const live = isConnected(p.id);
  openMenu([
    live
      ? { label: "断开连接", icon: "power", on: () => void disconnectProfile(p.id) }
      : { label: p.autoTerminal ? "连接并打开终端" : "连接", icon: "plug", hint: "双击", disabled: state.connecting.has(p.id), on: () => void connectProfile(p.id, { openTerminal: true }) },
    "-",
    { label: "编辑服务器…", icon: "pencil", on: () => openProfileModal(p) },
    { label: "复制 SSH 命令", icon: "copy", hint: sshCommand(p), on: () => copyText(sshCommand(p)) },
    "-",
    { label: "忘记主机指纹", icon: "shield", on: () => void forgetHostKey(p) },
    { label: "删除服务器…", icon: "trash", danger: true, on: () => void deleteProfileFlow(p) },
  ], at);
}
function localFileMenu(e: LocalEntry, at: { x: number; y: number } | HTMLElement) {
  const p = activeProfile();
  const live = p !== null && isConnected(p.id);
  const dir = isDirEntry(e);
  const multi = state.localSel.has(e.name) && state.localSel.size > 1;
  const cnt = multi ? state.localSel.size : 1;
  openMenu([
    { label: multi ? `上传选中 ${cnt} 项到远程` : "上传到右侧远程目录", icon: "upload", disabled: !live, hint: live ? state.cwd : "未连接", on: () => void localFileAction("upload", e) },
    !multi && dir ? { label: "进入目录", icon: "folderOpen", hint: "Enter", on: () => void openLocalEntry(e) } : null,
    "-",
    !multi ? { label: "重命名", icon: "pencil", hint: "F2", on: () => void localFileAction("rename", e) } : null,
    { label: "复制本地路径", icon: "copy", on: () => copyText(joinLocal(state.localCwd, e.name)) },
    "-",
    { label: multi ? `删除选中 ${cnt} 项` : dir ? "删除文件夹" : "删除", icon: "trash", danger: true, hint: "Del", on: () => void localFileAction("delete", e) },
  ], at);
}
function localListMenu(at: { x: number; y: number } | HTMLElement) {
  openMenu([
    { label: "刷新", icon: "refresh", hint: "F5", on: () => void refreshLocalFiles() },
    "-",
    { label: "新建文件夹", icon: "folderPlus", on: () => void createLocalNew("dir") },
    { label: "新建文件", icon: "filePlus", on: () => void createLocalNew("file") },
    { label: "全选", icon: "check", hint: "Ctrl+A", on: () => selectAllRows("local") },
    "-",
    { label: state.localShowHidden ? "隐藏隐藏文件" : "显示隐藏文件", icon: state.localShowHidden ? "eyeOff" : "eye", on: () => { state.localShowHidden = !state.localShowHidden; renderLocalFiles(); renderLocalTree(); persistLayoutDebounced(); } },
  ], at);
}
function fileMenu(e: FileEntry, at: { x: number; y: number } | HTMLElement) {
  const p = activeProfile(); if (!p || !isConnected(p.id)) return;
  const dir = isDirEntry(e);
  const multi = state.remoteSel.has(e.name) && state.remoteSel.size > 1;
  const cnt = multi ? state.remoteSel.size : 1;
  openMenu([
    !multi && dir ? { label: "进入目录", icon: "folderOpen", hint: "Enter", on: () => void openEntry(e) } : null,
    { label: multi ? `下载选中 ${cnt} 项到本地` : "下载到左侧本地目录", icon: "download", hint: state.localCwd ? localBaseName(state.localCwd) : "", on: () => void fileAction("downloadLocal", e) },
    !multi && !dir ? { label: "浏览器另存为下载", icon: "download", on: () => void startDownload(e) } : null,
    !multi && !dir && e.type === "file" && canPreview(e) ? { label: "预览（tail 查看）", icon: "scrollText", on: () => void tailInTerminal(e) } : null,
    !multi && !dir && e.type === "file" && /\.(log|out)$/i.test(e.name) ? { label: "tail -f 跟踪日志", icon: "terminal", on: () => void tailInTerminal(e, true) } : null,
    "-",
    !multi ? { label: "重命名", icon: "pencil", hint: "F2", on: () => void fileAction("rename", e) } : null,
    !multi ? { label: "修改权限", icon: "key", on: () => openPermModal(e) } : null,
    { label: "复制远程路径", icon: "copy", on: () => copyText(joinPath(state.cwd, e.name)) },
    "-",
    { label: multi ? `删除选中 ${cnt} 项` : dir ? "删除文件夹" : "删除", icon: "trash", danger: true, hint: "Del", on: () => void fileAction("delete", e) },
  ], at);
}
const toggleHidden = () => { state.showHidden = !state.showHidden; renderFiles(); persistLayoutDebounced(); };
const sortItems = (): Array<MenuRow> => [
  ...(["name", "size", "type", "mtime"] as SortKey[]).map((k) => ({ label: `按${SORT_LABEL[k]}排序`, checked: state.sort.key === k, on: () => setSort(k, state.sort.desc) })),
  { label: state.sort.desc ? "切换为升序" : "切换为降序", icon: "sort", on: () => setSort(state.sort.key, !state.sort.desc) },
];
function fileListMenu(at: { x: number; y: number } | HTMLElement) {
  const p = activeProfile(); if (!p || !isConnected(p.id)) return;
  openMenu([
    { label: "刷新", icon: "refresh", hint: "F5", on: () => void refreshFiles() },
    "-",
    { label: "上传文件到此目录…", icon: "upload", on: () => void pickAndUpload(false) },
    { label: "上传文件夹到此目录…", icon: "folderOpen", on: () => void pickAndUpload(true) },
    { label: "新建文件夹", icon: "folderPlus", on: () => void createNew("dir") },
    { label: "新建文件", icon: "filePlus", on: () => void createNew("file") },
    { label: "全选", icon: "check", hint: "Ctrl+A", on: () => selectAllRows("remote") },
    { label: "在终端中打开此目录", icon: "login", on: () => void cdInTerminal(state.cwd) },
    "-",
    { label: state.showHidden ? "隐藏隐藏文件" : "显示隐藏文件", icon: state.showHidden ? "eyeOff" : "eye", on: toggleHidden },
    "-",
    ...sortItems(),
  ], at);
}

/* ── Event delegation ── */
let internalDrag: { side: "local" | "remote"; paths: string[] } | null = null;
function bindStatic() {
  /* Mouse back / forward buttons browse local or remote file pane history. */
  document.addEventListener("mousedown", (e) => {
    if (e.button === 3 || e.button === 4) {
      const target = e.target as HTMLElement;
      if (target.closest?.("#localPane")) { e.preventDefault(); if (e.button === 3) void goLocalBack(); else void goLocalForward(); }
      else if (target.closest?.("#fileCol")) { e.preventDefault(); if (e.button === 3) void goBack(); else void goForward(); }
    }
  });
  document.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest(".ctx-menu")) return;
    const close = t.closest("[data-close]"); if (close) { closeModal(close.closest(".modal-backdrop")!.id); return; }
    const srv = t.closest<HTMLElement>("[data-srv]");
    if (srv) {
      const id = srv.dataset.srv!;
      const act = t.closest<HTMLElement>("[data-act]");
      if (act) { const p = profileById(id); if (p) void onServerAction(act.dataset.act!, p); return; }
      void onServerClick(id);
      return;
    }
    if (t.closest("#tabFiles")) { setView("files"); return; }
    const mside = t.closest<HTMLElement>("[data-mside]");
    if (mside) {
      const s = mside.dataset.mside!;
      $("#filesView")!.dataset.narrowSide = s;
      $$("#dualMobileBar .dm-tab").forEach((b) => b.classList.toggle("active", b === mside));
      return;
    }
    const tabx = t.closest<HTMLElement>("[data-tabx]"); if (tabx) { e.stopPropagation(); void closeTab(tabx.dataset.tabx!); return; }
    const tab = t.closest<HTMLElement>("[data-tab]"); if (tab) { setActiveTab(tab.dataset.tab!); return; }
    const docktab = t.closest<HTMLElement>("[data-docktab]"); if (docktab) { setDock(docktab.dataset.docktab as "none"); return; }
    if (t.closest("[data-dockswap]")) { setDock(state.dock === "xfer" ? "hist" : "xfer"); return; }
    /* Directory tree clicks */
    const ltw = t.closest<HTMLElement>("[data-ltwisty]");
    if (ltw) { e.stopPropagation(); void toggleLocalTreeNode(ltw.dataset.ltwisty!); return; }
    const ltr = t.closest<HTMLElement>("[data-ltree]");
    if (ltr) { goLocalPath(ltr.dataset.ltree!); return; }
    const rtw = t.closest<HTMLElement>("[data-rtwisty]");
    if (rtw) { e.stopPropagation(); void toggleRemoteTreeNode(rtw.dataset.rtwisty!); return; }
    const rtr = t.closest<HTMLElement>("[data-rtree]");
    if (rtr) { goPath(rtr.dataset.rtree!); return; }
    /* Path crumbs */
    if (t.closest("#localPathCrumb")) {
      if (state.localPathEditing) return;
      const more = t.closest<HTMLElement>("[data-lmore]"), seg = t.closest<HTMLElement>(".seg[data-lnav]");
      if (more) {
        const segs = localSplitAncestors(state.localCwd);
        openMenu(segs.map((s) => ({ label: s.path, on: () => goLocalPath(s.path) })), more);
      } else if (seg) { if (!sameLocalPath(seg.dataset.lnav!, state.localCwd)) goLocalPath(seg.dataset.lnav!); }
      else beginLocalPathEdit();
      return;
    }
    if (t.closest("#pathCrumb")) {
      if (state.pathEditing) return;
      const more = t.closest<HTMLElement>("[data-more]"), seg = t.closest<HTMLElement>(".seg[data-nav]");
      if (more) {
        const parts = state.cwd.split("/").filter(Boolean);
        openMenu(parts.map((_, i) => ({ label: "/" + parts.slice(0, i + 1).join("/"), on: () => goPath("/" + parts.slice(0, i + 1).join("/")) })), more);
      } else if (seg) { if (seg.dataset.nav !== state.cwd) goPath(seg.dataset.nav!); }
      else beginPathEdit();
      return;
    }
    /* Sort column headers */
    const lsort = t.closest<HTMLElement>("[data-lsort]");
    if (lsort) { setLocalSort(lsort.dataset.lsort as SortKey); return; }
    const rsort = t.closest<HTMLElement>("[data-rsort]");
    if (rsort) {
      const k = rsort.dataset.rsort as SortKey;
      setSort(k, state.sort.key === k ? !state.sort.desc : false);
      return;
    }
    /* File rows (local & remote, multi-select) */
    const fr = t.closest<HTMLElement>(".file-row");
    if (fr) {
      if (fr.dataset.parent === "1") return;
      const side = (fr.dataset.side as "local" | "remote") || "remote";
      const name = fr.dataset.name;
      if (!name) return;
      selectFileRow(side, name, e as MouseEvent);
      return;
    }
    const hf = t.closest<HTMLElement>("[data-hfilter]"); if (hf) { state.hfilter = hf.dataset.hfilter as typeof state.hfilter; renderHist(); scheduleUiSave(); return; }
    if (t.closest("#histClear")) { void (async () => { if (await askConfirm("清空审计历史", "所有命令记录（含 AI 调用）将被删除。", { danger: true, okLabel: "清空" })) { await req("history.clear").catch(() => undefined); await loadHistory(); } })(); return; }
    const ha = t.closest<HTMLElement>("[data-hact]"); if (ha) { const rows = state.hist.filter((h) => (state.hfilter === "all" || h.source === state.hfilter) && (!state.histQuery.trim() || h.cmd.toLowerCase().includes(state.histQuery.trim().toLowerCase()))); const h = rows[Number(ha.dataset.hi)]; if (h) void onHistoryAction(ha.dataset.hact!, h); return; }
    const xf = t.closest<HTMLElement>("[data-xfilter]"); if (xf) { state.xferFilter = xf.dataset.xfilter as typeof state.xferFilter; if (xferListWrapEl) xferListWrapEl.scrollTop = 0; renderXfer({ forceList: true }); return; }
    if (t.closest("#btnXferRetryAll")) { retryAllFailed(); return; }
    if (t.closest("#btnXferClearDone")) { clearDoneTransfers(); return; }
    const xa = t.closest<HTMLElement>("[data-xact]"); if (xa) { const row = xa.closest<HTMLElement>("[data-xid]"); if (row) void onXferAction(xa.dataset.xact!, row.dataset.xid!); return; }
  });
  document.addEventListener("change", (e) => {
    const t = e.target as HTMLSelectElement | null;
    if (t?.id === "xferConcSel") {
      const v = Number(t.value);
      if ([2, 4, 6, 8, 12].includes(v)) {
        state.xferConcurrency = v;
        persistLayoutDebounced();
        void pumpDirectQueue();
        void pumpQueue();
        showToast(`传输并发已调整为 ${v}`, "ok");
      }
    }
  });
  document.addEventListener("dblclick", (e) => {
    const t = e.target as HTMLElement;
    const fr = t.closest<HTMLElement>(".file-row");
    if (fr) {
      const side = (fr.dataset.side as "local" | "remote") || "remote";
      if (fr.dataset.parent === "1") { if (side === "local") goLocalUp(); else goUp(); return; }
      const name = fr.dataset.name; if (!name) return;
      if (side === "local") {
        const entry = state.localEntries.find((x) => x.name === name);
        if (entry) void openLocalEntry(entry);
      } else {
        const entry = state.entries.find((x) => x.name === name);
        if (entry) void openEntry(entry);
      }
      return;
    }
    const srv = t.closest<HTMLElement>("[data-srv]");
    if (srv && !t.closest("[data-act]")) void connectProfile(srv.dataset.srv!, { openTerminal: true });
  });
  document.addEventListener("contextmenu", (e) => {
    const t = e.target as HTMLElement;
    if (anyModalOpen()) return;
    const fr = t.closest<HTMLElement>(".file-row");
    if (fr && fr.dataset.parent !== "1") {
      e.preventDefault();
      const side = (fr.dataset.side as "local" | "remote") || "remote";
      const name = fr.dataset.name!;
      if (side === "local") {
        const entry = state.localEntries.find((x) => x.name === name); if (!entry) return;
        if (!state.localSel.has(name)) selectFileRow("local", name, {});
        localFileMenu(entry, { x: e.clientX, y: e.clientY });
      } else {
        const entry = state.entries.find((x) => x.name === name); if (!entry) return;
        if (!state.remoteSel.has(name)) selectFileRow("remote", name, {});
        fileMenu(entry, { x: e.clientX, y: e.clientY });
      }
      return;
    }
    if (t.closest("#localFileList")) { e.preventDefault(); localListMenu({ x: e.clientX, y: e.clientY }); return; }
    if (t.closest("#fileList")) { e.preventDefault(); fileListMenu({ x: e.clientX, y: e.clientY }); return; }
    const srv = t.closest<HTMLElement>("[data-srv]");
    if (srv && !t.closest("[data-act]")) {
      e.preventDefault();
      const p = profileById(srv.dataset.srv!); if (!p) return;
      void selectServer(p.id).then(() => serverMenu(p, srv.classList.contains("nav-item") ? srv : { x: e.clientX, y: e.clientY }));
    }
  });
  $$(".modal-backdrop").forEach((b) => b.addEventListener("mousedown", (ev) => {
    if (ev.target === b && ev.detail < 2 && b.id !== "dangerModal" && b.id !== "hostKeyChangedModal" && b.id !== "kbdModal") {
      if (b.id === "conflictModal") $("#cfCancel")!.click();
      else b.classList.remove("open");
    }
  }));
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      const open = $$(".modal-backdrop.open").pop();
      if (open) { if (open.id === "dangerModal") { $("#dgCancel")!.click(); } else if (open.id === "kbdModal") { void answerKbd(true); } else if (open.id === "conflictModal") { $("#cfCancel")!.click(); } else open.classList.remove("open"); return; }
      if ($("#termSearch")!.classList.contains("open")) { closeSearch(); return; }
      if (state.localQuery && document.activeElement?.id === "localFileSearch") { state.localQuery = ""; ($<HTMLInputElement>("#localFileSearch"))!.value = ""; renderLocalFiles(); return; }
      if (state.fileQuery) { state.fileQuery = ""; ($<HTMLInputElement>("#fileSearch"))!.value = ""; renderFiles(); return; }
      return;
    }
    const inTerm = (ev.target as HTMLElement)?.closest?.(".term-page");
    const inInput = /^(INPUT|TEXTAREA|SELECT)$/.test((ev.target as HTMLElement)?.tagName || "");
    if (ev.key === "Enter" && (ev.target as HTMLElement)?.id === "histSearch") { ev.preventDefault(); return; }
    if (ev.key === "Enter" && (ev.target as HTMLElement)?.id === "termSearchInput") { ev.preventDefault(); searchNext(ev.shiftKey ? -1 : 1); return; }
    const ctrl = ev.ctrlKey || ev.metaKey;
    if (ctrl && !inTerm && !inInput && !anyModalOpen()) {
      const k = ev.key.toLowerCase();
      if (ev.shiftKey && k === "t") { ev.preventDefault(); void openNewTab(); return; }
      if (ev.key === "Tab") { if (state.tabs.length > 1) { ev.preventDefault(); cycleTab(ev.shiftKey ? -1 : 1); } return; }
      if (ev.shiftKey && k === "w") { if (state.activeTabId) { ev.preventDefault(); void closeTab(state.activeTabId); } return; }
      if (!ev.shiftKey && k === "f") { if (state.view === "term" && state.activeTabId) { ev.preventDefault(); openSearch(); } return; }
    }
  });
  /* Local file list keyboard */
  $("#localFileList")?.addEventListener("keydown", (e) => {
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "a") { e.preventDefault(); selectAllRows("local"); return; }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "l") { e.preventDefault(); beginLocalPathEdit(); return; }
    if ((k === "ArrowUp" || k === "ArrowLeft") && e.altKey) { e.preventDefault(); if (k === "ArrowUp") goLocalUp(); else void goLocalBack(); return; }
    if (k === "ArrowRight" && e.altKey) { e.preventDefault(); void goLocalForward(); return; }
    if (k === "ArrowDown" || k === "ArrowUp") { e.preventDefault(); moveSel(k === "ArrowDown" ? 1 : -1, e.shiftKey, "local"); return; }
    const picked = selectedLocalEntries();
    const first = picked[0] || null;
    if (k === "Enter" && first) { e.preventDefault(); if (picked.length > 1) void enqueueLocalUploads(picked.map((x) => joinLocal(state.localCwd, x.name))); else void openLocalEntry(first); return; }
    if (k === "Backspace") { e.preventDefault(); goLocalUp(); return; }
    if (k === "F5") { e.preventDefault(); void refreshLocalFiles(); return; }
    if (k === "F2" && first) { e.preventDefault(); void localFileAction("rename", first); return; }
    if (k === "Delete" && picked.length) { e.preventDefault(); void deleteLocalEntries(picked); return; }
  });
  /* Remote file list keyboard */
  $("#fileList")!.addEventListener("keydown", (e) => {
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "a") { e.preventDefault(); selectAllRows("remote"); return; }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "l") { e.preventDefault(); beginPathEdit(); return; }
    if ((k === "ArrowUp" || k === "ArrowLeft") && e.altKey) { e.preventDefault(); if (k === "ArrowUp") goUp(); else void goBack(); return; }
    if (k === "ArrowRight" && e.altKey) { e.preventDefault(); void goForward(); return; }
    if (k === "ArrowDown" || k === "ArrowUp") { e.preventDefault(); moveSel(k === "ArrowDown" ? 1 : -1, e.shiftKey, "remote"); return; }
    const picked = selectedRemoteEntries();
    const entry = selectedEntry() || picked[0] || null;
    if (k === "Enter" && entry) { e.preventDefault(); if (picked.length > 1) void enqueueLocalDownloads(picked.map((x) => joinPath(state.cwd, x.name))); else void openEntry(entry); return; }
    if (k === "Backspace") { e.preventDefault(); goUp(); return; }
    if (k === "F5") { e.preventDefault(); void refreshFiles(); return; }
    if (k === "F2" && entry) { e.preventDefault(); void fileAction("rename", entry); return; }
    if (k === "Delete" && picked.length) { e.preventDefault(); void deleteRemoteEntries(picked); return; }
    if (k === "ContextMenu" || (k === "F10" && e.shiftKey)) { e.preventDefault(); if (entry) fileMenu(entry, $<HTMLElement>(".file-row.selected", $("#fileList")!)!); else fileListMenu($<HTMLElement>("#fileList")!); return; }
  });
  /* Server list keyboard */
  $("#srvList")!.addEventListener("keydown", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".nav-item"); if (!row) return;
    const rows = $$(".nav-item");
    const k = e.key;
    if (k === "ArrowDown" || k === "ArrowUp") {
      e.preventDefault();
      const next = rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(row) + (k === "ArrowDown" ? 1 : -1)))] || row;
      next.focus(); void selectServer(next.dataset.srv!);
      return;
    }
    const p = profileById(row.dataset.srv!); if (!p) return;
    if (k === " " || k === "ArrowRight") { e.preventDefault(); void selectServer(p.id); return; }
    if (k === "Enter") { e.preventDefault(); void connectProfile(p.id, { openTerminal: true }); return; }
    if (k === "ContextMenu" || (k === "F10" && e.shiftKey)) { e.preventDefault(); void selectServer(p.id).then(() => serverMenu(p, row)); return; }
    if (k === "F2") { e.preventDefault(); openProfileModal(p); return; }
    if (k === "Delete") { e.preventDefault(); void deleteProfileFlow(p); return; }
  });
  /* Local pane controls */
  $("#localFileSearch")?.addEventListener("input", (e) => { state.localQuery = (e.target as HTMLInputElement).value; renderLocalFiles(); });
  $("#btnLocalSearchClear")?.addEventListener("click", () => { state.localQuery = ""; const inp = $<HTMLInputElement>("#localFileSearch"); if (inp) inp.value = ""; renderLocalFiles(); });
  $("#localDriveSel")?.addEventListener("change", (e) => { const d = (e.target as HTMLSelectElement).value; if (d) goLocalPath(d); });
  $("#btnLocalBack")?.addEventListener("click", () => void goLocalBack());
  $("#btnLocalForward")?.addEventListener("click", () => void goLocalForward());
  $("#btnLocalUp")?.addEventListener("click", goLocalUp);
  $("#btnLocalRefresh")?.addEventListener("click", () => void refreshLocalFiles());
  $("#btnLocalHome")?.addEventListener("click", goLocalHome);
  $("#btnLocalTreeToggle")?.addEventListener("click", () => { state.localTreeOpen = !state.localTreeOpen; renderLocalFiles(); persistLayoutDebounced(); });
  $("#btnLocalHidden")?.addEventListener("click", () => { state.localShowHidden = !state.localShowHidden; renderLocalFiles(); renderLocalTree(); persistLayoutDebounced(); });
  $("#btnLocalNewDir")?.addEventListener("click", () => void createLocalNew("dir"));
  $("#btnLocalNewFile")?.addEventListener("click", () => void createLocalNew("file"));
  $("#btnLocalUpload")?.addEventListener("click", () => {
    const picked = selectedLocalEntries();
    if (!picked.length) { showToast("请先在左侧选择要上传的文件或文件夹", "warn"); return; }
    void enqueueLocalUploads(picked.map((x) => joinLocal(state.localCwd, x.name)));
  });
  /* Remote pane controls */
  $("#fileSearch")?.addEventListener("input", (e) => { state.fileQuery = (e.target as HTMLInputElement).value; renderFiles(); scheduleUiSave(); });
  $("#btnFileSearchClear")?.addEventListener("click", () => { state.fileQuery = ""; const inp = $<HTMLInputElement>("#fileSearch"); if (inp) inp.value = ""; renderFiles(); scheduleUiSave(); });
  $("#dockHist")?.addEventListener("input", (e) => { const inp = e.target as HTMLInputElement; if (inp.id !== "histSearch") return; state.histQuery = inp.value; const pos = inp.selectionStart; renderHist(); const next = $<HTMLInputElement>("#histSearch"); if (next) { next.focus(); next.setSelectionRange(pos, pos); } scheduleUiSave(); });
  ["#srvList", "#fileList", "#dockHist"].forEach((sel) => {
    $(sel)?.addEventListener("scroll", () => scheduleUiSave(), { passive: true });
  });
  $("#btnHidden")?.addEventListener("click", toggleHidden);
  $("#btnUp")?.addEventListener("click", goUp);
  $("#btnHome")?.addEventListener("click", goHome);
  $("#btnBack")?.addEventListener("click", () => void goBack());
  $("#btnForward")?.addEventListener("click", () => void goForward());
  $("#btnRefresh")?.addEventListener("click", () => void refreshFiles());
  $("#btnRemoteTreeToggle")?.addEventListener("click", () => { state.remoteTreeOpen = !state.remoteTreeOpen; renderFiles(); persistLayoutDebounced(); });
  $("#btnRemoteDownload")?.addEventListener("click", () => {
    const picked = selectedRemoteEntries();
    if (!picked.length) { showToast("请先在右侧选择要下载的文件或文件夹", "warn"); return; }
    void enqueueLocalDownloads(picked.map((x) => joinPath(state.cwd, x.name)));
  });
  $("#fileSort")?.addEventListener("click", () => { if (isConnected(state.activeProfileId)) openMenu(sortItems(), $<HTMLButtonElement>("#fileSort")!); });
  $("#btnNewDir")?.addEventListener("click", () => void createNew("dir"));
  $("#btnNewFile")?.addEventListener("click", () => void createNew("file"));
  $("#btnUpload")?.addEventListener("click", () => void pickAndUpload(false));
  $("#btnUploadDir")?.addEventListener("click", () => void pickAndUpload(true));
  $("#btnCdHere")?.addEventListener("click", () => void cdInTerminal(state.cwd));
  $("#btnNewServer")?.addEventListener("click", () => openProfileModal());
  $("#btnEmptyNew")?.addEventListener("click", () => openProfileModal());
  $("#btnEmptyImport")!.addEventListener("click", () => showToast("~/.ssh/config 导入将在 v1.1 提供", "warn"));
  $("#btnFilesToggle")!.addEventListener("click", toggleFilesPane);
  $("#btnNewTerm")!.addEventListener("click", () => void openNewTab());
  $("#btnNewTerm2")!.addEventListener("click", () => void openNewTab());
  const connectActive = () => { if (state.activeProfileId) void connectProfile(state.activeProfileId, { openTerminal: true }); };
  $("#btnConnect")!.addEventListener("click", connectActive);
  $("#btnConnectNow")!.addEventListener("click", connectActive);
  $("#btnDisconnect")!.addEventListener("click", () => { if (state.activeProfileId) void disconnectProfile(state.activeProfileId); });
  $("#btnSettings")!.addEventListener("click", () => { const p = activeProfile(); if (p) openProfileModal(p); });
  $("#btnEditPolicy")!.addEventListener("click", () => { const p = activeProfile(); if (p) openProfileModal(p); });
  $("#btnMenu")!.addEventListener("click", () => { const p = activeProfile(); if (p) serverMenu(p, $<HTMLButtonElement>("#btnMenu")!); });
  $("#srvPicker")!.addEventListener("click", () => openModal("pickerModal"));
  $("#tabXfer")!.addEventListener("click", () => setDock(state.dock === "xfer" ? "none" : "xfer"));
  $("#tabHist")!.addEventListener("click", () => setDock(state.dock === "hist" ? "none" : "hist"));
  $("#tabAi")!.addEventListener("click", () => { state.hfilter = "ai"; setDock("hist"); });
  $("#btnHkTrust")!.addEventListener("click", () => void trustHostKey());
  $("#btnHkcTrust")!.addEventListener("click", () => void trustChangedHostKey());
  $("#btnKbdOk")!.addEventListener("click", () => void answerKbd(false));
  $("#btnKbdCancel")!.addEventListener("click", () => void answerKbd(true));
  $("#btnPfSave")!.addEventListener("click", () => void saveProfileAndConnect(true));
  $("#btnPfSaveOnly")!.addEventListener("click", () => void saveProfileAndConnect(false));
  $("#btnPfTest")!.addEventListener("click", () => void testProfileFromForm());
  $("#pfQuick")!.addEventListener("change", (e) => { if (!parseQuick((e.target as HTMLInputElement).value)) showToast("格式示例：root@47.98.12.34:22 或 ssh://user@host", "warn"); });
  $$("#pfEnv button").forEach((b) => b.addEventListener("click", () => { segSelect($("#pfEnv")!, b); applyEnvDefaults(b.dataset.env as Env, false); }));
  $$("#pfAiPolicy button").forEach((b) => b.addEventListener("click", () => segSelect($("#pfAiPolicy")!, b)));
  $$("#pfAuthTabs .auth-tab").forEach((b) => b.addEventListener("click", () => { $$("#pfAuthTabs .auth-tab").forEach((x) => x.classList.toggle("active", x === b)); const a = b.dataset.auth!; $$(".auth-pane").forEach((p) => p.classList.toggle("active", p.dataset.pane === a)); $("#pfPasswordRow")!.style.display = a === "password" || a === "kbd" ? "" : "none"; $("#pfPasswordLabel")!.textContent = a === "kbd" ? "密码（keyboard-interactive 自动应答）" : "密码"; }));
  $$('#profileModal input[name="pfKeySrc"]').forEach((r) => r.addEventListener("change", syncKeySourceCards));
  $$('#profileModal input[name="pfSave"]').forEach((r) => r.addEventListener("change", syncSaveCards));
  $("#conflictModal")!.addEventListener("change", (e) => { if ((e.target as HTMLElement).closest("#cfOptions")) $$("#cfOptions .radio-card").forEach((rc) => rc.classList.toggle("active", (rc.querySelector("input") as HTMLInputElement).checked)); });
  $("#btnTermSearchClose")?.addEventListener("click", () => { closeSearch(); scheduleUiSave(); });
  $("#termSearchInput")?.addEventListener("input", () => { searchNext(1); scheduleUiSave(); });

  /* Drag & drop: Local ↔ Remote internal transfers + external OS Explorer drop onto Remote */
  document.addEventListener("dragstart", (e) => {
    const fr = (e.target as HTMLElement)?.closest<HTMLElement>(".file-row[data-name]");
    if (!fr) return;
    const side = (fr.dataset.side as "local" | "remote") || "remote";
    const name = fr.dataset.name!;
    if (side === "local") {
      if (!state.localSel.has(name)) selectFileRow("local", name, {});
      internalDrag = { side: "local", paths: [...state.localSel].map((n) => joinLocal(state.localCwd, n)) };
    } else {
      if (!state.remoteSel.has(name)) selectFileRow("remote", name, {});
      internalDrag = { side: "remote", paths: [...state.remoteSel].map((n) => joinPath(state.cwd, n)) };
    }
    try { (e as DragEvent).dataTransfer?.setData("text/plain", internalDrag.paths.join("\n")); } catch { /* ignore */ }
  });
  document.addEventListener("dragend", () => {
    internalDrag = null;
    $("#fileCol")?.classList.remove("drop-open");
    $("#localPane")?.classList.remove("drop-open");
    $$(".drop-target").forEach((el) => el.classList.remove("drop-target"));
  });

  const remoteCol = $("#fileCol")!;
  let remoteDragDepth = 0;
  remoteCol.addEventListener("dragenter", (e) => {
    if (internalDrag?.side === "remote") return;
    e.preventDefault(); remoteDragDepth++; remoteCol.classList.add("drop-open");
  });
  remoteCol.addEventListener("dragover", (e) => {
    if (internalDrag?.side === "remote") return;
    e.preventDefault(); (e as DragEvent).dataTransfer!.dropEffect = "copy";
    $$("#fileCol .drop-target").forEach((el) => el.classList.remove("drop-target"));
    const targetDir = (e.target as HTMLElement).closest<HTMLElement>('.file-row.dir[data-name], .tree-row[data-rtree]');
    if (targetDir) targetDir.classList.add("drop-target");
  });
  remoteCol.addEventListener("dragleave", () => {
    if (internalDrag?.side === "remote") return;
    if (--remoteDragDepth <= 0) { remoteDragDepth = 0; remoteCol.classList.remove("drop-open"); $$("#fileCol .drop-target").forEach((el) => el.classList.remove("drop-target")); }
  });
  remoteCol.addEventListener("drop", (e) => {
    if (internalDrag?.side === "remote") return;
    e.preventDefault(); remoteDragDepth = 0; remoteCol.classList.remove("drop-open");
    const targetEl = (e.target as HTMLElement).closest<HTMLElement>('.file-row.dir[data-name], .tree-row[data-rtree]');
    $$("#fileCol .drop-target").forEach((el) => el.classList.remove("drop-target"));
    const targetDir = targetEl?.dataset.rtree || (targetEl?.dataset.name ? joinPath(state.cwd, targetEl.dataset.name) : state.cwd);
    if (internalDrag?.side === "local") {
      const paths = internalDrag.paths.slice();
      internalDrag = null;
      void enqueueLocalUploads(paths, targetDir);
      return;
    }
    const dt = (e as DragEvent).dataTransfer; if (!dt) return;
    void collectDropItems(dt).then((items) => enqueueUploads(items, targetDir));
  });

  const localCol = $("#localPane")!;
  let localDragDepth = 0;
  localCol.addEventListener("dragenter", (e) => {
    if (internalDrag?.side !== "remote") return;
    e.preventDefault(); localDragDepth++; localCol.classList.add("drop-open");
  });
  localCol.addEventListener("dragover", (e) => {
    if (internalDrag?.side !== "remote") return;
    e.preventDefault(); (e as DragEvent).dataTransfer!.dropEffect = "copy";
    $$("#localPane .drop-target").forEach((el) => el.classList.remove("drop-target"));
    const targetDir = (e.target as HTMLElement).closest<HTMLElement>('.file-row.dir[data-name], .tree-row[data-ltree]');
    if (targetDir) targetDir.classList.add("drop-target");
  });
  localCol.addEventListener("dragleave", () => {
    if (internalDrag?.side !== "remote") return;
    if (--localDragDepth <= 0) { localDragDepth = 0; localCol.classList.remove("drop-open"); $$("#localPane .drop-target").forEach((el) => el.classList.remove("drop-target")); }
  });
  localCol.addEventListener("drop", (e) => {
    if (internalDrag?.side !== "remote") return;
    e.preventDefault(); localDragDepth = 0; localCol.classList.remove("drop-open");
    const targetEl = (e.target as HTMLElement).closest<HTMLElement>('.file-row.dir[data-name], .tree-row[data-ltree]');
    $$("#localPane .drop-target").forEach((el) => el.classList.remove("drop-target"));
    const targetDir = targetEl?.dataset.ltree || (targetEl?.dataset.name ? joinLocal(state.localCwd, targetEl.dataset.name) : state.localCwd);
    const paths = internalDrag.paths.slice();
    internalDrag = null;
    void enqueueLocalDownloads(paths, targetDir);
  });

  window.addEventListener("resize", () => { computeLayout(); requestAnimationFrame(fitActive); });
  window.addEventListener("pagehide", flushUiState);
  window.addEventListener("beforeunload", flushUiState);
  window.addEventListener("blur", flushUiState);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushUiState(); });
}
async function onServerClick(id: string) {
  closeModal("pickerModal");
  if (!profileById(id)) return;
  await selectServer(id);
}
function onServerAction(act: string, p: Profile) {
  if (act === "connect") void connectProfile(p.id, { openTerminal: true });
  else if (act === "edit") openProfileModal(p);
  else if (act === "copy") copyText(sshCommand(p));
  else if (act === "del") void deleteProfileFlow(p);
}
async function onHistoryAction(act: string, h: HistoryEntry) {
  if (act === "copy") { copyText(h.cmd); return; }
  const p = profileById(h.profileId); if (!p) { showToast("该服务器已删除", "warn"); return; }
  if (act === "fill") {
    if (!isConnected(p.id)) { showToast(`请先连接 ${p.name}`, "warn"); return; }
    const tab = state.tabs.find((t) => t.profileId === p.id && t.status === "open" && !t.label) || (await openNewTab(p.id));
    if (tab?.streamId) { setActiveTab(tab.id); sendToTerm(tab, h.cmd); tab.term?.focus(); }
  } else if (act === "rollback") {
    const m = h.out.match(/backup (\S+)/);
    if (!m) return;
    if (!(await askConfirm("回滚文件", `将在终端中执行 <code>mv '${esc(m[1])}' '${esc(h.cmd.replace(/^write /, ""))}'</code> 以恢复写入前的备份。`, { danger: false, okLabel: "在终端执行回滚" }))) return;
    if (!isConnected(p.id)) { showToast(`请先连接 ${p.name}`, "warn"); return; }
    const tab = state.tabs.find((t) => t.profileId === p.id && t.status === "open" && !t.label) || (await openNewTab(p.id));
    if (tab?.streamId) { setActiveTab(tab.id); sendToTerm(tab, `mv -- ${shellQuote(m[1])} ${shellQuote(h.cmd.replace(/^write /, ""))}\n`); tab.term?.focus(); }
  }
}
async function onXferAction(act: string, id: string) {
  if (act === "clear") { removeTransfer(id); return; }
  if (act === "retry") { retryTransfer(id); return; }
  if (act === "resolve") {
    const t = state.transfers.get(id);
    const job = uploadJobByTid.get(id);
    const dj = directJobByTid.get(id);
    if (t && dj) {
      const choice = await askConflict({ localName: dj.localName, remotePath: dj.remotePath, localPath: dj.localPath, size: dj.size, kind: dj.kind }, t.conflict || { remoteSize: 0, remoteMtime: 0 });
      if (choice) {
        const r2 = await req<{ transferId?: string; finalPath?: string; skipped?: boolean }>("xfer.resolve", { transferId: id, choice }).catch(() => null);
        if (r2?.skipped) { dj.state = "skipped"; removeTransfer(id); return; }
        if (r2?.transferId) { directJobByTid.delete(id); state.transfers.delete(id); dj.transferId = r2.transferId; directJobByTid.set(r2.transferId, dj); dj.state = "active"; }
      }
      return;
    }
    if (t && job) {
      const choice = await askConflict({ localName: job.localName, remotePath: job.remotePath, size: job.size, kind: "upload" }, t.conflict || { remoteSize: 0, remoteMtime: 0 });
      if (choice) {
        const r2 = await req<{ transferId?: string; startAt?: number; finalPath?: string; skipped?: boolean }>("xfer.resolve", { transferId: id, choice }).catch(() => null);
        if (r2?.skipped) { job.state = "skipped"; removeTransfer(id); return; }
        if (r2?.transferId) { uploadJobByTid.delete(id); state.transfers.delete(id); job.transferId = r2.transferId; uploadJobByTid.set(r2.transferId, job); job.remotePath = r2.finalPath || job.remotePath; job.startAt = r2.startAt || 0; job.offset = job.startAt; job.seq = 0; job.ended = false; job.state = "active"; upsertTransfer({ transferId: r2.transferId, profileId: job.profileId, kind: "upload", localName: job.localName, remotePath: job.remotePath, total: job.size, done: job.offset, state: "active", speed: 0, error: "", startedAt: Date.now(), finishedAt: 0, note: job.note }); void pumpChunks(job); }
      }
    }
    return;
  }
  if (act === "cancel") {
    const dj = findDirectJob(id);
    if (dj) {
      dj.state = "cancelled";
      const qi = state.directQueue.indexOf(dj); if (qi >= 0) state.directQueue.splice(qi, 1);
      if (dj.transferId) {
        const w = directDoneWaiters.get(dj.transferId); if (w) { directDoneWaiters.delete(dj.transferId); w(); }
        await req("xfer.cancel", { transferId: dj.transferId }).catch(() => undefined);
        upsertTransfer({ transferId: dj.transferId, state: "cancelled", finishedAt: Date.now() });
      } else {
        recordBatchOutcome("cancelled");
        renderXfer({ forceList: true });
        maybeFinishBatch();
      }
      return;
    }
    const job = findUploadJob(id);
    if (job) {
      job.state = "cancelled";
      const qi = state.uploadQueue.indexOf(job); if (qi >= 0) state.uploadQueue.splice(qi, 1);
      if (job.transferId) {
        await req("xfer.cancel", { transferId: job.transferId }).catch(() => undefined);
        upsertTransfer({ transferId: job.transferId, state: "cancelled", finishedAt: Date.now() });
      } else {
        recordBatchOutcome("cancelled");
        renderXfer({ forceList: true });
        maybeFinishBatch();
      }
      return;
    }
    const t = state.transfers.get(id);
    if (t) { await req("xfer.cancel", { transferId: id }).catch(() => undefined); upsertTransfer({ transferId: id, state: "cancelled", finishedAt: Date.now() }); }
  }
}
function searchNext(dir: 1 | -1) {
  const tab = activeTab(); if (!tab?.search || !tab.term) return;
  const q = $<HTMLInputElement>("#termSearchInput")!.value;
  const res = q ? tab.search.findNext(q, { incremental: dir === 1 && q.length <= 3, caseSensitive: false }) : true;
  $("#termSearchResult")!.textContent = q ? (res ? "" : "无匹配") : "";
  if (!res && q && dir === 1) tab.search.findPrevious(q);
}

/* ── Init ── */
async function init() {
  bindStatic();
  initResizers();
  if (hasMcode()) {
    try {
      const ctx = await window.mcode.host.call<{ colorScheme?: "light" | "dark"; placement?: "sidebar" | "mainTab" }>("app.readContext");
      if (ctx?.colorScheme) document.documentElement.dataset.theme = ctx.colorScheme;
      if (ctx?.placement === "sidebar") state.placement = "sidebar";
      window.mcode.on("theme.changed", (payload: { colorScheme: "light" | "dark" }) => { document.documentElement.dataset.theme = payload.colorScheme; });
      window.mcode.on("worker.event", (msg: { event?: string; payload?: any }) => {
        const ev = msg?.event; const p = msg?.payload || {};
        try {
          if (ev === "ssh.hb") { post("ssh.hbAck", { t: p.t }); return; }
          if (ev === "ssh.sessionChanged") applySessionPayload(p);
          else if (ev === "ssh.hostKeyUnknown") onHostKeyUnknown(p);
          else if (ev === "ssh.hostKeyChanged") onHostKeyChanged(p);
          else if (ev === "auth.prompt") onAuthPrompt(p);
          else if (ev === "term.data") { const tab = tabForStream(String(p.streamId)); if (tab) writeTerm(tab, b64ToU8(String(p.b64 || ""))); }
          else if (ev === "term.exited") { const tab = tabForStream(String(p.streamId)); if (tab?.term) tab.term.write(`\r\n\x1b[90m[进程已退出：exit ${p.exitCode ?? 0}${p.signal ? " " + p.signal : ""}]\x1b[0m\r\n`); if (tab) tab.lastExit = `exit ${p.exitCode ?? 0}`; }
          else if (ev === "term.closed") { const tab = tabForStream(String(p.streamId)); if (tab) { streamToTab.delete(String(p.streamId)); tab.lastStreamId = String(p.streamId); tab.streamId = null; tab.status = "exited"; tab.lastExit = "会话已关闭"; renderTabs(); renderStatus(); persistTabs(); } }
          else if (ev === "xfer.ack") { const job = uploadJobByTid.get(String(p.transferId)); if (job) { job.unacked.delete(Number(p.seq)); void pumpChunks(job); } upsertTransfer({ transferId: String(p.transferId), done: Number(p.done) || 0 }); }
          else if (ev === "xfer.progress") upsertTransfer(p as TransferInfo);
          else if (ev === "xfer.chunk") { const d = state.downloads.get(String(p.transferId)); if (d) { d.parts.set(Number(p.seq), b64ToU8(String(p.b64 || ""))); post("xfer.ackDownload", { transferId: p.transferId, seq: p.seq }); upsertTransfer({ transferId: String(p.transferId), done: Number(p.done) || 0, total: Number(p.total) || 0, state: "active", kind: "download" }); } }
          else if (ev === "xfer.done" || ev === "xfer.failed" || ev === "xfer.cancelled") onTransferFinished(ev, p as TransferInfo);
          else if (ev === "ai.activity") onAiActivity(p);
          else if (ev === "history.changed") scheduleHistoryReload();
        } catch (err) { log("warn", `event ${ev} failed: ${String(err)}`); }
      });
      const all = await window.mcode.settings.get();
      if (all) {
        state.settings.confirmDangerousCommand = all.confirmDangerousCommand !== false;
        state.settings.aiDefaultPolicy = (String(all.aiDefaultPolicy) as "auto" | AiPolicy) || "auto";
        state.settings.aiMaskHost = all.aiMaskHost !== false;
        state.settings.scrollbackLines = Number(all.scrollbackLines) || 10000;
        state.settings.copyOnSelect = all.copyOnSelect === true;
        state.settings.keepaliveSec = Number(all.keepaliveSec) || 15;
        state.settings.maxDownloadMiB = Number(all.maxDownloadMiB) || 512;
      }
    } catch (err) { log("warn", `host init: ${String(err)}`); }
  }
  await refreshState(true);
  await restoreLayout();
  const uiSnap = readUiSnapshot();
  if (uiSnap) {
    if (uiSnap.hfilter === "all" || uiSnap.hfilter === "user" || uiSnap.hfilter === "ai") state.hfilter = uiSnap.hfilter;
    if (typeof uiSnap.histQuery === "string") state.histQuery = uiSnap.histQuery;
    if (uiSnap.view === "files" || uiSnap.view === "term") {
      state.view = uiSnap.view;
      document.documentElement.dataset.view = uiSnap.view;
    }
    if (uiSnap.fileStates && typeof uiSnap.fileStates === "object") {
      const sameBoot = Boolean(uiSnap.bootId && uiSnap.bootId === state.bootId);
      for (const [pid, fs] of Object.entries(uiSnap.fileStates)) {
        if (!fs || typeof fs !== "object") continue;
        state.fileStates[pid] = {
          cwd: typeof fs.cwd === "string" ? fs.cwd : "",
          localCwd: typeof fs.localCwd === "string" ? fs.localCwd : undefined,
          sel: sameBoot && typeof fs.sel === "string" ? fs.sel : null,
          fileQuery: sameBoot && typeof fs.fileQuery === "string" ? fs.fileQuery : "",
          navBack: sameBoot && Array.isArray(fs.navBack) ? fs.navBack.slice(-40) : [],
          navFwd: sameBoot && Array.isArray(fs.navFwd) ? fs.navFwd.slice(-40) : [],
          top: sameBoot && typeof fs.top === "number" ? fs.top : 0,
        };
      }
    }
  }
  await restoreTabs();
  const last = lsGet<{ id: string }>(KEY_ACTIVE);
  const target = profileById(uiSnap?.activeProfileId || last?.id || "") || state.profiles[0] || null;
  computeLayout();
  if (target) {
    await selectServer(target.id);
  } else {
    renderServers(); renderHeader(); renderTabs(); renderFiles(); renderStatus(); renderXfer(); refreshOverlay();
  }
  void ensureLocalLoaded();
  renderXfer();
  void loadHistory().then(() => {
    if (uiSnap?.scroll?.dockHist) {
      const dh = $("#dockHist"); if (dh) dh.scrollTop = uiSnap.scroll.dockHist;
    }
  });
  if (uiSnap && uiSnap.bootId && uiSnap.bootId === state.bootId) {
    if (uiSnap.termSearchOpen && activeTab()) {
      $("#termSearch")?.classList.add("open");
      const tsInp = $<HTMLInputElement>("#termSearchInput");
      if (tsInp) tsInp.value = uiSnap.termSearchQuery || "";
    }
    requestAnimationFrame(() => {
      if (uiSnap.scroll?.srvList) { const el = $("#srvList"); if (el) el.scrollTop = uiSnap.scroll.srvList; }
      if (uiSnap.scroll?.dockXfer && xferListWrapEl) { xferListWrapEl.scrollTop = uiSnap.scroll.dockXfer; renderXferViewport(); }
    });
  }
  state.uiRestoring = false;
  new ResizeObserver(() => computeLayout()).observe($("#appShell")!);
  window.setInterval(() => renderStatus(), 1000);
  window.setInterval(() => { if (hasMcode() && (state.sessions.size > 0 || state.tabs.length > 0)) void req("ping").catch(() => undefined); }, 30000);
}
void init();
