/**
 * Mcode Todos — Trusted Worker: optional Nutstore (坚果云) WebDAV sync plus the
 * AI task store (panel ⇄ worker sync, `@todos` mention, chat tools).
 *
 * Runs inside Mcode's isolated Node utilityProcess ONLY when the plugin is enabled.
 * When `syncProvider` is `"local"` (default), the sync half performs zero network
 * I/O; the task store only touches the plugin's private host KV storage.
 */
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { createTaskStore } from "./tasks-store.mjs";
import { registerTasksAi } from "./tasks-ai.mjs";
import {
  buildImageKey,
  buildSnapshotKey,
  deleteS3Object,
  getS3Object,
  isS3Configured,
  normalizeS3Config,
  putS3Object,
  verifyS3Connection,
} from "./s3-client.mjs";

const NUTSTORE_DAV_BASE = "https://dav.jianguoyun.com/dav";
const APP_FOLDER_NAME = "McodeTodos";
const SNAPSHOT_FILE_NAME = "mcode-todos-snapshot.json";
const IMAGE_FILE_PREFIX = "mcode-todos-img-";
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 25_000;
const MAX_CACHED_IMAGE_BYTES = 20 * 1024 * 1024;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,96}$/;

const EXT_BY_MIME = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
};
const MIME_BY_EXT = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
};

const ensuredDirs = new Set();

function resolveImageCacheDir() {
  const override = String(process.env.MCODE_TODOS_IMAGE_CACHE_DIR || "").trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".mcode", "todos-images");
}

function extForMime(mimeType) {
  const key = String(mimeType || "").trim().toLowerCase().split(";")[0];
  return EXT_BY_MIME[key] || "bin";
}

function findCachedImage(imageId) {
  if (!SAFE_ID_RE.test(String(imageId || ""))) return null;
  const dir = resolveImageCacheDir();
  if (!fs.existsSync(dir)) return null;
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const prefix = `${imageId}.`;
  for (const name of entries) {
    if (!name.startsWith(prefix) || name.endsWith(".tmp")) continue;
    const ext = name.slice(prefix.length).toLowerCase();
    if (!/^[a-z0-9]{1,8}$/.test(ext)) continue;
    const filePath = path.join(dir, name);
    try {
      const st = fs.statSync(filePath);
      if (!st.isFile()) continue;
      return {
        id: imageId,
        path: filePath,
        mimeType: MIME_BY_EXT[ext] || "application/octet-stream",
        sizeBytes: st.size,
      };
    } catch {
      continue;
    }
  }
  return null;
}

function writeCachedImage(image) {
  const id = String(image?.id || "").trim();
  if (!SAFE_ID_RE.test(id)) throw new Error("Invalid image id");
  const rawBase64 = typeof image?.base64 === "string" ? image.base64.trim() : "";
  if (!rawBase64) throw new Error("Image base64 payload is empty");
  const b64 = rawBase64.replace(/^data:[^;]+;base64,/i, "");
  const buf = Buffer.from(b64, "base64");
  if (buf.length === 0) throw new Error("Decoded image is empty");
  if (buf.length > MAX_CACHED_IMAGE_BYTES) {
    throw new Error(`Image exceeds ${MAX_CACHED_IMAGE_BYTES} byte limit`);
  }
  const mimeType = String(image?.mimeType || "image/png").trim().toLowerCase().split(";")[0] || "image/png";
  const ext = extForMime(mimeType);
  const dir = resolveImageCacheDir();
  fs.mkdirSync(dir, { recursive: true });
  const targetPath = path.join(dir, `${id}.${ext}`);
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, buf);
  fs.renameSync(tmpPath, targetPath);
  return {
    id,
    path: targetPath,
    name: typeof image?.name === "string" ? image.name : undefined,
    mimeType,
    sizeBytes: buf.length,
  };
}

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

const PROBE_IMAGE_EXTS = ["webp", "png", "jpg", "gif", "bmp", "svg", "ico"];

async function readS3Snapshot(cfg) {
  const s3Cfg = normalizeS3Config(cfg);
  const key = buildSnapshotKey(s3Cfg.prefix, SNAPSHOT_FILE_NAME);
  const res = await getS3Object({ cfg, key, binary: false });
  if (!res || !res.body || !res.body.trim()) return null;
  try {
    return JSON.parse(res.body);
  } catch {
    throw new Error("S3 同步文件格式损坏，无法解析 JSON");
  }
}

async function writeS3Snapshot(cfg, jsonObj) {
  const s3Cfg = normalizeS3Config(cfg);
  const key = buildSnapshotKey(s3Cfg.prefix, SNAPSHOT_FILE_NAME);
  const content = Buffer.from(JSON.stringify(jsonObj), "utf8");
  await putS3Object({
    cfg,
    key,
    body: content,
    contentType: "application/json; charset=utf-8",
    cacheControl: "no-cache",
  });
}

async function uploadS3Image(cfg, image) {
  const id = String(image?.id || "").trim();
  if (!SAFE_ID_RE.test(id)) throw new Error("Invalid image id");

  let buf = null;
  let mimeType = String(image?.mimeType || "").trim().toLowerCase().split(";")[0];
  const rawBase64 = typeof image?.base64 === "string" ? image.base64.trim() : "";

  if (rawBase64) {
    const b64 = rawBase64.replace(/^data:[^;]+;base64,/i, "");
    buf = Buffer.from(b64, "base64");
    if (buf.length === 0) throw new Error("Decoded image is empty");
    if (buf.length > MAX_CACHED_IMAGE_BYTES) {
      throw new Error(`Image exceeds ${MAX_CACHED_IMAGE_BYTES} byte limit`);
    }
    if (!mimeType) mimeType = "image/png";
    try {
      writeCachedImage({ id, mimeType, name: image?.name, base64: b64 });
    } catch (err) {
      bridgeLogWarn(`todos: cache media upload ${id} failed: ${String(err)}`);
    }
  } else {
    const cached = findCachedImage(id);
    if (!cached) {
      throw new Error(`未找到图片「${id}」的本地文件数据`);
    }
    buf = fs.readFileSync(cached.path);
    if (!mimeType) mimeType = cached.mimeType;
  }

  const s3Cfg = normalizeS3Config(cfg);
  const ext = extForMime(mimeType);
  const key = buildImageKey(s3Cfg.prefix, id, ext);
  const uploaded = await putS3Object({
    cfg,
    key,
    body: buf,
    contentType: mimeType || "application/octet-stream",
    cacheControl: "public, max-age=31536000, immutable",
  });

  return {
    ok: true,
    id,
    url: uploaded.url,
    storageKey: uploaded.key,
    provider: "s3",
    etag: uploaded.etag,
  };
}

let bridgeLogWarn = () => {};

async function downloadS3Image(cfg, imageId, hintMeta = null) {
  if (!SAFE_ID_RE.test(imageId)) throw new Error("Invalid image id");
  const s3Cfg = normalizeS3Config(cfg);
  const candidates = [];
  const pushUnique = (k) => {
    if (k && !k.includes("..") && !candidates.includes(k)) candidates.push(k);
  };

  if (typeof hintMeta?.storageKey === "string" && hintMeta.storageKey.trim()) {
    pushUnique(hintMeta.storageKey.trim());
  }
  if (typeof hintMeta?.mimeType === "string" && hintMeta.mimeType.trim()) {
    pushUnique(buildImageKey(s3Cfg.prefix, imageId, extForMime(hintMeta.mimeType)));
  }
  for (const ext of PROBE_IMAGE_EXTS) {
    pushUnique(buildImageKey(s3Cfg.prefix, imageId, ext));
  }

  for (const key of candidates) {
    const obj = await getS3Object({ cfg, key, binary: true });
    if (!obj) continue;
    const ext = key.split(".").pop()?.toLowerCase() || "";
    const mimeType =
      obj.contentType && obj.contentType !== "application/octet-stream"
        ? obj.contentType
        : MIME_BY_EXT[ext] || hintMeta?.mimeType || "image/png";
    const base64 = obj.body.toString("base64");
    const image = {
      id: imageId,
      mimeType,
      name: typeof hintMeta?.name === "string" ? hintMeta.name : imageId,
      base64,
      url: obj.url,
      storageKey: obj.key,
      provider: "s3",
    };
    try {
      writeCachedImage(image);
    } catch (err) {
      bridgeLogWarn(`todos: cache downloaded S3 image ${imageId} failed: ${String(err)}`);
    }
    return image;
  }
  return null;
}

export async function activate(bridge) {
  bridgeLogWarn = (m) => bridge.log.warn(m);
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
  async function ensureImageFile(imageId, hintMeta = null) {
    const id = String(imageId || "").trim();
    if (!SAFE_ID_RE.test(id)) throw new Error("Invalid image id");
    const cached = findCachedImage(id);
    if (cached) {
      return {
        ...cached,
        ...(hintMeta?.url ? { url: hintMeta.url } : {}),
        ...(hintMeta?.provider ? { provider: hintMeta.provider } : {}),
        source: "cache",
      };
    }

    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    if (provider === "s3") {
      const image = await downloadS3Image(cfg, id, hintMeta);
      if (!image?.base64) {
        throw new Error(
          locale === "en"
            ? `Image "${id}" was not found in S3 storage (it may not have finished syncing yet).`
            : `未在 S3 对象存储中找到图片「${id}」（可能尚未完成同步上传）。`,
        );
      }
      const saved = findCachedImage(id) || writeCachedImage({ ...image, id: image.id || id });
      return { ...saved, url: image.url, provider: "s3", source: "s3" };
    }
    if (provider !== "nutstore") {
      throw new Error(
        locale === "en"
          ? `Image "${id}" is not in the local worker cache and cloud sync is disabled (current syncProvider: ${provider}).`
          : `图片「${id}」不在本地缓存中，且当前未开启云端同步（syncProvider: ${provider}）。`,
      );
    }
    const image = await readAppJson(cfg, `${IMAGE_FILE_PREFIX}${id}.json`);
    if (!image?.base64) {
      throw new Error(
        locale === "en"
          ? `Image "${id}" was not found in Nutstore WebDAV (it may not have finished syncing yet).`
          : `未在坚果云 WebDAV 中找到图片「${id}」（可能尚未完成同步上传）。`,
      );
    }
    const saved = writeCachedImage({ ...image, id: image.id || id });
    return { ...saved, source: "nutstore" };
  }

  registerTasksAi(bridge, {
    store: taskStore,
    locale,
    getDefaultPriority: () => defaultPriority,
    resolveImageFile: ensureImageFile,
    log: {
      warn: (m) => bridge.log.warn(m),
      error: (m) => bridge.log.error(m),
    },
  });

  bridge.panels.handle("sync.status", async () => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const configured =
      provider === "nutstore"
        ? Boolean(
            String(cfg.nutstoreUsername || "").trim() && String(cfg.nutstorePassword || "").trim(),
          )
        : provider === "s3"
          ? isS3Configured(cfg)
          : false;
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
    if (provider === "s3") {
      const res = await verifyS3Connection(cfg);
      return { ok: true, provider: "s3", detail: res.bucket, sampleUrl: res.sampleUrl, ...(res.warning ? { warning: res.warning } : {}) };
    }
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
    if (provider === "s3") {
      const payload = await readS3Snapshot(cfg);
      return { payload };
    }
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
    if (provider === "s3") {
      await writeS3Snapshot(cfg, payload);
      return { ok: true, updatedAt: payload.updatedAt };
    }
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
    if (!SAFE_ID_RE.test(String(image.id))) throw new Error("Invalid image id");
    if (provider === "local") return { ok: true };
    if (provider === "s3") {
      return await uploadS3Image(cfg, image);
    }
    if (provider !== "nutstore") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    await writeAppJson(cfg, `${IMAGE_FILE_PREFIX}${image.id}.json`, image);
    try {
      writeCachedImage(image);
    } catch (err) {
      bridge.log.warn(`todos: cache uploaded image ${image.id} failed: ${String(err)}`);
    }
    return { ok: true };
  });

  bridge.panels.handle("sync.downloadImage", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const imageId = String(params?.imageId || "").trim();
    if (!imageId) throw new Error("Missing imageId");
    if (provider === "local") return { image: null };
    if (provider === "s3") {
      const image = await downloadS3Image(cfg, imageId, params?.imageMeta || null);
      return { image };
    }
    if (provider !== "nutstore") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    if (!SAFE_ID_RE.test(imageId)) throw new Error("Invalid image id");
    const image = await readAppJson(cfg, `${IMAGE_FILE_PREFIX}${imageId}.json`);
    if (image?.base64) {
      try {
        writeCachedImage({ ...image, id: image.id || imageId });
      } catch (err) {
        bridge.log.warn(`todos: cache downloaded image ${imageId} failed: ${String(err)}`);
      }
    }
    return { image };
  });

  /* ── S3-compatible image host RPC (reuses syncProvider=s3 or standalone mediaProvider=s3) ── */

  bridge.panels.handle("media.status", async () => {
    const cfg = await readSettings(bridge);
    const syncProvider = String(cfg.syncProvider || "local");
    const mediaProvider = String(cfg.mediaProvider || "none");
    const viaSync = syncProvider === "s3";
    const activeProvider = viaSync ? "s3" : mediaProvider;
    const s3 = normalizeS3Config(cfg);
    return {
      provider: activeProvider,
      viaSync,
      uploadMode: viaSync ? "auto" : s3.uploadMode,
      preset: s3.preset,
      publicBaseUrl: s3.publicBaseUrl,
      configured: activeProvider === "s3" && isS3Configured(cfg),
    };
  });

  bridge.panels.handle("media.test", async (overrideCfg) => {
    const saved = await readSettings(bridge);
    const cfg = { ...saved, ...(overrideCfg && typeof overrideCfg === "object" ? overrideCfg : {}) };
    const provider = cfg.syncProvider === "s3" ? "s3" : String(cfg.mediaProvider || "none");
    if (provider === "none") return { ok: true, provider: "none" };
    if (provider !== "s3") {
      throw new Error(`Unsupported media provider: ${provider}`);
    }
    const res = await verifyS3Connection(cfg);
    return { ...res, provider: "s3" };
  });

  bridge.panels.handle("media.upload", async (params) => {
    const saved = await readSettings(bridge);
    const override = params?.config && typeof params.config === "object" ? params.config : null;
    const cfg = override ? { ...saved, ...override } : saved;
    const active = cfg.syncProvider === "s3" || String(cfg.mediaProvider || "none") === "s3";
    if (!active) {
      throw new Error(
        locale === "en"
          ? "S3 object storage is not enabled in settings"
          : "请先在「云端同步」或「图床外链」中启用 S3 兼容对象存储",
      );
    }
    return await uploadS3Image(cfg, params?.image);
  });

  bridge.panels.handle("media.delete", async (params) => {
    const cfg = await readSettings(bridge);
    const active = cfg.syncProvider === "s3" || String(cfg.mediaProvider || "none") === "s3";
    if (!active) return { ok: true, deleted: false };
    const storageKey = String(params?.storageKey || "").trim();
    if (!storageKey || storageKey.includes("..")) throw new Error("Invalid storageKey");
    return await deleteS3Object({ cfg, key: storageKey });
  });

  bridge.onDispose(() => {
    ensuredDirs.clear();
  });
}
