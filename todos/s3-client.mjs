/**
 * Mcode Todos — Zero-dependency S3-compatible object storage client (AWS SigV4).
 *
 * Supports Cloudflare R2, Aliyun OSS, Tencent COS, Qiniu Kodo, MinIO, AWS S3,
 * and any S3-compatible endpoint (both HTTPS and HTTP for local MinIO).
 * Uses only Node built-in modules (`crypto`, `http`, `https`).
 */
import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";

const S3_REQUEST_TIMEOUT_MS = 30_000;
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/** Strict RFC 3986 encoding required by AWS SigV4. */
function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeObjectPath(key) {
  return String(key || "")
    .split("/")
    .filter(Boolean)
    .map(encodeRfc3986)
    .join("/");
}

function sanitizePrefix(raw) {
  return String(raw || "")
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => seg.trim())
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .join("/");
}

function normalizeUrlOrigin(raw, label) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  let u;
  try {
    u = new URL(withProto);
  } catch {
    throw new Error(`${label} 格式无效：${s}`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error(`${label} 仅支持 http/https 协议`);
  }
  // Keep optional base path (e.g. reverse-proxied MinIO or CDN subpath), trim trailing slashes.
  const basePath = u.pathname.replace(/\/+$/, "");
  return `${u.origin}${basePath}`;
}

export function normalizeS3Config(cfg = {}) {
  const endpointRaw = normalizeUrlOrigin(cfg.s3Endpoint ?? cfg.endpoint, "Endpoint");
  const publicBaseUrl = normalizeUrlOrigin(cfg.s3PublicBaseUrl ?? cfg.publicBaseUrl, "公网访问域名");
  const bucket = String(cfg.s3Bucket ?? cfg.bucket ?? "").trim();
  const region = String(cfg.s3Region ?? cfg.region ?? "").trim() || "auto";
  const accessKey = String(cfg.s3AccessKey ?? cfg.accessKey ?? "").trim();
  const secretKey = String(cfg.s3SecretKey ?? cfg.secretKey ?? "").trim();
  const prefix = sanitizePrefix(cfg.s3Prefix ?? cfg.prefix);
  const forcePathStyle = Boolean(cfg.s3ForcePathStyle ?? cfg.forcePathStyle);
  const preset = String(cfg.s3Preset ?? cfg.preset ?? "r2").trim() || "r2";
  const uploadMode = (cfg.mediaUploadMode ?? cfg.uploadMode) === "auto" ? "auto" : "onDemand";

  return {
    endpoint: endpointRaw,
    publicBaseUrl,
    bucket,
    region,
    accessKey,
    secretKey,
    prefix,
    forcePathStyle,
    preset,
    uploadMode,
  };
}

export function isS3Configured(cfg) {
  const c = normalizeS3ConfigSafe(cfg);
  return Boolean(c.endpoint && c.bucket && c.accessKey && c.secretKey);
}

function normalizeS3ConfigSafe(cfg) {
  try {
    return normalizeS3Config(cfg);
  } catch {
    return {
      endpoint: "",
      publicBaseUrl: "",
      bucket: "",
      region: "auto",
      accessKey: "",
      secretKey: "",
      prefix: "",
      forcePathStyle: false,
      preset: "r2",
      uploadMode: "onDemand",
    };
  }
}

export function assertS3Config(cfg) {
  const c = normalizeS3Config(cfg);
  if (!c.endpoint) throw new Error("请先填写 S3 Endpoint");
  if (!c.bucket) throw new Error("请先填写 Bucket 名称");
  if (!c.accessKey) throw new Error("请先填写 Access Key ID");
  if (!c.secretKey) throw new Error("请先填写 Secret Access Key");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(c.bucket)) {
    throw new Error("Bucket 名称格式无效");
  }
  return c;
}

export function buildObjectKey(prefix, id, ext = "bin") {
  const safeExt = String(ext || "bin").toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  const safeId = String(id || "").trim().replace(/[^A-Za-z0-9._-]/g, "");
  if (!safeId) throw new Error("Invalid media id");
  const cleanPrefix = sanitizePrefix(prefix);
  const fileName = `${safeId}.${safeExt}`;
  return cleanPrefix ? `${cleanPrefix}/${fileName}` : fileName;
}

export function buildSnapshotKey(prefix, fileName = "mcode-todos-snapshot.json") {
  const cleanPrefix = sanitizePrefix(prefix);
  const safeName = String(fileName || "mcode-todos-snapshot.json").replace(/^\/+/, "").replace(/\.\./g, "");
  return cleanPrefix ? `${cleanPrefix}/${safeName}` : safeName;
}

export function buildImageKey(prefix, id, ext = "bin") {
  const cleanPrefix = sanitizePrefix(prefix);
  const imagesPrefix = cleanPrefix ? `${cleanPrefix}/images` : "images";
  return buildObjectKey(imagesPrefix, id, ext);
}

/**
 * Compute the request URL sent to the S3 endpoint (respecting forcePathStyle).
 */
export function buildRequestUrl(cfg, key) {
  const ep = new URL(cfg.endpoint);
  const basePath = ep.pathname.replace(/\/+$/, "");
  const encodedKey = encodeObjectPath(key);

  if (cfg.forcePathStyle) {
    const pathname = `${basePath}/${encodeRfc3986(cfg.bucket)}${encodedKey ? `/${encodedKey}` : ""}`;
    return new URL(pathname, ep.origin);
  }

  // Virtual-hosted-style: prepend bucket only if the endpoint host doesn't already start with it.
  const bucketPrefix = `${cfg.bucket.toLowerCase()}.`;
  const host = ep.host.toLowerCase().startsWith(bucketPrefix) ? ep.host : `${cfg.bucket}.${ep.host}`;
  const pathname = `${basePath}${encodedKey ? `/${encodedKey}` : "/"}`;
  return new URL(`${ep.protocol}//${host}${pathname}`);
}

/**
 * Compute the public-facing URL suitable for DingTalk webhooks / markdown links.
 */
export function buildPublicUrl(cfg, key) {
  const encodedKey = encodeObjectPath(key);
  if (cfg.publicBaseUrl) {
    return `${cfg.publicBaseUrl}/${encodedKey}`;
  }
  return buildRequestUrl(cfg, key).toString();
}

function formatAmzDate(date = new Date()) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso, // YYYYMMDDTHHMMSSZ
    dateStamp: iso.slice(0, 8), // YYYYMMDD
  };
}

function buildCanonicalQueryString(urlObj) {
  const pairs = [];
  for (const [k, v] of urlObj.searchParams.entries()) {
    pairs.push([encodeRfc3986(k), encodeRfc3986(v)]);
  }
  pairs.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  return pairs.map(([k, v]) => `${k}=${v}`).join("&");
}

function buildCanonicalUri(pathname) {
  if (!pathname || pathname === "/") return "/";
  const hadTrailingSlash = pathname.endsWith("/");
  const encoded = pathname
    .split("/")
    .map((seg) => encodeRfc3986(decodeURIComponent(seg)))
    .join("/");
  if (hadTrailingSlash && !encoded.endsWith("/")) return `${encoded}/`;
  return encoded.startsWith("/") ? encoded : `/${encoded}`;
}

export function signS3Request({
  method,
  url,
  region,
  accessKey,
  secretKey,
  headers = {},
  payloadHash = EMPTY_SHA256,
  now = new Date(),
}) {
  const u = url instanceof URL ? url : new URL(url);
  const { amzDate, dateStamp } = formatAmzDate(now);
  const service = "s3";

  const lowerHeaders = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined || v === null) continue;
    lowerHeaders[k.toLowerCase().trim()] = String(v).trim().replace(/\s+/g, " ");
  }
  lowerHeaders.host = u.host;
  lowerHeaders["x-amz-date"] = amzDate;
  lowerHeaders["x-amz-content-sha256"] = payloadHash;

  const sortedNames = Object.keys(lowerHeaders).sort();
  const canonicalHeaders = sortedNames.map((n) => `${n}:${lowerHeaders[n]}\n`).join("");
  const signedHeaders = sortedNames.join(";");
  const canonicalUri = buildCanonicalUri(u.pathname);
  const canonicalQuery = buildCanonicalQueryString(u);

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    ...headers,
    Host: u.host,
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payloadHash,
    Authorization: authorization,
  };
}

function sendRawRequest(urlObj, method, headers, body, { binary = false } = {}) {
  return new Promise((resolve, reject) => {
    const mod = urlObj.protocol === "http:" ? http : https;
    const reqHeaders = { Connection: "close", ...headers };
    if (body !== undefined && body !== null && !reqHeaders["Content-Length"] && !reqHeaders["content-length"]) {
      reqHeaders["Content-Length"] = String(Buffer.byteLength(body));
    }
    const req = mod.request(
      urlObj,
      { method, headers: reqHeaders, agent: false, timeout: S3_REQUEST_TIMEOUT_MS },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const rawBody = Buffer.concat(chunks);
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            rawBody,
            body: binary ? "" : rawBody.toString("utf8"),
          });
        });
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("S3 请求超时，请检查 Endpoint 或网络连接")));
    if (body !== undefined && body !== null) req.write(body);
    req.end();
  });
}

function parseS3ErrorCode(xmlBody) {
  const codeMatch = /<Code>([^<]+)<\/Code>/i.exec(String(xmlBody || ""));
  const msgMatch = /<Message>([^<]+)<\/Message>/i.exec(String(xmlBody || ""));
  return {
    code: codeMatch ? codeMatch[1].trim() : "",
    message: msgMatch ? msgMatch[1].trim() : "",
  };
}

function formatS3Error(action, res) {
  const { code, message } = parseS3ErrorCode(res.body);
  if (code === "SignatureDoesNotMatch" || code === "InvalidAccessKeyId" || res.status === 403) {
    return new Error(
      `${action}失败 (HTTP ${res.status}${code ? ` ${code}` : ""})：请检查 Access Key / Secret Key、Region、Bucket 权限及 Path-Style 设置${message ? `（${message}）` : ""}`,
    );
  }
  if (code === "NoSuchBucket" || res.status === 404) {
    return new Error(
      `${action}失败 (HTTP ${res.status}${code ? ` ${code}` : ""})：Bucket 不存在或 Endpoint / Path-Style 配置有误${message ? `（${message}）` : ""}`,
    );
  }
  return new Error(
    `${action}失败 (HTTP ${res.status}${code ? ` ${code}` : ""})${message ? `：${message}` : ""}`,
  );
}

export async function putS3Object({ cfg, key, body, contentType = "application/octet-stream", cacheControl }) {
  const c = assertS3Config(cfg);
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const payloadHash = sha256Hex(buf);
  const url = buildRequestUrl(c, key);
  const extraHeaders = {
    "Content-Type": contentType,
    "Content-Length": String(buf.length),
  };
  if (cacheControl) extraHeaders["Cache-Control"] = cacheControl;

  const headers = signS3Request({
    method: "PUT",
    url,
    region: c.region,
    accessKey: c.accessKey,
    secretKey: c.secretKey,
    headers: extraHeaders,
    payloadHash,
  });

  const res = await sendRawRequest(url, "PUT", headers, buf);
  if (res.status < 200 || res.status >= 300) {
    throw formatS3Error("S3 上传", res);
  }
  const etag = String(res.headers.etag || "").replace(/^"|"$/g, "");
  return {
    key,
    url: buildPublicUrl(c, key),
    etag,
    status: res.status,
  };
}

export async function getS3Object({ cfg, key, binary = false }) {
  const c = assertS3Config(cfg);
  const url = buildRequestUrl(c, key);
  const headers = signS3Request({
    method: "GET",
    url,
    region: c.region,
    accessKey: c.accessKey,
    secretKey: c.secretKey,
    payloadHash: EMPTY_SHA256,
  });
  const res = await sendRawRequest(url, "GET", headers, undefined, { binary });
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) {
    const errBody = binary ? res.rawBody.toString("utf8") : res.body;
    const { code } = parseS3ErrorCode(errBody);
    if (code === "NoSuchKey") return null;
    throw formatS3Error("S3 读取", { ...res, body: errBody });
  }
  return {
    key,
    url: buildPublicUrl(c, key),
    body: binary ? res.rawBody : res.body,
    contentType: String(res.headers["content-type"] || "").split(";")[0].trim().toLowerCase(),
    etag: String(res.headers.etag || "").replace(/^"|"$/g, ""),
    status: res.status,
  };
}

export async function deleteS3Object({ cfg, key }) {
  const c = assertS3Config(cfg);
  const url = buildRequestUrl(c, key);
  const headers = signS3Request({
    method: "DELETE",
    url,
    region: c.region,
    accessKey: c.accessKey,
    secretKey: c.secretKey,
    payloadHash: EMPTY_SHA256,
  });
  const res = await sendRawRequest(url, "DELETE", headers);
  if (res.status === 404) return { ok: true, deleted: false };
  if (res.status < 200 || res.status >= 300) {
    throw formatS3Error("S3 删除", res);
  }
  return { ok: true, deleted: true };
}

/**
 * Verify S3 credentials & write permission by uploading and deleting a tiny probe file.
 * Using PUT+DELETE works even for least-privilege tokens that lack HeadBucket/ListBucket.
 */
export async function verifyS3Connection(cfg) {
  const c = assertS3Config(cfg);
  const probeKey = buildObjectKey(c.prefix, `.mcode-todos-probe-${Date.now()}`, "txt");
  const putRes = await putS3Object({
    cfg: c,
    key: probeKey,
    body: Buffer.from("mcode-todos-ok", "utf8"),
    contentType: "text/plain; charset=utf-8",
  });
  let warning = "";
  try {
    await deleteS3Object({ cfg: c, key: probeKey });
  } catch (err) {
    warning = `写入成功，但清理测试文件失败（${err instanceof Error ? err.message : String(err)}）`;
  }
  return {
    ok: true,
    bucket: c.bucket,
    region: c.region,
    sampleUrl: buildPublicUrl(c, buildImageKey(c.prefix, "img-example", "webp")),
    probeUrl: putRes.url,
    ...(warning ? { warning } : {}),
  };
}
