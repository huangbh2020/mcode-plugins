/**
 * Mcode Todos — Trusted Worker for optional self-hosted server sync.
 *
 * Runs inside Mcode's isolated Node utilityProcess ONLY when the plugin is enabled.
 * When `syncProvider` is `"local"` (default), this worker performs zero network I/O.
 */
import http from "node:http";
import https from "node:https";

const DEFAULT_SYNC_PORT = 8787;
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 25_000;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,96}$/;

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
    if (body && !reqHeaders["Content-Length"] && !reqHeaders["content-length"]) {
      reqHeaders["Content-Length"] = String(Buffer.byteLength(body));
    }
    const req = mod.request(
      u,
      { method, headers: reqHeaders, agent: false, timeout: REQUEST_TIMEOUT_MS },
      (res) => collectResponse(res, resolve, reject),
    );
    req.on("error", (err) => {
      if (err && err.message === "socket hang up") {
        reject(
          new Error(
            `连接被服务器断开 (socket hang up, 目标 ${u.origin})：请确认服务器 ${u.port || (u.protocol === "https:" ? 443 : 80)} 端口已启动同步服务且未被防火墙/HTTPS 拦截`,
          ),
        );
        return;
      }
      reject(err);
    });
    req.on("timeout", () => req.destroy(new Error(`连接超时 (${u.origin})`)));
    if (body) req.write(body);
    req.end();
  });
}

async function httpJson(url, opts = {}) {
  let currentUrl = url;
  let method = opts.method || "GET";
  const headers = { ...(opts.headers || {}) };
  let body = opts.body;
  let res = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    res = await directRequest(currentUrl, method, headers, body);
    const loc = res.headers.location;
    if (loc && [301, 302, 303, 307, 308].includes(res.status)) {
      currentUrl = new URL(loc, currentUrl).toString();
      if (res.status === 303) {
        method = "GET";
        body = undefined;
        delete headers["Content-Type"];
        delete headers["Content-Length"];
      }
      continue;
    }
    break;
  }

  let parsed = null;
  try {
    parsed = res.body ? JSON.parse(res.body) : null;
  } catch {
    const preview = res.body.slice(0, 160).replace(/\s+/g, " ");
    throw new Error(`HTTP ${res.status}: invalid JSON response (${preview})`);
  }

  if (res.status < 200 || res.status >= 300) {
    const msg =
      parsed?.error?.message ||
      parsed?.error ||
      `HTTP ${res.status}`;
    if (res.status === 409) {
      throw new Error(`CONFLICT: ${String(msg)}`);
    }
    throw new Error(String(msg));
  }
  return parsed;
}

async function readSettings(bridge) {
  const res = await bridge.host.call("settings.get");
  return res?.values || {};
}

function resolvePortNumber(rawPort) {
  if (rawPort === undefined || rawPort === null || String(rawPort).trim() === "") {
    return DEFAULT_SYNC_PORT;
  }
  const n = Number(rawPort);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error("端口号无效（需为 1-65535 的整数）");
  }
  return n;
}

function normalizeServerBaseUrl(rawInput, rawPort) {
  const raw = String(rawInput || "").trim().replace(/\/+$/, "");
  if (!raw) throw new Error("请先填写服务器 IP");

  const hasScheme = /^https?:\/\//i.test(raw);
  let candidate = raw;
  if (!hasScheme) {
    // Wrap bare IPv6 address (multiple colons without brackets) before building URL
    const needsBrackets = !raw.startsWith("[") && (raw.match(/:/g) || []).length > 1;
    candidate = `http://${needsBrackets ? `[${raw}]` : raw}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("服务器 IP 格式无效");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("服务器地址格式无效");
  }
  if (!parsed.hostname) {
    throw new Error("服务器 IP 格式无效");
  }

  const targetPort = resolvePortNumber(rawPort);
  if (!hasScheme && !parsed.port) {
    if (targetPort === 443) {
      parsed.protocol = "https:";
      parsed.port = "";
    } else {
      parsed.port = String(targetPort);
    }
  } else if (!hasScheme && parsed.port === "443") {
    parsed.protocol = "https:";
    parsed.port = "";
  }
  return parsed.toString().replace(/\/+$/, "");
}

function assertServerConfig(cfg) {
  const baseUrl = normalizeServerBaseUrl(
    cfg.customServerIp ?? cfg.customServerUrl,
    cfg.customServerPort,
  );
  const username = String(cfg.customServerUsername || "").trim();
  const password = String(cfg.customServerPassword || "");

  if (!username) throw new Error("请先填写账号");
  if (!password) throw new Error("请先填写密码");

  const authHeader = `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
  return { baseUrl, authHeader };
}

async function serverJson(cfg, method, routePath, bodyObj = undefined) {
  const { baseUrl, authHeader } = assertServerConfig(cfg);
  const headers = {
    Authorization: authHeader,
    Accept: "application/json",
  };
  const opts = { method, headers };
  if (bodyObj !== undefined) {
    headers["Content-Type"] = "application/json; charset=utf-8";
    opts.body = JSON.stringify(bodyObj);
  }
  const data = await httpJson(`${baseUrl}${routePath}`, opts);
  if (data && data.ok === false) {
    throw new Error(data.error || "Sync server returned an error");
  }
  return data;
}

export async function activate(bridge) {
  bridge.panels.handle("sync.status", async () => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const configured =
      provider === "custom_server" &&
      Boolean(
        String(cfg.customServerIp ?? cfg.customServerUrl ?? "").trim() &&
          String(cfg.customServerUsername || "").trim() &&
          String(cfg.customServerPassword || ""),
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
    if (provider !== "custom_server") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    const res = await serverJson(cfg, "GET", "/v1/ping");
    return { ok: true, provider: "custom_server", detail: res?.username || "connected" };
  });

  bridge.panels.handle("sync.pull", async () => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    if (provider === "local") return { payload: null, revision: null };
    if (provider !== "custom_server") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    const res = await serverJson(cfg, "GET", "/v1/snapshot");
    return { payload: res?.payload ?? null, revision: res?.revision ?? null };
  });

  bridge.panels.handle("sync.push", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const payload = params?.payload;
    if (!payload) throw new Error("Missing payload");
    if (provider === "local") return { ok: true };
    if (provider !== "custom_server") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    const body = { payload };
    if (params?.baseRevision !== undefined) {
      body.baseRevision = params.baseRevision;
    }
    const res = await serverJson(cfg, "PUT", "/v1/snapshot", body);
    return {
      ok: true,
      updatedAt: res?.updatedAt ?? payload.updatedAt,
      revision: res?.revision ?? null,
    };
  });

  bridge.panels.handle("sync.uploadImage", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const image = params?.image;
    if (!image?.id || !image?.base64) throw new Error("Invalid image upload payload");
    if (provider === "local") return { ok: true };
    if (provider !== "custom_server") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    if (!SAFE_ID_RE.test(String(image.id))) throw new Error("Invalid image id");
    await serverJson(cfg, "PUT", `/v1/images/${encodeURIComponent(image.id)}`, { image });
    return { ok: true };
  });

  bridge.panels.handle("sync.downloadImage", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const imageId = String(params?.imageId || "").trim();
    if (!imageId) throw new Error("Missing imageId");
    if (provider === "local") return { image: null };
    if (provider !== "custom_server") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    if (!SAFE_ID_RE.test(imageId)) throw new Error("Invalid image id");
    const res = await serverJson(cfg, "GET", `/v1/images/${encodeURIComponent(imageId)}`);
    return { image: res?.image ?? null };
  });
}
