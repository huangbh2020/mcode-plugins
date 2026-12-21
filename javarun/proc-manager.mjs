/**
 * Process manager for Maven builds and Java services.
 * Handles Windows process-tree kills, smart UTF-8/GBK decoding, batched log
 * streaming, Spring Boot startup URL/port parsing, port conflict checks, and
 * lightweight memory (RSS) sampling.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });
let gbkDecoder = null;
try {
  gbkDecoder = new TextDecoder("gbk");
} catch {
  gbkDecoder = null;
}

const ANSI_STRIP_RE = /\x1B\[[0-9;]*[A-Za-z]/g;
const FLUSH_INTERVAL_MS = 65;
const MAX_LINE_CHARS = 2000;

export function decodeChunk(buf) {
  if (!buf || buf.length === 0) return "";
  try {
    return utf8FatalDecoder.decode(buf);
  } catch {
    if (gbkDecoder) {
      try {
        return gbkDecoder.decode(buf);
      } catch {
        // fallback below
      }
    }
    return buf.toString("utf8");
  }
}

export function stripAnsi(str) {
  return String(str || "").replace(ANSI_STRIP_RE, "");
}

/** Split an extra-args string honoring single/double quotes. */
export function splitArgsString(str) {
  const input = String(str || "").trim();
  if (!input) return [];
  const args = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === "\\" && quote === '"' && i + 1 < input.length) {
        cur += input[i + 1];
        i += 1;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        args.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) args.push(cur);
  return args;
}

/** Quote a single argument safely for Windows cmd.exe /d /s /c. */
function quoteCmdArg(arg) {
  const s = String(arg);
  if (!s) return '""';
  if (/^[A-Za-z0-9._:/\\=,@+-]+$/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Guard structured fields (goals, profiles, module selectors) against shell metacharacters. */
export function assertSafeMavenToken(token, label) {
  const s = String(token || "").trim();
  if (!s) return "";
  if (/[;&|`$<>^!\r\n]/.test(s)) {
    throw new Error(`Invalid characters in ${label}: ${s}`);
  }
  return s;
}

function buildCommandEnv(opts = {}) {
  const env = { ...process.env };
  if (opts.javaHome && fs.existsSync(opts.javaHome)) {
    env.JAVA_HOME = opts.javaHome;
    const binDir = path.join(opts.javaHome, "bin");
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
    env[pathKey] = `${binDir}${path.delimiter}${env[pathKey] || ""}`;
  }
  if (opts.mavenOpts) {
    env.MAVEN_OPTS = [env.MAVEN_OPTS || "", opts.mavenOpts].filter(Boolean).join(" ").trim();
  }
  if (opts.envVars && typeof opts.envVars === "object") {
    for (const [k, v] of Object.entries(opts.envVars)) {
      if (k && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
        env[k] = String(v ?? "");
      }
    }
  }
  return env;
}

export function resolveMavenExecutable({ rootDir, mavenPath, useWrapper }) {
  if (useWrapper && rootDir) {
    const wrapper = process.platform === "win32"
      ? path.join(rootDir, "mvnw.cmd")
      : path.join(rootDir, "mvnw");
    if (fs.existsSync(wrapper)) return wrapper;
  }
  if (mavenPath && mavenPath.trim()) return mavenPath.trim();
  return process.platform === "win32" ? "mvn.cmd" : "mvn";
}

function resolveJavaExecutable(javaHome) {
  if (javaHome && fs.existsSync(javaHome)) {
    const bin = path.join(javaHome, "bin", process.platform === "win32" ? "java.exe" : "java");
    if (fs.existsSync(bin)) return bin;
  }
  return "java";
}

const TOOLHELP_HEADER_PS = `
Add-Type -Namespace McodeWin32 -Name ProcTree -MemberDefinition @"
[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct PROCESSENTRY32 {
  public uint dwSize; public uint cntUsage; public uint th32ProcessID;
  public System.IntPtr th32DefaultHeapID; public uint th32ModuleID; public uint cntThreads;
  public uint th32ParentProcessID; public int pcPriClassBase; public uint dwFlags;
  [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.ByValTStr, SizeConst = 260)]
  public string szExeFile;
}
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
public static extern System.IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);
[System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Ansi)]
public static extern bool Process32First(System.IntPtr hSnapshot, ref PROCESSENTRY32 lppe);
[System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Ansi)]
public static extern bool Process32Next(System.IntPtr hSnapshot, ref PROCESSENTRY32 lppe);
[System.Runtime.InteropServices.DllImport("kernel32.dll")]
public static extern bool CloseHandle(System.IntPtr hObject);
public static int[] GetDescendants(int rootPid) {
  var children = new System.Collections.Generic.Dictionary<int, System.Collections.Generic.List<int>>();
  var snap = CreateToolhelp32Snapshot(2, 0);
  if (snap == System.IntPtr.Zero || snap == new System.IntPtr(-1)) return new int[] { rootPid };
  var pe = new PROCESSENTRY32();
  pe.dwSize = (uint)System.Runtime.InteropServices.Marshal.SizeOf(typeof(PROCESSENTRY32));
  if (Process32First(snap, ref pe)) {
    do {
      int pp = (int)pe.th32ParentProcessID; int p = (int)pe.th32ProcessID;
      if (!children.ContainsKey(pp)) children[pp] = new System.Collections.Generic.List<int>();
      children[pp].Add(p);
    } while (Process32Next(snap, ref pe));
  }
  CloseHandle(snap);
  var outList = new System.Collections.Generic.List<int>();
  var q = new System.Collections.Generic.Queue<int>();
  var seen = new System.Collections.Generic.HashSet<int>();
  q.Enqueue(rootPid); seen.Add(rootPid);
  while (q.Count > 0) {
    int cur = q.Dequeue(); outList.Add(cur);
    if (children.ContainsKey(cur)) {
      foreach (int c in children[cur]) { if (seen.Add(c)) q.Enqueue(c); }
    }
  }
  return outList.ToArray();
}
"@ -ErrorAction SilentlyContinue
`;

/**
 * Kill a child process and its full descendant tree reliably across OSes.
 * On Windows we use kernel32 CreateToolhelp32Snapshot + Stop-Process because
 * taskkill / tasklist / WMI can hang on certain Windows 11 builds.
 */
export async function killProcessTree(pid, { force = true } = {}) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return { killed: [] };
  if (process.platform === "win32") {
    try {
      const script = `${TOOLHELP_HEADER_PS}
$pids = [McodeWin32.ProcTree]::GetDescendants(${pid})
[array]::Reverse($pids)
$killed = @()
foreach ($id in $pids) {
  try {
    Stop-Process -Id $id -Force -ErrorAction Stop
    $killed += $id
  } catch {}
}
Write-Output ($killed -join ",")`;
      const res = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { timeout: 6000, windowsHide: true },
      );
      const killed = String(res.stdout || "")
        .trim()
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
      return { killed };
    } catch {
      // Fallback: try direct Node kill + taskkill
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // ignore
      }
      const args = ["/PID", String(pid), "/T"];
      if (force) args.push("/F");
      try {
        await execFileAsync("taskkill", args, { timeout: 3000, windowsHide: true });
      } catch {
        // ignore
      }
      return { killed: [pid] };
    }
  } else {
    try {
      process.kill(-pid, force ? "SIGKILL" : "SIGTERM");
    } catch {
      try {
        process.kill(pid, force ? "SIGKILL" : "SIGTERM");
      } catch {
        // already dead
      }
    }
    return { killed: [pid] };
  }
}

/** Check which process(es) are listening on a TCP port. */
export async function checkPort(port) {
  const num = Number(port);
  if (!Number.isInteger(num) || num <= 0 || num > 65535) {
    throw new Error(`Invalid port: ${port}`);
  }
  const processes = [];
  if (process.platform === "win32") {
    let stdout = "";
    try {
      const res = await execFileAsync("netstat", ["-ano", "-p", "TCP"], {
        timeout: 6000,
        windowsHide: true,
      });
      stdout = res.stdout || "";
    } catch {
      return { port: num, inUse: false, processes: [] };
    }
    const pidSet = new Set();
    for (const line of stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("TCP")) continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length < 5) continue;
      const localAddr = parts[1];
      const state = parts[3];
      const pid = Number(parts[4]);
      if (state !== "LISTENING" && state !== "侦听") continue;
      if (localAddr.endsWith(`:${num}`) && Number.isInteger(pid) && pid > 0) {
        pidSet.add(pid);
      }
    }
    const pids = [...pidSet];
    if (pids.length > 0) {
      const infoMap = new Map();
      try {
        const script = `Get-Process -Id ${pids.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id)|$($_.ProcessName)|$([math]::Round($_.WorkingSet64 / 1MB, 1))" }`;
        const res = await execFileAsync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", script],
          { timeout: 5000, windowsHide: true },
        );
        for (const line of String(res.stdout || "").split(/\r?\n/)) {
          const [idStr, name, memStr] = line.trim().split("|");
          const id = Number(idStr);
          if (Number.isInteger(id) && id > 0) {
            infoMap.set(id, {
              name: name || "unknown",
              memMB: memStr ? Number(memStr) : null,
            });
          }
        }
      } catch {
        // fallback with unknown name
      }
      for (const pid of pids) {
        const meta = infoMap.get(pid);
        processes.push({ pid, name: meta?.name || "unknown", memMB: meta?.memMB ?? null });
      }
    }
  } else {
    try {
      const res = await execFileAsync("lsof", ["-nP", `-iTCP:${num}`, "-sTCP:LISTEN", "-Fpcn"], {
        timeout: 6000,
      });
      let cur = null;
      for (const line of (res.stdout || "").split(/\r?\n/)) {
        if (line.startsWith("p")) {
          if (cur) processes.push(cur);
          cur = { pid: Number(line.slice(1)), name: "unknown", memMB: null };
        } else if (line.startsWith("c") && cur) {
          cur.name = line.slice(1);
        }
      }
      if (cur) processes.push(cur);
    } catch {
      // lsof exits 1 when no matching listener
    }
  }
  return { port: num, inUse: processes.length > 0, processes };
}

/** Sample RSS memory (in MB) for a list of PIDs (including child java.exe on Windows). */
export async function sampleMemoryForPids(pids) {
  const unique = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))];
  const map = {};
  if (unique.length === 0) return map;

  if (process.platform === "win32") {
    try {
      const script = `${TOOLHELP_HEADER_PS}
$targets = @(${unique.join(",")})
foreach ($t in $targets) {
  $tree = [McodeWin32.ProcTree]::GetDescendants($t)
  $sum = 0
  if ($tree.Length -gt 0) {
    $ps = Get-Process -Id $tree -ErrorAction SilentlyContinue
    if ($ps) { $sum = ($ps | Measure-Object -Property WorkingSet64 -Sum).Sum }
  }
  Write-Output "$t=$([math]::Round($sum / 1MB, 1))"
}`;
      const res = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { timeout: 6000, windowsHide: true },
      );
      for (const line of (res.stdout || "").split(/\r?\n/)) {
        const m = /^(\d+)=([\d.]+)$/.exec(line.trim());
        if (m) map[Number(m[1])] = Number(m[2]);
      }
    } catch {
      // non-fatal
    }
  } else {
    for (const pid of unique) {
      try {
        const res = await execFileAsync("ps", ["-o", "rss=", "-p", String(pid)], { timeout: 3000 });
        const kb = Number((res.stdout || "").trim());
        if (Number.isFinite(kb)) map[pid] = Math.round((kb / 1024) * 10) / 10;
      } catch {
        // ignore
      }
    }
  }
  return map;
}

export function createProcessManager({ onEvent, getSettings, onHistory }) {
  /** @type {Map<string, any>} */
  const sessions = new Map();
  let seqCounter = 1;

  function makeSessionId(prefix) {
    seqCounter += 1;
    return `${prefix}_${Date.now().toString(36)}_${seqCounter}`;
  }

  function snapshotSession(s) {
    return {
      id: s.id,
      kind: s.kind, // "maven" | "service"
      serviceId: s.serviceId || null,
      title: s.title,
      projectDir: s.projectDir,
      moduleRel: s.moduleRel || ".",
      commandDisplay: s.commandDisplay,
      status: s.status, // "starting" | "running" | "stopping" | "success" | "failed" | "stopped"
      pid: s.pid || null,
      exitCode: s.exitCode ?? null,
      startedAt: s.startedAt,
      endedAt: s.endedAt || null,
      durationMs: (s.endedAt || Date.now()) - s.startedAt,
      detectedPort: s.detectedPort || null,
      startedUrl: s.startedUrl || null,
      startupSeconds: s.startupSeconds || null,
      buildResult: s.buildResult || null,
      errorCount: s.errorCount || 0,
      lineCount: s.lines.length,
      memMB: s.memMB ?? null,
    };
  }

  function emitState(s) {
    onEvent("proc.state", snapshotSession(s));
  }

  function flushBuffer(s) {
    if (s.flushTimer) {
      clearTimeout(s.flushTimer);
      s.flushTimer = null;
    }
    if (s.pendingChunks.length === 0) return;
    const chunk = s.pendingChunks.splice(0, s.pendingChunks.length);
    onEvent("proc.output", { sessionId: s.id, lines: chunk });
  }

  function appendRawLine(s, stream, text, maxLines) {
    const line = text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS)}…` : text;
    const plain = stripAnsi(line);
    const entry = { ts: Date.now(), stream, text: line };
    s.lines.push(entry);
    if (s.lines.length > maxLines) {
      s.lines.splice(0, s.lines.length - maxLines);
    }
    s.pendingChunks.push(entry);

    // Inspect line for Spring Boot / Maven signals
    if (/\b(?:ERROR|Exception|Caused by:|\[ERROR\])\b/.test(plain)) {
      s.errorCount += 1;
    }

    if (s.kind === "service" && !s.userStopped) {
      // Tomcat / Jetty / Undertow / Netty port detection
      const portMatch =
        /(?:Tomcat|Jetty|Undertow|Netty)\s+(?:started|initialized)\s+on\s+port(?:\(s\)|s)?[:\s]+(\d{2,5})/i.exec(plain) ||
        /started\s+on\s+port(?:\(s\)|s)?[:\s]+(\d{2,5})/i.exec(plain);
      if (portMatch) {
        const p = Number(portMatch[1]);
        if (p > 0 && p <= 65535) {
          s.detectedPort = p;
          const ctxMatch = /with\s+context\s+path\s+'([^']*)'/i.exec(plain);
          const ctx = ctxMatch ? ctxMatch[1] : "";
          s.startedUrl = `http://localhost:${p}${ctx.startsWith("/") ? ctx : ctx ? `/${ctx}` : ""}`;
          emitState(s);
        }
      }
      const startedMatch = /Started\s+[\w.$]+\s+in\s+([\d.]+)\s+seconds/i.exec(plain);
      if (startedMatch) {
        s.startupSeconds = Number(startedMatch[1]);
        s.status = "running";
        if (!s.startedUrl && s.detectedPort) {
          s.startedUrl = `http://localhost:${s.detectedPort}`;
        }
        emitState(s);
      }
    } else if (s.kind === "maven") {
      if (/BUILD SUCCESS/i.test(plain)) {
        s.buildResult = "success";
      } else if (/BUILD FAILURE/i.test(plain)) {
        s.buildResult = "failed";
      }
    }

    if (!s.flushTimer) {
      s.flushTimer = setTimeout(() => flushBuffer(s), FLUSH_INTERVAL_MS);
    }
  }

  function spawnManaged({
    sessionId,
    kind,
    serviceId,
    title,
    projectDir,
    moduleRel,
    cwd,
    executable,
    args,
    useCmdShell,
    commandDisplay,
    env,
    expectedPort,
  }) {
    const settings = getSettings();
    const maxLines = Math.max(500, Math.min(20000, Number(settings.maxLogLines || 3000)));
    const s = {
      id: sessionId,
      kind,
      serviceId: serviceId || null,
      title,
      projectDir,
      moduleRel: moduleRel || ".",
      commandDisplay,
      status: kind === "service" ? "starting" : "running",
      pid: null,
      child: null,
      exitCode: null,
      startedAt: Date.now(),
      endedAt: null,
      detectedPort: expectedPort || null,
      startedUrl: null,
      startupSeconds: null,
      buildResult: null,
      errorCount: 0,
      lines: [],
      pendingChunks: [],
      flushTimer: null,
      memMB: null,
      userStopped: false,
      remainderOut: "",
      remainderErr: "",
    };
    sessions.set(s.id, s);

    // Emit initial command banner
    appendRawLine(s, "meta", `$ ${commandDisplay}   (cwd: ${cwd})`, maxLines);

    let child;
    try {
      if (process.platform === "win32" && useCmdShell) {
        const cmdLine = [quoteCmdArg(executable), ...args.map(quoteCmdArg)].join(" ");
        child = spawn("cmd.exe", ["/d", "/s", "/c", `"${cmdLine}"`], {
          cwd,
          env,
          windowsHide: true,
          windowsVerbatimArguments: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } else {
        child = spawn(executable, args, {
          cwd,
          env,
          detached: process.platform !== "win32",
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
      }
    } catch (err) {
      s.status = "failed";
      s.endedAt = Date.now();
      appendRawLine(s, "stderr", `Failed to spawn process: ${err.message}`, maxLines);
      flushBuffer(s);
      emitState(s);
      return snapshotSession(s);
    }

    s.child = child;
    s.pid = child.pid || null;
    emitState(s);

    function handleStream(streamName, chunk) {
      const text = decodeChunk(chunk);
      const key = streamName === "stderr" ? "remainderErr" : "remainderOut";
      const combined = s[key] + text;
      const parts = combined.split(/\r\n|\n|\r/);
      s[key] = parts.pop() || "";
      for (const line of parts) {
        appendRawLine(s, streamName, line, maxLines);
      }
    }

    child.stdout?.on("data", (buf) => handleStream("stdout", buf));
    child.stderr?.on("data", (buf) => handleStream("stderr", buf));

    child.on("error", (err) => {
      appendRawLine(s, "stderr", `[process error] ${err.message}`, maxLines);
    });

    function finalizeSession(code) {
      if (s.finalized) return;
      s.finalized = true;
      if (s.remainderOut) {
        appendRawLine(s, "stdout", s.remainderOut, maxLines);
        s.remainderOut = "";
      }
      if (s.remainderErr) {
        appendRawLine(s, "stderr", s.remainderErr, maxLines);
        s.remainderErr = "";
      }
      if (s.child) {
        try { s.child.stdout?.destroy(); } catch {}
        try { s.child.stderr?.destroy(); } catch {}
      }
      s.child = null;
      s.exitCode = code ?? -1;
      s.endedAt = Date.now();
      if (s.userStopped) {
        s.status = "stopped";
        appendRawLine(s, "meta", `[stopped] exit=${s.exitCode}, elapsed=${((s.endedAt - s.startedAt) / 1000).toFixed(1)}s`, maxLines);
      } else if (kind === "maven") {
        const ok = s.buildResult === "success" || (s.buildResult !== "failed" && code === 0);
        s.status = ok ? "success" : "failed";
        appendRawLine(
          s,
          "meta",
          `[${ok ? "BUILD SUCCESS" : "BUILD FAILURE"}] exit=${s.exitCode}, elapsed=${((s.endedAt - s.startedAt) / 1000).toFixed(1)}s`,
          maxLines,
        );
      } else {
        s.status = code === 0 ? "stopped" : "failed";
        appendRawLine(
          s,
          "meta",
          `[exited] code=${s.exitCode}, uptime=${((s.endedAt - s.startedAt) / 1000).toFixed(1)}s`,
          maxLines,
        );
      }
      flushBuffer(s);
      emitState(s);

      if (onHistory) {
        onHistory({
          id: s.id,
          kind: s.kind,
          title: s.title,
          projectDir: s.projectDir,
          moduleRel: s.moduleRel,
          command: s.commandDisplay,
          status: s.status,
          exitCode: s.exitCode,
          durationMs: s.endedAt - s.startedAt,
          errorCount: s.errorCount,
          ts: s.startedAt,
        });
      }
    }

    child.on("close", (code) => finalizeSession(code));
    child.on("exit", (code) => {
      // Give stdout/stderr a brief window to drain before finalizing even if a grandchild held a pipe open
      setTimeout(() => finalizeSession(code), 180);
    });

    return snapshotSession(s);
  }

  function runMaven({
    projectDir,
    moduleRel = ".",
    goals = ["clean", "package"],
    profiles = [],
    skipTests = false,
    updateSnapshots = false,
    offline = false,
    parallelThreads = "",
    alsoMake = false,
    extraArgs = "",
    javaHome = "",
    title = "",
  }) {
    const settings = getSettings();
    const exe = resolveMavenExecutable({
      rootDir: projectDir,
      mavenPath: settings.mavenPath,
      useWrapper: settings.useWrapper !== false,
    });

    const args = [];
    const safeGoals = (Array.isArray(goals) ? goals : splitArgsString(goals))
      .map((g) => assertSafeMavenToken(g, "Maven goal"))
      .filter(Boolean);
    if (safeGoals.length === 0) throw new Error("At least one Maven goal is required");
    args.push(...safeGoals);

    if (moduleRel && moduleRel !== ".") {
      const safeMod = assertSafeMavenToken(moduleRel.replace(/\\/g, "/"), "module");
      args.push("-pl", safeMod);
      if (alsoMake) args.push("-am");
    }

    const cleanProfiles = (profiles || [])
      .map((p) => assertSafeMavenToken(p, "profile"))
      .filter(Boolean);
    if (cleanProfiles.length > 0) {
      args.push("-P", cleanProfiles.join(","));
    }

    if (skipTests) args.push("-DskipTests");
    if (updateSnapshots) args.push("-U");
    if (offline) args.push("-o");
    if (parallelThreads) {
      args.push("-T", assertSafeMavenToken(parallelThreads, "threads"));
    }
    if (settings.mavenSettingsXml && settings.mavenSettingsXml.trim()) {
      args.push("-s", settings.mavenSettingsXml.trim());
    }
    if (extraArgs && extraArgs.trim()) {
      for (const tok of splitArgsString(extraArgs)) {
        args.push(assertSafeMavenToken(tok, "extraArgs"));
      }
    }

    const forceUtf8 = settings.forceUtf8 !== false;
    const mvnOpts = [
      settings.mavenJvmOpts || "",
      forceUtf8 && !String(settings.mavenJvmOpts || "").includes("file.encoding")
        ? "-Dfile.encoding=UTF-8"
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    const env = buildCommandEnv({
      javaHome: javaHome || settings.defaultJavaHome || "",
      mavenOpts: mvnOpts,
    });

    const exeLabel = path.basename(exe);
    const commandDisplay = `${exeLabel} ${args.join(" ")}`;
    const displayTitle = title || `${safeGoals.join(" ")}${moduleRel && moduleRel !== "." ? ` (${moduleRel})` : ""}`;

    return spawnManaged({
      sessionId: makeSessionId("mvn"),
      kind: "maven",
      title: displayTitle,
      projectDir,
      moduleRel,
      cwd: projectDir,
      executable: exe,
      args,
      useCmdShell: process.platform === "win32",
      commandDisplay,
      env,
    });
  }

  async function startService(cfg) {
    // Stop existing running session for same serviceId first
    const existing = findActiveServiceSession(cfg.id);
    if (existing) {
      throw new Error(`Service "${cfg.name}" is already running (PID ${existing.pid})`);
    }
    const settings = getSettings();
    const forceUtf8 = settings.forceUtf8 !== false;
    const envVars = parseEnvLines(cfg.envVars || "");
    const javaHome = cfg.javaHome || settings.defaultJavaHome || "";
    const jvmArgs = splitArgsString(cfg.jvmArgs || settings.defaultServiceJvmOpts || "");
    const programArgs = splitArgsString(cfg.programArgs || "");
    const profile = (cfg.profile || "").trim();

    if (forceUtf8 && !jvmArgs.some((a) => a.includes("file.encoding"))) {
      jvmArgs.push("-Dfile.encoding=UTF-8");
    }
    if (cfg.port && !programArgs.some((a) => a.includes("server.port"))) {
      programArgs.push(`--server.port=${cfg.port}`);
    }

    const cwd = cfg.workDir && fs.existsSync(cfg.workDir) ? cfg.workDir : cfg.projectDir;

    if (cfg.mode === "jar") {
      if (!cfg.jarPath || !fs.existsSync(cfg.jarPath)) {
        throw new Error(`JAR not found: ${cfg.jarPath || "(empty)"}. Run "package" first.`);
      }
      const javaExe = resolveJavaExecutable(javaHome);
      const args = [...jvmArgs, "-jar", cfg.jarPath];
      if (profile) args.push(`--spring.profiles.active=${profile}`);
      args.push(...programArgs);
      const env = buildCommandEnv({ javaHome, envVars });
      return spawnManaged({
        sessionId: makeSessionId("svc"),
        kind: "service",
        serviceId: cfg.id,
        title: cfg.name,
        projectDir: cfg.projectDir,
        moduleRel: cfg.moduleRel || ".",
        cwd,
        executable: javaExe,
        args,
        useCmdShell: false,
        commandDisplay: `java ${args.join(" ")}`,
        env,
        expectedPort: cfg.port || null,
      });
    }

    // Default: mvn spring-boot:run
    const exe = resolveMavenExecutable({
      rootDir: cfg.projectDir,
      mavenPath: settings.mavenPath,
      useWrapper: settings.useWrapper !== false,
    });
    const args = ["spring-boot:run"];
    if (cfg.moduleRel && cfg.moduleRel !== ".") {
      args.push("-pl", assertSafeMavenToken(cfg.moduleRel.replace(/\\/g, "/"), "module"));
    }
    if (cfg.mainClass) {
      args.push(`-Dspring-boot.run.main-class=${assertSafeMavenToken(cfg.mainClass, "mainClass")}`);
    }
    if (profile) {
      args.push(`-Dspring-boot.run.profiles=${assertSafeMavenToken(profile, "profile")}`);
    }
    if (jvmArgs.length > 0) {
      args.push(`-Dspring-boot.run.jvmArguments=${jvmArgs.join(" ")}`);
    }
    if (programArgs.length > 0) {
      args.push(`-Dspring-boot.run.arguments=${programArgs.join(" ")}`);
    }
    if (settings.mavenSettingsXml && settings.mavenSettingsXml.trim()) {
      args.push("-s", settings.mavenSettingsXml.trim());
    }
    const mvnOpts = forceUtf8 && !String(settings.mavenJvmOpts || "").includes("file.encoding")
      ? `${settings.mavenJvmOpts || ""} -Dfile.encoding=UTF-8`.trim()
      : settings.mavenJvmOpts || "";
    const env = buildCommandEnv({ javaHome, mavenOpts: mvnOpts, envVars });
    return spawnManaged({
      sessionId: makeSessionId("svc"),
      kind: "service",
      serviceId: cfg.id,
      title: cfg.name,
      projectDir: cfg.projectDir,
      moduleRel: cfg.moduleRel || ".",
      cwd: cfg.projectDir,
      executable: exe,
      args,
      useCmdShell: process.platform === "win32",
      commandDisplay: `${path.basename(exe)} ${args.join(" ")}`,
      env,
      expectedPort: cfg.port || null,
    });
  }

  function findActiveServiceSession(serviceId) {
    for (const s of sessions.values()) {
      if (s.kind === "service" && s.serviceId === serviceId && s.child && !s.finalized) {
        return s;
      }
    }
    return null;
  }

  async function stopSession(sessionId, { force = true } = {}) {
    const s = sessions.get(sessionId);
    if (!s) return { ok: false, error: "Session not found" };
    if (!s.child && s.finalized) return { ok: true, alreadyStopped: true };
    s.userStopped = true;
    s.status = "stopping";
    emitState(s);
    const pid = s.pid;
    if (pid) {
      await killProcessTree(pid, { force });
    }
    if (s.child) {
      try { s.child.kill("SIGKILL"); } catch {}
    }
    // Wait briefly for exit/close event
    await new Promise((resolve) => {
      if (!s.child) return resolve();
      const timer = setTimeout(resolve, 1800);
      const check = () => {
        if (!s.child) {
          clearTimeout(timer);
          resolve();
        } else {
          setTimeout(check, 60);
        }
      };
      check();
    });
    // Guarantee session does NOT stay stuck in "stopping" if a pipe lingered
    if (s.child || !s.finalized) {
      try { s.child?.stdout?.destroy(); } catch {}
      try { s.child?.stderr?.destroy(); } catch {}
      s.child = null;
      if (!s.finalized) {
        s.finalized = true;
        s.endedAt = Date.now();
        s.status = "stopped";
        s.exitCode = s.exitCode ?? -1;
        flushBuffer(s);
        emitState(s);
      }
    }
    return { ok: true, status: s.status };
  }

  async function stopServiceById(serviceId) {
    const active = findActiveServiceSession(serviceId);
    if (!active) return { ok: true, alreadyStopped: true };
    return stopSession(active.id, { force: true });
  }

  function getSessionLogs(sessionId, { tail = 500, filter = "", errorsOnly = false } = {}) {
    const s = sessions.get(sessionId);
    if (!s) return null;
    let lines = s.lines;
    if (errorsOnly) {
      lines = lines.filter((l) => /\b(?:ERROR|Exception|Caused by:|\[ERROR\]|BUILD FAILURE)\b/i.test(stripAnsi(l.text)));
    }
    if (filter && filter.trim()) {
      const needle = filter.trim().toLowerCase();
      lines = lines.filter((l) => stripAnsi(l.text).toLowerCase().includes(needle));
    }
    const maxTail = Math.max(1, Math.min(5000, Number(tail || 500)));
    const slice = lines.slice(-maxTail);
    return {
      session: snapshotSession(s),
      totalLines: s.lines.length,
      filteredLines: lines.length,
      lines: slice,
    };
  }

  function clearSessionLogs(sessionId) {
    const s = sessions.get(sessionId);
    if (!s) return false;
    s.lines = [];
    s.errorCount = 0;
    emitState(s);
    return true;
  }

  function removeSession(sessionId) {
    const s = sessions.get(sessionId);
    if (!s) return false;
    if (s.child) return false;
    if (s.flushTimer) clearTimeout(s.flushTimer);
    sessions.delete(sessionId);
    return true;
  }

  function listSessions() {
    return [...sessions.values()]
      .sort((a, b) => b.startedAt - a.startedAt)
      .map(snapshotSession);
  }

  async function refreshMemoryStats() {
    const active = [...sessions.values()].filter((s) => s.child && s.pid);
    if (active.length === 0) return {};
    const stats = await sampleMemoryForPids(active.map((s) => s.pid));
    for (const s of active) {
      if (stats[s.pid] !== undefined) {
        s.memMB = stats[s.pid];
        emitState(s);
      }
    }
    return stats;
  }

  async function disposeAll() {
    const active = [...sessions.values()].filter((s) => s.child && s.pid);
    await Promise.all(active.map((s) => stopSession(s.id, { force: true })));
    for (const s of sessions.values()) {
      if (s.flushTimer) clearTimeout(s.flushTimer);
    }
  }

  return {
    runMaven,
    startService,
    stopSession,
    stopServiceById,
    findActiveServiceSession,
    getSessionLogs,
    clearSessionLogs,
    removeSession,
    listSessions,
    refreshMemoryStats,
    disposeAll,
  };
}

function parseEnvLines(text) {
  const out = {};
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) out[k] = v;
  }
  return out;
}
