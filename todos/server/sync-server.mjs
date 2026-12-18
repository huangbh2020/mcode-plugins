/**
 * Mcode Todos — Self-Hosted Sync Server (HTTP Basic Auth: Username + Password)
 *
 * Zero-dependency Node.js (>=18) HTTP server.
 *
 * Environment variables:
 *   SYNC_USERS      Comma-separated preset accounts: "alice:pass1,bob:pass2"
 *   ALLOW_REGISTER  Set "true" to auto-create accounts on first sign-in (hashed with scrypt)
 *   PORT            Listen port (default: 8787)
 *   HOST            Bind address (default: 0.0.0.0)
 *   DATA_DIR        Data directory (default: ./data next to script)
 *   BASE_PATH       Optional URL prefix when proxied under a subpath (e.g. /todos)
 *   MAX_BODY_MB     Max JSON body size in MiB (default: 25)
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT || 8787);
const HOST = String(process.env.HOST || "0.0.0.0").trim() || "0.0.0.0";
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const BASE_PATH = String(process.env.BASE_PATH || "")
  .trim()
  .replace(/\/+$/, "");
const MAX_BODY_BYTES = Math.max(1, Number(process.env.MAX_BODY_MB || 25)) * 1024 * 1024;
const ALLOW_REGISTER = String(process.env.ALLOW_REGISTER || "").trim().toLowerCase() === "true";

const SAFE_USER_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,96}$/;

const presetUsers = new Map();
for (const entry of String(process.env.SYNC_USERS || "").split(",")) {
  const trimmed = entry.trim();
  if (!trimmed) continue;
  const idx = trimmed.indexOf(":");
  if (idx <= 0) continue;
  const user = trimmed.slice(0, idx).trim();
  const pass = trimmed.slice(idx + 1);
  if (SAFE_USER_RE.test(user) && user !== "." && user !== ".." && pass) {
    presetUsers.set(user, crypto.createHash("sha256").update(pass).digest());
  }
}

if (presetUsers.size === 0 && !ALLOW_REGISTER) {
  console.error("[mcode-todos-sync] Error: set SYNC_USERS=\"user:pass\" or ALLOW_REGISTER=true.");
  process.exit(1);
}

const USERS_FILE = path.join(DATA_DIR, "users.json");
const userLocks = new Map();

function withKeyLock(key, fn) {
  const prev = userLocks.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.finally(() => {
    if (userLocks.get(key) === cleanup) {
      userLocks.delete(key);
    }
  });
  userLocks.set(key, cleanup);
  return next;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readJsonFileIfExists(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

async function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = `${filePath}.tmp.${crypto.randomBytes(6).toString("hex")}`;
  try {
    await fs.writeFile(tmp, JSON.stringify(data), "utf8");
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

function scryptAsync(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 32, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

async function authenticateRequest(req) {
  const auth = String(req.headers.authorization || "");
  if (!/^Basic\s+/i.test(auth)) return null;
  let decoded = "";
  try {
    decoded = Buffer.from(auth.replace(/^Basic\s+/i, "").trim(), "base64").toString("utf8");
  } catch {
    return null;
  }
  const sep = decoded.indexOf(":");
  if (sep <= 0) return null;
  const username = decoded.slice(0, sep).trim();
  const password = decoded.slice(sep + 1);
  if (!username || !password || !SAFE_USER_RE.test(username) || username === "." || username === "..") {
    return null;
  }

  const presetDigest = presetUsers.get(username);
  if (presetDigest) {
    const candidate = crypto.createHash("sha256").update(password).digest();
    return crypto.timingSafeEqual(candidate, presetDigest) ? username : null;
  }

  return await withKeyLock("__users__", async () => {
    const users = (await readJsonFileIfExists(USERS_FILE)) || {};
    const existing = users[username];
    if (existing && typeof existing.salt === "string" && typeof existing.hash === "string") {
      const derived = await scryptAsync(password, existing.salt);
      const stored = Buffer.from(existing.hash, "hex");
      if (derived.length === stored.length && crypto.timingSafeEqual(derived, stored)) {
        return username;
      }
      return null;
    }

    if (!ALLOW_REGISTER) return null;

    const salt = crypto.randomBytes(16).toString("hex");
    const derived = await scryptAsync(password, salt);
    users[username] = {
      salt,
      hash: derived.toString("hex"),
      createdAt: Date.now(),
    };
    await atomicWriteJson(USERS_FILE, users);
    return username;
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let aborted = false;

    req.on("data", (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        aborted = true;
        const err = new Error("Payload too large");
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (aborted) return;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error("Invalid JSON body");
        err.status = 400;
        reject(err);
      }
    });

    req.on("error", reject);
  });
}

function resolveUserPaths(username) {
  const userDir = path.join(DATA_DIR, "accounts", username);
  return {
    snapshotPath: path.join(userDir, "snapshot.json"),
    imagesDir: path.join(userDir, "images"),
  };
}

function stripBasePath(pathname) {
  if (!BASE_PATH) return pathname;
  if (pathname === BASE_PATH) return "/";
  if (pathname.startsWith(`${BASE_PATH}/`)) return pathname.slice(BASE_PATH.length);
  return null;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const route = stripBasePath(url.pathname);
    if (route === null) {
      sendJson(res, 404, { ok: false, error: "Not found" });
      return;
    }

    if (route === "/healthz" && req.method === "GET") {
      sendJson(res, 200, { ok: true });
      return;
    }

    const username = await authenticateRequest(req);
    if (!username) {
      sendJson(res, 401, { ok: false, error: "账号或密码错误" });
      return;
    }

    if (route === "/v1/ping" && req.method === "GET") {
      sendJson(res, 200, {
        ok: true,
        service: "mcode-todos-sync",
        username,
        serverTime: Date.now(),
      });
      return;
    }

    if (route === "/v1/snapshot") {
      const { snapshotPath } = resolveUserPaths(username);

      if (req.method === "GET") {
        const record = await readJsonFileIfExists(snapshotPath);
        sendJson(res, 200, {
          ok: true,
          payload: record?.payload ?? null,
          revision: record?.revision ?? null,
          updatedAt: record?.updatedAt ?? 0,
        });
        return;
      }

      if (req.method === "PUT") {
        const body = await readJsonBody(req);
        const payload = body?.payload;
        if (
          !payload ||
          typeof payload !== "object" ||
          !Array.isArray(payload.tasks) ||
          !Array.isArray(payload.lists)
        ) {
          sendJson(res, 400, { ok: false, error: "Invalid snapshot payload" });
          return;
        }

        const baseRevision = body?.baseRevision === undefined ? undefined : body.baseRevision;

        const result = await withKeyLock(`data:${username}`, async () => {
          const existing = await readJsonFileIfExists(snapshotPath);
          if (existing && baseRevision !== undefined && baseRevision !== existing.revision) {
            return { conflict: true, currentRevision: existing.revision };
          }
          const revision = crypto.randomUUID();
          const updatedAt = Date.now();
          await atomicWriteJson(snapshotPath, { revision, updatedAt, payload });
          return { conflict: false, revision, updatedAt };
        });

        if (result.conflict) {
          sendJson(res, 409, {
            ok: false,
            code: "conflict",
            error: "Remote snapshot changed during sync",
            revision: result.currentRevision,
          });
          return;
        }

        sendJson(res, 200, {
          ok: true,
          revision: result.revision,
          updatedAt: result.updatedAt,
        });
        return;
      }
    }

    const imgMatch = route.match(/^\/v1\/images\/([^/]+)$/);
    if (imgMatch) {
      const imageId = decodeURIComponent(imgMatch[1]);
      if (!SAFE_ID_RE.test(imageId)) {
        sendJson(res, 400, { ok: false, error: "Invalid image id" });
        return;
      }
      const { imagesDir } = resolveUserPaths(username);
      const imagePath = path.join(imagesDir, `${imageId}.json`);

      if (req.method === "GET") {
        const image = await readJsonFileIfExists(imagePath);
        sendJson(res, 200, { ok: true, image: image ?? null });
        return;
      }

      if (req.method === "PUT") {
        const body = await readJsonBody(req);
        const image = body?.image;
        if (
          !image ||
          typeof image !== "object" ||
          typeof image.id !== "string" ||
          image.id !== imageId ||
          typeof image.base64 !== "string" ||
          !image.base64
        ) {
          sendJson(res, 400, { ok: false, error: "Invalid image payload" });
          return;
        }

        await atomicWriteJson(imagePath, {
          id: image.id,
          mimeType: String(image.mimeType || "application/octet-stream"),
          name: String(image.name || `${image.id}.webp`),
          base64: image.base64,
        });
        sendJson(res, 200, { ok: true, id: image.id });
        return;
      }
    }

    sendJson(res, 404, { ok: false, error: "Not found" });
  } catch (err) {
    const status = typeof err?.status === "number" ? err.status : 500;
    const message = err instanceof Error ? err.message : String(err);
    if (status >= 500) {
      console.error("[mcode-todos-sync] Request error:", err);
    }
    if (!res.headersSent) {
      sendJson(res, status, { ok: false, error: message });
    } else {
      res.end();
    }
  }
});

await fs.mkdir(DATA_DIR, { recursive: true });
server.listen(PORT, HOST, () => {
  console.log(`[mcode-todos-sync] Listening on http://${HOST}:${PORT}${BASE_PATH}`);
  console.log(`[mcode-todos-sync] Data directory: ${DATA_DIR}`);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
  });
}
