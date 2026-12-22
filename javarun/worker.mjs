/**
 * Mcode Java / Maven Workbench — Trusted Worker entry.
 * Manages Maven project scanning, JDK discovery, process execution (builds &
 * Spring Boot services), port checks, KV persistence, and AI integrations.
 */
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  discoverMavenProjectsInWorkspace,
  scanMavenRoot,
  detectInstalledJdks,
  detectMavenInfo,
  listTargetJars,
} from "./maven-scanner.mjs";
import {
  createProcessManager,
  checkPort,
  killProcessTree,
} from "./proc-manager.mjs";
import { registerJavaAi } from "./java-ai.mjs";

const execFileAsync = promisify(execFile);
const WORKER_BOOT_ID = `boot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

const WIN_PICK_FOLDER_SCRIPT = [
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "Add-Type -AssemblyName System.Windows.Forms",
  "[System.Windows.Forms.Application]::EnableVisualStyles()",
  "$owner = New-Object System.Windows.Forms.Form",
  "$owner.TopMost = $true",
  "$owner.StartPosition = 'CenterScreen'",
  "$owner.ShowInTaskbar = $false",
  "$owner.Opacity = 0",
  "$owner.Width = 0",
  "$owner.Height = 0",
  "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
  "$dialog.Description = $env:MCODE_PICK_TITLE",
  "if ($dialog.PSObject.Properties['UseDescriptionForTitle']) { $dialog.UseDescriptionForTitle = $true }",
  "if ($dialog.PSObject.Properties['AutoUpgradeEnabled']) { $dialog.AutoUpgradeEnabled = $true }",
  "$dialog.ShowNewFolderButton = $true",
  "$init = $env:MCODE_PICK_INITIAL",
  "if ($init -and (Test-Path -LiteralPath $init -PathType Container)) {",
  "  if ($dialog.PSObject.Properties['InitialDirectory']) { $dialog.InitialDirectory = $init }",
  "  else { $dialog.SelectedPath = $init }",
  "}",
  "try {",
  "  $owner.Show()",
  "  $owner.Activate()",
  "  $res = $dialog.ShowDialog($owner)",
  "  if ($res -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.SelectedPath) {",
  "    [Console]::Out.Write($dialog.SelectedPath)",
  "  }",
  "} finally {",
  "  $dialog.Dispose()",
  "  $owner.Close()",
  "  $owner.Dispose()",
  "}",
].join("\n");

function resolveInitialFolder(rawDir) {
  const s = String(rawDir || "").trim();
  if (!s) return "";
  try {
    const resolved = path.resolve(s);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) return resolved;
    const parent = path.dirname(resolved);
    if (parent && fs.existsSync(parent) && fs.statSync(parent).isDirectory()) return parent;
  } catch {
    // ignore invalid initial path
  }
  return "";
}

async function pickNativeFolder({ title = "选择 Maven 项目目录", initialDir = "" } = {}) {
  const init = resolveInitialFolder(initialDir);
  if (process.platform === "win32") {
    const env = {
      ...process.env,
      MCODE_PICK_TITLE: String(title || "选择文件夹"),
      MCODE_PICK_INITIAL: init,
    };
    const shells = ["pwsh", "powershell.exe"];
    let lastErr = null;
    for (const shell of shells) {
      try {
        const { stdout } = await execFileAsync(
          shell,
          ["-NoProfile", "-Sta", "-Command", WIN_PICK_FOLDER_SCRIPT],
          { env, windowsHide: true, timeout: 300_000, maxBuffer: 1024 * 1024 },
        );
        const picked = String(stdout || "").trim();
        return { path: picked, cancelled: !picked };
      } catch (err) {
        lastErr = err;
        if (err?.code === "ENOENT") continue;
        throw err;
      }
    }
    throw lastErr || new Error("无法启动系统文件夹选择器");
  }

  if (process.platform === "darwin") {
    const safeTitle = String(title || "选择文件夹").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const defaultLoc = init
      ? ` default location POSIX file "${init.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
      : "";
    try {
      const { stdout } = await execFileAsync(
        "osascript",
        ["-e", `POSIX path of (choose folder with prompt "${safeTitle}"${defaultLoc})`],
        { timeout: 300_000 },
      );
      const picked = String(stdout || "").trim();
      return { path: picked, cancelled: !picked };
    } catch (err) {
      const msg = String(err?.stderr || err?.message || "");
      if (msg.includes("-128") || /user canceled/i.test(msg)) {
        return { path: "", cancelled: true };
      }
      throw err;
    }
  }

  // Linux: prefer zenity, fallback to kdialog
  const zenityArgs = ["--file-selection", "--directory", `--title=${title || "选择文件夹"}`];
  if (init) zenityArgs.push(`--filename=${init.replace(/\/?$/, "/")}`);
  try {
    const { stdout } = await execFileAsync("zenity", zenityArgs, { timeout: 300_000 });
    const picked = String(stdout || "").trim();
    return { path: picked, cancelled: !picked };
  } catch (err) {
    if (err?.code === 1) return { path: "", cancelled: true };
    if (err?.code !== "ENOENT") throw err;
  }

  try {
    const { stdout } = await execFileAsync(
      "kdialog",
      ["--getexistingdirectory", init || ".", "--title", String(title || "选择文件夹")],
      { timeout: 300_000 },
    );
    const picked = String(stdout || "").trim();
    return { path: picked, cancelled: !picked };
  } catch (err) {
    if (err?.code === 1) return { path: "", cancelled: true };
    throw new Error("未检测到可用的系统文件夹选择器（需要 zenity 或 kdialog）");
  }
}

const STORE_KEY = "javarun.state.v1";
const HISTORY_KEY = "javarun.history.v1";
const MAX_HISTORY = 45;

function uid(prefix = "id") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function defaultState() {
  return {
    customRoots: [],
    services: [],
    favorites: [],
  };
}

export async function activate(bridge) {
  let cachedSettings = {};
  let persisted = defaultState();
  let history = [];
  let projects = [];
  let jdks = [];
  let mavenInfo = { ok: false, version: "", command: "" };
  let memTimer = null;

  async function loadSettings() {
    try {
      const res = await bridge.host.call("settings.get");
      cachedSettings = res?.values || {};
    } catch {
      cachedSettings = {};
    }
    return cachedSettings;
  }

  async function kvGet(key) {
    try {
      const res = await bridge.host.call("storage.get", { key });
      return res?.value ?? null;
    } catch {
      return null;
    }
  }

  async function kvSet(key, value) {
    try {
      // Keep well below 64 KiB single-value host cap
      await bridge.host.call("storage.set", { key, value });
    } catch (err) {
      bridge.log.warn(`storage.set(${key}) failed: ${err?.message || err}`);
    }
  }

  async function loadPersisted() {
    const raw = await kvGet(STORE_KEY);
    if (raw && typeof raw === "object") {
      persisted = {
        customRoots: Array.isArray(raw.customRoots) ? raw.customRoots.filter((x) => typeof x === "string") : [],
        services: Array.isArray(raw.services) ? raw.services : [],
        favorites: Array.isArray(raw.favorites) ? raw.favorites : [],
      };
    }
    const rawHist = await kvGet(HISTORY_KEY);
    if (Array.isArray(rawHist)) {
      history = rawHist.slice(0, MAX_HISTORY);
    }
  }

  async function savePersisted() {
    await kvSet(STORE_KEY, persisted);
  }

  async function appendHistory(item) {
    history.unshift(item);
    if (history.length > MAX_HISTORY) history = history.slice(0, MAX_HISTORY);
    await kvSet(HISTORY_KEY, history);
    bridge.panels.emit("history.updated", { history });
  }

  function autoRegisterServicesFromProjects(targetRoots = null) {
    // Auto-populate starter run configs ONLY for user-added projects (never workspace auto-scan)
    const rootFilter = targetRoots
      ? new Set(targetRoots.map((r) => path.resolve(r).toLowerCase()))
      : null;
    const existingKeys = new Set(
      persisted.services.map((s) => `${path.resolve(s.projectDir)}::${s.moduleRel || "."}::${s.mainClass || ""}`),
    );
    let added = false;
    const defaultJvm = String(cachedSettings.defaultServiceJvmOpts || "-Xms128m -Xmx512m -Dfile.encoding=UTF-8");
    for (const p of projects) {
      if (rootFilter && !rootFilter.has(path.resolve(p.rootDir).toLowerCase())) continue;
      for (const m of p.modules) {
        for (const mc of m.mainClasses) {
          if (!mc.isSpringBoot) continue;
          const key = `${path.resolve(p.rootDir)}::${m.relPath}::${mc.className}`;
          if (existingKeys.has(key)) continue;
          existingKeys.add(key);
          const defaultProfile = m.activeProfile || (m.springProfiles.includes("dev") ? "dev" : m.springProfiles[0] || "");
          const port = (defaultProfile && m.profilePorts[defaultProfile]) || m.detectedPort || null;
          persisted.services.push({
            id: uid("svc"),
            name: m.appName || m.artifactId || mc.simpleName,
            projectDir: p.rootDir,
            moduleRel: m.relPath,
            mode: "spring-boot-run", // "spring-boot-run" | "jar"
            mainClass: mc.className,
            jarPath: m.targetJars[0]?.path || "",
            profile: defaultProfile,
            port,
            javaHome: "",
            jvmArgs: defaultJvm,
            programArgs: "",
            envVars: "",
            workDir: m.moduleDir,
            autoDetected: true,
          });
          added = true;
        }
      }
    }
    if (added) {
      savePersisted().catch(() => {});
    }
  }

  async function rescanProjects({ autoRegister = true } = {}) {
    await loadSettings();
    const seenRoots = new Set();
    const found = [];

    // Strictly scan ONLY user-added Maven project roots (no automatic workspace scanning)
    for (const custom of persisted.customRoots) {
      if (!custom || !fs.existsSync(custom)) continue;
      const key = path.resolve(custom).toLowerCase();
      if (seenRoots.has(key)) continue;
      const scanned = await scanMavenRoot(custom);
      if (scanned) {
        seenRoots.add(key);
        found.push(scanned);
      }
    }

    projects = found;
    if (autoRegister) {
      autoRegisterServicesFromProjects();
    }
    return projects;
  }

  async function rescanSingleProject(rootDir) {
    await loadSettings();
    const target = path.resolve(String(rootDir || ""));
    const targetKey = target.toLowerCase();
    const scanned = await scanMavenRoot(target);
    if (!scanned) throw new Error(`未找到 pom.xml：${target}`);
    const idx = projects.findIndex((p) => path.resolve(p.rootDir).toLowerCase() === targetKey);
    if (idx >= 0) projects[idx] = scanned;
    else projects.push(scanned);
    autoRegisterServicesFromProjects([target]);
    return scanned;
  }

  async function refreshEnvironment() {
    await loadSettings();
    const [detectedJdks, mvn] = await Promise.all([
      detectInstalledJdks(),
      detectMavenInfo(String(cachedSettings.mavenPath || "")),
    ]);
    jdks = detectedJdks;
    mavenInfo = mvn;
    return { jdks, mavenInfo };
  }

  const procManager = createProcessManager({
    onEvent: (event, payload) => bridge.panels.emit(event, payload),
    getSettings: () => cachedSettings,
    onHistory: (item) => {
      appendHistory(item).catch(() => {});
    },
  });

  // Initial load (fast, non-blocking where possible)
  await loadSettings();
  await loadPersisted();
  await Promise.all([
    rescanProjects().catch((err) => bridge.log.warn(`Initial scan failed: ${err?.message || err}`)),
    refreshEnvironment().catch((err) => bridge.log.warn(`Env detect failed: ${err?.message || err}`)),
  ]);

  // Periodic lightweight memory refresh ONLY when there are active sessions
  memTimer = setInterval(() => {
    const active = procManager.listSessions().some((s) => s.status === "starting" || s.status === "running");
    if (active) {
      procManager.refreshMemoryStats().catch(() => {});
    }
  }, 5000);
  if (typeof memTimer.unref === "function") memTimer.unref();

  /* ── Panel RPC Handlers ── */
  bridge.panels.handle("ui.heartbeat", async () => ({ ok: true, bootId: WORKER_BOOT_ID }));

  bridge.panels.handle("app.bootstrap", async () => {
    await loadSettings();
    return {
      bootId: WORKER_BOOT_ID,
      settings: cachedSettings,
      projects,
      services: persisted.services,
      favorites: persisted.favorites,
      customRoots: persisted.customRoots,
      history,
      sessions: procManager.listSessions(),
      jdks,
      mavenInfo,
      platform: process.platform,
    };
  });

  bridge.panels.handle("projects.rescan", async () => {
    const list = await rescanProjects({ autoRegister: true });
    return { projects: list, services: persisted.services };
  });

  bridge.panels.handle("projects.refresh", async (params) => {
    const rootDir = String(params?.path || "").trim();
    if (!rootDir) throw new Error("缺少项目路径");
    await rescanSingleProject(rootDir);
    return { projects, services: persisted.services };
  });

  let pickingFolder = false;

  bridge.panels.handle("projects.pickFolder", async (params) => {
    if (pickingFolder) return { path: "", cancelled: true, busy: true };
    pickingFolder = true;
    try {
      return await pickNativeFolder({
        title: String(params?.title || "选择 Maven 项目目录（支持父目录）"),
        initialDir: String(params?.initialDir || ""),
      });
    } finally {
      pickingFolder = false;
    }
  });

  bridge.panels.handle("projects.addRoot", async (params) => {
    const rootPath = String(params?.path || "").trim();
    if (!rootPath) throw new Error("请输入项目路径 / Project path is required");
    const resolved = path.resolve(rootPath);
    if (!fs.existsSync(resolved)) throw new Error(`路径不存在: ${resolved}`);
    const addedRoots = [];
    if (!fs.existsSync(path.join(resolved, "pom.xml"))) {
      // Also allow pointing at a parent workspace folder containing Maven projects
      const nested = await discoverMavenProjectsInWorkspace(resolved);
      if (nested.length === 0) throw new Error("该目录下未找到 pom.xml");
      for (const n of nested) {
        if (!persisted.customRoots.some((r) => path.resolve(r).toLowerCase() === n.rootDir.toLowerCase())) {
          persisted.customRoots.push(n.rootDir);
        }
        addedRoots.push(n.rootDir);
      }
    } else {
      if (!persisted.customRoots.some((r) => path.resolve(r).toLowerCase() === resolved.toLowerCase())) {
        persisted.customRoots.push(resolved);
      }
      addedRoots.push(resolved);
    }
    await savePersisted();
    const list = await rescanProjects({ autoRegister: true });
    return { projects: list, services: persisted.services, customRoots: persisted.customRoots, addedRoots };
  });

  bridge.panels.handle("projects.removeRoot", async (params) => {
    const target = path.resolve(String(params?.path || "")).toLowerCase();
    // Stop any running services belonging to this project before removing
    const linkedServices = persisted.services.filter((s) => path.resolve(s.projectDir).toLowerCase() === target);
    for (const svc of linkedServices) {
      await procManager.stopServiceById(svc.id);
    }
    persisted.customRoots = persisted.customRoots.filter((r) => path.resolve(r).toLowerCase() !== target);
    // Clean up auto-detected services & favorites tied solely to removed project
    persisted.services = persisted.services.filter((s) => !(path.resolve(s.projectDir).toLowerCase() === target && s.autoDetected));
    await savePersisted();
    const list = await rescanProjects({ autoRegister: false });
    return { projects: list, services: persisted.services, customRoots: persisted.customRoots };
  });

  bridge.panels.handle("env.refresh", async () => {
    return refreshEnvironment();
  });

  bridge.panels.handle("module.listJars", async (params) => {
    const dir = String(params?.moduleDir || "").trim();
    if (!dir) return { jars: [] };
    return { jars: await listTargetJars(dir) };
  });

  /* ── Maven execution ── */
  bridge.panels.handle("maven.run", async (params) => {
    await loadSettings();
    const session = procManager.runMaven({
      projectDir: String(params?.projectDir || ""),
      moduleRel: String(params?.moduleRel || "."),
      goals: params?.goals || ["clean", "package"],
      profiles: Array.isArray(params?.profiles) ? params.profiles : [],
      skipTests: Boolean(params?.skipTests),
      updateSnapshots: Boolean(params?.updateSnapshots),
      offline: Boolean(params?.offline),
      parallelThreads: String(params?.parallelThreads || ""),
      alsoMake: Boolean(params?.alsoMake),
      extraArgs: String(params?.extraArgs || ""),
      javaHome: String(params?.javaHome || ""),
      title: String(params?.title || ""),
    });
    return { session };
  });

  /* ── Service run configs & lifecycle ── */
  bridge.panels.handle("service.save", async (params) => {
    const input = params?.service;
    if (!input || !input.name || !input.projectDir) {
      throw new Error("服务名称和项目根目录不能为空");
    }
    const clean = {
      id: input.id && typeof input.id === "string" ? input.id : uid("svc"),
      name: String(input.name).trim(),
      projectDir: path.resolve(String(input.projectDir)),
      moduleRel: String(input.moduleRel || ".").trim() || ".",
      mode: input.mode === "jar" ? "jar" : "spring-boot-run",
      mainClass: String(input.mainClass || "").trim(),
      jarPath: String(input.jarPath || "").trim(),
      profile: String(input.profile || "").trim(),
      port: input.port ? Number(input.port) : null,
      javaHome: String(input.javaHome || "").trim(),
      jvmArgs: String(input.jvmArgs || "").trim(),
      programArgs: String(input.programArgs || "").trim(),
      envVars: String(input.envVars || ""),
      workDir: String(input.workDir || "").trim(),
      autoDetected: false,
    };
    const idx = persisted.services.findIndex((s) => s.id === clean.id);
    if (idx >= 0) persisted.services[idx] = clean;
    else persisted.services.push(clean);
    await savePersisted();
    return { service: clean, services: persisted.services };
  });

  bridge.panels.handle("service.delete", async (params) => {
    const id = String(params?.id || "");
    await procManager.stopServiceById(id);
    persisted.services = persisted.services.filter((s) => s.id !== id);
    await savePersisted();
    return { services: persisted.services };
  });

  bridge.panels.handle("service.start", async (params) => {
    await loadSettings();
    const id = String(params?.id || "");
    const svc = persisted.services.find((s) => s.id === id);
    if (!svc) throw new Error("未找到对应的服务配置");
    // Refresh latest jar path automatically when running in jar mode without explicit file
    if (svc.mode === "jar" && (!svc.jarPath || !fs.existsSync(svc.jarPath))) {
      const modDir = path.resolve(svc.projectDir, svc.moduleRel || ".");
      const jars = await listTargetJars(modDir);
      if (jars[0]) {
        svc.jarPath = jars[0].path;
        await savePersisted();
      }
    }
    const session = await procManager.startService(svc);
    return { session, service: svc };
  });

  bridge.panels.handle("service.stop", async (params) => {
    const id = String(params?.id || "");
    return procManager.stopServiceById(id);
  });

  bridge.panels.handle("service.restart", async (params) => {
    await loadSettings();
    const id = String(params?.id || "");
    const svc = persisted.services.find((s) => s.id === id);
    if (!svc) throw new Error("未找到对应的服务配置");
    await procManager.stopServiceById(id);
    const session = await procManager.startService(svc);
    return { session };
  });

  /* ── Session & Log management ── */
  bridge.panels.handle("session.list", async () => {
    return { sessions: procManager.listSessions() };
  });

  bridge.panels.handle("session.stop", async (params) => {
    return procManager.stopSession(String(params?.sessionId || ""), { force: params?.force !== false });
  });

  bridge.panels.handle("session.logs", async (params) => {
    const data = procManager.getSessionLogs(String(params?.sessionId || ""), {
      tail: Number(params?.tail || 1500),
      filter: String(params?.filter || ""),
      errorsOnly: Boolean(params?.errorsOnly),
    });
    return data || { session: null, lines: [], totalLines: 0, filteredLines: 0 };
  });

  bridge.panels.handle("session.clear", async (params) => {
    return { ok: procManager.clearSessionLogs(String(params?.sessionId || "")) };
  });

  bridge.panels.handle("session.remove", async (params) => {
    return { ok: procManager.removeSession(String(params?.sessionId || "")) };
  });

  bridge.panels.handle("session.refreshMemory", async () => {
    return { stats: await procManager.refreshMemoryStats() };
  });

  /* ── Favorites & History ── */
  bridge.panels.handle("favorite.save", async (params) => {
    const fav = params?.favorite;
    if (!fav || !fav.label || !fav.goals) throw new Error("Invalid favorite command");
    const clean = {
      id: fav.id || uid("fav"),
      label: String(fav.label).trim(),
      projectDir: String(fav.projectDir || ""),
      moduleRel: String(fav.moduleRel || "."),
      goals: String(fav.goals).trim(),
      profiles: Array.isArray(fav.profiles) ? fav.profiles : [],
      skipTests: Boolean(fav.skipTests),
      alsoMake: Boolean(fav.alsoMake),
      offline: Boolean(fav.offline),
      updateSnapshots: Boolean(fav.updateSnapshots),
      extraArgs: String(fav.extraArgs || ""),
    };
    const idx = persisted.favorites.findIndex((f) => f.id === clean.id);
    if (idx >= 0) persisted.favorites[idx] = clean;
    else persisted.favorites.unshift(clean);
    persisted.favorites = persisted.favorites.slice(0, 30);
    await savePersisted();
    return { favorites: persisted.favorites };
  });

  bridge.panels.handle("favorite.delete", async (params) => {
    const id = String(params?.id || "");
    persisted.favorites = persisted.favorites.filter((f) => f.id !== id);
    await savePersisted();
    return { favorites: persisted.favorites };
  });

  bridge.panels.handle("history.clear", async () => {
    history = [];
    await kvSet(HISTORY_KEY, []);
    return { history: [] };
  });

  /* ── Port diagnostics ── */
  bridge.panels.handle("port.check", async (params) => {
    return checkPort(Number(params?.port));
  });

  bridge.panels.handle("port.kill", async (params) => {
    const pid = Number(params?.pid);
    if (pid > 0) {
      await killProcessTree(pid, { force: true });
      return { ok: true, pid };
    }
    const port = Number(params?.port);
    const info = await checkPort(port);
    for (const proc of info.processes) {
      await killProcessTree(proc.pid, { force: true });
    }
    return { ok: true, killed: info.processes };
  });

  /* ── AI Mentions & Controlled Tools ── */
  registerJavaAi(bridge, {
    getProjects: () => projects,
    getServices: () => persisted.services,
    procManager,
    checkPort,
    killProcessTree,
    rescanProjects,
  });

  bridge.onDispose(async () => {
    if (memTimer) clearInterval(memTimer);
    await procManager.disposeAll();
  });
}
