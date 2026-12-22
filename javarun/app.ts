/* =====================================================================
 * Mcode Java / Maven Workbench v1.1 — Clean Project-Centric UI (app.ts)
 * Left: User-added Projects ONLY | Right: Selected Project Ops + Logs
 * ===================================================================== */

interface MavenModule {
  id: string;
  rootDir: string;
  moduleDir: string;
  relPath: string;
  depth: number;
  artifactId: string;
  packaging: string;
  name: string;
  javaVersion: string;
  profiles: Array<{ id: string; activeByDefault: boolean }>;
  springProfiles: string[];
  profilePorts: Record<string, number>;
  detectedPort: number | null;
  appName: string;
  isSpringBoot: boolean;
  hasSpringBootPlugin: boolean;
  mainClasses: Array<{ className: string; simpleName: string; isSpringBoot: boolean }>;
  targetJars: Array<{ name: string; path: string; sizeBytes: number; mtimeMs: number }>;
}

interface MavenProject {
  id: string;
  name: string;
  artifactId: string;
  groupId: string;
  version: string;
  rootDir: string;
  javaVersion: string;
  hasWrapper: boolean;
  profiles: string[];
  modules: MavenModule[];
}

interface ServiceConfig {
  id: string;
  name: string;
  projectDir: string;
  moduleRel: string;
  mode: "spring-boot-run" | "jar";
  mainClass: string;
  jarPath: string;
  profile: string;
  port: number | null;
  javaHome: string;
  jvmArgs: string;
  programArgs: string;
  envVars: string;
  workDir: string;
  autoDetected?: boolean;
}

interface ProcSession {
  id: string;
  kind: "maven" | "service";
  serviceId: string | null;
  title: string;
  projectDir: string;
  moduleRel: string;
  commandDisplay: string;
  status: "starting" | "running" | "stopping" | "success" | "failed" | "stopped";
  pid: number | null;
  exitCode: number | null;
  startedAt: number;
  endedAt: number | null;
  durationMs: number;
  detectedPort: number | null;
  startedUrl: string | null;
  startupSeconds: number | null;
  buildResult: string | null;
  errorCount: number;
  lineCount: number;
  memMB: number | null;
}

interface LogLine {
  ts: number;
  stream: "stdout" | "stderr" | "meta";
  text: string;
}

interface FavoriteCmd {
  id: string;
  label: string;
  projectDir: string;
  moduleRel: string;
  goals: string;
  profiles: string[];
  skipTests: boolean;
  alsoMake: boolean;
  offline: boolean;
  updateSnapshots: boolean;
  extraArgs: string;
}

interface HistoryItem {
  id: string;
  kind: "maven" | "service";
  title: string;
  projectDir: string;
  moduleRel: string;
  command: string;
  status: string;
  exitCode: number | null;
  durationMs: number;
  errorCount: number;
  ts: number;
}

interface JdkInfo {
  home: string;
  version: string;
  label: string;
  isEnvDefault: boolean;
}

interface MavenInfo {
  ok: boolean;
  command: string;
  version?: string;
  mavenHome?: string;
  javaVersion?: string;
  platformEncoding?: string;
  error?: string;
}

const mcode = (window as unknown as {
  mcode: {
    host: { call: <T = any>(m: string, p?: Record<string, unknown>) => Promise<T> };
    plugin: { request: <T = any>(m: string, p?: unknown) => Promise<T> };
    on: (ev: string, cb: (p: any) => void) => { dispose: () => void };
  };
}).mcode;

const LAST_PROJ_KEY = "javarun.lastSelectedProjectDir";
const UI_STATE_KEY = "mcode.javarun.uiState.v1";

interface JavaRunUiSnapshot {
  v: 1;
  bootId: string;
  savedAt: number;
  selectedProjectDir: string;
  selectedModuleRel: string;
  selectedProfiles: string[];
  customGoalsDraft: string;
  flags: {
    skipTests: boolean;
    alsoMake: boolean;
    updateSnapshots: boolean;
    offline: boolean;
    parallel: boolean;
  };
  opsTab: "services" | "maven" | "history";
  sidebarTab: "projects" | "maven" | "services" | "console";
  consoleScopeAll: boolean;
  activeSessionId: string;
  logFilter: string;
  logErrorsOnly: boolean;
  logWrap: boolean;
  logAutoScroll: boolean;
  quickPortVal: string;
  sidebarW: string;
  consoleH: string;
  scroll: {
    projectList: number;
    opsScroll: number;
    consoleOutput: number;
  };
}

let uiRestoring = true;
let uiSaveTimer: number | null = null;
let workerBootId = "";

/* ── Global State ── */
const state = {
  placement: "mainTab" as "mainTab" | "sidebar",
  colorScheme: "dark" as "light" | "dark",
  settings: {} as Record<string, any>,
  projects: [] as MavenProject[],
  services: [] as ServiceConfig[],
  favorites: [] as FavoriteCmd[],
  customRoots: [] as string[],
  history: [] as HistoryItem[],
  sessions: [] as ProcSession[],
  jdks: [] as JdkInfo[],
  mavenInfo: { ok: false, command: "" } as MavenInfo,

  selectedProjectDir: "",
  selectedModuleRel: ".",
  selectedProfiles: [] as string[],
  customGoalsDraft: "",
  flags: {
    skipTests: true,
    alsoMake: true,
    updateSnapshots: false,
    offline: false,
    parallel: false,
  },

  opsTab: "services" as "services" | "maven" | "history",
  sidebarTab: "projects" as "projects" | "maven" | "services" | "console",

  consoleScopeAll: false,
  activeSessionId: "",
  sessionLogs: new Map<string, LogLine[]>(),
  logFilter: "",
  logErrorsOnly: false,
  logWrap: false,
  logAutoScroll: true,

  editingServiceId: "",
  lastCheckedPort: 8080,
};

const LIFECYCLE_GOALS = [
  { goal: "clean", primary: false },
  { goal: "validate", primary: false },
  { goal: "compile", primary: false },
  { goal: "test", primary: false },
  { goal: "package", primary: true },
  { goal: "verify", primary: false },
  { goal: "install", primary: true },
  { goal: "deploy", primary: false },
];

const COMBO_GOALS = [
  { label: "clean package", goals: ["clean", "package"] },
  { label: "clean install", goals: ["clean", "install"] },
  { label: "dependency:tree", goals: ["dependency:tree"] },
  { label: "spring-boot:run", goals: ["spring-boot:run"] },
  { label: "help:effective-pom", goals: ["help:effective-pom"] },
];

const ANSI_COLOR_MAP: Record<number, string> = {
  30: "#6b7280",
  31: "#f87171",
  32: "#34d399",
  33: "#fbbf24",
  34: "#60a5fa",
  35: "#c084fc",
  36: "#22d3ee",
  37: "#e5e7eb",
  90: "#9ca3af",
  91: "#fca5a5",
  92: "#6ee7b7",
  93: "#fde68a",
  94: "#93c5fd",
  95: "#d8b4fe",
  96: "#67e8f9",
  97: "#f9fafb",
};

/* ── Helpers ── */
function $(id: string): HTMLElement {
  return document.getElementById(id)!;
}

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sameDir(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase() ===
    b.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();
}

function stripAnsi(str: string): string {
  return str.replace(/\x1B\[[0-9;]*[A-Za-z]/g, "");
}

function renderAnsiHtml(raw: string): string {
  const re = /\x1B\[([0-9;]*)m/g;
  let out = "";
  let last = 0;
  let color = "";
  let bold = false;
  let spanOpen = false;
  let m: RegExpExecArray | null;

  const openSpan = () => {
    const styles: string[] = [];
    if (color) styles.push(`color:${color}`);
    if (bold) styles.push("font-weight:600");
    if (styles.length > 0) {
      out += `<span style="${styles.join(";")}">`;
      spanOpen = true;
    }
  };
  const closeSpan = () => {
    if (spanOpen) {
      out += "</span>";
      spanOpen = false;
    }
  };

  while ((m = re.exec(raw)) !== null) {
    if (m.index > last) out += esc(raw.slice(last, m.index));
    const codes = (m[1] || "0").split(";").map((n) => Number(n || 0));
    closeSpan();
    for (const code of codes) {
      if (code === 0) {
        color = "";
        bold = false;
      } else if (code === 1) {
        bold = true;
      } else if (code === 22) {
        bold = false;
      } else if (code === 39) {
        color = "";
      } else if (ANSI_COLOR_MAP[code]) {
        color = ANSI_COLOR_MAP[code];
      }
    }
    openSpan();
    last = re.lastIndex;
  }
  if (last < raw.length) out += esc(raw.slice(last));
  closeSpan();
  return out;
}

function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "-";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${min}m${String(rem).padStart(2, "0")}s`;
}

function fmtTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function toast(msg: string, tone: "info" | "ok" | "err" = "info"): void {
  const stack = $("toastStack");
  const el = document.createElement("div");
  el.className = `toast ${tone}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.25s";
    setTimeout(() => el.remove(), 260);
  }, 2600);
}

function isLiveStatus(status: string): boolean {
  return status === "starting" || status === "running" || status === "stopping";
}

function activeProject(): MavenProject | null {
  if (!state.selectedProjectDir) return null;
  return state.projects.find((p) => sameDir(p.rootDir, state.selectedProjectDir)) || null;
}

function projectServices(rootDir: string): ServiceConfig[] {
  return state.services.filter((s) => sameDir(s.projectDir, rootDir));
}

function projectFavorites(rootDir: string): FavoriteCmd[] {
  return state.favorites.filter((f) => !f.projectDir || sameDir(f.projectDir, rootDir));
}

function projectHistory(rootDir: string): HistoryItem[] {
  return state.history.filter((h) => sameDir(h.projectDir, rootDir));
}

function projectHasLiveSession(rootDir: string): boolean {
  return state.sessions.some((s) => sameDir(s.projectDir, rootDir) && isLiveStatus(s.status));
}

function activeSessionForService(serviceId: string): ProcSession | undefined {
  return state.sessions.find(
    (s) => s.kind === "service" && s.serviceId === serviceId && isLiveStatus(s.status),
  );
}

function visibleConsoleSessions(): ProcSession[] {
  const p = activeProject();
  if (state.consoleScopeAll || !p) return state.sessions;
  return state.sessions.filter((s) => sameDir(s.projectDir, p.rootDir));
}

function saveLastSelected(dir: string): void {
  try {
    if (dir) localStorage.setItem(LAST_PROJ_KEY, dir);
    else localStorage.removeItem(LAST_PROJ_KEY);
  } catch {
    // ignore storage errors
  }
}

function readLastSelected(): string {
  try {
    return localStorage.getItem(LAST_PROJ_KEY) || "";
  } catch {
    return "";
  }
}

function saveUiSnapshot(): void {
  if (uiRestoring) return;
  if (uiSaveTimer !== null) {
    window.clearTimeout(uiSaveTimer);
    uiSaveTimer = null;
  }
  const s = document.documentElement.style;
  const snap: JavaRunUiSnapshot = {
    v: 1,
    bootId: workerBootId,
    savedAt: Date.now(),
    selectedProjectDir: state.selectedProjectDir,
    selectedModuleRel: state.selectedModuleRel,
    selectedProfiles: [...state.selectedProfiles],
    customGoalsDraft: state.customGoalsDraft,
    flags: { ...state.flags },
    opsTab: state.opsTab,
    sidebarTab: state.sidebarTab,
    consoleScopeAll: state.consoleScopeAll,
    activeSessionId: state.activeSessionId,
    logFilter: state.logFilter,
    logErrorsOnly: state.logErrorsOnly,
    logWrap: state.logWrap,
    logAutoScroll: state.logAutoScroll,
    quickPortVal: (document.getElementById("quickPortInput") as HTMLInputElement | null)?.value || "",
    sidebarW: s.getPropertyValue("--sidebar-w") || "",
    consoleH: s.getPropertyValue("--console-h") || "",
    scroll: {
      projectList: document.getElementById("projectList")?.scrollTop || 0,
      opsScroll: document.getElementById("opsScroll")?.scrollTop || 0,
      consoleOutput: document.getElementById("consoleOutput")?.scrollTop || 0,
    },
  };
  try {
    localStorage.setItem(UI_STATE_KEY, JSON.stringify(snap));
  } catch {
    // ignore storage quota errors
  }
}

function scheduleUiSave(): void {
  if (uiRestoring) return;
  if (uiSaveTimer !== null) window.clearTimeout(uiSaveTimer);
  uiSaveTimer = window.setTimeout(() => {
    uiSaveTimer = null;
    saveUiSnapshot();
  }, 150);
}

function readUiSnapshot(): JavaRunUiSnapshot | null {
  try {
    const raw = localStorage.getItem(UI_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<JavaRunUiSnapshot>;
    if (!parsed || parsed.v !== 1) return null;
    return parsed as JavaRunUiSnapshot;
  } catch {
    return null;
  }
}

function ensureSelectionValid(): void {
  if (state.projects.length === 0) {
    state.selectedProjectDir = "";
    state.selectedModuleRel = ".";
    state.selectedProfiles = [];
    saveLastSelected("");
    return;
  }
  const existing = activeProject();
  if (!existing) {
    // Fallback to last remembered project or first manually added project
    const last = readLastSelected();
    const match = last ? state.projects.find((p) => sameDir(p.rootDir, last)) : null;
    const pick = match || state.projects[0];
    state.selectedProjectDir = pick.rootDir;
    state.selectedModuleRel = ".";
    state.selectedProfiles = [];
    saveLastSelected(pick.rootDir);
  } else if (!existing.modules.some((m) => m.relPath === state.selectedModuleRel)) {
    state.selectedModuleRel = ".";
  }
}

function applyThemeAndLayout(): void {
  document.documentElement.dataset.theme = state.colorScheme;
  document.documentElement.dataset.layout = state.placement;
  document.documentElement.dataset.stab = state.sidebarTab;
}

function updateSidebarTabActive(): void {
  document.querySelectorAll(".stab").forEach((el) => {
    el.classList.toggle("active", (el as HTMLElement).dataset.stab === state.sidebarTab);
  });
}

function updateOpsTabActive(): void {
  document.querySelectorAll(".opstab").forEach((el) => {
    el.classList.toggle("active", (el as HTMLElement).dataset.opstab === state.opsTab);
  });
}

/* ── Rendering ── */
function renderEnvBadges(): void {
  const el = $("envBadges");
  const pills: string[] = [];
  if (state.mavenInfo.ok) {
    pills.push(`<span class="env-pill ok" title="${esc(state.mavenInfo.mavenHome || "")}">Maven ${esc(state.mavenInfo.version || "")}</span>`);
  } else {
    pills.push(`<span class="env-pill warn" title="${esc(state.mavenInfo.error || "Maven not found")}">Maven 未就绪</span>`);
  }
  const defJdk = state.jdks.find((j) => j.isEnvDefault) || state.jdks[0];
  if (defJdk) {
    pills.push(`<span class="env-pill" title="${esc(defJdk.home)}">JDK ${esc(defJdk.version)}</span>`);
  }
  const runningCount = state.sessions.filter((s) => s.kind === "service" && isLiveStatus(s.status)).length;
  if (runningCount > 0) {
    pills.push(`<span class="env-pill ok">${runningCount} 服务运行中</span>`);
  }
  el.innerHTML = pills.join("");

  const p = activeProject();
  const svcs = p ? projectServices(p.rootDir) : [];
  const totalMem = state.sessions
    .filter((s) => isLiveStatus(s.status) && typeof s.memMB === "number" && (!p || sameDir(s.projectDir, p.rootDir)))
    .reduce((acc, s) => acc + (s.memMB || 0), 0);
  $("rssSummary").textContent = totalMem > 0 ? `当前内存 ${totalMem.toFixed(0)} MB` : "";

  $("projectCountMeta").textContent = String(state.projects.length);
  $("projSvcCount").textContent = String(svcs.length);
  $("stabProjCount").textContent = String(state.projects.length);
  $("stabSvcCount").textContent = String(svcs.length);
  $("stabLogCount").textContent = String(visibleConsoleSessions().length);
}

function renderProjectList(): void {
  const listEl = $("projectList");
  if (state.projects.length === 0) {
    listEl.innerHTML = `<div class="sidebar-empty">暂无项目<br/>点击上方「+ 添加」<br/>手动导入 Maven 项目目录</div>`;
    return;
  }
  listEl.innerHTML = state.projects
    .map((p) => {
      const isAct = sameDir(p.rootDir, state.selectedProjectDir);
      const isLive = projectHasLiveSession(p.rootDir);
      const svcsCount = projectServices(p.rootDir).length;
      const metaParts = [`${p.modules.length} 模块`];
      if (svcsCount > 0) metaParts.push(`${svcsCount} 服务`);
      if (p.javaVersion) metaParts.push(`Java ${p.javaVersion}`);
      return `
        <div class="proj-card ${isAct ? "active" : ""}" data-select-proj="${esc(p.rootDir)}" title="${esc(p.rootDir)}">
          <div class="proj-card-top">
            <div class="proj-card-name-wrap">
              <span class="dot ${isLive ? "running" : ""}"></span>
              <span class="proj-card-name">${esc(p.artifactId || p.name)}</span>
              ${p.hasWrapper ? `<span class="proj-badge">mvnw</span>` : ""}
            </div>
            <div class="proj-card-actions">
              <button class="mini-act" data-refresh-proj="${esc(p.rootDir)}" title="重新扫描该项目">↻</button>
              <button class="mini-act del" data-remove-proj="${esc(p.rootDir)}" title="从列表中移除">×</button>
            </div>
          </div>
          <div class="proj-card-meta">${metaParts.map(esc).join(" · ")}</div>
          <div class="proj-card-path">${esc(p.rootDir)}</div>
        </div>`;
    })
    .join("");
}

function renderProjectWorkspace(): void {
  const p = activeProject();
  const welcome = $("emptyWelcome");
  const ws = $("projectWorkspace");

  if (!p) {
    welcome.style.display = "flex";
    ws.style.display = "none";
    return;
  }
  welcome.style.display = "none";
  ws.style.display = "flex";

  // Header
  $("projHeader").innerHTML = `
    <div class="proj-header-left">
      <div class="proj-title-row">
        <h2 class="proj-title">${esc(p.name || p.artifactId)}</h2>
        ${p.groupId || p.version ? `<span class="proj-coords">${esc([p.groupId, p.artifactId, p.version].filter(Boolean).join(":"))}</span>` : ""}
        ${p.javaVersion ? `<span class="env-pill">Java ${esc(p.javaVersion)}</span>` : ""}
        ${p.hasWrapper ? `<span class="proj-badge">mvnw</span>` : ""}
      </div>
      <div class="proj-path-line" title="${esc(p.rootDir)}">${esc(p.rootDir)}</div>
    </div>
    <div class="proj-header-right">
      <button class="btn-ghost-sm" data-refresh-proj="${esc(p.rootDir)}" type="button" title="重新解析 pom.xml 与启动类">
        <svg class="ic-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
        <span>刷新项目</span>
      </button>
    </div>`;

  updateOpsTabActive();
  renderOpsBody(p);
}

function renderOpsBody(p: MavenProject): void {
  const body = $("opsScroll");
  const mode = state.placement === "sidebar" && (state.sidebarTab === "maven" || state.sidebarTab === "services")
    ? state.sidebarTab
    : state.opsTab;

  if (mode === "maven") {
    const showModules = p.modules.length > 1;
    const modChips = p.modules
      .map((m) => {
        const isAct = m.relPath === state.selectedModuleRel;
        const label = m.relPath === "." ? "全部 (root)" : m.artifactId;
        return `<button class="mod-chip ${isAct ? "active" : ""}" data-pick-mod="${esc(m.relPath)}" type="button" title="${esc(m.relPath)}">
          ${m.isSpringBoot ? `<span class="boot-dot" title="Spring Boot 模块"></span>` : ""}
          <span>${esc(label)}</span>
        </button>`;
      })
      .join("");

    const profileChips = p.profiles
      .map((prof) => {
        const act = state.selectedProfiles.includes(prof);
        return `<button class="flag-toggle profile ${act ? "active" : ""}" data-toggle-profile="${esc(prof)}" type="button">-P ${esc(prof)}</button>`;
      })
      .join("");

    const favs = projectFavorites(p.rootDir);
    const favHtml = favs.length > 0
      ? favs
          .map(
            (f) => `
              <span class="fav-chip">
                <button type="button" data-fav-run="${esc(f.id)}" title="${esc(f.goals)}">★ ${esc(f.label)}</button>
                <button class="fav-chip-del" type="button" data-fav-del="${esc(f.id)}" title="删除">×</button>
              </span>`,
          )
          .join("")
      : `<span class="field-hint">点击命令栏右侧星标可收藏常用组合命令</span>`;

    body.innerHTML = `
      <div class="maven-stack">
        ${
          showModules
            ? `<div class="ops-block">
                 <div class="block-label-row">
                   <span class="block-label">目标模块 (${p.modules.length})</span>
                   ${
                     state.selectedModuleRel !== "."
                       ? `<button class="flag-toggle ${state.flags.alsoMake ? "active" : ""}" data-toggle-flag="alsoMake" type="button" title="同时构建依赖的上游模块 (-am)">-am 联动上游</button>`
                       : ""
                   }
                 </div>
                 <div class="module-chips">${modChips}</div>
               </div>`
            : ""
        }

        <div class="ops-block">
          <div class="block-label-row"><span class="block-label">生命周期</span></div>
          <div class="goal-grid">
            ${LIFECYCLE_GOALS.map((g) => `<button class="goal-btn ${g.primary ? "primary" : ""}" data-run-goal="${g.goal}" type="button">${g.goal}</button>`).join("")}
          </div>
          <div class="goal-grid">
            ${COMBO_GOALS.map((c) => `<button class="goal-btn combo" data-run-combo="${esc(c.goals.join(" "))}" type="button">${esc(c.label)}</button>`).join("")}
          </div>
        </div>

        <div class="ops-block">
          <div class="block-label-row"><span class="block-label">构建参数</span></div>
          <div class="flags-row">
            <button class="flag-toggle ${state.flags.skipTests ? "active" : ""}" data-toggle-flag="skipTests" type="button">-DskipTests</button>
            <button class="flag-toggle ${state.flags.updateSnapshots ? "active" : ""}" data-toggle-flag="updateSnapshots" type="button">-U 强制更新</button>
            <button class="flag-toggle ${state.flags.offline ? "active" : ""}" data-toggle-flag="offline" type="button">-o 离线</button>
            <button class="flag-toggle ${state.flags.parallel ? "active" : ""}" data-toggle-flag="parallel" type="button">-T 1C 并行</button>
            ${profileChips ? `<span class="flag-divider"></span>${profileChips}` : ""}
          </div>
        </div>

        <div class="ops-block">
          <div class="block-label-row"><span class="block-label">自定义命令</span></div>
          <div class="maven-cmd-row">
            <span class="cmd-prefix">mvn</span>
            <input id="customGoalsInput" class="cmd-input" type="text" value="${esc(state.customGoalsDraft)}" placeholder="如 clean package -DskipTests 或 dependency:tree" />
            <button id="saveFavBtn" class="icon-btn" type="button" title="收藏当前命令">
              <svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
            </button>
            <button id="runCustomBtn" class="btn-primary-sm" type="button">
              <svg class="ic-xs" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
              <span>执行</span>
            </button>
          </div>
        </div>

        <div class="ops-block">
          <div class="block-label-row"><span class="block-label">项目收藏命令</span></div>
          <div class="fav-chips">${favHtml}</div>
        </div>
      </div>`;

    const input = document.getElementById("customGoalsInput") as HTMLInputElement | null;
    input?.addEventListener("input", () => {
      state.customGoalsDraft = input.value;
      scheduleUiSave();
    });
    input?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const raw = input.value.trim();
        if (raw) runMavenGoals(raw.split(/\s+/));
      }
    });
    document.getElementById("runCustomBtn")?.addEventListener("click", () => {
      const raw = input?.value.trim() || "";
      if (raw) runMavenGoals(raw.split(/\s+/));
    });
    document.getElementById("saveFavBtn")?.addEventListener("click", openFavModal);
    return;
  }

  if (mode === "services") {
    const svcs = projectServices(p.rootDir);
    const toolbar = `
      <div class="svc-toolbar">
        <span class="block-label">${p.artifactId || p.name} 的服务配置 (${svcs.length})</span>
        <button class="btn-primary-sm" id="newServiceBtn" type="button">+ 新建服务</button>
      </div>`;
    if (svcs.length === 0) {
      body.innerHTML = `${toolbar}
        <div class="empty-state">
          <div>该项目下暂无可启动服务配置。扫描 <code>@SpringBootApplication</code> 会自动添加，也可手动新增 JAR 或 Spring Boot 配置。</div>
        </div>`;
      document.getElementById("newServiceBtn")?.addEventListener("click", () => openServiceModal());
      return;
    }
    body.innerHTML = `${toolbar}<div class="svc-grid">${svcs
      .map((svc) => {
        const live = activeSessionForService(svc.id);
        const port = live?.detectedPort || svc.port;
        const statusText = live ? live.status : "stopped";
        const modeLabel = svc.mode === "jar" ? "java -jar" : "boot:run";
        return `
          <div class="svc-card ${live ? "is-running" : ""}">
            <div class="svc-card-head">
              <div class="svc-name-wrap">
                <span class="dot ${live ? live.status : ""}"></span>
                <span class="svc-name" title="${esc(svc.name)}">${esc(svc.name)}</span>
              </div>
              <span class="svc-mode">${modeLabel}</span>
            </div>
            <div class="svc-meta">
              <span>${statusText}</span>
              ${svc.moduleRel && svc.moduleRel !== "." ? `<span>${esc(svc.moduleRel)}</span>` : ""}
              ${svc.profile ? `<span>profile:${esc(svc.profile)}</span>` : ""}
              ${port ? `<span>:${port}</span>` : ""}
              ${live?.pid ? `<span>PID ${live.pid}</span>` : ""}
              ${live?.memMB ? `<span>${live.memMB.toFixed(0)}MB</span>` : ""}
              ${live?.startupSeconds ? `<span>${live.startupSeconds.toFixed(2)}s</span>` : ""}
            </div>
            ${live?.startedUrl ? `<div><span class="svc-url" data-open-url="${esc(live.startedUrl)}">↗ ${esc(live.startedUrl)}</span></div>` : ""}
            <div class="svc-actions">
              ${
                live
                  ? `<button class="svc-btn stop" data-svc-stop="${esc(svc.id)}" type="button">■ 停止</button>
                     <button class="svc-btn" data-svc-restart="${esc(svc.id)}" type="button">↻ 重启</button>
                     <button class="svc-btn" data-open-session="${esc(live.id)}" type="button">日志</button>`
                  : `<button class="svc-btn start" data-svc-start="${esc(svc.id)}" type="button">▶ 启动</button>`
              }
              ${port ? `<button class="svc-btn" data-check-port="${port}" type="button">查端口</button>` : ""}
              <button class="svc-btn" data-svc-edit="${esc(svc.id)}" type="button">配置</button>
            </div>
          </div>`;
      })
      .join("")}</div>`;
    document.getElementById("newServiceBtn")?.addEventListener("click", () => openServiceModal());
    return;
  }

  // History (scoped to active project)
  const hist = projectHistory(p.rootDir);
  if (hist.length === 0) {
    body.innerHTML = `<div class="empty-state">该项目暂无执行记录</div>`;
    return;
  }
  body.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;max-width:960px">
      <span class="block-label">最近执行 (${hist.length})</span>
      <button class="btn-ghost-sm" id="clearHistBtn" type="button">清空全部历史</button>
    </div>
    <div class="hist-list">
      ${hist
        .map(
          (h) => `
            <div class="hist-row">
              <span class="dot ${h.status}"></span>
              <span class="hist-cmd" title="${esc(h.command)}">${esc(h.command)}</span>
              <span class="hist-meta">${fmtDuration(h.durationMs)}</span>
              <span class="hist-meta">${fmtTime(h.ts)}</span>
              ${h.kind === "maven" ? `<button class="mini-act" data-hist-rerun="${esc(h.id)}" title="重新运行">▶</button>` : ""}
            </div>`,
        )
        .join("")}
    </div>`;
  document.getElementById("clearHistBtn")?.addEventListener("click", async () => {
    await mcode.plugin.request("history.clear");
    state.history = [];
    renderOpsBody(p);
  });
}

function renderConsoleTabs(): void {
  const scopeBtn = $("consoleScopeBtn");
  scopeBtn.textContent = state.consoleScopeAll ? "全部项目" : "仅当前项目";
  scopeBtn.classList.toggle("all", state.consoleScopeAll);

  const visible = visibleConsoleSessions();
  const tabsEl = $("consoleTabs");
  if (visible.length === 0) {
    tabsEl.innerHTML = `<span style="font-size:11px;color:var(--content-faint);padding:0 6px">${state.consoleScopeAll ? "控制台就绪" : "当前项目暂无运行日志"}</span>`;
    $("consoleStatusInfo").innerHTML = "";
    return;
  }
  if (!visible.some((s) => s.id === state.activeSessionId)) {
    state.activeSessionId = visible[0].id;
  }
  tabsEl.innerHTML = visible
    .map((s) => {
      const act = s.id === state.activeSessionId;
      const live = isLiveStatus(s.status);
      return `
        <button class="ctab ${act ? "active" : ""}" data-select-session="${esc(s.id)}" type="button" title="${esc(s.commandDisplay)}">
          <span class="dot ${s.status}"></span>
          <span>${esc(s.title)}</span>
          ${s.errorCount > 0 ? `<span class="ctab-err">${s.errorCount}</span>` : ""}
          ${!live ? `<span class="ctab-close" data-close-session="${esc(s.id)}" title="关闭标签">×</span>` : ""}
        </button>`;
    })
    .join("");

  const cur = visible.find((s) => s.id === state.activeSessionId);
  if (!cur) {
    $("consoleStatusInfo").innerHTML = "";
    return;
  }
  const live = isLiveStatus(cur.status);
  const parts: string[] = [`<span class="dot ${cur.status}"></span>`, `<span>${esc(cur.status)}</span>`];
  if (cur.pid) parts.push(`<span class="mono">PID ${cur.pid}</span>`);
  if (cur.memMB) parts.push(`<span class="mono">${cur.memMB.toFixed(0)}MB</span>`);
  if (!live && cur.durationMs) parts.push(`<span class="mono">${fmtDuration(cur.durationMs)}</span>`);
  if (cur.startedUrl) parts.push(`<span class="svc-url" data-open-url="${esc(cur.startedUrl)}">↗ ${esc(cur.startedUrl)}</span>`);
  if (live) parts.push(`<button class="chip-btn" style="color:var(--danger)" id="consoleStopBtn" type="button">■ 停止</button>`);
  $("consoleStatusInfo").innerHTML = parts.join("");
  document.getElementById("consoleStopBtn")?.addEventListener("click", () => {
    mcode.plugin.request("session.stop", { sessionId: cur.id });
  });
}

function makeLogRowEl(entry: LogLine): HTMLDivElement {
  const div = document.createElement("div");
  const plain = stripAnsi(entry.text);
  const isErr = /\b(?:ERROR|Exception|Caused by:|\[ERROR\]|BUILD FAILURE)\b/i.test(plain);
  const isOk = /BUILD SUCCESS|Started\s+[\w.$]+\s+in\s+[\d.]+\s+seconds/i.test(plain);
  div.className = `log-line ${entry.stream}${isErr ? " is-error" : ""}${isOk ? " is-success" : ""}`;
  div.innerHTML = renderAnsiHtml(entry.text) || " ";
  return div;
}

function matchesLogFilter(entry: LogLine): boolean {
  const plain = stripAnsi(entry.text);
  if (state.logErrorsOnly && !/\b(?:ERROR|Exception|Caused by:|\[ERROR\]|BUILD FAILURE)\b/i.test(plain)) {
    return false;
  }
  if (state.logFilter && !plain.toLowerCase().includes(state.logFilter.toLowerCase())) {
    return false;
  }
  return true;
}

function renderConsoleOutputFull(): void {
  const out = $("consoleOutput");
  out.classList.toggle("wrap", state.logWrap);
  const visible = visibleConsoleSessions();
  const curId = visible.some((s) => s.id === state.activeSessionId) ? state.activeSessionId : "";
  if (!curId) {
    out.innerHTML = `<div class="log-empty">在上方点击 Maven 命令或启动服务，实时日志将在这里显示</div>`;
    return;
  }
  const lines = state.sessionLogs.get(curId) || [];
  const filtered = lines.filter(matchesLogFilter);
  if (filtered.length === 0) {
    out.innerHTML = `<div class="log-empty">${lines.length === 0 ? "等待输出…" : "没有匹配的日志行"}</div>`;
    return;
  }
  const frag = document.createDocumentFragment();
  for (const line of filtered) frag.appendChild(makeLogRowEl(line));
  out.innerHTML = "";
  out.appendChild(frag);
  if (state.logAutoScroll) out.scrollTop = out.scrollHeight;
}

function appendConsoleLines(sessionId: string, lines: LogLine[]): void {
  let buf = state.sessionLogs.get(sessionId);
  if (!buf) {
    buf = [];
    state.sessionLogs.set(sessionId, buf);
  }
  buf.push(...lines);
  if (buf.length > 5000) buf.splice(0, buf.length - 5000);

  if (sessionId !== state.activeSessionId) return;
  const out = $("consoleOutput");
  const emptyEl = out.querySelector(".log-empty");
  const toShow = lines.filter(matchesLogFilter);
  if (toShow.length === 0) return;
  if (emptyEl) out.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (const l of toShow) frag.appendChild(makeLogRowEl(l));
  out.appendChild(frag);
  while (out.childElementCount > 4500) out.firstElementChild?.remove();
  if (state.logAutoScroll) out.scrollTop = out.scrollHeight;
}

function renderAll(): void {
  applyThemeAndLayout();
  renderEnvBadges();
  renderProjectList();
  renderProjectWorkspace();
  renderConsoleTabs();
  renderConsoleOutputFull();
}

/* ── Actions ── */
function selectProject(rootDir: string): void {
  state.selectedProjectDir = rootDir;
  state.selectedModuleRel = ".";
  state.selectedProfiles = [];
  saveLastSelected(rootDir);
  if (state.placement === "sidebar") {
    state.sidebarTab = "services";
    updateSidebarTabActive();
  }
  // Pick active session belonging to this project if available
  const projSessions = state.sessions.filter((s) => sameDir(s.projectDir, rootDir));
  if (projSessions[0] && !state.consoleScopeAll) {
    state.activeSessionId = projSessions[0].id;
    if (!state.sessionLogs.has(state.activeSessionId)) {
      mcode.plugin.request("session.logs", { sessionId: state.activeSessionId, tail: 1500 }).then((res) => {
        state.sessionLogs.set(state.activeSessionId, res.lines || []);
        renderConsoleOutputFull();
      });
    }
  }
  renderAll();
  scheduleUiSave();
}

async function selectSession(sessionId: string): Promise<void> {
  state.activeSessionId = sessionId;
  if (!state.sessionLogs.has(sessionId)) {
    const res = await mcode.plugin.request("session.logs", { sessionId, tail: 1500 });
    state.sessionLogs.set(sessionId, res.lines || []);
  }
  renderConsoleTabs();
  renderConsoleOutputFull();
  if (state.placement === "sidebar") {
    state.sidebarTab = "console";
    applyThemeAndLayout();
    updateSidebarTabActive();
  }
  scheduleUiSave();
}

function upsertSession(s: ProcSession): void {
  const idx = state.sessions.findIndex((x) => x.id === s.id);
  if (idx >= 0) state.sessions[idx] = s;
  else state.sessions.unshift(s);
}

async function runMavenGoals(goals: string[], titleOverride = ""): Promise<void> {
  const p = activeProject();
  if (!p) {
    toast("请先添加并选择 Maven 项目", "err");
    return;
  }
  try {
    const res = await mcode.plugin.request("maven.run", {
      projectDir: p.rootDir,
      moduleRel: state.selectedModuleRel,
      goals,
      profiles: state.selectedProfiles,
      skipTests: state.flags.skipTests,
      updateSnapshots: state.flags.updateSnapshots,
      offline: state.flags.offline,
      parallelThreads: state.flags.parallel ? "1C" : "",
      alsoMake: state.flags.alsoMake,
      title: titleOverride,
    });
    upsertSession(res.session);
    state.activeSessionId = res.session.id;
    state.sessionLogs.set(res.session.id, []);
    if (state.placement === "sidebar") {
      state.sidebarTab = "console";
      applyThemeAndLayout();
      updateSidebarTabActive();
    }
    renderEnvBadges();
    renderProjectList();
    renderConsoleTabs();
    renderConsoleOutputFull();
    toast(`已启动：${res.session.title}`, "ok");
  } catch (err: any) {
    toast(`执行失败：${err?.message || err}`, "err");
  }
}

async function startService(id: string): Promise<void> {
  try {
    const res = await mcode.plugin.request("service.start", { id });
    upsertSession(res.session);
    state.activeSessionId = res.session.id;
    state.sessionLogs.set(res.session.id, []);
    if (state.placement === "sidebar") {
      state.sidebarTab = "console";
      applyThemeAndLayout();
      updateSidebarTabActive();
    }
    renderAll();
    toast(`服务启动中：${res.session.title}`, "ok");
  } catch (err: any) {
    toast(`启动失败：${err?.message || err}`, "err");
  }
}

async function stopService(id: string): Promise<void> {
  try {
    await mcode.plugin.request("service.stop", { id });
    renderAll();
    toast("服务已停止", "info");
  } catch (err: any) {
    toast(`停止失败：${err?.message || err}`, "err");
  }
}

async function restartService(id: string): Promise<void> {
  try {
    const res = await mcode.plugin.request("service.restart", { id });
    upsertSession(res.session);
    state.activeSessionId = res.session.id;
    state.sessionLogs.set(res.session.id, []);
    renderAll();
    toast(`服务重启中：${res.session.title}`, "ok");
  } catch (err: any) {
    toast(`重启失败：${err?.message || err}`, "err");
  }
}

/* ── Modals ── */
let isPickingFolder = false;

function getPreferredInitialDir(): string {
  const raw = state.selectedProjectDir || state.customRoots[0] || "";
  if (!raw) return "";
  const cleaned = raw.replace(/[\\/]+$/, "");
  const sep = Math.max(cleaned.lastIndexOf("\\"), cleaned.lastIndexOf("/"));
  return sep > 2 ? cleaned.slice(0, sep) : cleaned;
}

function openAddProjectModal(prefill = ""): void {
  ($("addProjPathInput") as HTMLInputElement).value = prefill;
  $("addProjModalMask").classList.add("open");
  setTimeout(() => $("addProjPathInput").focus(), 40);
}

async function addProjectRoot(rawPath: string): Promise<boolean> {
  const raw = rawPath.trim();
  if (!raw) return false;
  const res = await mcode.plugin.request("projects.addRoot", { path: raw });
  state.projects = res.projects || [];
  state.services = res.services || [];
  state.customRoots = res.customRoots || [];
  $("addProjModalMask").classList.remove("open");
  const newlyAdded = res.addedRoots?.[0];
  if (newlyAdded) {
    selectProject(newlyAdded);
  } else {
    ensureSelectionValid();
    renderAll();
  }
  toast(`已添加 ${res.addedRoots?.length || 1} 个项目`, "ok");
  return true;
}

function setAddButtonsBusy(busy: boolean): void {
  ($("addProjectBtn") as HTMLButtonElement).disabled = busy;
  ($("welcomeAddBtn") as HTMLButtonElement).disabled = busy;
  const browseBtn = document.getElementById("addProjBrowseBtn") as HTMLButtonElement | null;
  if (browseBtn) browseBtn.disabled = busy;
}

async function handleAddProjectClick(): Promise<void> {
  if (isPickingFolder) return;
  isPickingFolder = true;
  setAddButtonsBusy(true);
  let pickedPath = "";
  try {
    const res = await mcode.plugin.request<{ path?: string; cancelled?: boolean }>("projects.pickFolder", {
      title: "选择 Maven 项目目录（或包含项目的父目录）",
      initialDir: getPreferredInitialDir(),
    });
    if (res?.cancelled || !res?.path) return;
    pickedPath = res.path;
  } catch (err: any) {
    toast(`无法打开文件夹选择器，请手动输入路径：${err?.message || err}`, "err");
    openAddProjectModal();
    return;
  } finally {
    isPickingFolder = false;
    setAddButtonsBusy(false);
  }

  try {
    await addProjectRoot(pickedPath);
  } catch (err: any) {
    toast(`添加失败：${err?.message || err}`, "err");
    openAddProjectModal(pickedPath);
  }
}

function openServiceModal(serviceId = ""): void {
  const curProj = activeProject();
  state.editingServiceId = serviceId;
  const existing = state.services.find((s) => s.id === serviceId);
  const p = existing ? state.projects.find((x) => sameDir(x.rootDir, existing.projectDir)) : curProj;
  const defaultJvm = String(state.settings.defaultServiceJvmOpts || "-Xms128m -Xmx512m -Dfile.encoding=UTF-8");

  $("serviceModalTitle").textContent = existing ? `编辑服务：${existing.name}` : "新建 Java 服务配置";
  $("serviceDeleteBtn").style.display = existing ? "inline-flex" : "none";

  const projOptions = state.projects
    .map((proj) => `<option value="${esc(proj.rootDir)}" ${p && sameDir(proj.rootDir, p.rootDir) ? "selected" : ""}>${esc(proj.artifactId || proj.name)}</option>`)
    .join("");
  const jdkOptions =
    `<option value="">使用默认 JDK</option>` +
    state.jdks
      .map((j) => `<option value="${esc(j.home)}" ${existing?.javaHome === j.home ? "selected" : ""}>${esc(j.label)}</option>`)
      .join("");

  $("serviceModalBody").innerHTML = `
    <div class="form-grid">
      <label class="field">
        <span>服务名称</span>
        <input id="svcFName" class="text-input" value="${esc(existing?.name || "")}" placeholder="如 order-service" />
      </label>
      <label class="field">
        <span>启动方式</span>
        <select id="svcFMode" class="select-input">
          <option value="spring-boot-run" ${existing?.mode !== "jar" ? "selected" : ""}>mvn spring-boot:run (开发推荐)</option>
          <option value="jar" ${existing?.mode === "jar" ? "selected" : ""}>java -jar (极低内存)</option>
        </select>
      </label>
      <label class="field">
        <span>所属项目</span>
        <select id="svcFProj" class="select-input">${projOptions}</select>
      </label>
      <label class="field">
        <span>模块相对路径 (-pl)</span>
        <input id="svcFMod" class="text-input mono" value="${esc(existing?.moduleRel || state.selectedModuleRel || ".")}" placeholder=". 或 order-api" />
      </label>
      <label class="field">
        <span>Spring Profile</span>
        <input id="svcFProfile" class="text-input mono" value="${esc(existing?.profile || "")}" placeholder="dev / test / prod" />
      </label>
      <label class="field">
        <span>端口 (留空自动检测)</span>
        <input id="svcFPort" class="text-input mono" type="number" value="${existing?.port ?? ""}" placeholder="8080" />
      </label>
      <label class="field full">
        <span>JDK 版本</span>
        <select id="svcFJdk" class="select-input">${jdkOptions}</select>
      </label>
      <label class="field full" id="svcMainClassRow">
        <span>Main Class (Spring Boot 启动类)</span>
        <input id="svcFMain" class="text-input mono" value="${esc(existing?.mainClass || "")}" placeholder="com.example.DemoApplication" />
      </label>
      <label class="field full" id="svcJarRow">
        <span>JAR 文件路径 (java -jar 模式)</span>
        <div class="inline-input-btn">
          <input id="svcFJar" class="text-input mono" value="${esc(existing?.jarPath || "")}" placeholder="留空自动取模块 target/*.jar 最新包" />
          <button id="svcPickJarBtn" class="btn-ghost" type="button">扫描</button>
        </div>
      </label>
      <label class="field full">
        <span>JVM 参数</span>
        <input id="svcFJvm" class="text-input mono" value="${esc(existing?.jvmArgs || defaultJvm)}" />
      </label>
      <label class="field full">
        <span>程序参数 (Program Args)</span>
        <input id="svcFArgs" class="text-input mono" value="${esc(existing?.programArgs || "")}" placeholder="如 --logging.level.root=INFO" />
      </label>
      <label class="field full">
        <span>环境变量 (每行 KEY=VALUE)</span>
        <textarea id="svcFEnv" class="textarea-input" placeholder="NACOS_ADDR=127.0.0.1:8848">${esc(existing?.envVars || "")}</textarea>
      </label>
    </div>`;

  const syncModeVis = () => {
    const mode = ($("svcFMode") as HTMLSelectElement).value;
    $("svcMainClassRow").style.display = mode === "jar" ? "none" : "flex";
    $("svcJarRow").style.display = mode === "jar" ? "flex" : "none";
  };
  $("svcFMode").addEventListener("change", syncModeVis);
  syncModeVis();

  $("svcPickJarBtn").addEventListener("click", async () => {
    const projDir = ($("svcFProj") as HTMLSelectElement).value;
    const modRel = ($("svcFMod") as HTMLInputElement).value.trim() || ".";
    const modDir = modRel === "." ? projDir : `${projDir}\\${modRel}`.replace(/[\\/]+/g, projDir.includes("\\") ? "\\" : "/");
    const res = await mcode.plugin.request("module.listJars", { moduleDir: modDir });
    if (res.jars?.[0]) {
      ($("svcFJar") as HTMLInputElement).value = res.jars[0].path;
      toast(`已定位最新 JAR：${res.jars[0].name}`, "ok");
    } else {
      toast("target 目录下未找到可运行 JAR，请先执行 package", "err");
    }
  });

  $("serviceModalMask").classList.add("open");
}

function openFavModal(): void {
  const p = activeProject();
  if (!p) return;
  const raw = state.customGoalsDraft.trim() || "clean package";
  const previewParts = [raw];
  if (state.selectedModuleRel !== ".") {
    previewParts.push(`-pl ${state.selectedModuleRel}${state.flags.alsoMake ? " -am" : ""}`);
  }
  if (state.selectedProfiles.length > 0) previewParts.push(`-P ${state.selectedProfiles.join(",")}`);
  if (state.flags.skipTests && !raw.includes("skipTests")) previewParts.push("-DskipTests");
  ($("favLabelInput") as HTMLInputElement).value = "";
  ($("favPreviewInput") as HTMLInputElement).value = `mvn ${previewParts.join(" ")}`;
  $("favModalMask").classList.add("open");
  setTimeout(() => $("favLabelInput").focus(), 40);
}

function renderEnvModalBody(): void {
  const mvn = state.mavenInfo;
  $("envModalBody").innerHTML = `
    <div class="env-card">
      <h4>Maven 环境</h4>
      <div class="env-kv"><span class="k">状态</span><span class="v">${mvn.ok ? "可用" : `未检测到 (${esc(mvn.error || "")})`}</span></div>
      <div class="env-kv"><span class="k">版本</span><span class="v">${esc(mvn.version || "-")}</span></div>
      <div class="env-kv"><span class="k">命令</span><span class="v">${esc(mvn.command || "-")}</span></div>
      <div class="env-kv"><span class="k">Maven Home</span><span class="v">${esc(mvn.mavenHome || "-")}</span></div>
      <div class="env-kv"><span class="k">平台编码</span><span class="v">${esc(mvn.platformEncoding || "-")}</span></div>
    </div>
    <div class="env-card">
      <h4>已检测到的 JDK (${state.jdks.length})</h4>
      ${
        state.jdks.length === 0
          ? `<div class="field-hint">未自动扫描到 JDK，请在插件设置中填写 defaultJavaHome</div>`
          : state.jdks
              .map((j) => `<div class="env-kv"><span class="k">JDK ${esc(j.version)}${j.isEnvDefault ? " ★" : ""}</span><span class="v">${esc(j.home)}</span></div>`)
              .join("")
      }
    </div>`;
}

async function openPortModal(port: number): Promise<void> {
  state.lastCheckedPort = port;
  $("portModalTitle").textContent = `端口 ${port} 占用检测`;
  $("portModalBody").innerHTML = `<div class="field-hint">正在检测 TCP :${port}…</div>`;
  $("portModalMask").classList.add("open");
  try {
    const res = await mcode.plugin.request("port.check", { port });
    if (!res.inUse || res.processes.length === 0) {
      $("portModalBody").innerHTML = `<div class="empty-state" style="padding:18px;color:var(--success)">端口 ${port} 当前空闲，未被占用。</div>`;
      return;
    }
    $("portModalBody").innerHTML = res.processes
      .map(
        (proc: { pid: number; name: string; memMB: number | null }) => `
          <div class="port-item">
            <div class="port-item-info">
              <strong>${esc(proc.name)}</strong>
              <span style="color:var(--content-subtle)">PID: ${proc.pid}${proc.memMB ? ` · 内存 ${proc.memMB} MB` : ""}</span>
            </div>
            <button class="btn-danger-ghost" data-kill-pid="${proc.pid}" type="button">强杀进程</button>
          </div>`,
      )
      .join("");
    $("portModalBody")
      .querySelectorAll("[data-kill-pid]")
      .forEach((btn) => {
        btn.addEventListener("click", async () => {
          const pid = Number((btn as HTMLElement).dataset.killPid);
          await mcode.plugin.request("port.kill", { pid });
          toast(`已终止进程 PID ${pid}`, "ok");
          openPortModal(port);
        });
      });
  } catch (err: any) {
    $("portModalBody").innerHTML = `<div class="field-hint" style="color:var(--danger)">检测失败：${esc(err?.message || err)}</div>`;
  }
}

/* ── Event Wiring ── */
function setupResizers(): void {
  $("resizerV").addEventListener("mousedown", (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = $("projectSidebar").getBoundingClientRect().width;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(176, Math.min(420, startW + (ev.clientX - startX)));
      document.documentElement.style.setProperty("--sidebar-w", `${next}px`);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      saveUiSnapshot();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  $("resizerH").addEventListener("mousedown", (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = $("consolePane").getBoundingClientRect().height;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(120, Math.min(window.innerHeight - 220, startH - (ev.clientY - startY)));
      document.documentElement.style.setProperty("--console-h", `${next}px`);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      saveUiSnapshot();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}

function bindEvents(): void {
  document.body.addEventListener("click", async (e) => {
    const target = (e.target as HTMLElement).closest(
      "[data-select-proj],[data-refresh-proj],[data-remove-proj],[data-pick-mod],[data-run-goal],[data-run-combo],[data-toggle-flag],[data-toggle-profile],[data-svc-start],[data-svc-stop],[data-svc-restart],[data-svc-edit],[data-open-session],[data-select-session],[data-close-session],[data-check-port],[data-open-url],[data-fav-run],[data-fav-del],[data-hist-rerun]",
    ) as HTMLElement | null;
    if (!target) return;

    if (target.dataset.openUrl) {
      e.stopPropagation();
      try {
        await mcode.host.call("shell.openExternal", { url: target.dataset.openUrl });
      } catch {
        toast("无法打开外部浏览器", "err");
      }
      return;
    }
    if (target.dataset.refreshProj) {
      e.stopPropagation();
      try {
        const res = await mcode.plugin.request("projects.refresh", { path: target.dataset.refreshProj });
        state.projects = res.projects || [];
        state.services = res.services || [];
        ensureSelectionValid();
        renderAll();
        toast("项目已刷新", "ok");
      } catch (err: any) {
        toast(`刷新失败：${err?.message || err}`, "err");
      }
      return;
    }
    if (target.dataset.removeProj) {
      e.stopPropagation();
      const targetDir = target.dataset.removeProj;
      const res = await mcode.plugin.request("projects.removeRoot", { path: targetDir });
      state.projects = res.projects || [];
      state.services = res.services || [];
      state.customRoots = res.customRoots || [];
      ensureSelectionValid();
      renderAll();
      toast("已从列表移除项目", "info");
      return;
    }
    if (target.dataset.selectProj) {
      selectProject(target.dataset.selectProj);
      return;
    }
    if (target.dataset.checkPort) {
      e.stopPropagation();
      openPortModal(Number(target.dataset.checkPort));
      return;
    }
    if (target.dataset.svcStart) {
      e.stopPropagation();
      startService(target.dataset.svcStart);
      return;
    }
    if (target.dataset.svcStop) {
      e.stopPropagation();
      stopService(target.dataset.svcStop);
      return;
    }
    if (target.dataset.svcRestart) {
      e.stopPropagation();
      restartService(target.dataset.svcRestart);
      return;
    }
    if (target.dataset.svcEdit) {
      e.stopPropagation();
      openServiceModal(target.dataset.svcEdit);
      return;
    }
    if (target.dataset.pickMod) {
      state.selectedModuleRel = target.dataset.pickMod;
      const p = activeProject();
      if (p) renderOpsBody(p);
      scheduleUiSave();
      return;
    }
    if (target.dataset.runGoal) {
      runMavenGoals([target.dataset.runGoal]);
      return;
    }
    if (target.dataset.runCombo) {
      runMavenGoals(target.dataset.runCombo.split(/\s+/));
      return;
    }
    if (target.dataset.toggleFlag) {
      const k = target.dataset.toggleFlag as keyof typeof state.flags;
      state.flags[k] = !state.flags[k];
      const p = activeProject();
      if (p) renderOpsBody(p);
      scheduleUiSave();
      return;
    }
    if (target.dataset.toggleProfile) {
      const prof = target.dataset.toggleProfile;
      const idx = state.selectedProfiles.indexOf(prof);
      if (idx >= 0) state.selectedProfiles.splice(idx, 1);
      else state.selectedProfiles.push(prof);
      const p = activeProject();
      if (p) renderOpsBody(p);
      scheduleUiSave();
      return;
    }
    if (target.dataset.openSession) {
      selectSession(target.dataset.openSession);
      return;
    }
    if (target.dataset.closeSession) {
      e.stopPropagation();
      const sid = target.dataset.closeSession;
      await mcode.plugin.request("session.remove", { sessionId: sid });
      state.sessions = state.sessions.filter((s) => s.id !== sid);
      state.sessionLogs.delete(sid);
      if (state.activeSessionId === sid) state.activeSessionId = visibleConsoleSessions()[0]?.id || "";
      renderEnvBadges();
      renderConsoleTabs();
      renderConsoleOutputFull();
      return;
    }
    if (target.dataset.selectSession) {
      selectSession(target.dataset.selectSession);
      return;
    }
    if (target.dataset.favDel) {
      e.stopPropagation();
      const res = await mcode.plugin.request("favorite.delete", { id: target.dataset.favDel });
      state.favorites = res.favorites || [];
      const p = activeProject();
      if (p) renderOpsBody(p);
      return;
    }
    if (target.dataset.favRun) {
      e.stopPropagation();
      const fav = state.favorites.find((f) => f.id === target.dataset.favRun);
      const p = activeProject();
      if (!fav || !p) return;
      const res = await mcode.plugin.request("maven.run", {
        projectDir: p.rootDir,
        moduleRel: fav.moduleRel || ".",
        goals: fav.goals.split(/\s+/),
        profiles: fav.profiles || [],
        skipTests: fav.skipTests,
        alsoMake: fav.alsoMake,
        offline: fav.offline,
        updateSnapshots: fav.updateSnapshots,
        extraArgs: fav.extraArgs,
        title: fav.label,
      });
      upsertSession(res.session);
      state.activeSessionId = res.session.id;
      state.sessionLogs.set(res.session.id, []);
      renderConsoleTabs();
      renderConsoleOutputFull();
      toast(`已启动：${fav.label}`, "ok");
      return;
    }
    if (target.dataset.histRerun) {
      const h = state.history.find((x) => x.id === target.dataset.histRerun);
      if (!h) return;
      const parts = h.command.split(/\s+/).slice(1);
      if (parts.length > 0) {
        const res = await mcode.plugin.request("maven.run", {
          projectDir: h.projectDir,
          moduleRel: ".",
          goals: parts,
          skipTests: false,
          title: h.title,
        });
        upsertSession(res.session);
        state.activeSessionId = res.session.id;
        state.sessionLogs.set(res.session.id, []);
        renderConsoleTabs();
        renderConsoleOutputFull();
      }
    }
  });

  // Top bar & Add buttons
  $("addProjectBtn").addEventListener("click", () => {
    void handleAddProjectClick();
  });
  $("welcomeAddBtn").addEventListener("click", () => {
    void handleAddProjectClick();
  });
  $("addProjBrowseBtn").addEventListener("click", async () => {
    if (isPickingFolder) return;
    isPickingFolder = true;
    setAddButtonsBusy(true);
    try {
      const currentInput = ($("addProjPathInput") as HTMLInputElement).value.trim();
      const res = await mcode.plugin.request<{ path?: string; cancelled?: boolean }>("projects.pickFolder", {
        title: "选择 Maven 项目目录（或包含项目的父目录）",
        initialDir: currentInput || getPreferredInitialDir(),
      });
      if (!res?.cancelled && res?.path) {
        ($("addProjPathInput") as HTMLInputElement).value = res.path;
      }
    } catch (err: any) {
      toast(`打开文件夹选择器失败：${err?.message || err}`, "err");
    } finally {
      isPickingFolder = false;
      setAddButtonsBusy(false);
    }
  });
  $("addProjClose").addEventListener("click", () => $("addProjModalMask").classList.remove("open"));
  $("addProjCancel").addEventListener("click", () => $("addProjModalMask").classList.remove("open"));
  $("addProjPathInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("addProjSubmit").click();
  });
  $("addProjSubmit").addEventListener("click", async () => {
    const raw = ($("addProjPathInput") as HTMLInputElement).value.trim();
    if (!raw) return;
    try {
      await addProjectRoot(raw);
    } catch (err: any) {
      toast(`添加失败：${err?.message || err}`, "err");
    }
  });

  // Port checker
  $("quickPortBtn").addEventListener("click", () => {
    const val = Number(($("quickPortInput") as HTMLInputElement).value);
    if (!Number.isInteger(val) || val < 1 || val > 65535) {
      toast("请输入有效端口号 (1-65535)", "err");
      return;
    }
    openPortModal(val);
  });
  $("quickPortInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("quickPortBtn").click();
  });
  $("portClose").addEventListener("click", () => $("portModalMask").classList.remove("open"));
  $("portDoneBtn").addEventListener("click", () => $("portModalMask").classList.remove("open"));
  $("portRefreshBtn").addEventListener("click", () => openPortModal(state.lastCheckedPort));

  // Env modal
  $("openEnvBtn").addEventListener("click", () => {
    renderEnvModalBody();
    $("envModalMask").classList.add("open");
  });
  $("envClose").addEventListener("click", () => $("envModalMask").classList.remove("open"));
  $("envDoneBtn").addEventListener("click", () => $("envModalMask").classList.remove("open"));
  $("envRefreshBtn").addEventListener("click", async () => {
    const res = await mcode.plugin.request("env.refresh");
    state.jdks = res.jdks || [];
    state.mavenInfo = res.mavenInfo || state.mavenInfo;
    renderEnvBadges();
    renderEnvModalBody();
    toast("环境信息已刷新", "ok");
  });

  // Favorite modal
  $("favClose").addEventListener("click", () => $("favModalMask").classList.remove("open"));
  $("favCancel").addEventListener("click", () => $("favModalMask").classList.remove("open"));
  $("favSubmit").addEventListener("click", async () => {
    const p = activeProject();
    const label = ($("favLabelInput") as HTMLInputElement).value.trim();
    if (!p || !label) {
      toast("请填写快捷名称", "err");
      return;
    }
    const goals = state.customGoalsDraft.trim() || "clean package";
    const res = await mcode.plugin.request("favorite.save", {
      favorite: {
        label,
        projectDir: p.rootDir,
        moduleRel: state.selectedModuleRel,
        goals,
        profiles: [...state.selectedProfiles],
        skipTests: state.flags.skipTests,
        alsoMake: state.flags.alsoMake,
        offline: state.flags.offline,
        updateSnapshots: state.flags.updateSnapshots,
        extraArgs: "",
      },
    });
    state.favorites = res.favorites || [];
    $("favModalMask").classList.remove("open");
    renderOpsBody(p);
    toast("已加入项目收藏", "ok");
  });

  // Service modal
  $("serviceModalClose").addEventListener("click", () => $("serviceModalMask").classList.remove("open"));
  $("serviceCancelBtn").addEventListener("click", () => $("serviceModalMask").classList.remove("open"));
  $("serviceDeleteBtn").addEventListener("click", async () => {
    if (!state.editingServiceId) return;
    const res = await mcode.plugin.request("service.delete", { id: state.editingServiceId });
    state.services = res.services || [];
    $("serviceModalMask").classList.remove("open");
    renderAll();
    toast("服务配置已删除", "info");
  });
  $("serviceSaveBtn").addEventListener("click", async () => {
    const payload = {
      id: state.editingServiceId || undefined,
      name: ($("svcFName") as HTMLInputElement).value.trim(),
      mode: ($("svcFMode") as HTMLSelectElement).value,
      projectDir: ($("svcFProj") as HTMLSelectElement).value,
      moduleRel: ($("svcFMod") as HTMLInputElement).value.trim() || ".",
      profile: ($("svcFProfile") as HTMLInputElement).value.trim(),
      port: Number(($("svcFPort") as HTMLInputElement).value) || null,
      javaHome: ($("svcFJdk") as HTMLSelectElement).value,
      mainClass: ($("svcFMain") as HTMLInputElement).value.trim(),
      jarPath: ($("svcFJar") as HTMLInputElement).value.trim(),
      jvmArgs: ($("svcFJvm") as HTMLInputElement).value.trim(),
      programArgs: ($("svcFArgs") as HTMLInputElement).value.trim(),
      envVars: ($("svcFEnv") as HTMLTextAreaElement).value,
    };
    try {
      const res = await mcode.plugin.request("service.save", { service: payload });
      state.services = res.services || [];
      $("serviceModalMask").classList.remove("open");
      renderAll();
      toast("服务配置已保存", "ok");
    } catch (err: any) {
      toast(`保存失败：${err?.message || err}`, "err");
    }
  });

  // Operation tabs
  document.querySelectorAll(".opstab").forEach((el) => {
    el.addEventListener("click", () => {
      state.opsTab = ((el as HTMLElement).dataset.opstab as typeof state.opsTab) || "services";
      updateOpsTabActive();
      const p = activeProject();
      if (p) renderOpsBody(p);
      scheduleUiSave();
    });
  });

  // Sidebar compact tabs
  document.querySelectorAll(".stab").forEach((el) => {
    el.addEventListener("click", () => {
      state.sidebarTab = ((el as HTMLElement).dataset.stab as typeof state.sidebarTab) || "projects";
      updateSidebarTabActive();
      applyThemeAndLayout();
      if (state.sidebarTab === "console") {
        renderConsoleTabs();
        renderConsoleOutputFull();
      } else {
        const p = activeProject();
        if (p) renderOpsBody(p);
      }
      scheduleUiSave();
    });
  });

  // Console controls
  $("consoleScopeBtn").addEventListener("click", () => {
    state.consoleScopeAll = !state.consoleScopeAll;
    renderEnvBadges();
    renderConsoleTabs();
    renderConsoleOutputFull();
    scheduleUiSave();
  });
  $("logFilterInput").addEventListener("input", () => {
    state.logFilter = ($("logFilterInput") as HTMLInputElement).value;
    renderConsoleOutputFull();
    scheduleUiSave();
  });
  $("logErrorsOnlyBtn").addEventListener("click", () => {
    state.logErrorsOnly = !state.logErrorsOnly;
    $("logErrorsOnlyBtn").classList.toggle("active", state.logErrorsOnly);
    renderConsoleOutputFull();
    scheduleUiSave();
  });
  $("logWrapBtn").addEventListener("click", () => {
    state.logWrap = !state.logWrap;
    $("logWrapBtn").classList.toggle("active", state.logWrap);
    $("consoleOutput").classList.toggle("wrap", state.logWrap);
    scheduleUiSave();
  });
  $("logAutoScrollBtn").addEventListener("click", () => {
    state.logAutoScroll = !state.logAutoScroll;
    $("logAutoScrollBtn").classList.toggle("active", state.logAutoScroll);
    if (state.logAutoScroll) {
      const out = $("consoleOutput");
      out.scrollTop = out.scrollHeight;
    }
    scheduleUiSave();
  });
  $("quickPortInput").addEventListener("input", () => scheduleUiSave());
  ["projectList", "opsScroll", "consoleOutput"].forEach((id) => {
    document.getElementById(id)?.addEventListener("scroll", () => scheduleUiSave(), { passive: true });
  });
  window.addEventListener("pagehide", saveUiSnapshot);
  window.addEventListener("beforeunload", saveUiSnapshot);
  window.addEventListener("blur", saveUiSnapshot);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveUiSnapshot();
  });
  $("logCopyBtn").addEventListener("click", async () => {
    const lines = state.sessionLogs.get(state.activeSessionId) || [];
    const txt = lines.filter(matchesLogFilter).map((l) => stripAnsi(l.text)).join("\n");
    try {
      await navigator.clipboard.writeText(txt);
      toast("日志已复制到剪贴板", "ok");
    } catch {
      const ta = document.createElement("textarea");
      ta.value = txt;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      toast("日志已复制", "ok");
    }
  });
  $("logClearBtn").addEventListener("click", async () => {
    if (!state.activeSessionId) return;
    await mcode.plugin.request("session.clear", { sessionId: state.activeSessionId });
    state.sessionLogs.set(state.activeSessionId, []);
    renderConsoleOutputFull();
  });

  setupResizers();
}

/* ── Boot ── */
async function boot(): Promise<void> {
  try {
    const ctx = await mcode.host.call("app.readContext");
    state.colorScheme = ctx?.colorScheme === "light" ? "light" : "dark";
    state.placement = ctx?.placement === "sidebar" ? "sidebar" : "mainTab";
  } catch {
    // defaults
  }
  applyThemeAndLayout();
  bindEvents();

  mcode.on("theme.changed", (p) => {
    state.colorScheme = p?.colorScheme === "light" ? "light" : "dark";
    applyThemeAndLayout();
  });

  // Intentionally do NOT listen to `project.changed` so workspace projects
  // are never auto-imported without user consent.

  mcode.on("worker.event", ({ event, payload }) => {
    if (event === "proc.output" && payload?.sessionId && Array.isArray(payload.lines)) {
      appendConsoleLines(payload.sessionId, payload.lines);
    } else if (event === "proc.state" && payload?.id) {
      upsertSession(payload);
      renderEnvBadges();
      renderProjectList();
      const p = activeProject();
      if (p && state.opsTab === "services") renderOpsBody(p);
      renderConsoleTabs();
    } else if (event === "history.updated" && Array.isArray(payload?.history)) {
      state.history = payload.history;
      const p = activeProject();
      if (p && state.opsTab === "history") renderOpsBody(p);
    }
  });

  try {
    const data = await mcode.plugin.request("app.bootstrap");
    workerBootId = typeof data.bootId === "string" ? data.bootId : "";
    state.settings = data.settings || {};
    state.projects = data.projects || [];
    state.services = data.services || [];
    state.favorites = data.favorites || [];
    state.customRoots = data.customRoots || [];
    state.history = data.history || [];
    state.sessions = data.sessions || [];
    state.jdks = data.jdks || [];
    state.mavenInfo = data.mavenInfo || state.mavenInfo;
    state.flags.skipTests = state.settings.defaultSkipTests !== false;

    // Restore UI snapshot (survives host tab switches & sidebar ↔ mainTab remounts)
    const uiSnap = readUiSnapshot();
    if (uiSnap) {
      const rootStyle = document.documentElement.style;
      if (uiSnap.sidebarW) rootStyle.setProperty("--sidebar-w", uiSnap.sidebarW);
      if (uiSnap.consoleH) rootStyle.setProperty("--console-h", uiSnap.consoleH);
      if (uiSnap.selectedProjectDir && state.projects.some((p) => sameDir(p.rootDir, uiSnap.selectedProjectDir))) {
        state.selectedProjectDir = uiSnap.selectedProjectDir;
      }
      if (typeof uiSnap.selectedModuleRel === "string" && uiSnap.selectedModuleRel) {
        state.selectedModuleRel = uiSnap.selectedModuleRel;
      }
      if (Array.isArray(uiSnap.selectedProfiles)) {
        state.selectedProfiles = uiSnap.selectedProfiles.filter((x) => typeof x === "string");
      }
      if (typeof uiSnap.customGoalsDraft === "string") state.customGoalsDraft = uiSnap.customGoalsDraft;
      if (uiSnap.flags && typeof uiSnap.flags === "object") {
        state.flags = { ...state.flags, ...uiSnap.flags };
      }
      if (uiSnap.opsTab === "services" || uiSnap.opsTab === "maven" || uiSnap.opsTab === "history") {
        state.opsTab = uiSnap.opsTab;
      }
      if (
        uiSnap.sidebarTab === "projects" ||
        uiSnap.sidebarTab === "maven" ||
        uiSnap.sidebarTab === "services" ||
        uiSnap.sidebarTab === "console"
      ) {
        state.sidebarTab = uiSnap.sidebarTab;
      }
      if (typeof uiSnap.consoleScopeAll === "boolean") state.consoleScopeAll = uiSnap.consoleScopeAll;
      if (typeof uiSnap.logFilter === "string") state.logFilter = uiSnap.logFilter;
      if (typeof uiSnap.logErrorsOnly === "boolean") state.logErrorsOnly = uiSnap.logErrorsOnly;
      if (typeof uiSnap.logWrap === "boolean") state.logWrap = uiSnap.logWrap;
      if (typeof uiSnap.logAutoScroll === "boolean") state.logAutoScroll = uiSnap.logAutoScroll;
      if (uiSnap.activeSessionId && state.sessions.some((s) => s.id === uiSnap.activeSessionId)) {
        state.activeSessionId = uiSnap.activeSessionId;
      }
      const qp = document.getElementById("quickPortInput") as HTMLInputElement | null;
      if (qp && typeof uiSnap.quickPortVal === "string") qp.value = uiSnap.quickPortVal;
    }

    ensureSelectionValid();
    updateOpsTabActive();
    updateSidebarTabActive();
    const lf = document.getElementById("logFilterInput") as HTMLInputElement | null;
    if (lf) lf.value = state.logFilter;
    $("logErrorsOnlyBtn").classList.toggle("active", state.logErrorsOnly);
    $("logWrapBtn").classList.toggle("active", state.logWrap);
    $("consoleOutput").classList.toggle("wrap", state.logWrap);
    $("logAutoScrollBtn").classList.toggle("active", state.logAutoScroll);

    const visible = visibleConsoleSessions();
    const targetSessionId =
      state.activeSessionId && state.sessions.some((s) => s.id === state.activeSessionId)
        ? state.activeSessionId
        : visible[0]?.id || "";
    if (targetSessionId) {
      state.activeSessionId = targetSessionId;
      if (!state.sessionLogs.has(targetSessionId)) {
        const res = await mcode.plugin.request("session.logs", { sessionId: targetSessionId, tail: 1500 }).catch(() => null);
        if (res) state.sessionLogs.set(targetSessionId, res.lines || []);
      }
    }
    renderAll();

    if (uiSnap?.scroll) {
      requestAnimationFrame(() => {
        const pl = document.getElementById("projectList");
        if (pl && uiSnap.scroll.projectList > 0) pl.scrollTop = uiSnap.scroll.projectList;
        const os = document.getElementById("opsScroll");
        if (os && uiSnap.scroll.opsScroll > 0) os.scrollTop = uiSnap.scroll.opsScroll;
        const co = document.getElementById("consoleOutput");
        if (co && !state.logAutoScroll && uiSnap.scroll.consoleOutput > 0) co.scrollTop = uiSnap.scroll.consoleOutput;
      });
    }
  } catch (err: any) {
    toast(`初始化失败：${err?.message || err}`, "err");
  } finally {
    uiRestoring = false;
  }

  // Keep worker alive while panel is open so live Maven/Spring Boot sessions & logs stay attached
  window.setInterval(() => {
    void mcode.plugin.request("ui.heartbeat", {}).catch(() => {});
  }, 30_000);
}

boot();
