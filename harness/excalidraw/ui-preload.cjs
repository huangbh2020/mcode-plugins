/**
 * Mock window.mcode for the excalidraw trusted-worker plugin (panel + customEditor).
 * Bridges host calls, worker RPC/events, settings, storage, ai.complete, and editor sessions.
 */
const { contextBridge, ipcRenderer } = require("electron");

const listeners = new Map();
const HOST_METHODS = [
  "app.readContext",
  "project.list",
  "storage.get",
  "storage.set",
  "storage.delete",
  "settings.get",
  "settings.set",
  "ai.complete",
];

contextBridge.exposeInMainWorld("mcode", {
  api: { major: 1, minor: 1 },
  host: {
    call: (method, params) => ipcRenderer.invoke("mcode:host", method, params),
    has: (m) => HOST_METHODS.includes(m),
  },
  on: (event, handler) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
    return {
      dispose() {
        listeners.get(event)?.delete(handler);
      },
    };
  },
  plugin: {
    request: (method, params) => ipcRenderer.invoke("mcode:req", method, params),
    post: (event, payload) => ipcRenderer.send("mcode:post", event, payload),
  },
  storage: {
    get: async (key) => (await ipcRenderer.invoke("mcode:host", "storage.get", { key })).value,
    set: async (key, value) => {
      await ipcRenderer.invoke("mcode:host", "storage.set", { key, value });
    },
    delete: async (key) => {
      await ipcRenderer.invoke("mcode:host", "storage.delete", { key });
    },
    watch: () => ({ dispose() {} }),
  },
  settings: {
    get: async (key) => {
      const v = (await ipcRenderer.invoke("mcode:host", "settings.get")).values;
      return key ? v[key] : v;
    },
    set: async (values) => (await ipcRenderer.invoke("mcode:host", "settings.set", values)).values,
  },
  editor: {
    session: (opts = {}) => {
      let pendingTimer = null;
      let latestValue = null;
      let hasPending = false;
      const decode = opts.decode || ((raw) => raw);
      const encode = opts.encode || ((val) => val);
      const debounceMs = typeof opts.debounceMs === "number" ? opts.debounceMs : 300;

      const extHandler = (_e, raw, version) => {
        if (typeof opts.onExternalChange === "function") {
          opts.onExternalChange(decode(raw, "text"), version);
        }
      };
      ipcRenderer.on("mcode:editorExternalChange", extHandler);

      const flush = async () => {
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          pendingTimer = null;
        }
        if (!hasPending) return;
        hasPending = false;
        const encoded = encode(latestValue, "text");
        await ipcRenderer.invoke("mcode:editorSave", encoded);
      };

      return {
        open: async () => {
          const res = await ipcRenderer.invoke("mcode:editorOpen");
          return {
            value: decode(res.value, res.contentKind),
            version: res.version,
            contentKind: res.contentKind,
            readOnly: res.readOnly,
          };
        },
        edit: (value) => {
          latestValue = value;
          hasPending = true;
          if (pendingTimer) clearTimeout(pendingTimer);
          pendingTimer = setTimeout(() => {
            flush().catch((err) => console.error("editor flush err", err));
          }, debounceMs);
        },
        flush,
        dispose: () => {
          if (pendingTimer) clearTimeout(pendingTimer);
          ipcRenderer.removeListener("mcode:editorExternalChange", extHandler);
        },
      };
    },
  },
  log: {
    info: (m) => ipcRenderer.send("mcode:log", "info", String(m)),
    warn: (m) => ipcRenderer.send("mcode:log", "warn", String(m)),
    error: (m) => ipcRenderer.send("mcode:log", "error", String(m)),
  },
});

ipcRenderer.on("mcode:hostEvent", (_e, event, payload) => {
  for (const h of listeners.get(event) || []) {
    try {
      h(payload);
    } catch (err) {
      console.error("host event listener error", err);
    }
  }
});

ipcRenderer.on("mcode:workerEvent", (_e, event, payload) => {
  for (const h of listeners.get("worker.event") || []) {
    try {
      h({ event, payload });
    } catch (err) {
      console.error("worker event listener error", err);
    }
  }
});
