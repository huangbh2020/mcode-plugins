# Mcode Plugins

Official & community Plugin Platform v2 extensions for Mcode (`https://github.com/huangbh2020/mcode-plugins`).

> 📘 **Plugin Development Specification**: See [`PLUGIN_SPEC.md`](PLUGIN_SPEC.md) for the full Mcode Plugin Platform v2 manifest, sandbox, and `window.mcode` Host API specification, and [`schemas/`](schemas/) for JSON Schema + TypeScript definitions.

## Included Plugins

| Plugin | ID | Execution Tier | Description |
| --- | --- | --- | --- |
| 待办事项 / Todos | `todos` | `trusted-worker` | TickTick-inspired task workbench with nested subtasks, Markdown reader/editor, image lightbox, and scheduling. AI-integrated: `@todos` mention plus `task_*` chat tools (list / summary / create / update / delete) backed by a worker-side task store, so the main-chat AI can read and manage tasks even with the panel closed. |
| 数据库工作台 / DB Console | `dbconsole` | `trusted-worker` | MySQL / PostgreSQL / SQLite workbench with autocomplete, snippet library, CRUD, dangerous-SQL confirmations, `@db` chat mentions, controlled AI tools (readonly query + object/row write tools for create/alter/drop and insert/update/delete, all gated by the confirmation modal), and one-click SQL fix (`pluginApi: 1.1`). |
| 服务器工作台 / SSH Console | `sshconsole` | `trusted-worker` | Linux server workbench over SSH (pre-bundled ssh2): interactive multi-shell xterm terminal with dangerous-command confirmation, SFTP file browser with chunked drag-and-drop upload / download, encrypted credential storage with TOFU host-key verification, and `@ssh` chat mentions plus six controlled AI tools (allow-listed `exec_safe` runs approval-free; `exec` / `write_file` go through the host approval card, per-server policy defaults to readonly on prod). |
| AI 手绘白板 / Excalidraw | `excalidraw` | `trusted-worker` | Offline Excalidraw AI whiteboard workbench & `.excalidraw` custom file editor (pre-bundled React + `@excalidraw/excalidraw` + `@excalidraw/mermaid-to-excalidraw`): private board library & workspace `.excalidraw` discovery, in-panel AI diagram generation (`ai:complete`), Mermaid-to-Excalidraw conversion, strict-CSP PNG/SVG export, plus `@draw` semantic diagram mentions and six controlled AI tools (`board_list`, `board_read`, `board_open`, `draw_mermaid`, `draw_diagram`, `board_delete`). |

## Repository Layout

Each plugin lives in its own top-level directory containing a `mcode-plugin.json` manifest:

```text
mcode-plugins/
  PLUGIN_SPEC.md
  README.md
  schemas/
    mcode-plugin.v1.schema.json
    plugin-types.d.ts
  todos/
    mcode-plugin.json
    panel.html
    app.ts
    db.ts
    worker.mjs
    styles.css
    icon.svg
  dbconsole/
    mcode-plugin.json
    panel.html
    app.ts
    worker.mjs
    drivers/
    styles.css
    icon.svg
    DESIGN.md
    HOST_SPEC.md
  sshconsole/
    mcode-plugin.json
    panel.html
    app.ts
    worker.mjs
    drivers/ssh2.mjs      # pre-bundled ssh2 (rebuilt by harness/sshconsole/build-vendor.mjs)
    vendor/xterm.js       # pre-bundled xterm.js + addons
    styles.css
    icon.svg
    DESIGN.md
    design.html
  harness/sshconsole/    # end-to-end harness (in-process SSH server + mock host; see its README)
  excalidraw/
    mcode-plugin.json
    panel.html
    editor.html
    app.ts
    worker.mjs
    boards-store.mjs
    boards-ai.mjs
    vendor/excalidraw.js  # pre-bundled React + @excalidraw/excalidraw (rebuilt by harness/excalidraw/build-vendor.mjs)
    vendor/fonts/         # self-hosted offline woff2 fonts
    styles.css
    icon.svg
  harness/excalidraw/    # worker & strict-CSP Electron end-to-end harness
```
