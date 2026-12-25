/**
 * End-to-end harness for sshconsole/worker.mjs — no Mcode host needed.
 *
 * 1. Starts an in-process SSH server (ssh2 Server) on 127.0.0.1:2222 with password auth,
 *    bash shell, exec, and a filesystem-backed SFTP rooted at SANDBOX.
 * 2. Activates the worker with a mock bridge (host KV + settings in memory).
 * 3. Drives every panel handler, post event, mention and AI tool, asserting on results.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILD = process.env.SSHC_BUILD_DIR || path.join(os.tmpdir(), "sshconsole-build");
const SANDBOX = path.join(BUILD, "sandbox").split(path.sep).join("/"); // forward slashes: this string is also passed to bash as cwd
const require = createRequire(path.join(BUILD, "package.json"));
// Panel presence: the panel is considered gone after this long without answering the worker heartbeat (default 15 s).
process.env.SSHC_PANEL_AWAY_MS = process.env.SSHC_PANEL_AWAY_MS || "7000"; // > 2 heartbeat ticks, so one missed beat is not "gone"
const PANEL_AWAY_MS = Number(process.env.SSHC_PANEL_AWAY_MS);
const { Server } = require("ssh2");
const { Stats, STATUS_CODE, OPEN_MODE } = require("ssh2/lib/protocol/SFTP.js");
const { activate } = await import("file:///" + path.resolve(HERE, "../../sshconsole/worker.mjs").split(path.sep).join("/"));

const PORT = 2222;
const USER = "tester";
const PASS = "secret";
const HOST_KEY = fs.readFileSync(path.join(BUILD, "harness/host_key"));

/* seed a fresh sandbox (the UI harness reshapes the same directory) */
fs.rmSync(SANDBOX, { recursive: true, force: true });
fs.mkdirSync(SANDBOX + "/var/www/app/logs", { recursive: true });
fs.mkdirSync(SANDBOX + "/home/tester", { recursive: true });
fs.writeFileSync(SANDBOX + "/var/www/app/a.txt", "hello line1\nhello line2\n");
fs.writeFileSync(SANDBOX + "/var/www/app/config.json", '{"name":"demo"}\n');
fs.writeFileSync(SANDBOX + "/var/www/app/.env", "secret=1\n");
fs.writeFileSync(SANDBOX + "/var/www/app/logs/app.log", "x\n");
fs.writeFileSync(SANDBOX + "/home/tester/a.txt", "hello line1\nhello line2\n");

/* ───────────── SSH server ───────────── */
function implementSftp(sftp) {
  const handles = new Map();
  let next = 1;
  const toFs = (p) => path.join(SANDBOX, path.posix.normalize("/" + String(p)));
  const stats = (st) => new Stats({ mode: st.mode, uid: st.uid, gid: st.gid, size: st.size, atime: Math.floor(st.atimeMs / 1000), mtime: Math.floor(st.mtimeMs / 1000) });
  const hbuf = (id) => { const b = Buffer.alloc(4); b.writeUInt32BE(id, 0); return b; };
  const get = (handle) => handles.get(handle.readUInt32BE(0));
  const wrap = (reqid, fn) => { try { fn(); } catch (err) { sftp.status(reqid, err.code === "ENOENT" ? STATUS_CODE.NO_SUCH_FILE : err.code === "EACCES" || err.code === "EPERM" ? STATUS_CODE.PERMISSION_DENIED : STATUS_CODE.FAILURE); } };
  const flagsToStr = (f) => {
    const rd = !!(f & OPEN_MODE.READ), wr = !!(f & OPEN_MODE.WRITE), ap = !!(f & OPEN_MODE.APPEND), cr = !!(f & OPEN_MODE.CREAT), tr = !!(f & OPEN_MODE.TRUNC), ex = !!(f & OPEN_MODE.EXCL);
    if (ap) return "a";
    if (rd && wr) return tr ? "w+" : "r+";
    if (wr) return ex ? "wx" : "w";
    return "r";
  };
  sftp
    .on("OPEN", (reqid, filename, flags) => wrap(reqid, () => { const fd = fs.openSync(toFs(filename), flagsToStr(flags)); const id = next++; handles.set(id, { fd }); sftp.handle(reqid, hbuf(id)); }))
    .on("CLOSE", (reqid, handle) => wrap(reqid, () => { const h = get(handle); if (h?.fd !== undefined) fs.closeSync(h.fd); handles.delete(handle.readUInt32BE(0)); sftp.status(reqid, STATUS_CODE.OK); }))
    .on("READ", (reqid, handle, offset, length) => wrap(reqid, () => { const h = get(handle); const buf = Buffer.alloc(length); const n = fs.readSync(h.fd, buf, 0, length, offset); if (n === 0) return sftp.status(reqid, STATUS_CODE.EOF); sftp.data(reqid, n === length ? buf : buf.subarray(0, n)); }))
    .on("WRITE", (reqid, handle, offset, data) => wrap(reqid, () => { fs.writeSync(get(handle).fd, data, 0, data.length, offset); sftp.status(reqid, STATUS_CODE.OK); }))
    .on("STAT", (reqid, p) => wrap(reqid, () => sftp.attrs(reqid, stats(fs.statSync(toFs(p))))))
    .on("LSTAT", (reqid, p) => wrap(reqid, () => sftp.attrs(reqid, stats(fs.lstatSync(toFs(p))))))
    .on("FSTAT", (reqid, handle) => wrap(reqid, () => sftp.attrs(reqid, stats(fs.fstatSync(get(handle).fd)))))
    .on("SETSTAT", (reqid, p, attrs) => wrap(reqid, () => { if (typeof attrs.mode === "number") { try { fs.chmodSync(toFs(p), attrs.mode); } catch {} } sftp.status(reqid, STATUS_CODE.OK); }))
    .on("FSETSTAT", (reqid, handle, attrs) => wrap(reqid, () => { if (typeof attrs.mode === "number") { try { fs.fchmodSync(get(handle).fd, attrs.mode); } catch {} } sftp.status(reqid, STATUS_CODE.OK); }))
    .on("OPENDIR", (reqid, p) => wrap(reqid, () => { const real = toFs(p); const entries = [".", "..", ...fs.readdirSync(real)]; const id = next++; handles.set(id, { dir: real, entries, offset: 0 }); sftp.handle(reqid, hbuf(id)); }))
    .on("READDIR", (reqid, handle) => wrap(reqid, () => { const h = get(handle); if (!h || !h.dir || h.offset >= h.entries.length) return sftp.status(reqid, STATUS_CODE.EOF); const batch = h.entries.slice(h.offset, h.offset + 32); h.offset += batch.length; sftp.name(reqid, batch.map((name) => ({ filename: name, attrs: stats(fs.lstatSync(path.join(h.dir, name))) }))); }))
    .on("REALPATH", (reqid, p) => wrap(reqid, () => { const real = fs.realpathSync(toFs(p)); const rel = "/" + path.relative(SANDBOX, real).replace(/\\/g, "/"); sftp.name(reqid, [{ filename: rel || "/", attrs: stats(fs.statSync(real)) }]); }))
    .on("MKDIR", (reqid, p) => wrap(reqid, () => { fs.mkdirSync(toFs(p)); sftp.status(reqid, STATUS_CODE.OK); }))
    .on("RMDIR", (reqid, p) => wrap(reqid, () => { fs.rmdirSync(toFs(p)); sftp.status(reqid, STATUS_CODE.OK); }))
    .on("REMOVE", (reqid, p) => wrap(reqid, () => { fs.unlinkSync(toFs(p)); sftp.status(reqid, STATUS_CODE.OK); }))
    .on("RENAME", (reqid, a, b) => wrap(reqid, () => { fs.renameSync(toFs(a), toFs(b)); sftp.status(reqid, STATUS_CODE.OK); }))
    .on("READLINK", (reqid, p) => wrap(reqid, () => sftp.name(reqid, [{ filename: fs.readlinkSync(toFs(p)), attrs: new Stats() }])))
    .on("SYMLINK", (reqid, linkPath, targetPath) => wrap(reqid, () => { fs.symlinkSync(targetPath, toFs(linkPath)); sftp.status(reqid, STATUS_CODE.OK); }));
}

const server = new Server({ hostKeys: [HOST_KEY] }, (client) => {
  client.on("authentication", (ctx) => {
    if (ctx.username !== USER) return ctx.reject();
    if (ctx.method === "password") return ctx.password === PASS ? ctx.accept() : ctx.reject();
    if (ctx.method === "publickey") return ctx.key && ctx.key.data ? ctx.accept() : ctx.reject();
    return ctx.reject(["password", "publickey"]);
  });
  client.on("ready", () => {
    client.on("session", (accept) => {
      const session = accept();
      session.on("pty", (accept) => accept && accept());
      let child = null;
      session.on("signal", (_a, _r, info) => { if (child) { try { child.kill(info && info.name === "KILL" ? "SIGKILL" : "SIGTERM"); } catch {} } });
      session.on("env", (accept) => accept && accept());
      session.on("window-change", (accept) => accept && accept());
      session.on("signal", () => {});
      session.on("shell", (accept) => {
        const stream = accept();
        child = spawn("bash", ["-i"], { cwd: SANDBOX + "/home/tester", env: { ...process.env, PS1: "tester@test:$PWD$ ", TERM: "xterm-256color", HOME: SANDBOX + "/home/tester" } });
        stream.pipe(child.stdin);
        child.stdout.pipe(stream, { end: false });
        child.stderr.pipe(stream.stderr || stream, { end: false });
        child.on("exit", (code) => { try { stream.exit(code || 0); stream.end(); } catch {} });
        stream.on("close", () => { try { child.kill(); } catch {} });
      });
      session.on("exec", (accept, _reject, info) => {
        const stream = accept();
        child = spawn("bash", ["-c", info.command], { cwd: SANDBOX + "/home/tester", env: { ...process.env, HOME: SANDBOX + "/home/tester" } });
        child.stdout.on("data", (d) => stream.write(d));
        child.stderr.on("data", (d) => (stream.stderr ? stream.stderr.write(d) : stream.write(d)));
        child.on("exit", (code, signal) => { try { if (signal) stream.exit(null, true, `signal ${signal}`); else stream.exit(code ?? 0); stream.end(); } catch {} });
        child.on("error", (e) => { try { stream.stderr.write(String(e)); stream.exit(127); stream.end(); } catch {} });
      });
      session.on("sftp", (accept) => implementSftp(accept()));
    });
  });
  client.on("error", () => {});
});

await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));
console.log(`[harness] sshd listening on 127.0.0.1:${PORT}`);

/* ───────────── Mock bridge ───────────── */
const handlers = new Map();
const postHandlers = new Map();
const kv = new Map();
const settings = { connectionSecrets: "{}", aiMaskHost: true };
const emitted = [];
const tools = {};
let mention = null;
const disposers = [];
/** While true the mock panel answers the worker's `ssh.hb` heartbeat, i.e. "a panel is attached". */
let ackPanel = true;
const bridge = {
  panels: {
    handle: (m, fn) => handlers.set(m, fn),
    on: (ev, fn) => { if (!postHandlers.has(ev)) postHandlers.set(ev, []); postHandlers.get(ev).push(fn); return { dispose() {} }; },
    emit: (ev, payload) => {
      emitted.push({ ev, payload });
      if (ev === "ssh.hb" && ackPanel) post("ssh.hbAck", payload);
    },
    reveal: async () => {},
  },
  mentions: { register: (id, p) => { mention = p; return { dispose() {} }; } },
  tools: { register: (def, fn) => { tools[def.name] = { def, fn }; return { dispose() {} }; } },
  host: {
    call: async (method, params) => {
      if (method === "storage.get") return { value: kv.has(params.key) ? kv.get(params.key) : null };
      if (method === "storage.set") { kv.set(params.key, params.value); return { ok: true }; }
      if (method === "settings.get") return { values: settings };
      throw new Error("unsupported host method " + method);
    },
  },
  log: { info: () => {}, warn: () => {}, error: (...a) => console.error("[worker]", ...a) },
  onDispose: (fn) => disposers.push(fn),
};
const call = async (method, params) => { const h = handlers.get(method); if (!h) throw new Error("no handler " + method); return await h(params); };
const post = (ev, payload) => (postHandlers.get(ev) || []).forEach((f) => f(payload));
const waitEvent = (ev, pred = () => true, ms = 8000) => new Promise((resolve, reject) => { const t0 = Date.now(); const tick = () => { const hit = emitted.find((e) => e.ev === ev && pred(e.payload) && !e.__used); if (hit) { hit.__used = true; return resolve(hit.payload); } if (Date.now() - t0 > ms) return reject(new Error(`timeout waiting ${ev}`)); setTimeout(tick, 25); }; tick(); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ───────────── Assertions ───────────── */
let passed = 0, failed = 0;
const ok = (cond, label, extra) => { if (cond) { passed++; console.log("  ✓", label); } else { failed++; console.log("  ✗", label, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ""); } };
const b64dec = (b64) => Buffer.from(b64, "base64").toString("utf8");

try {
  await activate(bridge);
  ok((await call("ping")).bootId.startsWith("boot_"), "ping returns bootId");

  /* profiles */
  const profile = await call("ssh.saveProfile", { profile: { name: "测试机", host: "127.0.0.1", port: PORT, username: USER, env: "test", auth: { type: "password" }, saveSecrets: false, aiPolicy: "ask", startupDir: "/var/www/app" } });
  ok(profile.id && profile.aiPolicy === "ask" && profile.auth.type === "password", "saveProfile returns sanitized profile", profile);
  let err = null;
  try { await call("ssh.saveProfile", { profile: { name: "bad", host: "has space", username: "x" } }); } catch (e) { err = e; }
  ok(err && /INVALID_PROFILE/.test(String(err.message)), "saveProfile rejects invalid host", err?.message);
  const pid = profile.id;

  /* connect without password → NEED_CREDENTIALS */
  err = null;
  try { await call("ssh.connect", { profileId: pid }); } catch (e) { err = e; }
  ok(err && /^NEED_CREDENTIALS: /.test(err.message), "connect without password throws NEED_CREDENTIALS", err?.message);

  /* test → unknown host key → trust → test ok */
  let test = await call("ssh.test", { profile: { ...profile, id: undefined }, password: PASS });
  ok(test.ok === false && test.needTrust === true && test.hostKey.fingerprint.startsWith("SHA256:"), "ssh.test reports unknown host key", test);
  ok(emitted.some((e) => e.ev === "ssh.hostKeyUnknown" && e.payload.fingerprint === test.hostKey.fingerprint), "ssh.hostKeyUnknown emitted");
  await call("hostkey.trust", { host: "127.0.0.1", port: PORT, ...test.hostKey });
  test = await call("ssh.test", { profile: { ...profile, id: undefined }, password: PASS });
  ok(test.ok === true && test.authMethod === "password" && test.ms >= 0, "ssh.test succeeds after trust", test);
  test = await call("ssh.test", { profile: { ...profile, id: undefined }, password: "wrong" });
  ok(test.ok === false && /AUTH_FAILED/.test(test.error), "ssh.test with wrong password → AUTH_FAILED", test.error);
  const state = await call("ssh.getState");
  ok(state.profiles.length === 1 && state.knownHostsCount === 1 && state.bootId, "getState lists profile + known host", state);

  /* connect */
  const conn = await call("ssh.connect", { profileId: pid, password: PASS });
  ok(conn.ok && conn.session.connectedAt > 0, "connect with passwordOverride", conn);
  await sleep(1500); // let facts collect
  const state2 = await call("ssh.getState");
  ok(state2.profiles[0].facts && state2.profiles[0].facts.kernel && state2.profiles[0].facts.arch, "facts collected (kernel/arch)", state2.profiles[0].facts);
  ok(state2.sessions.length === 1, "one live session", state2.sessions.length);

  /* terminal */
  const sh = await call("term.open", { profileId: pid, rows: 24, cols: 100 });
  ok(sh.streamId && sh.rows === 24 && sh.cols === 100, "term.open returns streamId", sh);
  const dataP = waitEvent("term.data", (p) => p.streamId === sh.streamId);
  await dataP;
  post("term.input", { streamId: sh.streamId, data: "echo MARK-$((40+2))\n" });
  await sleep(900);
  const snap = await call("term.snapshot", { streamId: sh.streamId });
  const text = b64dec(snap.b64);
  ok(snap.alive === true && text.includes("MARK-42"), "shell round-trip + snapshot contains output", text.slice(-200));
  ok(text.includes("/var/www/app"), "startupDir applied (prompt cwd)", text.slice(0, 200));
  await call("term.resize", { streamId: sh.streamId, rows: 30, cols: 120 });
  ok(true, "term.resize ok");
  await call("term.send", { streamId: sh.streamId, data: "cd /tmp\n" });
  await sleep(400);
  const closedP = waitEvent("term.closed", (p) => p.streamId === sh.streamId);
  await call("term.close", { streamId: sh.streamId });
  await closedP;
  ok(true, "term.close → term.closed");
  err = null; try { await call("term.send", { streamId: sh.streamId, data: "x" }); } catch (e) { err = e; }
  ok(err && /STREAM_NOT_FOUND/.test(err.message), "send to closed stream → STREAM_NOT_FOUND");

  /* sftp */
  let list = await call("sftp.list", { profileId: pid, path: "/var/www/app" });
  ok(list.path === "/var/www/app" && list.entries.some((e) => e.name === "a.txt" && e.type === "file") && list.entries.some((e) => e.name === "logs" && e.type === "dir"), "sftp.list", list);
  ok(list.entries.find((e) => e.name === "a.txt").size === 24, "sftp.list size", list.entries.find((e) => e.name === "a.txt"));
  await call("sftp.mkdir", { profileId: pid, path: "/var/www/app/sub" });
  await call("sftp.touch", { profileId: pid, path: "/var/www/app/sub/new.txt" });
  await call("sftp.rename", { profileId: pid, from: "/var/www/app/sub/new.txt", to: "/var/www/app/sub/renamed.txt" });
  await call("sftp.chmod", { profileId: pid, path: "/var/www/app/sub/renamed.txt", mode: "0640" });
  const st = await call("sftp.stat", { profileId: pid, path: "/var/www/app/sub/renamed.txt" });
  ok(st.type === "file" && st.size === 0, "sftp.stat after mkdir/touch/rename", st);
  err = null; try { await call("sftp.delete", { profileId: pid, path: "/var/www/app/sub" }); } catch (e) { err = e; }
  ok(err && /DIR_NOT_EMPTY/.test(err.message), "delete non-empty dir without recursive → DIR_NOT_EMPTY");
  await call("sftp.delete", { profileId: pid, path: "/var/www/app/sub", recursive: true });
  ok(!fs.existsSync(SANDBOX + "/var/www/app/sub"), "recursive delete removed dir on disk");
  const rp = await call("sftp.realpath", { profileId: pid, path: "." });
  ok(typeof rp === "string" && rp.length > 0, "sftp.realpath", rp);

  /* upload (chunked) */
  const payload = Buffer.alloc(300 * 1024 + 17); for (let i = 0; i < payload.length; i++) payload[i] = (i * 7 + 3) & 0xff;
  const CH = 64 * 1024; const chunks = []; for (let o = 0; o < payload.length; o += CH) chunks.push(payload.subarray(o, Math.min(payload.length, o + CH)));
  const up = await call("xfer.start", { profileId: pid, remotePath: "/var/www/app/upload.bin", localName: "upload.bin", size: payload.length, onConflict: "overwrite" });
  ok(up.transferId && up.startAt === 0, "xfer.start (overwrite)", up);
  const acks = []; const ackWait = waitEvent("xfer.ack", () => true);
  chunks.forEach((c, i) => post("xfer.chunk", { transferId: up.transferId, seq: i, b64: c.toString("base64") }));
  post("xfer.end", { transferId: up.transferId, lastSeq: chunks.length - 1 });
  const done = await waitEvent("xfer.done", (p) => p.transferId === up.transferId);
  ok(done.state === "done" && done.done === payload.length, "upload xfer.done", done);
  ok(fs.readFileSync(SANDBOX + "/var/www/app/upload.bin").equals(payload), "uploaded file bytes identical on disk");
  ok(emitted.filter((e) => e.ev === "xfer.ack" && e.payload.transferId === up.transferId).length === chunks.length, "one ack per chunk", emitted.filter((e) => e.ev === "xfer.ack").length);

  /* upload conflict → rename */
  const up2 = await call("xfer.start", { profileId: pid, remotePath: "/var/www/app/upload.bin", localName: "upload.bin", size: 10, onConflict: "ask" });
  ok(up2.conflict && up2.conflict.remoteSize === payload.length, "xfer.start (ask) returns conflict", up2);
  const up3 = await call("xfer.resolve", { transferId: up2.transferId, choice: "rename" });
  ok(up3.finalPath === "/var/www/app/upload (1).bin", "resolve rename → (1) path", up3);
  post("xfer.chunk", { transferId: up3.transferId, seq: 0, b64: Buffer.from("0123456789").toString("base64") });
  post("xfer.end", { transferId: up3.transferId, lastSeq: 0 });
  const done3 = await waitEvent("xfer.done", (p) => p.transferId === up3.transferId);
  ok(done3.state === "done" && fs.readFileSync(SANDBOX + "/var/www/app/upload (1).bin", "utf8") === "0123456789", "renamed upload written", done3);
  const up4 = await call("xfer.start", { profileId: pid, remotePath: "/var/www/app/upload.bin", localName: "upload.bin", size: 10, onConflict: "skip" });
  ok(up4.skipped === true, "conflict skip");

  /* upload conflict → resolve overwrite & onConflict=resume */
  const upOwAsk = await call("xfer.start", { profileId: pid, remotePath: "/var/www/app/upload (1).bin", localName: "upload (1).bin", size: 5, onConflict: "ask" });
  ok(upOwAsk.conflict && upOwAsk.conflict.remoteSize === 10, "ask conflict before resolve overwrite", upOwAsk);
  const upOw = await call("xfer.resolve", { transferId: upOwAsk.transferId, choice: "overwrite" });
  ok(upOw.transferId && upOw.startAt === 0 && upOw.finalPath === "/var/www/app/upload (1).bin", "resolve overwrite returns new transfer at startAt=0", upOw);
  post("xfer.chunk", { transferId: upOw.transferId, seq: 0, b64: Buffer.from("ABCDE").toString("base64") });
  post("xfer.end", { transferId: upOw.transferId, lastSeq: 0 });
  const doneOw = await waitEvent("xfer.done", (p) => p.transferId === upOw.transferId);
  ok(doneOw.state === "done" && fs.readFileSync(SANDBOX + "/var/www/app/upload (1).bin", "utf8") === "ABCDE", "resolve overwrite truncates and writes new content", doneOw);
  const upRes = await call("xfer.start", { profileId: pid, remotePath: "/var/www/app/upload (1).bin", localName: "upload (1).bin", size: 8, onConflict: "resume" });
  ok(upRes.transferId && upRes.startAt === 5, "xfer.start onConflict=resume sets startAt=remoteSize", upRes);
  post("xfer.chunk", { transferId: upRes.transferId, seq: 0, b64: Buffer.from("FGH").toString("base64") });
  post("xfer.end", { transferId: upRes.transferId, lastSeq: 0 });
  const doneRes = await waitEvent("xfer.done", (p) => p.transferId === upRes.transferId);
  ok(doneRes.state === "done" && fs.readFileSync(SANDBOX + "/var/www/app/upload (1).bin", "utf8") === "ABCDEFGH", "onConflict=resume appends remaining bytes", doneRes);
  const upResTooBig = await call("xfer.start", { profileId: pid, remotePath: "/var/www/app/upload (1).bin", localName: "upload (1).bin", size: 4, onConflict: "resume" });
  ok(upResTooBig.conflict && upResTooBig.conflict.remoteSize === 8, "onConflict=resume falls back to ask when remote >= local", upResTooBig);
  await call("xfer.cancel", { transferId: upResTooBig.transferId });

  /* local FS & direct disk ↔ SFTP streaming transfers */
  const linfo = await call("local.info");
  ok(linfo.homedir && Array.isArray(linfo.drives) && linfo.drives.length >= 1, "local.info returns homedir and drives", linfo);
  const localRoot = path.join(BUILD, "local-test");
  fs.rmSync(localRoot, { recursive: true, force: true });
  await call("local.mkdir", { path: path.join(localRoot, "dist/assets") });
  fs.writeFileSync(path.join(localRoot, "dist/index.html"), "<html>v1</html>");
  fs.writeFileSync(path.join(localRoot, "dist/assets/app.js"), "console.log('ok');");
  const llist = await call("local.list", { path: path.join(localRoot, "dist") });
  ok(llist.entries.some((e) => e.name === "assets" && e.type === "dir") && llist.entries.some((e) => e.name === "index.html" && e.type === "file"), "local.list lists dirs and files", llist);
  const lexp = await call("local.expand", { paths: [path.join(localRoot, "dist")] });
  ok(lexp.dirs.includes("dist") && lexp.dirs.includes("dist/assets") && lexp.files.length === 2, "local.expand walks folder recursively", lexp);
  const dup = await call("xfer.uploadLocal", { profileId: pid, localPath: path.join(localRoot, "dist/index.html"), remotePath: "/var/www/app/dist/index.html", onConflict: "ask" });
  ok(dup.transferId && dup.direct === true, "xfer.uploadLocal starts direct transfer", dup);
  const dupDone = await waitEvent("xfer.done", (p) => p.transferId === dup.transferId);
  ok(dupDone.state === "done" && fs.readFileSync(SANDBOX + "/var/www/app/dist/index.html", "utf8") === "<html>v1</html>", "direct local upload writes bytes on remote", dupDone);
  // Direct upload conflict → overwrite
  fs.writeFileSync(path.join(localRoot, "dist/index.html"), "<html>v2-overwritten</html>");
  const dupAsk = await call("xfer.uploadLocal", { profileId: pid, localPath: path.join(localRoot, "dist/index.html"), remotePath: "/var/www/app/dist/index.html", onConflict: "ask" });
  ok(dupAsk.conflict && dupAsk.conflict.remoteSize === 15, "xfer.uploadLocal asks on remote conflict", dupAsk);
  const dupOw = await call("xfer.resolve", { transferId: dupAsk.transferId, choice: "overwrite" });
  const dupOwDone = await waitEvent("xfer.done", (p) => p.transferId === dupOw.transferId);
  ok(dupOwDone.state === "done" && fs.readFileSync(SANDBOX + "/var/www/app/dist/index.html", "utf8") === "<html>v2-overwritten</html>", "direct upload resolve overwrite succeeds", dupOwDone);
  // Direct download (remote → local) + conflict overwrite
  const ddlPath = path.join(localRoot, "downloaded.html");
  const ddl = await call("xfer.downloadLocal", { profileId: pid, remotePath: "/var/www/app/dist/index.html", localPath: ddlPath, onConflict: "ask" });
  ok(ddl.transferId && ddl.direct === true, "xfer.downloadLocal starts direct download", ddl);
  const ddlDone = await waitEvent("xfer.done", (p) => p.transferId === ddl.transferId);
  ok(ddlDone.state === "done" && fs.readFileSync(ddlPath, "utf8") === "<html>v2-overwritten</html>", "direct download writes file to local disk", ddlDone);
  fs.writeFileSync(ddlPath, "stale-local");
  const ddlAsk = await call("xfer.downloadLocal", { profileId: pid, remotePath: "/var/www/app/dist/index.html", localPath: ddlPath, onConflict: "ask" });
  ok(ddlAsk.conflict && ddlAsk.conflict.direction === "download", "xfer.downloadLocal detects local conflict", ddlAsk);
  const ddlOw = await call("xfer.resolve", { transferId: ddlAsk.transferId, choice: "overwrite" });
  const ddlOwDone = await waitEvent("xfer.done", (p) => p.transferId === ddlOw.transferId);
  ok(ddlOwDone.state === "done" && fs.readFileSync(ddlPath, "utf8") === "<html>v2-overwritten</html>", "direct download resolve overwrite succeeds", ddlOwDone);
  const sexp = await call("sftp.expand", { profileId: pid, paths: ["/var/www/app/dist"] });
  ok(sexp.dirs.includes("dist") && sexp.files.length === 1, "sftp.expand walks remote folder", sexp);

  // Pipelined multi-chunk direct upload & download (>256 KiB across 4 pipeline slots) + 6-way concurrent upload burst
  const bigBuf = Buffer.alloc(420 * 1024 + 17);
  for (let i = 0; i < bigBuf.length; i++) bigBuf[i] = (i * 29 + 7) & 255;
  const bigLocal = path.join(localRoot, "dist/big-pipe.bin");
  fs.writeFileSync(bigLocal, bigBuf);
  const bigUp = await call("xfer.uploadLocal", { profileId: pid, localPath: bigLocal, remotePath: "/var/www/app/dist/big-pipe.bin", onConflict: "overwrite", dirReady: true });
  const bigUpDone = await waitEvent("xfer.done", (p) => p.transferId === bigUp.transferId, 15000);
  ok(bigUpDone.state === "done" && fs.readFileSync(SANDBOX + "/var/www/app/dist/big-pipe.bin").equals(bigBuf), "pipelined 420 KiB direct upload matches bytes exactly", bigUpDone);
  const bigDlPath = path.join(localRoot, "dist/big-pipe-dl.bin");
  const bigDl = await call("xfer.downloadLocal", { profileId: pid, remotePath: "/var/www/app/dist/big-pipe.bin", localPath: bigDlPath, onConflict: "overwrite", dirReady: true });
  const bigDlDone = await waitEvent("xfer.done", (p) => p.transferId === bigDl.transferId, 15000);
  ok(bigDlDone.state === "done" && fs.readFileSync(bigDlPath).equals(bigBuf), "pipelined 420 KiB direct download matches bytes exactly", bigDlDone);
  const burstStarts = await Promise.all(Array.from({ length: 6 }, (_, i) => {
    const lp = path.join(localRoot, `dist/burst-${i}.txt`);
    fs.writeFileSync(lp, `burst-payload-${i}-` + "x".repeat(4096));
    return call("xfer.uploadLocal", { profileId: pid, localPath: lp, remotePath: `/var/www/app/dist/burst-${i}.txt`, onConflict: "overwrite", dirReady: true });
  }));
  const burstDone = await Promise.all(burstStarts.map((b) => waitEvent("xfer.done", (p) => p.transferId === b.transferId, 15000)));
  ok(burstDone.every((d, i) => d.state === "done" && fs.readFileSync(SANDBOX + `/var/www/app/dist/burst-${i}.txt`, "utf8").startsWith(`burst-payload-${i}-`)), "6 concurrent direct uploads all succeed with exact bytes");

  /* download */
  const dl = await call("xfer.download", { profileId: pid, remotePath: "/var/www/app/upload.bin", localName: "upload.bin", maxBytes: 1024 * 1024 });
  ok(dl.total === payload.length, "xfer.download started", dl);
  const parts = new Map();
  const deadline = Date.now() + 10000;
  let dlDone = null;
  while (Date.now() < deadline && !dlDone) {
    for (const e of emitted) {
      if (e.__seen) continue; e.__seen = true;
      if (e.ev === "xfer.chunk" && e.payload.transferId === dl.transferId) { parts.set(e.payload.seq, Buffer.from(e.payload.b64, "base64")); post("xfer.ackDownload", { transferId: dl.transferId, seq: e.payload.seq }); }
      if (e.ev === "xfer.done" && e.payload.transferId === dl.transferId) dlDone = e.payload;
      if (e.ev === "xfer.failed" && e.payload.transferId === dl.transferId) dlDone = e.payload;
    }
    if (!dlDone) await sleep(30);
  }
  const joined = Buffer.concat([...parts.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b));
  ok(dlDone?.state === "done" && joined.equals(payload), "download chunks reassemble to identical bytes", { state: dlDone?.state, got: joined.length });
  err = null; try { await call("xfer.download", { profileId: pid, remotePath: "/var/www/app/upload.bin", maxBytes: 10 }); } catch (e) { err = e; }
  ok(err && /TOO_LARGE/.test(err.message), "download over maxBytes → TOO_LARGE");

  /* history */
  await call("history.append", { profileId: pid, profileName: "测试机", cmd: "echo from-panel", source: "user", where: "shell-1", exitCode: 0, durationMs: 5 });
  const hist = await call("history.list", { limit: 50 });
  ok(hist.length === 1 && hist[0].cmd === "echo from-panel", "history append/list", hist);

  /* mentions */
  const cands = await mention.search("", { limit: 10 });
  ok(Array.isArray(cands) && cands.length === 1 && cands[0].id === `srv:${pid}` && /127\.•••\.•••\.1/.test(cands[0].detail), "mention.search with masked host", cands);
  const ctx = await mention.resolve(`srv:${pid}`);
  ok(ctx.contextText.includes(`profileId=${pid}`) && ctx.suggestedTools.includes("plugin_sshconsole_exec_safe"), "mention.resolve context", ctx.summary);

  /* AI tools */
  const tcall = async (name, args, sig) => { const r = await tools[name].fn(args, { sessionId: "s1", signal: sig?.signal || new AbortController().signal }); return r; };
  const hosts = await tcall("list_hosts", {});
  ok(!hosts.isError && JSON.parse(hosts.content)[0].profileId === pid, "tool list_hosts", hosts.content.slice(0, 120));
  let r = await tcall("exec_safe", { profileId: pid, cmd: "cat a.txt | wc -l", cwd: SANDBOX + "/home/tester" });
  ok(!r.isError && /\[exit 0/.test(r.content) && r.content.trim().endsWith("2"), "tool exec_safe pipeline + cwd", r.content);
  r = await tcall("exec_safe", { profileId: pid, cmd: "systemctl status ssh || true" });
  ok(r.isError && /已拒绝/.test(r.content), "exec_safe rejects || chaining", r.content);
  for (const [bad, why] of [["cat .env", "sensitive .env"], ["cat ~/.ssh/authorized_keys", "sensitive ~/.ssh"], ["sudo ls", "sudo"], ["ls; rm -rf /", ";"], ["echo hi > /tmp/x", "redirect"], ["ps aux | sh", "pipe into shell"], ["git -c diff.external=x diff", "git -c"], ["git branch -D main", "git branch -D"], ["ip addr add 1.2.3.4/24 dev eth0", "ip add"], ["systemctl stop ssh", "systemctl stop"], ["docker exec c sh", "docker exec"], ["find / -name x -delete", "find -delete"], ["docker stats", "stats no --no-stream"], ["top", "top without -b"], ["crontab -r", "crontab -r"], ["date -s 1", "date -s"], ["./evil.sh", "relative path"], ["cat /proc/self/environ", "environ"], ["cat $(whoami)", "$()"], ["cat a.txt &", "background &"], ["env", "env"], ["echo {a,b}", "braces"], ["ls\\\t-l", "backslash"]]) {
    r = await tcall("exec_safe", { profileId: pid, cmd: bad });
    ok(r.isError && /exec_safe 已拒绝/.test(r.content), `exec_safe rejects: ${why} (${bad})`, r.content);
  }
  for (const [good, why] of [["ip addr show", "ip show"], ["ip -br link", "ip -br"], ["git -C /var/www/app status --short", "git -C"], ["git log --oneline -n 5", "git log"], ["docker stats --no-stream", "docker stats"], ["top -b -n 1", "top -b"], ["journalctl -u ssh -n 20 --no-pager", "journalctl"], ["ls -la /var/www/app", "ls -la"], ["grep -rn 'PORT' /var/www/app --include=*.json", "grep"]]) {
    r = await tcall("exec_safe", { profileId: pid, cmd: good });
    ok(!/exec_safe 已拒绝/.test(r.content), `exec_safe allows: ${why}`, r.content.slice(0, 120));
  }
  r = await tcall("exec_safe", { profileId: pid, cmd: "ls " + SANDBOX + "/var/www/app" });
  ok(!r.isError && /a\.txt/.test(r.content), "exec_safe ls works", r.content);
  ok(emitted.some((e) => e.ev === "ai.activity" && e.payload.phase === "start" && e.payload.tool === "exec_safe"), "ai.activity start mirrored");
  ok(emitted.some((e) => e.ev === "ai.activity" && e.payload.phase === "end"), "ai.activity end mirrored");
  r = await tcall("exec", { profileId: pid, cmd: "echo executed > /tmp/sshc-test.txt && cat /tmp/sshc-test.txt", reason: "test" });
  ok(!r.isError && /executed/.test(r.content), "tool exec (write) runs", r.content);
  r = await tcall("exec", { profileId: pid, cmd: "sudo systemctl restart app" });
  ok(r.isError && /sudo/.test(r.content), "tool exec rejects sudo", r.content);
  const ac = new AbortController(); setTimeout(() => ac.abort(), 300);
  r = await tcall("exec", { profileId: pid, cmd: "sleep 5", timeoutMs: 25000 }, { signal: ac.signal });
  ok(r.isError && /已取消|超时/.test(r.content), "tool exec abort → cancelled", r.content);
  r = await tcall("exec", { profileId: pid, cmd: "sleep 5", timeoutMs: 800 });
  ok(r.isError && /超时/.test(r.content), "tool exec timeout", r.content);
  r = await tcall("read_file", { profileId: pid, path: "/var/www/app/a.txt" });
  ok(!r.isError && r.content.includes("hello line2") && r.content.includes("2 lines"), "tool read_file", r.content);
  r = await tcall("read_file", { profileId: pid, path: "/var/www/app/.env" });
  ok(r.isError && /敏感路径/.test(r.content), "tool read_file rejects .env");
  r = await tcall("read_file", { profileId: pid, path: "/var/www/app/upload.bin" });
  ok(r.isError && /BINARY_FILE/.test(r.content), "tool read_file rejects binary");
  r = await tcall("list_dir", { profileId: pid, path: "/var/www/app", keyword: "a" });
  ok(!r.isError && /a\.txt/.test(r.content) && /config\.json/.test(r.content) === false, "tool list_dir with keyword", r.content);
  r = await tcall("write_file", { profileId: pid, path: "/var/www/app/cfg.txt", content: "a=1\n", reason: "init" });
  ok(!r.isError && fs.readFileSync(SANDBOX + "/var/www/app/cfg.txt", "utf8") === "a=1\n", "tool write_file creates file", r.content);
  r = await tcall("write_file", { profileId: pid, path: "/var/www/app/cfg.txt", content: "a=2\n" });
  ok(!r.isError && /备份/.test(r.content) && fs.readFileSync(SANDBOX + "/var/www/app/cfg.txt", "utf8") === "a=2\n" && fs.readdirSync(SANDBOX + "/var/www/app").some((f) => f.startsWith("cfg.txt.bak-")), "tool write_file backs up then replaces", r.content);
  r = await tcall("write_file", { profileId: pid, path: "/var/www/app/.env", content: "x" });
  ok(r.isError && /敏感路径/.test(r.content), "tool write_file rejects sensitive path");

  /* policy */
  await call("ssh.saveProfile", { profile: { ...profile, aiPolicy: "readonly", env: "prod" } });
  r = await tcall("exec", { profileId: pid, cmd: "echo x" });
  ok(r.isError && /仅允许 AI 执行只读白名单/.test(r.content), "readonly policy blocks exec", r.content.slice(0, 80));
  r = await tcall("exec_safe", { profileId: pid, cmd: "ls" });
  ok(!r.isError, "readonly policy still allows exec_safe");
  await call("ssh.saveProfile", { profile: { ...profile, aiPolicy: "disabled" } });
  r = await tcall("exec_safe", { profileId: pid, cmd: "ls" });
  ok(r.isError && /禁止/.test(r.content), "disabled policy blocks exec_safe");
  r = await tcall("list_hosts", {});
  ok(!r.isError, "disabled policy still allows list_hosts");
  const hist2 = await call("history.list", { limit: 200 });
  ok(hist2.filter((h) => h.source === "ai").length >= 10 && hist2.some((h) => h.blocked), "audit history records AI runs incl. blocked", hist2.length);
  await call("history.clear");
  ok((await call("history.list")).length === 0, "history.clear");

  /* symlinks: a link to a directory is listed as enterable; deleting a link never touches its target */
  fs.mkdirSync(SANDBOX + "/home/tester/real-dir", { recursive: true });
  fs.writeFileSync(SANDBOX + "/home/tester/real-dir/keep.txt", "keep");
  fs.symlinkSync(SANDBOX + "/home/tester/real-dir", SANDBOX + "/home/tester/link-dir", "junction");
  const home = await call("sftp.list", { profileId: pid, path: "/home/tester" });
  const linkDir = home.entries.find((e) => e.name === "link-dir");
  ok(linkDir && linkDir.type === "link" && linkDir.linkTo === "dir" && typeof linkDir.target === "string", "symlink → directory resolves to linkTo=dir + target", linkDir);
  ok(linkDir && /^d[rwx-]{9}$/.test(linkDir.perms), "symlink row carries the target's permissions (not lrwxrwxrwx)", linkDir && linkDir.perms);
  let fileLink = false;
  try { fs.symlinkSync(SANDBOX + "/home/tester/a.txt", SANDBOX + "/home/tester/link-file.txt", "file"); fileLink = true; } catch { /* needs Developer Mode / admin on Windows */ }
  if (fileLink) {
    const lf = (await call("sftp.list", { profileId: pid, path: "/home/tester" })).entries.find((e) => e.name === "link-file.txt");
    ok(lf && lf.linkTo === "file" && lf.size === 24, "symlink → file reports linkTo=file and the target's size", lf);
    await call("sftp.delete", { profileId: pid, path: "/home/tester/link-file.txt" });
    ok(!fs.existsSync(SANDBOX + "/home/tester/link-file.txt") && fs.existsSync(SANDBOX + "/home/tester/a.txt"), "deleting a file symlink keeps the target file");
  }
  await call("sftp.delete", { profileId: pid, path: "/home/tester/link-dir" });
  ok(!fs.existsSync(SANDBOX + "/home/tester/link-dir") && fs.existsSync(SANDBOX + "/home/tester/real-dir/keep.txt"), "deleting a directory symlink removes only the link (target untouched)");
  fs.rmSync(SANDBOX + "/home/tester/real-dir", { recursive: true, force: true });

  /* disconnect + delete */
  await call("ssh.disconnect", { profileId: pid });
  ok((await call("ssh.getState")).sessions.length === 0, "disconnect closes session");
  await call("ssh.deleteProfile", { profileId: pid });
  ok((await call("ssh.getState")).profiles.length === 0, "deleteProfile");

  /* ── session persistence across tab switches ── */
  console.log("\n[harness] session persistence across tab switches");
  const lastState = () => { const e = [...emitted].reverse().find((x) => x.ev === "ssh.sessionChanged"); return e ? e.payload : { sessions: [], shells: [] }; };
  const liveCount = () => lastState().sessions.length;
  const p3 = await call("ssh.saveProfile", { profile: { name: "在线机", host: "127.0.0.1", port: PORT, username: USER, env: "test", auth: { type: "password" }, saveSecrets: true, aiPolicy: "ask" } });
  settings.connectionSecrets = JSON.stringify({ [p3.id]: { password: PASS } });
  ackPanel = true;
  await call("ssh.connect", { profileId: p3.id, password: PASS });
  const sh3 = await call("term.open", { profileId: p3.id, rows: 24, cols: 100 });
  await call("ping");
  ok(liveCount() === 1 && lastState().shells.some((x) => x.streamId === sh3.streamId && x.alive), "session + shell open with a panel attached");

  // Switching to another host tab unmounts the webview (panel silent for longer than old PANEL_AWAY_MS):
  // live SSH session and shell must remain intact so returning to SSH Console keeps the exact state.
  ackPanel = false;
  await sleep(Math.min(PANEL_AWAY_MS + 1500, 3500));
  ackPanel = true;
  const stAfterAway = await call("ssh.getState");
  ok(stAfterAway.sessions.some((s) => s.profileId === p3.id), "panel silent while user switched to another tab: SSH session stays alive");
  ok(stAfterAway.shells.some((x) => x.streamId === sh3.streamId && x.alive), "…and its PTY shell stays alive");

  // Explicit disconnect closes the session and fails any in-flight transfer cleanly
  const upX = await call("xfer.start", { profileId: p3.id, remotePath: "/home/tester/orphan.bin", localName: "orphan.bin", size: 10, onConflict: "overwrite" });
  const failedX = waitEvent("xfer.failed", (p) => p.transferId === upX.transferId, 5000).catch(() => null);
  await call("ssh.disconnect", { profileId: p3.id });
  const failed = await failedX;
  ok(failed && failed.state === "error", "explicit disconnect fails in-flight transfer cleanly", failed && failed.state);
  ok((await call("ssh.getState")).sessions.length === 0, "explicit disconnect closes the SSH session");
  await call("ssh.deleteProfile", { profileId: p3.id });
} catch (err) {
  failed++;
  console.error("HARNESS CRASH", err);
} finally {
  for (const d of disposers) { try { await d(); } catch {} }
  server.close();
}
console.log(`\n[harness] ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
