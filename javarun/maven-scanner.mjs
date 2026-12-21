/**
 * Zero-dependency Maven & Spring Boot project scanner + JDK detector.
 * Pure Node ESM (no external npm packages).
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set([
  ".git",
  ".idea",
  ".vscode",
  ".mvn",
  ".gradle",
  "node_modules",
  "target",
  "build",
  "dist",
  "out",
  "bin",
  "__pycache__",
]);

/* ── Minimal XML helpers tailored for pom.xml ── */

function stripXmlComments(xml) {
  return xml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, inner) => escapeXml(inner));
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function unescapeXml(str) {
  return String(str)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

/**
 * Strip nested direct children by tag so top-level tag matching doesn't accidentally
 * pick up values from <dependencies>, <build>, <profiles>, etc.
 */
function extractTagBlock(xml, tag) {
  const openRe = new RegExp(`<${tag}(?:\\s[^>]*)?>`, "i");
  const m = openRe.exec(xml);
  if (!m) return null;
  const start = m.index + m[0].length;
  const re = new RegExp(`<(\\/?)${tag}(?:\\s[^>]*)?(\\/?)>`, "gi");
  re.lastIndex = start;
  let depth = 1;
  let cur;
  while ((cur = re.exec(xml)) !== null) {
    if (cur[2] === "/") continue;
    if (cur[1] === "/") {
      depth -= 1;
      if (depth === 0) return xml.slice(start, cur.index);
    } else {
      depth += 1;
    }
  }
  return null;
}

function extractAllTagBlocks(xml, tag) {
  const results = [];
  const re = new RegExp(`<(\\/?)${tag}(?:\\s[^>]*)?(\\/?)>`, "gi");
  let depth = 0;
  let contentStart = -1;
  let cur;
  while ((cur = re.exec(xml)) !== null) {
    if (cur[2] === "/") {
      if (depth === 0) results.push("");
      continue;
    }
    if (cur[1] === "/") {
      depth -= 1;
      if (depth === 0 && contentStart >= 0) {
        results.push(xml.slice(contentStart, cur.index));
        contentStart = -1;
      }
    } else {
      if (depth === 0) contentStart = cur.index + cur[0].length;
      depth += 1;
    }
  }
  return results;
}

function parseDirectChildrenMap(xml) {
  const map = new Map();
  const re = /<(\/?)([A-Za-z_][\w.:-]*)(?:\s[^>]*)?(\/?)>/g;
  let depth = 0;
  let currentTag = null;
  let contentStart = -1;
  let cur;
  while ((cur = re.exec(xml)) !== null) {
    const isClose = cur[1] === "/";
    const tag = cur[2];
    const isSelf = cur[3] === "/";
    if (isSelf) continue;
    if (!isClose) {
      if (depth === 0) {
        currentTag = tag;
        contentStart = cur.index + cur[0].length;
      }
      depth += 1;
    } else {
      depth -= 1;
      if (depth === 0 && currentTag === tag && contentStart >= 0) {
        const rawVal = xml.slice(contentStart, cur.index);
        if (!map.has(tag)) map.set(tag, []);
        map.get(tag).push(rawVal);
        currentTag = null;
        contentStart = -1;
      }
    }
  }
  return map;
}

function firstText(map, key) {
  const arr = map.get(key);
  if (!arr || arr.length === 0) return "";
  return unescapeXml(arr[0].replace(/<[^>]*>/g, ""));
}

export function parsePomXml(rawXml) {
  const clean = stripXmlComments(rawXml);
  const projectBody = extractTagBlock(clean, "project") ?? clean;
  const top = parseDirectChildrenMap(projectBody);

  const parentXml = top.get("parent")?.[0] || "";
  const parentMap = parentXml ? parseDirectChildrenMap(parentXml) : new Map();
  const parent = parentXml
    ? {
        groupId: firstText(parentMap, "groupId"),
        artifactId: firstText(parentMap, "artifactId"),
        version: firstText(parentMap, "version"),
      }
    : null;

  const groupId = firstText(top, "groupId") || parent?.groupId || "";
  const artifactId = firstText(top, "artifactId");
  const version = firstText(top, "version") || parent?.version || "";
  const packaging = firstText(top, "packaging") || "jar";
  const name = firstText(top, "name") || artifactId;

  const modulesXml = top.get("modules")?.[0] || "";
  const moduleSet = new Set(
    extractAllTagBlocks(modulesXml, "module")
      .map((m) => unescapeXml(m))
      .filter(Boolean),
  );

  const propertiesXml = top.get("properties")?.[0] || "";
  const properties = {};
  if (propertiesXml) {
    const propMap = parseDirectChildrenMap(propertiesXml);
    for (const [k, vals] of propMap.entries()) {
      properties[k] = unescapeXml(vals[0].replace(/<[^>]*>/g, ""));
    }
  }

  const profilesXml = top.get("profiles")?.[0] || "";
  const profiles = extractAllTagBlocks(profilesXml, "profile")
    .map((pXml) => {
      const pMap = parseDirectChildrenMap(pXml);
      const id = firstText(pMap, "id");
      const activeByDefault = /<activeByDefault>\s*true\s*<\/activeByDefault>/i.test(
        pMap.get("activation")?.[0] || "",
      );
      // Also collect any <modules> declared inside profiles
      const pModsXml = pMap.get("modules")?.[0] || "";
      if (pModsXml) {
        for (const pm of extractAllTagBlocks(pModsXml, "module")) {
          const cleanMod = unescapeXml(pm);
          if (cleanMod) moduleSet.add(cleanMod);
        }
      }
      return id ? { id, activeByDefault } : null;
    })
    .filter(Boolean);
  const modules = [...moduleSet];

  const buildXml = top.get("build")?.[0] || "";
  const pluginsXml = extractTagBlock(buildXml, "plugins") || "";
  const hasSpringBootPlugin = /spring-boot-maven-plugin/i.test(pluginsXml) ||
    /spring-boot-maven-plugin/i.test(extractTagBlock(buildXml, "pluginManagement") || "");
  const hasSpringBootDep = /spring-boot-starter/i.test(top.get("dependencies")?.[0] || "");

  const javaVersion =
    properties["java.version"] ||
    properties["maven.compiler.release"] ||
    properties["maven.compiler.source"] ||
    properties["maven.compiler.target"] ||
    "";

  const finalName = firstText(parseDirectChildrenMap(buildXml), "finalName") || "";

  return {
    groupId,
    artifactId,
    version,
    packaging,
    name,
    parent,
    modules,
    properties,
    profiles,
    javaVersion,
    finalName,
    isSpringBoot: hasSpringBootPlugin || hasSpringBootDep,
    hasSpringBootPlugin,
  };
}

/* ── Application config parser (server.port, spring.application.name, profiles) ── */

function parseSimpleYamlConfig(text) {
  const result = { port: null, appName: "", activeProfile: "", contextPath: "" };
  const lines = text.split(/\r?\n/);
  const stack = [];
  for (const rawLine of lines) {
    if (/^\s*#/.test(rawLine) || !rawLine.trim()) continue;
    if (/^\s*---/.test(rawLine)) {
      stack.length = 0;
      continue;
    }
    const m = /^(\s*)([A-Za-z0-9_.-]+)\s*:\s*(.*?)\s*$/.exec(rawLine);
    if (!m) continue;
    const indent = m[1].length;
    const key = m[2];
    let val = m[3].replace(/\s+#.*$/, "").trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }
    stack.push({ indent, key });
    const fullKey = stack.map((s) => s.key).join(".");
    if (!val) continue;
    if (fullKey === "server.port" && !result.port) {
      const p = Number(val);
      if (Number.isInteger(p) && p > 0 && p <= 65535) result.port = p;
    } else if (fullKey === "spring.application.name" && !result.appName) {
      result.appName = val;
    } else if (
      (fullKey === "spring.profiles.active" || fullKey === "spring.profiles.default") &&
      !result.activeProfile
    ) {
      result.activeProfile = val;
    } else if (
      (fullKey === "server.servlet.context-path" || fullKey === "server.context-path") &&
      !result.contextPath
    ) {
      result.contextPath = val;
    }
  }
  return result;
}

function parsePropertiesConfig(text) {
  const result = { port: null, appName: "", activeProfile: "", contextPath: "" };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    const idx = line.search(/[=:]/);
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key === "server.port" && !result.port) {
      const p = Number(val);
      if (Number.isInteger(p) && p > 0 && p <= 65535) result.port = p;
    } else if (key === "spring.application.name" && !result.appName) {
      result.appName = val;
    } else if (key === "spring.profiles.active" && !result.activeProfile) {
      result.activeProfile = val;
    } else if (
      (key === "server.servlet.context-path" || key === "server.context-path") &&
      !result.contextPath
    ) {
      result.contextPath = val;
    }
  }
  return result;
}

async function inspectSpringConfig(moduleDir) {
  const resDirs = [
    path.join(moduleDir, "src", "main", "resources"),
    path.join(moduleDir, "src", "main", "resources", "config"),
  ];
  const info = {
    port: null,
    appName: "",
    activeProfile: "",
    contextPath: "",
    profiles: [],
    profilePorts: {},
  };
  const profileSet = new Set();
  const baseFiles = ["application.yml", "application.yaml", "application.properties", "bootstrap.yml", "bootstrap.yaml", "bootstrap.properties"];

  for (const resDir of resDirs) {
    let entries;
    try {
      entries = await fsp.readdir(resDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const name of baseFiles) {
      const fp = path.join(resDir, name);
      try {
        const txt = await fsp.readFile(fp, "utf8");
        const parsed = name.endsWith(".properties")
          ? parsePropertiesConfig(txt)
          : parseSimpleYamlConfig(txt);
        if (!info.port && parsed.port) info.port = parsed.port;
        if (!info.appName && parsed.appName) info.appName = parsed.appName;
        if (!info.activeProfile && parsed.activeProfile) info.activeProfile = parsed.activeProfile;
        if (!info.contextPath && parsed.contextPath) info.contextPath = parsed.contextPath;
      } catch {
        // missing file
      }
    }

    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const m = /^(?:application|bootstrap)-([A-Za-z0-9._-]+)\.(yml|yaml|properties)$/i.exec(ent.name);
      if (!m) continue;
      const profileName = m[1];
      profileSet.add(profileName);
      try {
        const txt = await fsp.readFile(path.join(resDir, ent.name), "utf8");
        const parsed = m[2].toLowerCase() === "properties"
          ? parsePropertiesConfig(txt)
          : parseSimpleYamlConfig(txt);
        if (parsed.port && !info.profilePorts[profileName]) {
          info.profilePorts[profileName] = parsed.port;
        }
      } catch {
        // ignore unreadable
      }
    }
  }
  info.profiles = [...profileSet].sort();
  return info;
}

/* ── Main class scanner ── */

function stripJavaComments(code) {
  return String(code || "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\r\n]*/g, "");
}

async function scanJavaMainClasses(moduleDir, maxFiles = 20000) {
  const srcRoot = path.join(moduleDir, "src", "main", "java");
  const mainClasses = [];
  const likelyFiles = [];
  const otherFiles = [];

  async function collectFiles(dir) {
    if (likelyFiles.length + otherFiles.length >= maxFiles) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (likelyFiles.length + otherFiles.length >= maxFiles) return;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        await collectFiles(full);
      } else if (ent.isFile() && ent.name.endsWith(".java")) {
        if (/(?:Application|App|Boot|Main|Server|Starter|Bootstrap|Launcher)\.java$/i.test(ent.name)) {
          likelyFiles.push(full);
        } else {
          otherFiles.push(full);
        }
      }
    }
  }

  await collectFiles(srcRoot);
  // Check likely entry-point filenames first for instant discovery in huge enterprise repos
  const ordered = [...likelyFiles, ...otherFiles];

  for (const full of ordered) {
    let raw;
    try {
      const st = await fsp.stat(full);
      if (st.size > 512 * 1024) continue;
      raw = await fsp.readFile(full, "utf8");
    } catch {
      continue;
    }
    const content = stripJavaComments(raw);
    const hasSpringBootAnnotation =
      /@(?:org\.springframework\.boot\.autoconfigure\.)?SpringBootApplication\b/.test(content) ||
      (/@EnableAutoConfiguration\b/.test(content) && /@SpringBootConfiguration\b/.test(content));
    const hasSpringRunCall = /\bSpringApplication(?:Builder)?\s*(?:\.\s*run\s*\(|\()/.test(content);
    const isSpringBoot = hasSpringBootAnnotation || hasSpringRunCall;
    const hasMain =
      /\b(?:public\s+static|static\s+public)\s+(?:final\s+)?void\s+main\s*\(\s*(?:final\s+)?String\s*(?:\[\s*\]|\.\.\.)?\s*\w*(?:\s*\[\s*\])?\s*\)/.test(content);
    if (!isSpringBoot && !hasMain) continue;
    // Skip interfaces/abstract base classes unless they actually have a main method
    if (!hasMain && /\babstract\s+class\b/.test(content)) continue;

    const pkgMatch = /^\s*package\s+([A-Za-z_][\w.]*)\s*;/m.exec(content);
    const clsMatch =
      /\bpublic\s+(?:final\s+)?class\s+([A-Za-z_]\w*)\b/.exec(content) ||
      /\bclass\s+([A-Za-z_]\w*)\b/.exec(content);
    const simpleName = clsMatch ? clsMatch[1] : path.basename(full, ".java");
    const className = pkgMatch ? `${pkgMatch[1]}.${simpleName}` : simpleName;
    mainClasses.push({
      className,
      simpleName,
      filePath: full,
      isSpringBoot,
    });
  }

  // Spring Boot apps first
  mainClasses.sort((a, b) => Number(b.isSpringBoot) - Number(a.isSpringBoot) || a.simpleName.localeCompare(b.simpleName));
  return mainClasses;
}

/* ── Built JAR scanner ── */

export async function listTargetJars(moduleDir) {
  const targetDir = path.join(moduleDir, "target");
  let entries;
  try {
    entries = await fsp.readdir(targetDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const jars = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (!ent.name.endsWith(".jar")) continue;
    if (/(?:-sources|-javadoc|-tests|original-)/i.test(ent.name)) continue;
    const full = path.join(targetDir, ent.name);
    try {
      const st = await fsp.stat(full);
      jars.push({
        name: ent.name,
        path: full,
        sizeBytes: st.size,
        mtimeMs: st.mtimeMs,
      });
    } catch {
      // ignore
    }
  }
  jars.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return jars;
}

/* ── Project & Multi-module scanner ── */

async function scanSingleModule(rootDir, moduleDir, depth = 0, parentId = null) {
  const pomPath = path.join(moduleDir, "pom.xml");
  let rawPom;
  try {
    rawPom = await fsp.readFile(pomPath, "utf8");
  } catch {
    return null;
  }
  const parsed = parsePomXml(rawPom);
  const relPath = path.relative(rootDir, moduleDir).replace(/\\/g, "/") || ".";
  const hasSrcJava = fs.existsSync(path.join(moduleDir, "src", "main", "java"));
  const hasSrcRes = fs.existsSync(path.join(moduleDir, "src", "main", "resources"));
  const [springCfg, mainClasses, targetJars] = await Promise.all([
    parsed.packaging === "pom" && !hasSrcRes
      ? Promise.resolve({ port: null, appName: "", activeProfile: "", contextPath: "", profiles: [], profilePorts: {} })
      : inspectSpringConfig(moduleDir),
    parsed.packaging === "pom" && !hasSrcJava
      ? Promise.resolve([])
      : scanJavaMainClasses(moduleDir),
    parsed.packaging === "pom" && !hasSrcJava
      ? Promise.resolve([])
      : listTargetJars(moduleDir),
  ]);

  const id = `${rootDir}::${relPath}`;
  const hasSpringBootApp = mainClasses.some((c) => c.isSpringBoot);
  const mod = {
    id,
    rootDir,
    moduleDir,
    relPath,
    depth,
    parentId,
    pomPath,
    groupId: parsed.groupId,
    artifactId: parsed.artifactId || path.basename(moduleDir),
    version: parsed.version,
    packaging: parsed.packaging,
    name: parsed.name || parsed.artifactId || path.basename(moduleDir),
    javaVersion: parsed.javaVersion,
    finalName: parsed.finalName,
    profiles: parsed.profiles,
    springProfiles: springCfg.profiles,
    profilePorts: springCfg.profilePorts,
    detectedPort: springCfg.port,
    appName: springCfg.appName,
    activeProfile: springCfg.activeProfile,
    contextPath: springCfg.contextPath,
    isSpringBoot: parsed.isSpringBoot || hasSpringBootApp,
    hasSpringBootPlugin: parsed.hasSpringBootPlugin,
    mainClasses,
    targetJars,
    childModules: parsed.modules,
  };
  return mod;
}

export async function scanMavenRoot(rootDir) {
  const normalizedRoot = path.resolve(rootDir);
  const hasWrapperWin = fs.existsSync(path.join(normalizedRoot, "mvnw.cmd"));
  const hasWrapperUnix = fs.existsSync(path.join(normalizedRoot, "mvnw"));
  const rootPomPath = path.join(normalizedRoot, "pom.xml");
  if (!fs.existsSync(rootPomPath)) {
    return null;
  }

  const modules = [];
  const visitedDirs = new Set();

  async function recurse(dir, depth, parentId) {
    const resolved = path.resolve(dir);
    if (visitedDirs.has(resolved) || depth > 5) return;
    visitedDirs.add(resolved);
    const mod = await scanSingleModule(normalizedRoot, resolved, depth, parentId);
    if (!mod) return;
    modules.push(mod);
    for (const childRel of mod.childModules) {
      const childDir = path.resolve(resolved, childRel);
      if (childDir.startsWith(normalizedRoot) && fs.existsSync(path.join(childDir, "pom.xml"))) {
        await recurse(childDir, depth + 1, mod.id);
      }
    }
    // Also discover direct child Maven modules even if not listed in root <modules>
    if (mod.packaging === "pom" && mod.childModules.length === 0) {
      try {
        const entries = await fsp.readdir(resolved, { withFileTypes: true });
        for (const ent of entries) {
          if (!ent.isDirectory() || SKIP_DIRS.has(ent.name)) continue;
          const childDir = path.join(resolved, ent.name);
          if (fs.existsSync(path.join(childDir, "pom.xml"))) {
            await recurse(childDir, depth + 1, mod.id);
          }
        }
      } catch {
        // ignore
      }
    }
  }

  await recurse(normalizedRoot, 0, null);
  const rootMod = modules[0];
  const allProfiles = new Set();
  for (const m of modules) {
    for (const p of m.profiles) allProfiles.add(p.id);
  }

  return {
    id: normalizedRoot,
    name: rootMod?.name || path.basename(normalizedRoot),
    artifactId: rootMod?.artifactId || path.basename(normalizedRoot),
    groupId: rootMod?.groupId || "",
    version: rootMod?.version || "",
    rootDir: normalizedRoot,
    javaVersion: rootMod?.javaVersion || "",
    hasWrapper: process.platform === "win32" ? hasWrapperWin : hasWrapperUnix,
    wrapperPath: process.platform === "win32"
      ? (hasWrapperWin ? path.join(normalizedRoot, "mvnw.cmd") : "")
      : (hasWrapperUnix ? path.join(normalizedRoot, "mvnw") : ""),
    profiles: [...allProfiles].sort(),
    modules,
    scannedAt: Date.now(),
  };
}

/**
 * Find Maven project roots within a workspace directory (checks root first,
 * then scans up to depth 2 for nested Maven repos/projects).
 */
export async function discoverMavenProjectsInWorkspace(workspacePath) {
  const roots = [];
  const resolved = path.resolve(workspacePath);
  if (!fs.existsSync(resolved)) return roots;

  if (fs.existsSync(path.join(resolved, "pom.xml"))) {
    const proj = await scanMavenRoot(resolved);
    if (proj) roots.push(proj);
    return roots;
  }

  async function search(dir, depth) {
    if (depth > 2) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || SKIP_DIRS.has(ent.name)) continue;
      const child = path.join(dir, ent.name);
      if (fs.existsSync(path.join(child, "pom.xml"))) {
        const proj = await scanMavenRoot(child);
        if (proj) roots.push(proj);
      } else {
        await search(child, depth + 1);
      }
    }
  }

  await search(resolved, 1);
  return roots;
}

/* ── JDK & Maven Environment Discovery ── */

function isValidJdkHome(dir) {
  if (!dir) return false;
  const javaBin = process.platform === "win32"
    ? path.join(dir, "bin", "java.exe")
    : path.join(dir, "bin", "java");
  return fs.existsSync(javaBin);
}

async function readJavaVersion(javaHome) {
  const javaBin = javaHome
    ? path.join(javaHome, "bin", process.platform === "win32" ? "java.exe" : "java")
    : "java";
  try {
    const { stdout, stderr } = await execFileAsync(javaBin, ["-version"], {
      timeout: 5000,
      windowsHide: true,
    });
    const combined = `${stderr || ""}\n${stdout || ""}`;
    const m = /version\s+"([^"]+)"/.exec(combined);
    const firstLine = combined.split(/\r?\n/).find((l) => l.trim()) || "";
    return { version: m ? m[1] : "unknown", summary: firstLine.trim() };
  } catch {
    return null;
  }
}

export async function detectInstalledJdks() {
  const candidates = new Set();
  if (process.env.JAVA_HOME) candidates.add(path.resolve(process.env.JAVA_HOME));

  const home = os.homedir();
  const scanRoots =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Java",
          "C:\\Program Files\\Eclipse Adoptium",
          "C:\\Program Files\\BellSoft",
          "C:\\Program Files\\Microsoft",
          "C:\\Program Files\\Amazon Corretto",
          "C:\\Program Files\\Zulu",
          "C:\\Program Files\\Temurin",
          "D:\\soft",
          "D:\\Java",
          "D:\\dev",
          path.join(home, ".jdks"),
          path.join(home, ".sdkman", "candidates", "java"),
        ]
      : process.platform === "darwin"
        ? [
            "/Library/Java/JavaVirtualMachines",
            path.join(home, "Library", "Java", "JavaVirtualMachines"),
            path.join(home, ".jdks"),
            path.join(home, ".sdkman", "candidates", "java"),
            "/opt/homebrew/opt",
          ]
        : [
            "/usr/lib/jvm",
            "/opt/java",
            path.join(home, ".jdks"),
            path.join(home, ".sdkman", "candidates", "java"),
          ];

  for (const root of scanRoots) {
    if (!fs.existsSync(root)) continue;
    if (isValidJdkHome(root)) candidates.add(path.resolve(root));
    try {
      const entries = await fsp.readdir(root, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
        const sub = path.join(root, ent.name);
        if (isValidJdkHome(sub)) {
          candidates.add(path.resolve(sub));
        } else if (process.platform === "darwin" && isValidJdkHome(path.join(sub, "Contents", "Home"))) {
          candidates.add(path.resolve(path.join(sub, "Contents", "Home")));
        }
      }
    } catch {
      // ignore permission errors
    }
  }

  // Also check `java` from PATH
  const jdks = [];
  for (const dir of candidates) {
    if (!isValidJdkHome(dir)) continue;
    const info = await readJavaVersion(dir);
    if (!info) continue;
    const isEnvDefault =
      Boolean(process.env.JAVA_HOME) &&
      path.resolve(process.env.JAVA_HOME).toLowerCase() === dir.toLowerCase();
    jdks.push({
      home: dir,
      version: info.version,
      label: `JDK ${info.version} (${path.basename(dir)})`,
      isEnvDefault,
    });
  }

  jdks.sort((a, b) => Number(b.isEnvDefault) - Number(a.isEnvDefault) || b.version.localeCompare(a.version));
  return jdks;
}

export async function detectMavenInfo(customMavenPath = "") {
  const cmd = customMavenPath?.trim() || (process.platform === "win32" ? "mvn.cmd" : "mvn");
  try {
    let stdout = "";
    if (process.platform === "win32") {
      const quoted = cmd.includes(" ") ? `"${cmd}"` : cmd;
      const res = await execFileAsync("cmd.exe", ["/d", "/s", "/c", `${quoted} -v`], {
        timeout: 8000,
        windowsHide: true,
      });
      stdout = res.stdout || "";
    } else {
      const res = await execFileAsync(cmd, ["-v"], { timeout: 8000 });
      stdout = res.stdout || "";
    }
    const verMatch = /Apache Maven\s+([^\s]+)/i.exec(stdout);
    const homeMatch = /Maven home:\s*(.+)/i.exec(stdout);
    const javaMatch = /Java version:\s*([^,\r\n]+)/i.exec(stdout);
    const encMatch = /platform encoding:\s*([^\s,\r\n]+)/i.exec(stdout);
    return {
      ok: true,
      command: cmd,
      version: verMatch ? verMatch[1] : "unknown",
      mavenHome: homeMatch ? homeMatch[1].trim() : "",
      javaVersion: javaMatch ? javaMatch[1].trim() : "",
      platformEncoding: encMatch ? encMatch[1].trim() : "",
    };
  } catch (err) {
    return {
      ok: false,
      command: cmd,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
