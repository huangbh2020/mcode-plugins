/**
 * In-process SSH server for the sshconsole harnesses (ssh2 Server): password auth, bash shell,
 * exec, and a filesystem-backed SFTP rooted at `sandbox`. Mirrors a minimal OpenSSH server.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

export async function startSshd({ port = 2222, sandbox, buildDir, user = "tester", password = "secret" }) {
  const require = createRequire(buildDir + "/package.json");
  const { Server } = require("ssh2");
  const { Stats, STATUS_CODE, OPEN_MODE } = require("ssh2/lib/protocol/SFTP.js");
  const hostKey = fs.readFileSync(path.join(buildDir, "harness/host_key"));

  const implementSftp = (sftp) => {
    const handles = new Map();
    let next = 1;
    const HOME = sandbox + "/home/" + user;
    // relative paths (incl. ".") resolve against the session home, like OpenSSH
    const toFs = (p) => { const raw = String(p); const base = raw.startsWith("/") ? "" : "/home/" + user; return path.join(sandbox, path.posix.normalize(base + "/" + raw)); };
    const stats = (st) => new Stats({ mode: st.mode, uid: st.uid, gid: st.gid, size: st.size, atime: Math.floor(st.atimeMs / 1000), mtime: Math.floor(st.mtimeMs / 1000) });
    const hbuf = (id) => { const b = Buffer.alloc(4); b.writeUInt32BE(id, 0); return b; };
    const get = (handle) => handles.get(handle.readUInt32BE(0));
    const wrap = (reqid, fn) => { try { fn(); } catch (err) { sftp.status(reqid, err.code === "ENOENT" ? STATUS_CODE.NO_SUCH_FILE : err.code === "EACCES" || err.code === "EPERM" ? STATUS_CODE.PERMISSION_DENIED : STATUS_CODE.FAILURE); } };
    const flagsToStr = (f) => {
      const rd = !!(f & OPEN_MODE.READ), wr = !!(f & OPEN_MODE.WRITE), ap = !!(f & OPEN_MODE.APPEND), ex = !!(f & OPEN_MODE.EXCL), tr = !!(f & OPEN_MODE.TRUNC);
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
      .on("SETSTAT", (reqid, p, attrs) => wrap(reqid, () => { if (typeof attrs.mode === "number") { try { fs.chmodSync(toFs(p), attrs.mode); } catch { /* windows */ } } sftp.status(reqid, STATUS_CODE.OK); }))
      .on("FSETSTAT", (reqid, handle, attrs) => wrap(reqid, () => { if (typeof attrs.mode === "number") { try { fs.fchmodSync(get(handle).fd, attrs.mode); } catch { /* windows */ } } sftp.status(reqid, STATUS_CODE.OK); }))
      .on("OPENDIR", (reqid, p) => wrap(reqid, () => { const real = toFs(p); const entries = [".", "..", ...fs.readdirSync(real)]; const id = next++; handles.set(id, { dir: real, entries, offset: 0 }); sftp.handle(reqid, hbuf(id)); }))
      .on("READDIR", (reqid, handle) => wrap(reqid, () => { const h = get(handle); if (!h || !h.dir || h.offset >= h.entries.length) return sftp.status(reqid, STATUS_CODE.EOF); const batch = h.entries.slice(h.offset, h.offset + 32); h.offset += batch.length; sftp.name(reqid, batch.map((name) => ({ filename: name, attrs: stats(fs.lstatSync(path.join(h.dir, name))) }))); }))
      .on("REALPATH", (reqid, p) => wrap(reqid, () => { const real = fs.realpathSync(toFs(p)); const rel = "/" + path.relative(sandbox, real).replace(/\\/g, "/"); sftp.name(reqid, [{ filename: rel || "/", attrs: stats(fs.statSync(real)) }]); }))
      .on("MKDIR", (reqid, p) => wrap(reqid, () => { fs.mkdirSync(toFs(p)); sftp.status(reqid, STATUS_CODE.OK); }))
      .on("RMDIR", (reqid, p) => wrap(reqid, () => { fs.rmdirSync(toFs(p)); sftp.status(reqid, STATUS_CODE.OK); }))
      .on("REMOVE", (reqid, p) => wrap(reqid, () => { fs.unlinkSync(toFs(p)); sftp.status(reqid, STATUS_CODE.OK); }))
      .on("RENAME", (reqid, a, b) => wrap(reqid, () => { fs.renameSync(toFs(a), toFs(b)); sftp.status(reqid, STATUS_CODE.OK); }))
      .on("READLINK", (reqid, p) => wrap(reqid, () => sftp.name(reqid, [{ filename: fs.readlinkSync(toFs(p)), attrs: new Stats() }])))
      .on("SYMLINK", (reqid, linkPath, targetPath) => wrap(reqid, () => { fs.symlinkSync(targetPath, toFs(linkPath)); sftp.status(reqid, STATUS_CODE.OK); }));
  };

  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    client.on("authentication", (ctx) => {
      if (ctx.username !== user) return ctx.reject();
      if (ctx.method === "password") return ctx.password === password ? ctx.accept() : ctx.reject();
      if (ctx.method === "publickey") return ctx.key && ctx.key.data ? ctx.accept() : ctx.reject();
      return ctx.reject(["password", "publickey"]);
    });
    client.on("ready", () => {
      client.on("session", (accept) => {
        const session = accept();
        session.on("pty", (acceptPty) => acceptPty && acceptPty());
        session.on("env", (acceptEnv) => acceptEnv && acceptEnv());
        session.on("window-change", (acceptWin) => acceptWin && acceptWin());
        let child = null;
        session.on("signal", (_a, _r, info) => { if (child) { try { child.kill(info && info.name === "KILL" ? "SIGKILL" : "SIGTERM"); } catch { /* ignore */ } } });
        session.on("shell", (acceptShell) => {
          const stream = acceptShell();
          child = spawn("bash", ["-i"], { cwd: sandbox + "/home/tester", env: { ...process.env, PS1: "tester@test:$PWD$ ", TERM: "xterm-256color", HOME: sandbox + "/home/tester" } });
          stream.pipe(child.stdin);
          child.stdout.pipe(stream, { end: false });
          child.stderr.pipe(stream.stderr || stream, { end: false });
          child.on("exit", (code) => { try { stream.exit(code || 0); stream.end(); } catch { /* ignore */ } });
          stream.on("close", () => { try { child.kill(); } catch { /* ignore */ } });
        });
        session.on("exec", (acceptExec, _reject, info) => {
          const stream = acceptExec();
          child = spawn("bash", ["-c", info.command], { cwd: sandbox + "/home/tester", env: { ...process.env, HOME: sandbox + "/home/tester" } });
          child.stdout.on("data", (d) => stream.write(d));
          child.stderr.on("data", (d) => (stream.stderr ? stream.stderr.write(d) : stream.write(d)));
          child.on("exit", (code, signal) => { try { if (signal) stream.exit(null, true, `signal ${signal}`); else stream.exit(code ?? 0); stream.end(); } catch { /* ignore */ } });
          child.on("error", (e) => { try { stream.stderr.write(String(e)); stream.exit(127); stream.end(); } catch { /* ignore */ } });
        });
        session.on("sftp", (acceptSftp) => implementSftp(acceptSftp()));
      });
    });
    client.on("error", () => {});
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return server;
}
