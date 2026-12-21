/**
 * Mcode Java / Maven Workbench — @mvn mention and controlled AI tools.
 * All write tools (run_maven, service_control, kill_port) require host approval.
 */
import { stripAnsi } from "./proc-manager.mjs";

const ALL_TOOL_SUGGESTIONS = [
  "plugin_javarun_list_projects",
  "plugin_javarun_list_services",
  "plugin_javarun_get_logs",
  "plugin_javarun_check_port",
  "plugin_javarun_run_maven",
  "plugin_javarun_service_control",
  "plugin_javarun_kill_port",
];

function trimText(str, maxBytes = 28 * 1024) {
  const buf = Buffer.from(String(str || ""), "utf8");
  if (buf.length <= maxBytes) return { text: String(str || ""), truncated: false };
  return {
    text: `${buf.subarray(0, maxBytes).toString("utf8")}\n...(truncated)`,
    truncated: true,
  };
}

export function registerJavaAi(bridge, ctx) {
  const {
    getProjects,
    getServices,
    procManager,
    checkPort,
    killProcessTree,
    rescanProjects,
  } = ctx;

  /* ── @mvn mention provider ── */
  bridge.mentions.register("mvn", {
    async search(query, { limit = 12 } = {}) {
      const q = String(query || "").trim().toLowerCase();
      const items = [];
      const projects = getProjects();
      const services = getServices();
      const sessions = procManager.listSessions();

      // Services first
      for (const svc of services) {
        const active = procManager.findActiveServiceSession(svc.id);
        const label = svc.name;
        const detail = [svc.moduleRel !== "." ? svc.moduleRel : "", svc.port ? `:${svc.port}` : "", svc.profile ? `[${svc.profile}]` : ""]
          .filter(Boolean)
          .join(" ");
        if (q && !`${label} ${detail} ${svc.mainClass || ""}`.toLowerCase().includes(q)) continue;
        items.push({
          id: `svc:${svc.id}`,
          label,
          detail: detail || svc.mode,
          group: "Services",
          icon: "play",
          badge: active
            ? { text: active.status === "running" ? "running" : active.status, tone: active.status === "running" ? "success" : "warning" }
            : { text: "stopped", tone: "neutral" },
        });
      }

      // Maven projects & modules
      for (const p of projects) {
        if (!q || `${p.name} ${p.artifactId} ${p.rootDir}`.toLowerCase().includes(q)) {
          items.push({
            id: `proj:${p.id}`,
            label: p.artifactId || p.name,
            detail: `${p.modules.length} module(s) · ${p.rootDir}`,
            group: "Maven Projects",
            icon: "package",
            badge: p.hasWrapper ? { text: "mvnw", tone: "info" } : undefined,
          });
        }
        for (const m of p.modules) {
          if (m.relPath === ".") continue;
          const hay = `${m.artifactId} ${m.name} ${m.relPath}`.toLowerCase();
          if (q && !hay.includes(q)) continue;
          items.push({
            id: `mod:${m.id}`,
            label: m.artifactId,
            detail: `${p.artifactId}/${m.relPath} (${m.packaging})`,
            group: "Modules",
            icon: m.isSpringBoot ? "zap" : "box",
            badge: m.isSpringBoot ? { text: "Boot", tone: "success" } : undefined,
          });
        }
      }

      // Active / recent build sessions
      for (const s of sessions.slice(0, 6)) {
        if (q && !`${s.title} ${s.commandDisplay}`.toLowerCase().includes(q)) continue;
        items.push({
          id: `ses:${s.id}`,
          label: s.title,
          detail: `${s.kind} · ${s.status}${s.errorCount ? ` · ${s.errorCount} err` : ""}`,
          group: "Recent Logs",
          icon: "terminal",
          badge: {
            text: s.status,
            tone: s.status === "success" || s.status === "running" ? "success" : s.status === "failed" ? "danger" : "neutral",
          },
        });
      }

      return items.slice(0, limit);
    },

    async resolve(itemId) {
      const id = String(itemId || "");
      const projects = getProjects();
      const services = getServices();

      if (id.startsWith("svc:")) {
        const svcId = id.slice(4);
        const svc = services.find((x) => x.id === svcId);
        if (!svc) return { contextText: `Service not found: ${svcId}`, suggestedTools: ALL_TOOL_SUGGESTIONS };
        const active = procManager.findActiveServiceSession(svc.id);
        const lines = [
          `# Java Service: ${svc.name}`,
          `- ID: \`${svc.id}\``,
          `- Project: \`${svc.projectDir}\``,
          `- Module: \`${svc.moduleRel || "."}\``,
          `- Mode: \`${svc.mode}\``,
          svc.mainClass ? `- Main Class: \`${svc.mainClass}\`` : "",
          svc.jarPath ? `- JAR: \`${svc.jarPath}\`` : "",
          svc.profile ? `- Profile: \`${svc.profile}\`` : "",
          svc.port ? `- Port: \`${svc.port}\`` : "",
          `- Status: ${active ? `${active.status} (PID ${active.pid}, session ${active.id})` : "stopped"}`,
        ].filter(Boolean);
        if (active) {
          const logData = procManager.getSessionLogs(active.id, { tail: 40 });
          if (logData?.lines?.length) {
            lines.push("\n## Recent Logs (tail 40)");
            lines.push("```text");
            lines.push(logData.lines.map((l) => stripAnsi(l.text)).join("\n"));
            lines.push("```");
          }
        }
        const trimmed = trimText(lines.join("\n"));
        return {
          contextText: trimmed.text,
          summary: `${svc.name} (${active ? active.status : "stopped"})`,
          suggestedTools: ALL_TOOL_SUGGESTIONS,
          truncated: trimmed.truncated,
        };
      }

      if (id.startsWith("proj:")) {
        const projId = id.slice(5);
        const p = projects.find((x) => x.id === projId);
        if (!p) return { contextText: `Project not found: ${projId}`, suggestedTools: ALL_TOOL_SUGGESTIONS };
        const lines = [
          `# Maven Project: ${p.name}`,
          `- Root: \`${p.rootDir}\``,
          `- Coordinates: \`${p.groupId}:${p.artifactId}:${p.version}\``,
          p.javaVersion ? `- Java Version: \`${p.javaVersion}\`` : "",
          `- Wrapper: ${p.hasWrapper ? "yes" : "no"}`,
          p.profiles.length ? `- Profiles: ${p.profiles.join(", ")}` : "",
          `\n## Modules (${p.modules.length})`,
          ...p.modules.map((m) => `- \`${m.relPath}\` — ${m.artifactId} (${m.packaging}${m.isSpringBoot ? ", Spring Boot" : ""}${m.detectedPort ? `, port ${m.detectedPort}` : ""})`),
        ].filter(Boolean);
        const trimmed = trimText(lines.join("\n"));
        return {
          contextText: trimmed.text,
          summary: `${p.artifactId} (${p.modules.length} modules)`,
          suggestedTools: ALL_TOOL_SUGGESTIONS,
          truncated: trimmed.truncated,
        };
      }

      if (id.startsWith("mod:")) {
        const modId = id.slice(4);
        for (const p of projects) {
          const m = p.modules.find((x) => x.id === modId);
          if (m) {
            const lines = [
              `# Maven Module: ${m.artifactId}`,
              `- Project Root: \`${p.rootDir}\``,
              `- Module Path: \`${m.relPath}\``,
              `- Coordinates: \`${m.groupId}:${m.artifactId}:${m.version}\` (${m.packaging})`,
              m.javaVersion ? `- Java Version: \`${m.javaVersion}\`` : "",
              m.isSpringBoot ? "- Spring Boot: yes" : "",
              m.detectedPort ? `- Detected Port: ${m.detectedPort}` : "",
              m.mainClasses.length ? `- Main Classes: ${m.mainClasses.map((c) => c.className).join(", ")}` : "",
              m.targetJars.length ? `- Built JARs: ${m.targetJars.map((j) => j.name).join(", ")}` : "- Built JARs: (none yet)",
            ].filter(Boolean);
            const trimmed = trimText(lines.join("\n"));
            return {
              contextText: trimmed.text,
              summary: `${p.artifactId}/${m.relPath}`,
              suggestedTools: ALL_TOOL_SUGGESTIONS,
              truncated: trimmed.truncated,
            };
          }
        }
      }

      if (id.startsWith("ses:")) {
        const sesId = id.slice(4);
        const logData = procManager.getSessionLogs(sesId, { tail: 80 });
        if (!logData) return { contextText: `Session not found: ${sesId}`, suggestedTools: ALL_TOOL_SUGGESTIONS };
        const s = logData.session;
        const lines = [
          `# Session: ${s.title}`,
          `- ID: \`${s.id}\` | Kind: ${s.kind} | Status: ${s.status} | Errors: ${s.errorCount}`,
          `- Command: \`${s.commandDisplay}\``,
          "\n## Logs (tail 80)",
          "```text",
          logData.lines.map((l) => stripAnsi(l.text)).join("\n"),
          "```",
        ];
        const trimmed = trimText(lines.join("\n"));
        return {
          contextText: trimmed.text,
          summary: `${s.title} (${s.status})`,
          suggestedTools: ALL_TOOL_SUGGESTIONS,
          truncated: trimmed.truncated,
        };
      }

      return { contextText: `Unknown @mvn reference: ${id}`, suggestedTools: ALL_TOOL_SUGGESTIONS };
    },
  });

  /* ── Readonly Tools ── */
  bridge.tools.register(
    {
      name: "list_projects",
      description: "List user-added Maven projects, modules, profiles, detected Spring Boot main classes, and ports.",
      inputSchema: {
        type: "object",
        properties: {
          rescan: { type: "boolean", description: "Force rescan user-added project directories before listing." },
        },
      },
      riskLevel: "readonly",
      activation: "on-mention",
    },
    async (args) => {
      if (args.rescan) await rescanProjects();
      const projects = getProjects().map((p) => ({
        name: p.name,
        rootDir: p.rootDir,
        coordinates: `${p.groupId}:${p.artifactId}:${p.version}`,
        javaVersion: p.javaVersion,
        hasWrapper: p.hasWrapper,
        profiles: p.profiles,
        modules: p.modules.map((m) => ({
          relPath: m.relPath,
          artifactId: m.artifactId,
          packaging: m.packaging,
          isSpringBoot: m.isSpringBoot,
          detectedPort: m.detectedPort,
          mainClasses: m.mainClasses.map((c) => c.className),
          jars: m.targetJars.map((j) => j.name),
        })),
      }));
      return { content: JSON.stringify({ count: projects.length, projects }, null, 2) };
    },
  );

  bridge.tools.register(
    {
      name: "list_services",
      description: "List configured Java / Spring Boot service run configurations and live running sessions (status, PID, port, URL, memory).",
      inputSchema: { type: "object", properties: {} },
      riskLevel: "readonly",
      activation: "on-mention",
    },
    async () => {
      const sessions = procManager.listSessions();
      const services = getServices().map((svc) => {
        const active = sessions.find((s) => s.kind === "service" && s.serviceId === svc.id && (s.status === "starting" || s.status === "running" || s.status === "stopping"));
        return {
          id: svc.id,
          name: svc.name,
          projectDir: svc.projectDir,
          moduleRel: svc.moduleRel,
          mode: svc.mode,
          profile: svc.profile,
          port: active?.detectedPort || svc.port || null,
          status: active?.status || "stopped",
          pid: active?.pid || null,
          sessionId: active?.id || null,
          startedUrl: active?.startedUrl || null,
          memMB: active?.memMB ?? null,
        };
      });
      return {
        content: JSON.stringify({ services, recentSessions: sessions.slice(0, 10) }, null, 2),
      };
    },
  );

  bridge.tools.register(
    {
      name: "get_logs",
      description: "Read tail logs (optionally filtered by keyword or errors only) for a Maven build or Java service session.",
      inputSchema: {
        type: "object",
        properties: {
          sessionId: { type: "string", description: "Session ID returned by list_services, run_maven, or service_control." },
          tail: { type: "number", description: "Number of trailing lines to return (default 120, max 500)." },
          filter: { type: "string", description: "Optional case-insensitive substring filter." },
          errorsOnly: { type: "boolean", description: "When true, only include error / exception lines." },
        },
        required: ["sessionId"],
      },
      riskLevel: "readonly",
      activation: "on-mention",
    },
    async (args) => {
      const data = procManager.getSessionLogs(String(args.sessionId || ""), {
        tail: Math.min(500, Math.max(10, Number(args.tail || 120))),
        filter: String(args.filter || ""),
        errorsOnly: Boolean(args.errorsOnly),
      });
      if (!data) return { content: `Session not found: ${args.sessionId}`, isError: true };
      const body = [
        `Session: ${data.session.title} (${data.session.status}, lines=${data.totalLines}, errors=${data.session.errorCount})`,
        "---",
        ...data.lines.map((l) => stripAnsi(l.text)),
      ].join("\n");
      return { content: trimText(body, 48 * 1024).text };
    },
  );

  bridge.tools.register(
    {
      name: "check_port",
      description: "Check which process (PID, name, memory) is currently listening on a local TCP port.",
      inputSchema: {
        type: "object",
        properties: {
          port: { type: "number", description: "TCP port number (1-65535)." },
        },
        required: ["port"],
      },
      riskLevel: "readonly",
      activation: "on-mention",
    },
    async (args) => {
      const res = await checkPort(Number(args.port));
      return { content: JSON.stringify(res, null, 2) };
    },
  );

  /* ── Write Tools (require host approval card) ── */
  bridge.tools.register(
    {
      name: "run_maven",
      description: "Execute a Maven command (e.g. clean package, clean install, compile, test, dependency:tree) on a workspace project or module.",
      inputSchema: {
        type: "object",
        properties: {
          projectDir: { type: "string", description: "Root directory of the Maven project." },
          moduleRel: { type: "string", description: "Optional module relative path for -pl (e.g. order-service)." },
          goals: { type: "array", items: { type: "string" }, description: "Maven goals/phases, e.g. [\"clean\", \"package\"]." },
          profiles: { type: "array", items: { type: "string" }, description: "Optional Maven profiles (-P)." },
          skipTests: { type: "boolean", description: "Pass -DskipTests (default true)." },
          alsoMake: { type: "boolean", description: "Pass -am when targeting a module with -pl." },
          offline: { type: "boolean", description: "Pass -o (offline mode)." },
          updateSnapshots: { type: "boolean", description: "Pass -U (force snapshot update)." },
          extraArgs: { type: "string", description: "Optional extra CLI arguments." },
        },
        required: ["projectDir", "goals"],
      },
      riskLevel: "write",
      activation: "on-mention",
    },
    async (args) => {
      const session = procManager.runMaven({
        projectDir: String(args.projectDir),
        moduleRel: args.moduleRel ? String(args.moduleRel) : ".",
        goals: Array.isArray(args.goals) ? args.goals.map(String) : ["clean", "package"],
        profiles: Array.isArray(args.profiles) ? args.profiles.map(String) : [],
        skipTests: args.skipTests !== false,
        alsoMake: Boolean(args.alsoMake),
        offline: Boolean(args.offline),
        updateSnapshots: Boolean(args.updateSnapshots),
        extraArgs: args.extraArgs ? String(args.extraArgs) : "",
      });
      return {
        content: JSON.stringify({
          started: true,
          sessionId: session.id,
          title: session.title,
          command: session.commandDisplay,
          pid: session.pid,
          hint: "Call get_logs with this sessionId to inspect build progress and result.",
        }, null, 2),
      };
    },
  );

  bridge.tools.register(
    {
      name: "service_control",
      description: "Start, stop, or restart a configured Java / Spring Boot service in the workbench.",
      inputSchema: {
        type: "object",
        properties: {
          serviceId: { type: "string", description: "Service configuration ID from list_services." },
          action: { type: "string", enum: ["start", "stop", "restart"], description: "Lifecycle action to perform." },
        },
        required: ["serviceId", "action"],
      },
      riskLevel: "write",
      activation: "on-mention",
    },
    async (args) => {
      const svcId = String(args.serviceId || "");
      const action = String(args.action || "");
      const svc = getServices().find((s) => s.id === svcId);
      if (!svc) return { content: `Service config not found: ${svcId}`, isError: true };
      if (action === "stop") {
        const res = await procManager.stopServiceById(svcId);
        return { content: JSON.stringify({ action: "stop", service: svc.name, ...res }) };
      }
      if (action === "restart") {
        await procManager.stopServiceById(svcId);
      }
      const session = await procManager.startService(svc);
      return {
        content: JSON.stringify({
          action,
          service: svc.name,
          sessionId: session.id,
          pid: session.pid,
          status: session.status,
          command: session.commandDisplay,
        }, null, 2),
      };
    },
  );

  bridge.tools.register(
    {
      name: "kill_port",
      description: "Force-terminate the process(es) currently occupying a local TCP port.",
      inputSchema: {
        type: "object",
        properties: {
          port: { type: "number", description: "TCP port number whose owner process will be killed." },
        },
        required: ["port"],
      },
      riskLevel: "write",
      activation: "on-mention",
    },
    async (args) => {
      const port = Number(args.port);
      const info = await checkPort(port);
      if (!info.inUse) {
        return { content: JSON.stringify({ port, killed: [], message: "Port is already free." }) };
      }
      const killed = [];
      for (const proc of info.processes) {
        await killProcessTree(proc.pid, { force: true });
        killed.push(proc);
      }
      return { content: JSON.stringify({ port, killed }, null, 2) };
    },
  );
}
