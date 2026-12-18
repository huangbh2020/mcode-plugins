# Mcode Plugins

Official & community Plugin Platform v2 extensions for Mcode (`https://github.com/huangbh2020/mcode-plugins`).

> 📘 **Plugin Development Specification**: See [`PLUGIN_SPEC.md`](PLUGIN_SPEC.md) for the full Mcode Plugin Platform v2 manifest, sandbox, and `window.mcode` Host API specification, and [`schemas/`](schemas/) for JSON Schema + TypeScript definitions.

## Included Plugins

| Plugin | ID | Execution Tier | Description |
| --- | --- | --- | --- |
| 待办事项 / Todos | `todos` | `sandboxed-ui` | TickTick-inspired task workbench with nested subtasks, Markdown reader/editor, image lightbox, and scheduling. |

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
```
