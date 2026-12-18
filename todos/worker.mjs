/**
 * Mcode Todos — Trusted Worker for optional Google Drive cloud sync.
 *
 * Runs inside Mcode's isolated Node utilityProcess ONLY when the plugin is enabled.
 * When `syncProvider` is `"local"` (default), this worker performs zero network I/O.
 */
import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

const SNAPSHOT_FILE_NAME = "mcode-todos-snapshot.json";
const IMAGE_FILE_PREFIX = "mcode-todos-img-";
const MAX_REDIRECTS = 6;
const REQUEST_TIMEOUT_MS = 25_000;

/**
 * Optional built-in Google Desktop OAuth credentials for one-click sign-in.
 * Leave empty to let each user supply their own Client ID on first sign-in.
 */
const BUILTIN_GDRIVE_CLIENT_ID = "";
const BUILTIN_GDRIVE_CLIENT_SECRET = "";

function resolveOAuthCreds(cfg, params) {
  const customId = String(params?.clientId ?? cfg.gdriveClientId ?? "").trim();
  const customSecret = String(params?.clientSecret ?? cfg.gdriveClientSecret ?? "").trim();
  return {
    clientId: customId || BUILTIN_GDRIVE_CLIENT_ID,
    clientSecret: customSecret || (customId ? "" : BUILTIN_GDRIVE_CLIENT_SECRET),
    isCustom: Boolean(customId),
  };
}

let activeOAuthServer = null;
let cachedToken = { accessToken: "", expiresAt: 0, refreshToken: "" };
let driveFileIdCache = new Map();

function base64Url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Open an HTTPS/HTTP connection through an HTTP CONNECT proxy when `proxyUrl` is set. */
function requestViaProxy(targetUrl, method, headers, body, proxyUrl) {
  return new Promise((resolve, reject) => {
    const target = new URL(targetUrl);
    const proxy = new URL(proxyUrl);
    const targetPort = Number(target.port) || (target.protocol === "https:" ? 443 : 80);
    const proxyPort = Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80);

    const reqHeaders = { ...headers };
    if (body && !reqHeaders["Content-Length"] && !reqHeaders["content-length"]) {
      reqHeaders["Content-Length"] = String(Buffer.byteLength(body));
    }

    if (target.protocol === "http:") {
      const req = http.request(
        {
          hostname: proxy.hostname,
          port: proxyPort,
          path: targetUrl,
          method,
          headers: { ...reqHeaders, Host: target.host },
          timeout: REQUEST_TIMEOUT_MS,
        },
        (res) => collectResponse(res, resolve, reject),
      );
      req.on("error", reject);
      req.on("timeout", () => req.destroy(new Error("Proxy HTTP request timed out")));
      if (body) req.write(body);
      req.end();
      return;
    }

    const sock = net.connect({ host: proxy.hostname, port: proxyPort });
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(err);
    };

    sock.setTimeout(REQUEST_TIMEOUT_MS, () => fail(new Error("Proxy CONNECT timed out")));
    sock.on("error", fail);

    const authHeader =
      proxy.username || proxy.password
        ? `Proxy-Authorization: Basic ${Buffer.from(
            `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`,
          ).toString("base64")}\r\n`
        : "";

    sock.once("connect", () => {
      sock.write(
        `CONNECT ${target.hostname}:${targetPort} HTTP/1.1\r\nHost: ${target.hostname}:${targetPort}\r\n${authHeader}Connection: keep-alive\r\n\r\n`,
      );
    });

    let headerBuf = "";
    const onData = (chunk) => {
      headerBuf += chunk.toString("latin1");
      const endIdx = headerBuf.indexOf("\r\n\r\n");
      if (endIdx < 0) return;
      sock.removeListener("data", onData);
      const statusLine = headerBuf.slice(0, headerBuf.indexOf("\r\n"));
      const code = Number(statusLine.split(" ")[1] || 0);
      if (code < 200 || code >= 300) {
        fail(new Error(`Proxy CONNECT failed (${statusLine})`));
        return;
      }

      const tlsSock = tls.connect({ socket: sock, servername: target.hostname });
      tlsSock.on("error", fail);
      const req = https.request(
        {
          hostname: target.hostname,
          port: targetPort,
          path: `${target.pathname}${target.search}`,
          method,
          headers: reqHeaders,
          createConnection: () => tlsSock,
          timeout: REQUEST_TIMEOUT_MS,
        },
        (res) => {
          if (settled) return;
          settled = true;
          collectResponse(res, resolve, reject);
        },
      );
      req.on("error", fail);
      req.on("timeout", () => req.destroy(new Error("HTTPS request via proxy timed out")));
      if (body) req.write(body);
      req.end();
    };
    sock.on("data", onData);
  });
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
    const reqHeaders = { ...headers };
    if (body && !reqHeaders["Content-Length"] && !reqHeaders["content-length"]) {
      reqHeaders["Content-Length"] = String(Buffer.byteLength(body));
    }
    const req = mod.request(
      u,
      { method, headers: reqHeaders, timeout: REQUEST_TIMEOUT_MS },
      (res) => collectResponse(res, resolve, reject),
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("Request timed out")));
    if (body) req.write(body);
    req.end();
  });
}

/** HTTP request supporting optional proxy and GAS-compatible 302 redirects. */
async function httpRequest(url, opts = {}, proxyUrl = "") {
  let currentUrl = url;
  let method = opts.method || "GET";
  let headers = { ...(opts.headers || {}) };
  let body = opts.body;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = proxyUrl
      ? await requestViaProxy(currentUrl, method, headers, body, proxyUrl)
      : await directRequest(currentUrl, method, headers, body);

    const loc = res.headers.location;
    if (loc && [301, 302, 303, 307, 308].includes(res.status)) {
      currentUrl = new URL(loc, currentUrl).toString();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
        delete headers["Content-Type"];
        delete headers["content-type"];
        delete headers["Content-Length"];
        delete headers["content-length"];
      }
      continue;
    }
    return res;
  }
  throw new Error("Too many HTTP redirects");
}

async function httpJson(url, opts = {}, proxyUrl = "") {
  const res = await httpRequest(url, opts, proxyUrl);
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
      parsed?.error_description ||
      parsed?.error ||
      `HTTP ${res.status}`;
    throw new Error(String(msg));
  }
  return parsed;
}

/* ── Settings Helper ── */

async function readSettings(bridge) {
  const res = await bridge.host.call("settings.get");
  return res?.values || {};
}

async function writeSettings(bridge, values) {
  await bridge.host.call("settings.set", { values });
}

/* ── Backend 1: Google Apps Script Web App ── */

function assertGasConfig(cfg) {
  const url = String(cfg.gasEndpointUrl || "").trim();
  const token = String(cfg.gasSecretToken || "").trim();
  if (!url) throw new Error("请先填写 Apps Script Web App URL");
  if (!/^https:\/\/script\.google\.com\//i.test(url) && !/^https?:\/\//i.test(url)) {
    throw new Error("Apps Script URL 格式无效");
  }
  if (!token) throw new Error("请先填写 Apps Script 访问密钥");
  return { url, token, proxy: String(cfg.syncProxyUrl || "").trim() };
}

async function gasGet(cfg, action, extraParams = {}) {
  const { url, token, proxy } = assertGasConfig(cfg);
  const u = new URL(url);
  u.searchParams.set("token", token);
  u.searchParams.set("action", action);
  for (const [k, v] of Object.entries(extraParams)) {
    u.searchParams.set(k, String(v));
  }
  const data = await httpJson(u.toString(), { method: "GET" }, proxy);
  if (data && data.ok === false) {
    throw new Error(data.error || "Apps Script returned an error");
  }
  return data;
}

async function gasPost(cfg, action, bodyObj) {
  const { url, token, proxy } = assertGasConfig(cfg);
  const payload = JSON.stringify({ ...bodyObj, token, action });
  const data = await httpJson(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: payload,
    },
    proxy,
  );
  if (data && data.ok === false) {
    throw new Error(data.error || "Apps Script returned an error");
  }
  return data;
}

/* ── Backend 2: Google Drive REST API v3 (OAuth 2.0 appDataFolder) ── */

async function getDriveAccessToken(cfg) {
  const { clientId, clientSecret } = resolveOAuthCreds(cfg);
  const refreshToken = String(cfg.gdriveRefreshToken || "").trim();
  const proxy = String(cfg.syncProxyUrl || "").trim();

  if (!clientId) throw new Error("请先配置 Google OAuth Client ID");
  if (!refreshToken) throw new Error("尚未登录 Google 账号");

  if (
    cachedToken.accessToken &&
    cachedToken.refreshToken === refreshToken &&
    cachedToken.expiresAt > Date.now() + 60_000
  ) {
    return cachedToken.accessToken;
  }

  const form = new URLSearchParams({
    client_id: clientId,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  if (clientSecret) form.set("client_secret", clientSecret);

  const tok = await httpJson(
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    },
    proxy,
  );

  if (!tok?.access_token) throw new Error("刷新 Google 访问令牌失败");
  cachedToken = {
    accessToken: tok.access_token,
    refreshToken,
    expiresAt: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
  };
  return cachedToken.accessToken;
}

async function findAppDataFileId(accessToken, fileName, proxy) {
  const cached = driveFileIdCache.get(fileName);
  if (cached) return cached;
  const q = `name='${fileName.replace(/'/g, "\\'")}' and trashed=false`;
  const u = new URL("https://www.googleapis.com/drive/v3/files");
  u.searchParams.set("spaces", "appDataFolder");
  u.searchParams.set("q", q);
  u.searchParams.set("fields", "files(id,name,modifiedTime)");
  u.searchParams.set("pageSize", "1");

  const res = await httpJson(
    u.toString(),
    { method: "GET", headers: { Authorization: `Bearer ${accessToken}` } },
    proxy,
  );
  const id = res?.files?.[0]?.id || null;
  if (id) driveFileIdCache.set(fileName, id);
  return id;
}

async function readAppDataJson(accessToken, fileName, proxy) {
  const fileId = await findAppDataFileId(accessToken, fileName, proxy);
  if (!fileId) return null;
  const res = await httpRequest(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    { method: "GET", headers: { Authorization: `Bearer ${accessToken}` } },
    proxy,
  );
  if (res.status === 404) {
    driveFileIdCache.delete(fileName);
    return null;
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Drive download failed (HTTP ${res.status})`);
  }
  return res.body ? JSON.parse(res.body) : null;
}

async function writeAppDataJson(accessToken, fileName, jsonObj, proxy) {
  const content = JSON.stringify(jsonObj);
  const existingId = await findAppDataFileId(accessToken, fileName, proxy);

  if (existingId) {
    const res = await httpRequest(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingId)}?uploadType=media`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: content,
      },
      proxy,
    );
    if (res.status === 404) {
      driveFileIdCache.delete(fileName);
    } else if (res.status >= 200 && res.status < 300) {
      return JSON.parse(res.body);
    } else {
      throw new Error(`Drive update failed (HTTP ${res.status})`);
    }
  }

  const boundary = `mcode_${crypto.randomBytes(12).toString("hex")}`;
  const meta = JSON.stringify({ name: fileName, parents: ["appDataFolder"] });
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=utf-8\r\n\r\n` +
    `${meta}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=utf-8\r\n\r\n` +
    `${content}\r\n` +
    `--${boundary}--`;

  const created = await httpJson(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    },
    proxy,
  );
  if (created?.id) driveFileIdCache.set(fileName, created.id);
  return created;
}

/* ── OAuth Loopback Flow ── */

function renderCallbackHtml(ok, msg) {
  const safe = String(msg).replace(/[<>&"]/g, "");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Mcode Todos</title>
  <style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#f4f6fa;color:#111318}
  .card{background:#fff;border:1px solid #d5d9e2;border-radius:14px;padding:28px 34px;text-align:center;max-width:420px;box-shadow:0 12px 32px rgba(15,23,42,.08)}
  h2{margin:0 0 8px;font-size:18px;color:${ok ? "#059669" : "#dc2626"}}p{margin:0;font-size:13.5px;color:#464c59;line-height:1.6}</style>
  </head><body><div class="card"><h2>${ok ? "Google Drive 授权成功" : "授权失败"}</h2><p>${safe}</p></div></body></html>`;
}

async function startOAuthLoopback(bridge, params) {
  if (activeOAuthServer) {
    try {
      activeOAuthServer.close();
    } catch {
      // ignore
    }
    activeOAuthServer = null;
  }

  const cfg = await readSettings(bridge);
  const { clientId, clientSecret, isCustom } = resolveOAuthCreds(cfg, params);
  const proxy = String(params?.proxyUrl ?? cfg.syncProxyUrl ?? "").trim();

  if (!clientId) throw new Error("请先配置 Google OAuth Client ID");

  const codeVerifier = base64Url(crypto.randomBytes(32));
  const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
  const oauthState = base64Url(crypto.randomBytes(16));

  return await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      if (reqUrl.pathname !== "/callback") {
        res.writeHead(404);
        res.end("Not found");
        return;
      }

      const errParam = reqUrl.searchParams.get("error");
      const code = reqUrl.searchParams.get("code");
      const retState = reqUrl.searchParams.get("state");

      const finish = (ok, text) => {
        res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderCallbackHtml(ok, text));
        try {
          server.close();
        } catch {
          // ignore
        }
        if (activeOAuthServer === server) activeOAuthServer = null;
      };

      if (errParam) {
        finish(false, `Google 返回错误：${errParam}`);
        bridge.panels.emit("oauth.completed", { ok: false, error: errParam });
        return;
      }
      if (!code || retState !== oauthState) {
        finish(false, "无效的授权回调状态，请重试。");
        bridge.panels.emit("oauth.completed", { ok: false, error: "Invalid OAuth state" });
        return;
      }

      const port = server.address().port;
      const redirectUri = `http://127.0.0.1:${port}/callback`;

      void (async () => {
        try {
          const form = new URLSearchParams({
            code,
            client_id: clientId,
            redirect_uri: redirectUri,
            grant_type: "authorization_code",
            code_verifier: codeVerifier,
          });
          if (clientSecret) form.set("client_secret", clientSecret);

          const tok = await httpJson(
            "https://oauth2.googleapis.com/token",
            {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: form.toString(),
            },
            proxy,
          );

          if (!tok?.access_token) throw new Error("未返回 access_token");
          const refreshToken = tok.refresh_token || cfg.gdriveRefreshToken || "";
          if (!refreshToken) {
            throw new Error("未获取到 refresh_token，请在 Google 登录页重新确认授权");
          }

          let email = "";
          try {
            const info = await httpJson(
              "https://www.googleapis.com/oauth2/v2/userinfo",
              { method: "GET", headers: { Authorization: `Bearer ${tok.access_token}` } },
              proxy,
            );
            email = info?.email || "";
          } catch {
            // optional userinfo
          }

          cachedToken = {
            accessToken: tok.access_token,
            refreshToken,
            expiresAt: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
          };
          driveFileIdCache.clear();

          await writeSettings(bridge, {
            syncProvider: "gdrive_oauth",
            ...(isCustom ? { gdriveClientId: clientId } : {}),
            ...(isCustom && clientSecret ? { gdriveClientSecret: clientSecret } : {}),
            gdriveRefreshToken: refreshToken,
            gdriveAccountEmail: email,
          });

          finish(true, email ? `已连接账号 ${email}，你可以关闭此页面返回 Mcode。` : "授权完成，你可以关闭此页面返回 Mcode。");
          bridge.panels.emit("oauth.completed", { ok: true, email });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          finish(false, message);
          bridge.panels.emit("oauth.completed", { ok: false, error: message });
        }
      })();
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      activeOAuthServer = server;
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const redirectUri = `http://127.0.0.1:${port}/callback`;
      const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      auth.searchParams.set("client_id", clientId);
      auth.searchParams.set("redirect_uri", redirectUri);
      auth.searchParams.set("response_type", "code");
      auth.searchParams.set(
        "scope",
        "https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/userinfo.email",
      );
      auth.searchParams.set("access_type", "offline");
      auth.searchParams.set("prompt", "consent");
      auth.searchParams.set("code_challenge", codeChallenge);
      auth.searchParams.set("code_challenge_method", "S256");
      auth.searchParams.set("state", oauthState);
      resolve({ authUrl: auth.toString() });
    });

    setTimeout(() => {
      if (activeOAuthServer === server) {
        try {
          server.close();
        } catch {
          // ignore
        }
        activeOAuthServer = null;
      }
    }, 5 * 60_000).unref();
  });
}

/* ── Worker Entrypoint ── */

export async function activate(bridge) {
  bridge.panels.handle("sync.status", async () => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const { clientId } = resolveOAuthCreds(cfg);
    const configured =
      provider === "gas"
        ? Boolean(String(cfg.gasEndpointUrl || "").trim() && String(cfg.gasSecretToken || "").trim())
        : provider === "gdrive_oauth"
          ? Boolean(clientId && String(cfg.gdriveRefreshToken || "").trim())
          : false;
    return {
      provider,
      auto: cfg.syncAuto !== false,
      configured,
      hasBuiltinClient: Boolean(BUILTIN_GDRIVE_CLIENT_ID),
      accountEmail: String(cfg.gdriveAccountEmail || ""),
    };
  });

  bridge.panels.handle("sync.test", async (overrideCfg) => {
    const saved = await readSettings(bridge);
    const cfg = { ...saved, ...(overrideCfg && typeof overrideCfg === "object" ? overrideCfg : {}) };
    const provider = String(cfg.syncProvider || "local");
    if (provider === "local") return { ok: true, provider: "local" };

    if (provider === "gas") {
      const res = await gasGet(cfg, "ping");
      return { ok: true, provider: "gas", detail: res?.email || "connected" };
    }
    if (provider === "gdrive_oauth") {
      const token = await getDriveAccessToken(cfg);
      const proxy = String(cfg.syncProxyUrl || "").trim();
      await findAppDataFileId(token, SNAPSHOT_FILE_NAME, proxy);
      return { ok: true, provider: "gdrive_oauth", detail: String(cfg.gdriveAccountEmail || "connected") };
    }
    throw new Error(`Unsupported sync provider: ${provider}`);
  });

  bridge.panels.handle("sync.pull", async () => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    if (provider === "local") return { payload: null };

    if (provider === "gas") {
      const res = await gasGet(cfg, "pull");
      return { payload: res?.payload ?? null };
    }
    if (provider === "gdrive_oauth") {
      const token = await getDriveAccessToken(cfg);
      const proxy = String(cfg.syncProxyUrl || "").trim();
      const payload = await readAppDataJson(token, SNAPSHOT_FILE_NAME, proxy);
      return { payload };
    }
    throw new Error(`Unsupported sync provider: ${provider}`);
  });

  bridge.panels.handle("sync.push", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const payload = params?.payload;
    if (!payload) throw new Error("Missing payload");
    if (provider === "local") return { ok: true };

    if (provider === "gas") {
      const res = await gasPost(cfg, "push", { payload });
      return { ok: true, updatedAt: res?.updatedAt ?? payload.updatedAt };
    }
    if (provider === "gdrive_oauth") {
      const token = await getDriveAccessToken(cfg);
      const proxy = String(cfg.syncProxyUrl || "").trim();
      await writeAppDataJson(token, SNAPSHOT_FILE_NAME, payload, proxy);
      return { ok: true, updatedAt: payload.updatedAt };
    }
    throw new Error(`Unsupported sync provider: ${provider}`);
  });

  bridge.panels.handle("sync.uploadImage", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const image = params?.image;
    if (!image?.id || !image?.base64) throw new Error("Invalid image upload payload");
    if (provider === "local") return { ok: true };

    if (provider === "gas") {
      await gasPost(cfg, "putImage", { image });
      return { ok: true };
    }
    if (provider === "gdrive_oauth") {
      const token = await getDriveAccessToken(cfg);
      const proxy = String(cfg.syncProxyUrl || "").trim();
      await writeAppDataJson(token, `${IMAGE_FILE_PREFIX}${image.id}.json`, image, proxy);
      return { ok: true };
    }
    throw new Error(`Unsupported sync provider: ${provider}`);
  });

  bridge.panels.handle("sync.downloadImage", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const imageId = String(params?.imageId || "").trim();
    if (!imageId) throw new Error("Missing imageId");
    if (provider === "local") return { image: null };

    if (provider === "gas") {
      const res = await gasGet(cfg, "getImage", { id: imageId });
      return { image: res?.image ?? null };
    }
    if (provider === "gdrive_oauth") {
      const token = await getDriveAccessToken(cfg);
      const proxy = String(cfg.syncProxyUrl || "").trim();
      const image = await readAppDataJson(token, `${IMAGE_FILE_PREFIX}${imageId}.json`, proxy);
      return { image };
    }
    throw new Error(`Unsupported sync provider: ${provider}`);
  });

  bridge.panels.handle("oauth.start", async (params) => {
    return await startOAuthLoopback(bridge, params);
  });

  bridge.panels.handle("oauth.logout", async () => {
    cachedToken = { accessToken: "", expiresAt: 0, refreshToken: "" };
    driveFileIdCache.clear();
    await writeSettings(bridge, {
      gdriveRefreshToken: "",
      gdriveAccountEmail: "",
    });
    return { ok: true };
  });

  bridge.onDispose(() => {
    if (activeOAuthServer) {
      try {
        activeOAuthServer.close();
      } catch {
        // ignore
      }
      activeOAuthServer = null;
    }
  });
}
