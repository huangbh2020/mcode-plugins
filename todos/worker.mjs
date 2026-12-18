/**
 * Mcode Todos — Trusted Worker for optional Microsoft OneDrive sync (AppFolder).
 *
 * Runs inside Mcode's isolated Node utilityProcess ONLY when the plugin is enabled.
 * When `syncProvider` is `"local"` (default), this worker performs zero network I/O.
 */
import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";

const SNAPSHOT_FILE_NAME = "mcode-todos-snapshot.json";
const IMAGE_FILE_PREFIX = "mcode-todos-img-";
const MAX_REDIRECTS = 6;
const REQUEST_TIMEOUT_MS = 25_000;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,96}$/;
const ONEDRIVE_SCOPES = "Files.ReadWrite.AppFolder offline_access User.Read";

/**
 * Optional built-in Public Desktop OAuth Client ID (PKCE, no secret required).
 * Leave empty to guide each user through creating a free App Registration in Azure Portal.
 */
const BUILTIN_ONEDRIVE_CLIENT_ID = "";

let activeOAuthServer = null;
let cachedToken = {
  accessToken: "",
  refreshToken: "",
  clientId: "",
  tenant: "common",
  expiresAt: 0,
};

function base64Url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function resolveClientConfig(cfg, params) {
  const customId = String(params?.clientId ?? cfg.onedriveClientId ?? "").trim();
  const rawTenant = String(params?.tenant ?? cfg.onedriveTenant ?? "common").trim();
  const tenant = rawTenant === "consumers" ? "consumers" : "common";
  return {
    clientId: customId || BUILTIN_ONEDRIVE_CLIENT_ID,
    isCustom: Boolean(customId),
    tenant,
  };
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

async function httpJson(url, opts = {}) {
  const res = await httpRequest(url, opts);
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

/* ── Microsoft OneDrive OAuth 2.0 & Graph AppFolder ── */

async function getOneDriveAccessToken(bridge, cfg, forceRefresh = false) {
  const { clientId, tenant } = resolveClientConfig(cfg);
  const refreshToken = String(cfg.onedriveRefreshToken || "").trim();

  if (!clientId) throw new Error("请先填写 Microsoft 应用 Client ID");
  if (!refreshToken) throw new Error("尚未登录微软账号");

  if (
    !forceRefresh &&
    cachedToken.accessToken &&
    cachedToken.refreshToken === refreshToken &&
    cachedToken.clientId === clientId &&
    cachedToken.tenant === tenant &&
    cachedToken.expiresAt > Date.now() + 60_000
  ) {
    return cachedToken.accessToken;
  }

  const form = new URLSearchParams({
    client_id: clientId,
    scope: ONEDRIVE_SCOPES,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });

  const tok = await httpJson(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });

  if (!tok?.access_token) throw new Error("刷新微软访问令牌失败");

  const nextRefreshToken = tok.refresh_token || refreshToken;
  cachedToken = {
    accessToken: tok.access_token,
    refreshToken: nextRefreshToken,
    clientId,
    tenant,
    expiresAt: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
  };

  if (tok.refresh_token && tok.refresh_token !== refreshToken) {
    await writeSettings(bridge, { onedriveRefreshToken: tok.refresh_token });
  }

  return cachedToken.accessToken;
}

async function withOneDriveToken(bridge, cfg, fn) {
  const token = await getOneDriveAccessToken(bridge, cfg, false);
  try {
    return await fn(token);
  } catch (err) {
    if (err && err.status === 401) {
      const freshToken = await getOneDriveAccessToken(bridge, cfg, true);
      return await fn(freshToken);
    }
    throw err;
  }
}

async function verifyAppFolder(accessToken) {
  const res = await httpRequest("https://graph.microsoft.com/v1.0/me/drive/special/approot", {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) {
    const err = new Error("OneDrive 授权已失效，请重新登录微软账号");
    err.status = 401;
    throw err;
  }
  if (res.status < 200 || res.status >= 300) {
    let detail = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(res.body);
      detail = parsed?.error?.message || detail;
    } catch {
      // ignore
    }
    throw new Error(`OneDrive 连接失败 (${detail})`);
  }
  return res.body ? JSON.parse(res.body) : {};
}

async function readAppFolderJson(accessToken, fileName) {
  const res = await httpRequest(
    `https://graph.microsoft.com/v1.0/me/drive/special/approot:/${encodeURIComponent(fileName)}:/content`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  if (res.status === 404) return null;
  if (res.status === 401) {
    const err = new Error("OneDrive 授权已失效，请重新登录微软账号");
    err.status = 401;
    throw err;
  }
  if (res.status < 200 || res.status >= 300) {
    let detail = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(res.body);
      detail = parsed?.error?.message || detail;
    } catch {
      // ignore
    }
    throw new Error(`OneDrive 下载失败 (${detail})`);
  }
  return res.body ? JSON.parse(res.body) : null;
}

async function writeAppFolderJson(accessToken, fileName, jsonObj) {
  const content = JSON.stringify(jsonObj);
  const res = await httpRequest(
    `https://graph.microsoft.com/v1.0/me/drive/special/approot:/${encodeURIComponent(fileName)}:/content`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: content,
    },
  );
  if (res.status === 401) {
    const err = new Error("OneDrive 授权已失效，请重新登录微软账号");
    err.status = 401;
    throw err;
  }
  if (res.status < 200 || res.status >= 300) {
    let detail = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(res.body);
      detail = parsed?.error?.message || detail;
    } catch {
      // ignore
    }
    throw new Error(`OneDrive 上传失败 (${detail})`);
  }
  return res.body ? JSON.parse(res.body) : {};
}

/* ── OAuth 2.0 Loopback Flow (http://localhost:<port>) ── */

function renderCallbackHtml(ok, msg) {
  const safe = String(msg).replace(/[<>&"]/g, "");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Mcode Todos</title>
  <style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#f4f6fa;color:#111318}
  .card{background:#fff;border:1px solid #d5d9e2;border-radius:14px;padding:28px 34px;text-align:center;max-width:420px;box-shadow:0 12px 32px rgba(15,23,42,.08)}
  h2{margin:0 0 8px;font-size:18px;color:${ok ? "#059669" : "#dc2626"}}p{margin:0;font-size:13.5px;color:#464c59;line-height:1.6}</style>
  </head><body><div class="card"><h2>${ok ? "微软 OneDrive 授权成功" : "授权失败"}</h2><p>${safe}</p></div></body></html>`;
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
  const { clientId, isCustom, tenant } = resolveClientConfig(cfg, params);

  if (!clientId) throw new Error("请先填写 Microsoft 应用 Client ID");

  const codeVerifier = base64Url(crypto.randomBytes(32));
  const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
  const oauthState = base64Url(crypto.randomBytes(16));

  return await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://localhost");
      if (reqUrl.pathname === "/favicon.ico") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (reqUrl.pathname !== "/") {
        res.writeHead(404);
        res.end("Not found");
        return;
      }

      const errParam = reqUrl.searchParams.get("error");
      const errDesc = reqUrl.searchParams.get("error_description");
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
        const errText = errDesc ? `${errParam}: ${errDesc}` : errParam;
        finish(false, `微软返回错误：${errText}`);
        bridge.panels.emit("oauth.completed", { ok: false, error: errText });
        return;
      }
      if (!code || retState !== oauthState) {
        finish(false, "无效的授权回调状态，请重试。");
        bridge.panels.emit("oauth.completed", { ok: false, error: "Invalid OAuth state" });
        return;
      }

      const port = server.address().port;
      const redirectUri = `http://localhost:${port}`;

      void (async () => {
        try {
          const form = new URLSearchParams({
            client_id: clientId,
            scope: ONEDRIVE_SCOPES,
            code,
            redirect_uri: redirectUri,
            grant_type: "authorization_code",
            code_verifier: codeVerifier,
          });

          const tok = await httpJson(
            `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
            {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: form.toString(),
            },
          );

          if (!tok?.access_token) throw new Error("未返回 access_token");
          const refreshToken = tok.refresh_token || cfg.onedriveRefreshToken || "";
          if (!refreshToken) {
            throw new Error("未获取到 refresh_token，请确认已包含 offline_access 权限后重试");
          }

          let email = "";
          try {
            const info = await httpJson(
              "https://graph.microsoft.com/v1.0/me?$select=displayName,mail,userPrincipalName",
              { method: "GET", headers: { Authorization: `Bearer ${tok.access_token}` } },
            );
            email = info?.mail || info?.userPrincipalName || info?.displayName || "";
          } catch {
            // optional profile
          }

          cachedToken = {
            accessToken: tok.access_token,
            refreshToken,
            clientId,
            tenant,
            expiresAt: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
          };

          await writeSettings(bridge, {
            syncProvider: "onedrive",
            ...(isCustom ? { onedriveClientId: clientId } : {}),
            onedriveTenant: tenant,
            onedriveRefreshToken: refreshToken,
            onedriveAccountEmail: email,
          });

          finish(
            true,
            email
              ? `已连接微软账号 ${email}，你可以关闭此页面返回 Mcode。`
              : "授权完成，你可以关闭此页面返回 Mcode。",
          );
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
      const redirectUri = `http://localhost:${port}`;
      const auth = new URL(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`);
      auth.searchParams.set("client_id", clientId);
      auth.searchParams.set("response_type", "code");
      auth.searchParams.set("redirect_uri", redirectUri);
      auth.searchParams.set("response_mode", "query");
      auth.searchParams.set("scope", ONEDRIVE_SCOPES);
      auth.searchParams.set("code_challenge", codeChallenge);
      auth.searchParams.set("code_challenge_method", "S256");
      auth.searchParams.set("state", oauthState);
      auth.searchParams.set("prompt", "select_account");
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
    const { clientId } = resolveClientConfig(cfg);
    const configured =
      provider === "onedrive" && Boolean(clientId && String(cfg.onedriveRefreshToken || "").trim());
    return {
      provider,
      auto: cfg.syncAuto !== false,
      configured,
      hasBuiltinClient: Boolean(BUILTIN_ONEDRIVE_CLIENT_ID),
      accountEmail: String(cfg.onedriveAccountEmail || ""),
    };
  });

  bridge.panels.handle("sync.test", async (overrideCfg) => {
    const saved = await readSettings(bridge);
    const cfg = { ...saved, ...(overrideCfg && typeof overrideCfg === "object" ? overrideCfg : {}) };
    const provider = String(cfg.syncProvider || "local");
    if (provider === "local") return { ok: true, provider: "local" };
    if (provider !== "onedrive") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    await withOneDriveToken(bridge, cfg, (token) => verifyAppFolder(token));
    return {
      ok: true,
      provider: "onedrive",
      detail: String(cfg.onedriveAccountEmail || "connected"),
    };
  });

  bridge.panels.handle("sync.pull", async () => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    if (provider === "local") return { payload: null };
    if (provider !== "onedrive") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    const payload = await withOneDriveToken(bridge, cfg, (token) =>
      readAppFolderJson(token, SNAPSHOT_FILE_NAME),
    );
    return { payload };
  });

  bridge.panels.handle("sync.push", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const payload = params?.payload;
    if (!payload) throw new Error("Missing payload");
    if (provider === "local") return { ok: true };
    if (provider !== "onedrive") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    await withOneDriveToken(bridge, cfg, (token) =>
      writeAppFolderJson(token, SNAPSHOT_FILE_NAME, payload),
    );
    return { ok: true, updatedAt: payload.updatedAt };
  });

  bridge.panels.handle("sync.uploadImage", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const image = params?.image;
    if (!image?.id || !image?.base64) throw new Error("Invalid image upload payload");
    if (provider === "local") return { ok: true };
    if (provider !== "onedrive") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    if (!SAFE_ID_RE.test(String(image.id))) throw new Error("Invalid image id");
    await withOneDriveToken(bridge, cfg, (token) =>
      writeAppFolderJson(token, `${IMAGE_FILE_PREFIX}${image.id}.json`, image),
    );
    return { ok: true };
  });

  bridge.panels.handle("sync.downloadImage", async (params) => {
    const cfg = await readSettings(bridge);
    const provider = String(cfg.syncProvider || "local");
    const imageId = String(params?.imageId || "").trim();
    if (!imageId) throw new Error("Missing imageId");
    if (provider === "local") return { image: null };
    if (provider !== "onedrive") {
      throw new Error(`Unsupported sync provider: ${provider}`);
    }
    if (!SAFE_ID_RE.test(imageId)) throw new Error("Invalid image id");
    const image = await withOneDriveToken(bridge, cfg, (token) =>
      readAppFolderJson(token, `${IMAGE_FILE_PREFIX}${imageId}.json`),
    );
    return { image };
  });

  bridge.panels.handle("oauth.start", async (params) => {
    return await startOAuthLoopback(bridge, params);
  });

  bridge.panels.handle("oauth.logout", async () => {
    cachedToken = {
      accessToken: "",
      refreshToken: "",
      clientId: "",
      tenant: "common",
      expiresAt: 0,
    };
    await writeSettings(bridge, {
      onedriveRefreshToken: "",
      onedriveAccountEmail: "",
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
