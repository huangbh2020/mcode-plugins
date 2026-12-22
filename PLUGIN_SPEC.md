# Mcode 插件平台 v2（App Extensions）开发规范

本文档定义 **Mcode 插件平台 v2（应用扩展层）** 的目录布局、清单格式、权限模型、沙箱约束及 `window.mcode` Host API（`pluginApi: 1.1`），确保本仓库中的所有插件可直接被 Mcode 默认仓库扫描器自动识别、安全审查并加载运行（无需外部打包构建步骤）。

配套机器可读规范位于 [`schemas/`](schemas/)：
- JSON Schema：[`schemas/mcode-plugin.v1.schema.json`](schemas/mcode-plugin.v1.schema.json)
- TypeScript 类型定义：[`schemas/plugin-types.d.ts`](schemas/plugin-types.d.ts)

---

## 1. 仓库与插件目录约定

### 1.1 仓库布局
本仓库作为 Mcode 默认扩展仓库，每个独立插件占一个**顶层子目录**：

```text
mcode-plugins/
  PLUGIN_SPEC.md
  README.md
  schemas/
    mcode-plugin.v1.schema.json
    plugin-types.d.ts
  <plugin-id>/
    mcode-plugin.json        # 必填：清单文件
    icon.svg                 # 建议：单色 currentColor 图标
    panel.html               # 面板入口（按需）
    editor.html              # 自定义编辑器入口（按需）
    app.ts / app.js          # 前端模块（主进程内置实时转译）
    styles.css               # 样式文件
    worker.mjs               # trusted-worker 后台进程入口（仅该档位需要）
```

### 1.2 路径与体积限制
- **插件根路径封闭**：所有被 `mcode-plugin.json` 引用的资源必须位于插件根目录内部，严禁出现绝对路径、盘符前缀、`..` 上级跳转或任何符号链接（包括中间目录和目标文件）。
- **包体积与文件数上限**（`PLUGIN_APP_LIMITS`）：
  - 单插件最多文件数：`2000`
  - 单插件总大小上限：`50 MiB`
  - 单个静态资源文件上限：`10 MiB`
  - 单个需转译脚本（`.ts` / `.tsx` / `.jsx` / `.mts`）上限：`1 MiB`
  - 单插件内置图标文件上限：`64 KiB`

---

## 2. `mcode-plugin.json` 清单规范

清单采用 **strict 模式**（`additionalProperties: false`），**禁止包含任何未在 schema 中定义的字段**。

### 2.1 顶层字段

| 字段 | 必填 | 类型 / 格式 | 说明 |
| --- | --- | --- | --- |
| `$schema` | 否 | `string` | 可指向 `../schemas/mcode-plugin.v1.schema.json` |
| `id` | **是** | `^[A-Za-z0-9][A-Za-z0-9._-]*$` | 插件标识。注意：**不要声明 `publisher` 字段**，宿主会根据安装来源自动推导（本仓库克隆后固定为 `huangbh2020.<id>`，本地开发挂载为 `local.<id>`） |
| `version` | **是** | 严格 semver（如 `"2.0.0"`） | 版本号 |
| `displayName` | **是** | `LocalizedText` | 字符串，或 `{ "zh": "...", "en": "..." }`（双语推荐） |
| `description` | 否 | `LocalizedText` | 扩展简介，支持字符串或 `{ "zh": "...", "en": "..." }` |
| `icon` | 否 | `string`（1–128 字符） | 默认图标（未单独指定 `icon` 的面板会继承该图标） |
| `engines` | 否 | `{ "mcode": ">=0.1.0" }` | 宿主最低版本约束，支持 `>=` / `<=` / `>` / `<` / `^` / `=` |
| `pluginApi` | 推荐 | `1` | 宿主 API 主版本号（P2+ 推荐显式填写 `1`） |
| `execution` | **是** | 见下节 4 档位 | 运行执行档位（按最小权限原则选取） |
| `capabilities` | 推荐 | `PluginAppCapability[]` | 申请的能力集合（默认 `[]`，只申请实际使用到的最小集合） |
| `contributes` | 否 | `{ themes?, syntaxes?, mentions? }` | 编辑器主题、终端主题、Monarch 语法定义、主聊天框 `@` 提及入口 |
| `panels` | 否 | `PluginAppPanel[]` | 侧栏 / 主编辑区面板列表 |
| `customEditors` | 否 | `PluginAppCustomEditor[]` | 自定义文件编辑器列表 |
| `settings` | 否 | `PluginAppSettingField[]` | 声明式设置项表单 |
| `main` | 仅 `trusted-worker` 必填 | `string` | 后台 Node.js 工作进程入口相对路径（如 `"worker.mjs"`） |

### 2.2 `execution` 执行档位（4 档）

| 档位 | 适用场景 | 限制与约束 |
| --- | --- | --- |
| `"data"` | 纯编辑器主题、终端主题、Monarch 语法包 | 仅允许 `themes:apply`、`syntaxes:apply`；禁止声明 `panels`、`customEditors`、`settings`、`main`；首次从非 dev 来源安装可自动批准 |
| `"declarative"` | 仅通过声明式配置扩展设置或静态能力 | 禁止声明 `panels`、`customEditors`、`main` |
| `"sandboxed-ui"` | 绝大多数交互式扩展面板 / 自定义编辑器 | 运行在独立 `<webview>` 沙箱中，禁用 Node 与外网；必须申请所需能力并通过用户审批；禁止声明 `main` |
| `"trusted-worker"` | 需访问数据库、本地文件系统、外部 HTTP/WebSocket 或调用外部 CLI 的扩展 | **必须**同时声明 `"main": "worker.mjs"`；在独立 Node `utilityProcess` 中运行；需强风险审批 |

### 2.3 `capabilities` 能力枚举（共 13 项）

| 能力标识 | 说明 | 典型约束 |
| --- | --- | --- |
| `"themes:apply"` | 注册并应用编辑器 / 终端配色主题 | 配合 `contributes.themes` |
| `"syntaxes:apply"` | 注册代码编辑器语法高亮规则 | 配合 `contributes.syntaxes` |
| `"ui:panel"` | 在右侧边栏或主区标签页展示界面面板 | 声明 `panels` 时**必填** |
| `"ui:editor"` | 为特定扩展名文件提供自定义编辑器 | 声明 `customEditors` 时**必填** |
| `"workspace:read"` | 调用 `project.list` 读取当前工作区项目路径与名称 | — |
| `"session:read"` | 调用 `session.list` 读取聊天会话基础元数据 | — |
| `"terminal:send"` | 调用 `terminal.sendText` 向集成终端写入输入 | 高风险能力 |
| `"storage:own"` | 使用 `mcode.storage.*` 读写插件私有隔离存储 | 单值 `<= 64 KiB`，总计 `<= 4 MiB` |
| `"settings:own"` | 使用 `mcode.settings.*` 读写插件自身设置项 | — |
| `"shell:openExternal"` | 调用 `shell.openExternal` 在系统浏览器打开链接 | 需用户点击手势 + 域名确认，高风险能力 |
| `"chat:mention"` | 向主聊天框注册 `@<prefix>` 提及补全与上下文注入（`pluginApi: 1.1`） | 仅 `trusted-worker`；声明 `contributes.mentions` 时**必填** |
| `"chat:tools"` | 向主对话 AI 注册受控工具，接入宿主 MCP / 审批管线（`pluginApi: 1.1`） | 仅 `trusted-worker`；高风险能力 |
| `"ai:complete"` | 调用 `mcode.host.call("ai.complete", ...)` 复用宿主模型单轮生成（`pluginApi: 1.1`） | 限 `sandboxed-ui` / `trusted-worker`；限流 20 次/分钟 |

> 注意：`data` 档仅允许 `themes:apply` 和 `syntaxes:apply`。声明了 `panels` 必须包含 `"ui:panel"`；声明了 `customEditors` 必须包含 `"ui:editor"`；声明了 `contributes.mentions` 必须包含 `"chat:mention"`。

### 2.3.1 `contributes.mentions` 配置项（`pluginApi: 1.1`）
```json
{
  "contributes": {
    "mentions": [
      {
        "id": "db",
        "prefix": "db",
        "title": { "zh": "数据库", "en": "Database" },
        "description": { "zh": "引用数据库连接、库或表结构上下文", "en": "Reference DB connections, schemas, or tables" },
        "icon": "database"
      }
    ]
  }
}
```
- `prefix` 须匹配 `^[a-z][a-z0-9_-]{0,23}$`，禁止使用宿主保留词（`file`、`folder`、`code`、`web`、`session`）。
- 同一 manifest 内 `id` 与 `prefix` 必须唯一；多插件之间若出现相同 `prefix`，宿主会自动消歧为 `<pluginId>.<prefix>` 并在选择器标明来源插件。

### 2.4 `panels` 配置项
```json
{
  "id": "todos",
  "title": { "zh": "待办", "en": "Todos" },
  "entry": "panel.html",
  "icon": "icon.svg",
  "allowMainTab": true,
  "defaultPlacement": "sidebar"
}
```
- `defaultPlacement` 可选 `"sidebar"`（默认）或 `"mainTab"`；**若设为 `"mainTab"`，必须同时设置 `"allowMainTab": true`**。
- 宽屏工具类插件（看板、表格、数据库工作台等）建议开启 `"allowMainTab": true`。

### 2.5 `customEditors` 配置项
```json
{
  "id": "csv-table",
  "title": { "zh": "表格视图", "en": "Table View" },
  "extensions": [".csv", ".tsv"],
  "entry": "editor.html",
  "contentKind": "text"
}
```
- `extensions` 各项必须以 `.` 开头（如 `".csv"`）。
- `contentKind` 为 `"text"`（默认）或 `"bytes"`（单文档上限 `64 MiB`）。
- 优先级低于 Mcode 内置的 `.md` / `.pdf` / 图片 / 视频预览器。

### 2.6 `settings` 配置项
```json
{
  "key": "defaultPriority",
  "title": { "zh": "默认优先级", "en": "Default Priority" },
  "description": { "zh": "可选说明", "en": "Optional description" },
  "type": "select",
  "default": "medium",
  "sensitive": false,
  "options": [
    { "value": "high", "label": { "zh": "高", "en": "High" } },
    { "value": "medium", "label": { "zh": "中", "en": "Medium" } }
  ]
}
```
- `type` 支持 `"string"` | `"number"` | `"boolean"` | `"select"`。
- `sensitive: true` 的敏感配置会优先走宿主 `safeStorage` 加密存储。

### 2.7 `icon` 图标规范
支持四种书写形式：
1. **本地文件**（`.svg` / `.png` / `.jpg` / `.jpeg` / `.webp` / `.gif` / `.ico`，`<= 64 KiB`）：
   - 推荐提供单色 `icon.svg` 并在属性中包含 `currentColor`（如 `stroke="currentColor"`），宿主会自动识别为 `mask` 图标，无缝适配浅色/深色主题与选中高亮色。
2. **内置语义名**（纯小写字母/连字符，如 `"todo"`、`"checklist"`、`"database"`、`"sql"`、`"table"`、`"code"`、`"terminal"`、`"sparkles"`、`"notes"`、`"chart"`、`"clock"`、`"globe"`、`"board"`、`"kanban"`、`"book"`、`"bookmark"`、`"puzzle"`）。
3. **短字符 / Emoji**（如 `"📝"`，最多截取前 8 个字符）。

---

## 3. 前端沙箱与运行时规范

### 3.1 零构建实时转译
- `panel.html` / `editor.html` 可直接通过 `<script type="module" src="./app.ts"></script>` 引用 `.ts`、`.tsx`、`.jsx`、`.mts`、`.js` 模块。
- 主进程通过内置 **Sucrase** 在 `mcode-plugin-frame://` 协议层完成即时转译（单文件 `<= 1 MiB`），**无需预先打包**。

### 3.2 零外部 npm 依赖
- 插件安装与 dev 监听均跳过 `node_modules/`，沙箱内不能解析第三方 npm 包名。
- 请使用原生 Web API / HTML / CSS / DOM / SVG / Canvas / WebAssembly 编写轻量前端代码。

### 3.3 网络封闭与安全边界（CSP）
隔离 `<webview>` 使用按插件隔离的 `persist:pluginapps-<key>` 分区，并强制下发严格的 CSP 与 `webRequest` 拦截：
```text
default-src 'self' mcode-plugin-frame:;
script-src 'self' 'wasm-unsafe-eval';
style-src 'self' 'unsafe-inline';
img-src 'self' mcode-plugin-frame: data: blob:;
font-src 'self' data:;
media-src 'self' data: blob:;
connect-src 'none';
object-src 'none';
base-uri 'self';
form-action 'none'
```
- **沙箱前端禁止任何外部网络请求**（包含 `fetch` / `XMLHttpRequest` / `WebSocket` / 访问 `localhost` 均会被阻断）。
- 若扩展需要请求远程 API、同步云端、操作本地数据库或执行本地脚本，**必须**采用 `execution: "trusted-worker"`，将网络与系统操作放入 `worker.mjs`，前端沙箱通过 `mcode.plugin.request(...)` 与其通信。

### 3.4 主题与多布局自适应
- 页面初始化时调用 `await window.mcode.host.call("app.readContext")`，根据返回的 `colorScheme`（`"light" | "dark"`）、`locale`（`"zh" | "en"`）与 `placement`（`"sidebar" | "mainTab"`）初始化主题、语言与双形态布局。
- 通过 `window.mcode.on("theme.changed", ({ colorScheme }) => ...)` 实时响应主题切换。

---

## 4. `window.mcode` Host API（`pluginApi: 1.1`）

宿主会在沙箱加载页面脚本之前注入冻结的 `window.mcode` 对象（完整类型见 [`schemas/plugin-types.d.ts`](schemas/plugin-types.d.ts)）。

### 4.1 宿主方法 `mcode.host`
- `mcode.host.has(method)`：检查当前宿主是否支持某方法（前向兼容）。
- `await mcode.host.call("app.readContext")`
  返回 `{ appVersion, pluginApi: { major, minor }, locale, colorScheme, placement? }`（无需额外能力）。
- `await mcode.host.call("project.list")`（需 `workspace:read`）
  返回 `{ projects: ProjectSummary[] }`。
- `await mcode.host.call("session.list")`（需 `session:read`）
  返回 `{ sessions: SessionSummary[] }`。
- `await mcode.host.call("terminal.sendText", { terminalId, text })`（需 `terminal:send`）
- `await mcode.host.call("shell.openExternal", { url })`（需 `shell:openExternal` + 用户点击手势）
- `await mcode.host.call("ai.complete", { system?, prompt, maxTokens?, purpose? })`（需 `ai:complete`，`pluginApi: 1.1`）
  调用宿主已配置模型执行轻量单轮文本生成（不写入主会话列表）；UI 面板/编辑器调用需点击手势，Prompt（含 `system`）上限 `32 KiB`，`maxTokens` 上限 `2048`，单插件每分钟限流 `20` 次，返回 `{ text, model, usage? }`。

### 4.2 私有存储 `mcode.storage`（需 `storage:own`）
- `await mcode.storage.get<T>(key)` → `T | null`
- `await mcode.storage.set(key, value)`（单值 JSON 序列化后 `<= 64 KiB`，单插件总配额 `<= 4 MiB`）
- `await mcode.storage.delete(key)`
- `mcode.storage.watch(({ key, value, deleted }) => ...)` → 返回 `Disposable`（可用于面板间/主区与侧栏同步刷新）

### 4.3 扩展设置 `mcode.settings`（需 `settings:own`）
- `await mcode.settings.get(key?)`：不传 `key` 返回全部设置键值，传 `key` 返回指定项。
- `await mcode.settings.set(values)`：保存设置项并触发变更同步。

### 4.4 宿主事件订阅 `mcode.on`
返回 `{ dispose() }`：
- `mcode.on("theme.changed", ({ colorScheme }) => ...)`
- `mcode.on("project.changed", ({ projects }) => ...)`
- `mcode.on("session.status.changed", ({ sessionId, status }) => ...)`
- `mcode.on("worker.event", ({ event, payload }) => ...)`

### 4.5 自定义编辑器文档会话 `mcode.editor`（需 `ui:editor`）
插件无法直接读取磁盘路径，必须通过文档会话读写内容：
```ts
const session = window.mcode.editor.session({
  decode: (raw, contentKind) => raw,
  encode: (value, contentKind) => value,
  debounceMs: 300,
  onExternalChange: (value, version) => { /* 磁盘文件外部变更回调 */ },
});
const { value, version, contentKind, readOnly } = await session.open();
session.edit(nextValue);
await session.flush();
```

### 4.6 Worker 通信 `mcode.plugin`（`trusted-worker` 档位）与 AI 联动（`pluginApi: 1.1`）
- 前端调用 Worker：`await window.mcode.plugin.request("methodName", params)`
- 前端向 Worker 投递事件：`await window.mcode.plugin.post("eventName", payload)`
- Worker 入口模板（`worker.mjs`，运行在 Electron `utilityProcess`）：
```js
export function activate(bridge) {
  bridge.panels.handle("ping", async (params) => {
    bridge.log.info("ping received");
    return { ok: true, echo: params };
  });

  bridge.panels.on("uiEvent", (payload) => {
    bridge.panels.emit("workerUpdate", { received: payload });
  });

  // 唤起并聚焦插件面板（需 ui:panel）
  // await bridge.panels.reveal("myPanel", { placement: "mainTab" });

  // 需 chat:mention：主聊天框 @<prefix>: 搜索与上下文注入
  // 单条 resolve 上限 32 KiB，单条消息合计上限 96 KiB；搜索超时 2s，解析超时 3s
  bridge.mentions?.register("id", {
    async search(query, { signal, limit }) {
      return []; // MentionCandidate[]
    },
    async resolve(itemId, { signal }) {
      return { contextText: "...", summary: "...", suggestedTools: [] };
    },
  });

  // 需 chat:tools：向全部 5 个宿主 Provider（Claude / Pi / Antigravity / OpenCode / Codex）统一注册受控工具
  // 宿主通过单一 loopback HTTP MCP（mcode-plugins）暴露，命名空间：plugin_<pluginId>_<name>
  // 返回截断上限 64 KiB；超时 30s 且支持 AbortSignal 取消
  // riskLevel: "readonly"（全 Provider 全模式免审批放行）| "write"（统一由宿主审批卡门控，支持本会话始终允许）
  // activation: "on-mention"（仅当本会话 @ 提及本插件时允许调用，推荐给按需工具）
  //            | "always"（无需提及即可用：宿主在每轮开始前预启动 worker 以发现并注入这类工具，
  //              worker 空闲停机后下一轮会自动重新拉起，冷启动约数百毫秒）
  bridge.tools?.register(
    {
      name: "my_tool",
      description: "Describe what this tool does",
      inputSchema: { type: "object", properties: {} },
      riskLevel: "readonly",
      activation: "on-mention",
    },
    async (args, { sessionId, signal }) => ({ content: "ok" }),
  );

  bridge.onDispose(() => {
    // 清理数据库连接、定时器等资源
  });
}
```

### 4.6.1 宿主统一调用规范（`@` 提及与 `mcode-plugins` MCP）

插件对外暴露给宿主 AI 的一切能力均**无需修改宿主源码**。只需在清单与 Worker 中按规范声明，即可自动接入 Mcode 全部 5 个 Agent Provider：

1. **统一接入与零改宿主原则**
   - `@<prefix>` 提及：清单声明 `capabilities: ["chat:mention"]` 与 `contributes.mentions[]`，Worker 调用 `bridge.mentions.register(id, { search, resolve })`。`FileMentionPicker` 会自动扫描所有已启用且已批准的插件，按 `prefix` 展示（重名时自动消歧为 `<pluginId>.<prefix>`）。
   - 工具调用：清单声明 `capabilities: ["chat:tools"]`，Worker 调用 `bridge.tools.register(def, handler)`。宿主通过单一进程内 loopback Streamable-HTTP MCP 代理 `mcode-plugins`（`PluginToolsMcpHost`）统一暴露：
     - 会话级 Provider（**Claude CLI / Pi / Antigravity ACP**）挂载 `POST /<token>/s/<sessionId>`，每轮按 `always` + 本会话已 `@` 提及插件计算 `tools/list` 并纳入传输指纹（新增 `@` 提及会自动刷新工具清单）。
     - 进程共享型 Provider（**OpenCode / Codex**）挂载 `POST /<token>/p/<providerId>?v=<hash>`，在 `tools/list` 返回已注册工具全集（URL 携带工具集合哈希，插件启用/禁用/新增后自动触发指纹更新），在 `tools/call` 按当前活跃会话执行激活与审批校验。
   - **禁止硬编码耦合**：插件不得依赖任何宿主特判分支，不得假设底层是某一家模型，也不要在插件外依赖特定 Provider 的工具名前缀格式。

2. **全 Provider 能力与审批矩阵**

| Provider | `@` 提及上下文注入 | `mcode-plugins` MCP 挂载 | `readonly` 工具 | `write` 工具 |
| --- | --- | --- | --- | --- |
| Claude CLI | 支持（`<plugin_context>`） | `/s/<sessionId>` | 全模式免审批 | 统一经宿主审批卡（无双重弹窗） |
| Pi | 支持（`<plugin_context>`） | `/s/<sessionId>` | 全模式免审批 | 统一经宿主审批卡（无双重弹窗） |
| Antigravity ACP | 支持（`<plugin_context>`） | `/s/<sessionId>` | 全模式免审批 | 统一经宿主审批卡（无双重弹窗） |
| OpenCode | 支持（`<plugin_context>`） | `/p/opencode-sdk?v=<hash>` | 全模式免审批 | 统一经宿主审批卡（无双重弹窗） |
| Codex | 支持（`<plugin_context>`） | `/p/codex-sdk?v=<hash>` | 全模式免审批 | 统一经宿主审批卡（无双重弹窗） |

3. **统一安全与门控契约（由 `PluginToolsMcpHost` 集中执行）**
   - **激活门控**：`activation: "on-mention"` 的工具在会话未 `@` 提及该插件前拒绝执行，并返回引导提示要求用户先 `@` 提及该插件；`activation: "always"` 工具始终可调用。
   - **风险门控**：
     - `riskLevel: "readonly"`：在任何权限模式（包括 `default` / `undefined`）下均直接放行。
     - `riskLevel: "write"`：在 `bypassPermissions` / `dontAsk` 或命中本会话「始终允许」（key 为 `plugin_<pluginId>_<name>`）时放行；其余情况统一弹出宿主审批卡，描述格式为 `[<pluginId> · write] <description>`；无审批桥时 **fail-closed** 拒绝执行。
   - **各 Provider 原生权限层**统一将 `mcode-plugins` 工具直接放行给 `PluginToolsMcpHost` 判定，避免双重审批或 `default` 模式下误拦只读工具。

4. **工具与提及设计最佳实践**
   - **命名规范**：工具名 `name` 使用简短小写下划线动词/名词组合（如 `db_list_connections`、`db_query`、`task_list`、`task_summary`），最终对外名 `plugin_<pluginId>_<name>` 须匹配 `^[a-z][a-z0-9_]{1,47}$`（最长 48 字符，过长会被宿主拒绝注册）。
   - **提及与工具联动**：在 `bridge.mentions.register().resolve()` 返回的 `{ contextText, suggestedTools }` 中，把最相关的完整工具名（如 `["plugin_todos_task_summary"]`）填入 `suggestedTools`，宿主会自动写入 `<plugin_context suggested_tools="...">` 属性，帮助模型精准选用工具。
   - **读写分离**：绝不要把修改数据、写库、删除、发送外部请求的操作标成 `"readonly"`；若插件有高危写入（如 `DROP TABLE`），建议先返回确认摘要或通过 `bridge.panels.reveal(...)` 拉起插件面板做二次确认。
   - **输出精简**：`contextText` 单条上限 `32 KiB`、单轮合计上限 `96 KiB`；工具返回上限 `64 KiB`、超时 `30s`。请返回结构清晰的 JSON 或 Markdown 摘要，避免倾倒无关字段。
   - **无面板状态可用**：若工具会修改或查询插件数据，请将核心存储放在 `worker.mjs`（如本地 SQLite 或私有文件），确保用户在面板关闭时通过 `@` 或对话仍可正常调用。

### 4.7 运行日志 `mcode.log`
- `mcode.log.info(msg)` / `mcode.log.warn(msg)` / `mcode.log.error(msg)`，日志会直接显示在 Mcode「应用扩展」详情面板的运行日志窗口中，便于调试。

---

## 5. 信任审批与版本变更机制

- Mcode 会针对 `{ execution, capabilities[], contributes, sourceKind, sourceIdentity }` 计算确定性 **FNV-1a 64-bit 审批指纹**。
- 首次启用非 `data` 档扩展时，会弹出「审查扩展权限」对话框，向用户逐条展示执行档位、来源与各项能力含义。
- 插件升级时：
  - **指纹未变**（例如仅修复 UI Bug、未新增权限）：保留已有审批与启用状态。
  - **权限扩张 / 档位升级 / 来源变更**（指纹变化）：自动停用并在审批弹窗高亮展示「相对上次已批准版本的变更」，需用户再次确认后方重新激活。

---

## 6. 跨标签页 / 布局重建保活与防踩坑实践

Mcode 宿主对每个插件面板保持单实例：在**切换其他主区标签页**或**侧边栏 ↔ 主区互切**时，宿主可能卸载并销毁当前 `<webview>`（**且不保证触发 `beforeunload` / `pagehide`**），切回时再重新挂载新 `<webview>`，而 `trusted-worker` 后台进程在宿主空闲回收前持续存活。所有带状态的插件应遵循以下统一约定：

1. **禁止用短超时心跳或「同布局重挂载」来强制踢断会话**
   - 切到对话 / 代码编辑器 / 其他插件标签页停留数分钟属于高频正常行为，期间 `<webview>` 已卸载或后台定时器被节流。
   - **反例（踩坑）**：在 `worker.mjs` 里设 15s / 120s 无心跳即自动踢断连接，或在前端启动时仅把「`placement` 改变且 `< 4s`」当作重挂载、否则调 `releaseUiSessions` + 清空快照——这会导致用户每次切走其他 tab 再切回时连接全部断开、页面被重置。
   - **正例**：`worker.mjs` 暴露本次进程生命周期的 `WORKER_BOOT_ID`，存活连接与后台进程跟随 worker 生命周期保持（仅由用户显式「断开」或宿主退出 / 长时闲置 `onDispose` 释放）；前端每 30s 发一次轻量 `ui.heartbeat` / `ping` 防止面板打开期间 worker 被空闲回收。冷启动或 worker 重启时 `bootId` 变化，自然回到未连接态，绝不静默重连。

2. **全量 UI 状态镜像到共享 `localStorage` 分区（含 `uiRestoring` 守卫）**
   - 主区与侧栏 `<webview>` 共享同一 `persist:pluginapps-<key>` 分区的 `localStorage`，可存放大体积瞬态 UI 快照（如查询结果网格、每标签筛选/排序/分页、文件栏当前目录与前进/后退栈、选中的项目/模块/Profile/Flags、日志过滤与自动滚动开关、搜索关键词、侧栏/抽屉展开态与子页签、分隔条宽度及各容器滚动条位置）。
   - **关键细节**：
     - 因为宿主销毁 `<webview>` 不一定触发 `unload`，**不能只靠 `beforeunload` 保存**：每次交互与滚动应走 `150ms` 防抖落盘，高频键入（SQL、任务标题/备注）额外同步镜像轻量 live key，并在 `visibilitychange (hidden)` / `blur` / `pagehide` / `beforeunload` 时立即 flush。
     - 启动恢复期间务必置 `uiRestoring = true`，避免恢复中途触发的渲染/事件回写不完整快照覆盖原有状态。
     - 滚动位置应在 `renderAll()` 后同时用 `requestAnimationFrame` 再应用一次，防止异步布局/图片撑开把滚动条顶回 `0`。

3. **首帧无闪烁启动顺序**
   - 先并行拉取持久化数据与 worker 活会话（如 `syncActiveSessionsFromWorker(true)` / `refreshState(true)` / `app.bootstrap`），在拿到真实会话并合并 UI 快照**之后**再执行首次完整渲染。
   - 避免先用空会话渲染导致闪现「未连接 / 空状态页」或被离线分支误关侧边详情抽屉。

4. **严禁未校验 DOM 存在就用 `!` 强断言绑定初始化事件**
   - **反例（踩坑）**：`panel.html` 漏写按钮 `#btnForward`，`app.ts` 的 `bindStatic()` 写了 `$("#btnForward")!.addEventListener(...)`，启动首行即抛出 `TypeError` 导致整个 `init()` 中断——历史数据加载不出来、后续所有按钮（含「新建」）全部失灵。
   - **正例**：事件绑定一律使用可选链 `$("#btnFoo")?.addEventListener(...)`；发布前用脚本比对 `app.ts` 中所有 `#id` 选择器与 `panel.html` 的 `id="..."` 定义。

---

## 7. 开发调试与发布清单

1. **本地开发调试**：在 Mcode「应用扩展」窗口点击 **「开发文件夹…」** 选择 `<plugin-id>/` 目录挂载，保存代码后支持 300ms 防抖热重载。
2. **发布前检查**：
   - `mcode-plugin.json` 无多余/未知字段，符合 [`schemas/mcode-plugin.v1.schema.json`](schemas/mcode-plugin.v1.schema.json)。
   - `capabilities` 与代码实际调用一一对应，遵循最小权限原则。
   - 仅使用原生浏览器/ESM 资源，无外链 CDN、无未打包的 `node_modules` 导入。
   - 检查 `panel.html` 与 `app.ts` 的 DOM ID 一一对应，且初始化阶段 0 运行时异常。
   - 同时自测浅色 / 深色模式、侧栏窄版 / 主区宽版视图，以及**切换其他宿主标签页再切回后的连接与页面状态保持**。
   - 提交新插件目录至本仓库并推送远程后，用户在 Mcode「应用扩展」中刷新仓库即可看到并一键启用。
