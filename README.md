# Mcode Plugins

Official & community Plugin Platform v2 extensions for [Mcode](https://github.com/huangbh2020/mcode-plugins).

## Included Plugins

| Plugin | ID | Execution Tier | Description |
| --- | --- | --- | --- |
| 待办事项 / Todos | `todos` | `sandboxed-ui` | TickTick-inspired task workbench with nested subtasks, Markdown reader/editor, image lightbox, and scheduling. |

## Repository Layout

Each plugin lives in its own top-level directory containing a `mcode-plugin.json` manifest:

```
mcode-plugins/
  todos/
    mcode-plugin.json
    panel.html
    app.ts
    db.ts
    worker.mjs
    styles.css
    icon.svg
```
