/**
 * Mcode Todos — Trusted Worker: optional Nutstore (坚果云) WebDAV sync plus the
 * AI task store (panel ⇄ worker sync, `@todos` mention, chat tools).
 *
 * Runs inside Mcode's isolated Node utilityProcess ONLY when the plugin is enabled.
 * When `syncProvider` is `"local"` (default), the sync half performs zero network
 * I/O; the task store only touches the plugin's private host KV storage.
 */
import http from "node:http";
import https from "node:https";
import { createTaskStore } from "./tasks-store.mjs";
import { registerTasksAi } from "./tasks-ai.mjs";

const NUTSTORE_DAV_BASE = "https://dav.jianguoyun.com/dav";
const APP_FOLDER_NAME = "McodeTodos";
const SNAPSHOT_FILE_NAME = "mcode-todos-snapshot.json";
const IMAGE_FILE_PREFIX = "mcode-todos-img-";
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 25_000;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,96}$/;

const ensuredDirs = new Set();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getDavBaseUrl() {
  const testOverride = String(process.env.MCODE_TODOS_TEST_DAV_URL || "").trim();
  return (testOverride || NUTSTORE_DAV_BASE).replace(/\/+$/, "");
}

function collectResponse(res, resolve, reject) {
  const chunks = [];
  res.on("data", (c) => chunks.push(c));
  res.on("end", () => {
    resolve({
      status: res.statusCode || 0,
      headers: res.headers,
      body: Buffer.concat(chunks).toString("utf8"),
    });
  });
  res.on("error", reject);
}

function directRequest(targetUrl, method, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const mod = u.protocol === "http:" ? http : https;
    const reqHeaders = { Connection: "close", ...headers };
    if (body !== undefined && body !== null && !reqHeaders["Content-Length"] && !reqHeaders["content-length"]) {
      reqHeaders["Content-Length"] = String(Buffer.byteLength(body));
    }
    const req = mod.request(
      u,
      { method, headers: reqHeaders, agent: false, timeout: REQUEST_TIMEOUT_MS },
      (res) => collectResponse(res, resolve, reject),
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("请求超时，请检查网络连接")));
    if (body !== undefined && body !== null) req.write(body);
    req.end();
  });
}

async function httpRequest(url, opts = {}) {
  let currentUrl = url;
  let method = opts.method || "GET";
  const headers = { ...(opts.headers || {}) };
  let body = opts.body;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const prevHost = new URL(currentUrl).host;
    const res = await directRequest(currentUrl, method, headers, body);
    const loc = res.headers.location;
    if (loc && [301, 302, 303, 307, 308].includes(res.status)) {
      const nextUrl = new URL(loc, currentUrl);
      if (nextUrl.host !== prevHost) {
        delete headers.Authorization;
        delete headers.authorization;
      }
      currentUrl = nextUrl.toString();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
        delete headers["Content-Type"];
        delete headers["content-length"];
        delete headers["Content-Length"];
      }
      continue;
    }
    return res;
  }
  throw new Error("Too many HTTP redirects");
}

async function davRequestWithRetry(url, opts = {}) {
  let res = await httpRequest(url, opts);
  if (res.status === 429 || res.status === 503) {
    const retryAfterSec = Number(res.headers["retry-after"] || 0);
    const waitMs =
      Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.min(5000, retryAfterSec * 1000)
        : 1200;
    await sleep(waitMs);
    res = await httpRequest(url, opts);
  }
  return res;
}

async function readSettings(bridge) {
  const res = await bridge.host.call("settings.get");
  return res?.values || {};
}

function assertNutstoreConfig(cfg) {
  const username = String(cfg.nutstoreUsername || "").trim();
  const password = String(cfg.nutstorePassword || "").trim();
  if (!username) throw new Error("请先填写坚果云账号（邮箱）");
  if (!password) throw new Error("请先填写坚果云应用密码");

  const davBase = getDavBaseUrl();
  const authHeader = `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
  const cacheKey = `${davBase}|${username}`;
  return { davBase, username, authHeader, cacheKey };
}

function assertAuthStatus(status) {
  if (status === 401 || status === 403) {
    throw new Error("坚果云账号或应用密码错误（请确认使用的是「第三方应用管理」生成的专用应用密码，而非登录密码）");
  }
  if (status === 429 || status === 503) {
    throw new Error("坚果云请求过于频繁，请稍后再试");
  }
}

async function ensureAppDir(davBase, authHeader, cacheKey) {
  if (ensuredDirs.has(cacheKey)) return;
  const dirUrl = `${davBase}/${APP_FOLDER_NAME}/`;
  const res = await davRequestWithRetry(dirUrl, {
    method: "MKCOL",
    headers: { Authorization: authHeader },
  });
  assertAuthStatus(res.status);
  // 201: created; 405/200/204/301: already exists
  if ([200, 201, 204, 301, 405].includes(res.status)) {
    ensuredDirs.add(cacheKey);
    return;
  }
  throw new Error(`创建坚果云同步目录失败 (HTTP ${res.status})`);
}

async function verifyNutstoreConnection(cfg) {
  const { davBase, username, authHeader, cacheKey } = assertNutstoreConfig(cfg);
  const propfindBody =
    '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>';
  const res = await davRequestWithRetry(`${davBase}/`, {
    method: "PROPFIND",
    headers: {
      Authorization: authHeader,
      Depth: "0",
      "Content-Type": "application/xml; charset=utf-8",
    },
    body: propfindBody,
  });
  assertAuthStatus(res.status);
  if (res.status !== 207 && (res.status < 200 || res.status >= 300)) {
    throw new Error(`坚果云 WebDAV 连接失败 (HTTP ${res.status})`);
  }
  await ensureAppDir(davBase, authHeader, cacheKey);
  return { username };
}

async function readAppJson(cfg, fileName) {
  const { davBase, authHeader, cacheKey } = assertNutstoreConfig(cfg);
  const fileUrl = `${davBase}/${APP_FOLDER_NAME}/${encodeURIComponent(fileName)}`;
  const res = await davRequestWithRetry(fileUrl, {
    method: "GET",
    headers: { Authorization: authHeader },
  });
  assertAuthStatus(res.status);
  if (res.status === 404 || res.status === 409) {
    if (res.status === 409) ensuredDirs.delete(cacheKey);
    return null;
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`从坚果云读取数据失败 (HTTP ${res.status})`);
  }
  if (!res.body || !res.body.trim()) return null;
  try {
    return JSON.parse(res.body);
  } catch {
    throw new Error("坚果云同步文件格式损坏，无法解析 JSON");
  }
}

async function writeAppJson(cfg, fileName, jsonObj) {
  const { davBase, authHeader, cacheKey } = assertNutstoreConfig(cfg);
  const fileUrl = `${davBase}/${APP_FOLDER_NAME}/${encodeURIComponent(fileName)}`;
  const content = JSON.stringify(jsonObj);

  await ensureAppDir(davBase, authHeader, cacheKey);

  let res = await davRequestWithRetry(fileUrl, {
    method: "PUT",
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: content,
  });
  assertAuthStatus(res.status);

  if (res.status === 404 || res.status === 409) {
    ensuredDirs.delete(cacheKey);
    await ensureAppDir(davBase, authHeader, cacheKey);
    res = await davRequestWithRetry(fileUrl, {
      method: "PUT",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: content,
    });
    assertAuthStatus(res.status);
  }

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`写入坚果云失败 (HTTP ${res.status})`);
  }
}

/* ── Worker Entrypoint ── */

const PRIORITY_BY_SETTING = { high: 0, medium: 1, low: 2 };

export async function activate(bridge) {
  /* ── AI task store: panel sync RPC + @todos mention + chat tools ── */
  let defaultPriority = 1;
  try {
    const cfg = await readSettings(bridge);
    defaultPriority = PRIORITY_BY_SETTING[cfg.defaultPriority] ?? 1;
  } catch {
    // settings are optional; fall through with the medium default
  }
  let locale = "zh";
  try {
    const ctx = await bridge.host.call("app.readContext");
    if (ctx?.locale === "en" || ctx?.locale === "zh") locale = ctx.locale;
  } catch {
    // host context is optional; Chinese wording is the default
  }
  const taskStore = createTaskStore({
    storage: {
      get: async (key) => {
        const res = await bridge.host.call("storage.get", { key });
        return res?.value ?? null;
      },
      set: async (key, value) => {
        await bridge.host.call("storage.set", { key, value });
      },
      delete: async (key) => {
        await bridge.host.call("storage.delete", { key });
      },
    },
    log: {
      warn: (m) => bridge.log.warn(m),
      error: (m) => bridge.log.error(m),
    },
  });
  registerTasksAi(bridge, {
    store: taskStore,
    locale,
    getDefaultPriority: () => defaultPriority,
    log: {
      warn: (m) => bridge.log.warn(m),
      error: (m) => bridge.log.error(m),
    },
  });

  bridge.panels.handle("sync.status", async () => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const configured =
      provider === "nutstore" &&
      Boolean(
        String(cfg.nutstoreUsername || "").trim() && String(cfg.nutstorePassword || "").trim(),
      );
    return {
      provider,
      auto: cfg.syncAuto !== false,
      configured,
    };
  });

  bridge.panels.handle("sync.test", async (overrideCfg) => {
    const saved = await readSettings(bridge);
    const cfg = { ...saved, ...(overrideCfg && typeof overrideCfg === "object" ? overrideCfg : {}) };
    const provider = String(cfg.syncProvider || "local");
    if (provider === "local") return { ok: true, provider: "local" };
    if (provider !== "nutstore") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    const { username } = await verifyNutstoreConnection(cfg);
    return { ok: true, provider: "nutstore", detail: username };
  });

  bridge.panels.handle("sync.pull", async () => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    if (provider === "local") return { payload: null };
    if (provider !== "nutstore") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    const payload = await readAppJson(cfg, SNAPSHOT_FILE_NAME);
    return { payload };
  });

  bridge.panels.handle("sync.push", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const payload = params?.payload;
    if (!payload) throw new Error("Missing payload");
    if (provider === "local") return { ok: true };
    if (provider !== "nutstore") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    await writeAppJson(cfg, SNAPSHOT_FILE_NAME, payload);
    return { ok: true, updatedAt: payload.updatedAt };
  });

  bridge.panels.handle("sync.uploadImage", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const image = params?.image;
    if (!image?.id || !image?.base64) throw new Error("Invalid image upload payload");
    if (provider === "local") return { ok: true };
    if (provider !== "nutstore") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    if (!SAFE_ID_RE.test(String(image.id))) throw new Error("Invalid image id");
    await writeAppJson(cfg, `${IMAGE_FILE_PREFIX}${image.id}.json`, image);
    return { ok: true };
  });

  bridge.panels.handle("sync.downloadImage", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const imageId = String(params?.imageId || "").trim();
    if (!imageId) throw new Error("Missing imageId");
    if (provider === "local") return { image: null };
    if (provider !== "nutstore") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    if (!SAFE_ID_RE.test(imageId)) throw new Error("Invalid image id");
    const image = await readAppJson(cfg, `${IMAGE_FILE_PREFIX}${imageId}.json`);
    return { image };
  });

  bridge.onDispose(() => {
    ensuredDirs.clear();
  });
}
