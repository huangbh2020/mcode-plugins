/* Mock window.mcode for the sshconsole panel: proxies to the Electron main process where the real worker runs. */
const { contextBridge, ipcRenderer } = require("electron");
const listeners = new Map();
const HOST_METHODS = ["app.readContext", "storage.get", "storage.set", "storage.delete", "settings.get", "settings.set"];
contextBridge.exposeInMainWorld("mcode", {
  api: { major: 1, minor: 1 },
  host: {
    call: (method, params) => ipcRenderer.invoke("mcode:host", method, params),
    has: (m) => HOST_METHODS.includes(m),
  },
  on: (event, handler) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
    return { dispose() { listeners.get(event)?.delete(handler); } };
  },
  plugin: {
    request: (method, params) => ipcRenderer.invoke("mcode:req", method, params),
    post: (event, payload) => ipcRenderer.send("mcode:post", event, payload),
  },
  storage: {
    get: async (key) => (await ipcRenderer.invoke("mcode:host", "storage.get", { key })).value,
    set: async (key, value) => { await ipcRenderer.invoke("mcode:host", "storage.set", { key, value }); },
    delete: async (key) => { await ipcRenderer.invoke("mcode:host", "storage.delete", { key }); },
    watch: () => ({ dispose() {} }),
  },
  settings: {
    get: async (key) => { const v = (await ipcRenderer.invoke("mcode:host", "settings.get")).values; return key ? v[key] : v; },
    set: async (values) => (await ipcRenderer.invoke("mcode:host", "settings.set", values)).values,
  },
  log: {
    info: (m) => ipcRenderer.send("mcode:log", "info", String(m)),
    warn: (m) => ipcRenderer.send("mcode:log", "warn", String(m)),
    error: (m) => ipcRenderer.send("mcode:log", "error", String(m)),
  },
});
/* The real host delivers worker emits as { event, payload } on the single "worker.event" channel. */
ipcRenderer.on("mcode:event", (_e, event, payload) => {
  for (const h of listeners.get("worker.event") || []) { try { h({ event, payload }); } catch (err) { console.error("listener error", err); } }
});
