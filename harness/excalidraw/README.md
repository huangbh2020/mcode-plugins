# excalidraw 验证工装（harness）

不依赖 Mcode 宿主，直接验证 `excalidraw`（AI 手绘白板）插件的打包、Worker 与严格 CSP 端到端链路：

| 脚本 | 作用 | 覆盖 |
| --- | --- | --- |
| `build-vendor.mjs` | 在临时目录 `npm install` 固定版本的 `@excalidraw/excalidraw@0.18.1` + `react@18.3.1` + `esbuild`，生成离线 `vendor/excalidraw.js`、`vendor/excalidraw.css` 与 `vendor/fonts/`（裁剪非中英文语言包并打上离线 CSP 补丁） | 产物可复现（版本固定）；设 `EXCALI_INCLUDE_CJK=1` 可额外打入 12.4 MB `Xiaolai` 手写中文字体 |
| `test-worker.mjs` | 纯 Node 无头测试：校验清单 Schema 与 MCP 工具名，激活真实 `worker.mjs`，覆盖私有画板 CRUD、工作区 `.excalidraw` 扫描与路径穿越防护、`@draw` 语义摘要与 6 个 AI 工具 | 42 项断言 |
| `stage.cjs` + `ui-preload.cjs` + `ui-main.cjs` | 使用宿主 Electron 37 + Sucrase，强制下发 Mcode 精确 CSP（`connect-src 'none'` + 外网阻断），连接真实 `worker.mjs` 驱动白板面板与 `.excalidraw` 自定义编辑器端到端回归 | 24 项断言（含 0 外网、0 404、0 CSP 违规、0 控制台错误） |

## 运行

```bash
cd harness/excalidraw
node build-vendor.mjs    # 1. 重建 vendor 产物（已提交仓库，仅升级版本时需要）
node test-worker.mjs     # 2. Worker 端到端（纯 Node）
node stage.cjs           # 3. Sucrase 转译 app.ts
# 4. Electron 严格 CSP 端到端（需取消 ELECTRON_RUN_AS_NODE）
env -u ELECTRON_RUN_AS_NODE "D:/00-huangbh-project/my-claude-gui/apps/desktop/node_modules/electron/dist/electron.exe" ui-main.cjs
```
