# Mcode 宿主扩展改造说明：插件接入主聊天 AI（`@mention` / `tools` / `ai:complete`）

> 本文档定义 Mcode 宿主侧为支持「在主对话输入框 `@数据库` 并让 AI 受控操作数据库」所需补充的**通用插件平台能力**。
>
> 该套能力按平台级抽象设计，**不与数据库业务耦合**——首个落地插件为 [`dbconsole`](DESIGN.md)，后续 `todos`（`@todos` 查建任务）、接口调试、日志分析等所有 `trusted-worker` 插件均可直接复用。

---

## 1. 改造目标与原则

1. **零重复配置**：插件直接接入 Mcode 主对话已配置的模型、审批流与上下文，用户无需在插件内重复填写 API Key。
2. **跨上下文联调**：用户在主对话调试业务代码时，可直接 `@db:生产库/shop` 同时结合源码与真实库表定位问题。
3. **最小权限 + 安全护栏**：所有新增能力均为显式声明的 `capabilities`，自动计入既有 **FNV-1a 审批指纹**；权限升级自动触发重新审查。
4. **向后兼容**：现有 `pluginApi: 1` 插件无需任何改动；支持按需在 `pluginApi` 次版本（如 `1.1`）或 `pluginApi: 2` 暴露，前端/Worker 可用 `host.has(...)` 检测降级。

---

## 2. Manifest 清单与权限扩展

需同步更新宿主清单校验器与 [`schemas/mcode-plugin.v1.schema.json`](../schemas/mcode-plugin.v1.schema.json)：

### 2.1 新增 `capabilities`（3 项）

| 能力标识 | 允许执行档位 | 风险等级 | 说明 |
| --- | --- | --- | --- |
| `"chat:mention"` | `trusted-worker` | 中 | 允许向主聊天输入框注册 `@<prefix>` 提及补全与上下文注入 |
| `"chat:tools"` | `trusted-worker` | 高 | 允许向主对话 AI 注册可调用工具（接入宿主既有 Tool/MCP 调度与审批管线） |
| `"ai:complete"` | `sandboxed-ui` / `trusted-worker` | 中 | 允许调用宿主当前默认模型执行轻量单轮文本生成（不写入主会话列表） |

> 约束：声明 `contributes.mentions` 时必须在 `capabilities` 中包含 `"chat:mention"`。

### 2.2 `contributes.mentions` 声明结构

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

- `prefix`：正则 `^[a-z][a-z0-9_-]{0,23}$`，禁止与宿主内置提及词（如 `file`、`folder`、`code`、`web`、`session`）冲突；多插件冲突时按 `<pluginId>.<prefix>` 自动消歧并在 UI 标明来源插件。

---

## 3. 能力一：`chat:mention`（主聊天框 `@` 提及）

### 3.1 Worker 侧注册接口（`schemas/plugin-types.d.ts` 新增）

```ts
export interface MentionCandidate {
  /** 唯一标识，resolve 时原样回传（如 "conn:prod/db:shop/table:users"） */
  id: string;
  /** 胶囊与列表主标题（如 "生产库/shop · users"） */
  label: string;
  /** 辅助说明（如 "MySQL · 用户主表 · ≈1,284行"） */
  detail?: string;
  /** 语义分组标签（如 "连接" / "数据库" / "数据表"） */
  group?: string;
  /** 可选内置图标名 */
  icon?: string;
  /** 环境或状态徽标（如 { text: "生产·只读", tone: "danger" }） */
  badge?: { text: string; tone?: "neutral" | "info" | "success" | "warning" | "danger" };
}

export interface MentionResolveResult {
  /** 注入给 AI 的精简上下文文本（宿主限制单条 <= 32 KiB） */
  contextText: string;
  /** 可选元数据摘要，供聊天气泡展示引用卡片 */
  summary?: string;
  /** 建议主 AI 在本轮优先关注的该插件工具名（如 ["db_describe_table", "db_query"]） */
  suggestedTools?: string[];
}

export interface MentionProvider {
  search(query: string, opts: { signal?: AbortSignal; limit: number }): Promise<MentionCandidate[]>;
  resolve(id: string, opts: { signal?: AbortSignal }): Promise<MentionResolveResult>;
}

// 挂载到 McodeWorkerBridge：
export interface McodeWorkerBridge {
  readonly mentions: {
    register(mentionId: string, provider: MentionProvider): Disposable;
  };
}
```

### 3.2 宿主交互与容错流
1. **触发与搜索**：用户在聊天框输入 `@db` 或 `@db:` 后，宿主以 `120ms` 防抖调用对应插件 worker 的 `mention.search(query, { limit: 20 })`（超时 `2000ms`）。
2. **胶囊展示**：选中候选项后，在输入框渲染不可拆分的 `@db:生产库/shop · users` 胶囊，保存 `{ pluginKey, mentionId, itemId, label }`。
3. **发送前解析**：用户按发送时，宿主并发调用所有插件胶囊的 `mention.resolve(itemId)`（单个超时 `3000ms`），将返回的 `contextText` 包裹在结构化块（如 `<plugin_context source="dbconsole" label="...">...</plugin_context>`）中注入本轮用户消息。
4. **护栏**：
   - 单个 mention 解析结果上限 **`32 KiB`**，单条消息所有插件 mention 合计上限 **`96 KiB`**，超限截断并提示。
   - 若插件未启用或 worker 响应超时，明确向用户提示「`@db:...` 上下文获取失败，是否继续发送」而非静默丢失。

---

## 4. 能力二：`chat:tools`（插件向主对话 AI 注册工具）

### 4.1 Worker 侧注册接口

```ts
export interface PluginToolDefinition {
  /** 插件内唯一工具名（^[a-z][a-z0-9_]{1,47}$），宿主对外自动加命名空间：plugin_<pluginId>_<name> */
  name: string;
  /** 给大模型看的工具用途说明（建议包含使用约束与只读声明） */
  description: string;
  /** 标准 JSON Schema (type: "object") */
  inputSchema: Record<string, unknown>;
  /**
   * 风险声明，决定宿主默认审批策略：
   * - "readonly": 只读查询/元数据读取（允许用户勾选「本次会话自动放行」）
   * - "write": 涉及修改/副作用/触发人工确认流（默认每次需要宿主审批或由插件自弹确认）
   */
  riskLevel: "readonly" | "write";
  /** 可选：仅当本轮对话提及了本插件或用户主动启用工具集时才注入模型，减少无用工具干扰 */
  activation?: "always" | "on-mention";
}

export interface PluginToolResult {
  /** 返回给模型的文本或结构化内容（宿主截断上限 64 KiB） */
  content: string;
  /** 是否执行失败（设为 true 时模型可据此自动修正重试） */
  isError?: boolean;
}

// 挂载到 McodeWorkerBridge：
export interface McodeWorkerBridge {
  readonly tools: {
    register(
      def: PluginToolDefinition,
      handler: (args: Record<string, unknown>, ctx: { sessionId: string; signal: AbortSignal }) => Promise<PluginToolResult>,
    ): Disposable;
  };
  readonly panels: {
    // 除已有 handle / on / emit 外，建议补充：
    /** 唤起并聚焦插件面板（如 AI 提议写操作时拉起工作台弹出危险确认框） */
    reveal(panelId: string, opts?: { placement?: "sidebar" | "mainTab" }): Promise<void>;
  };
}
```

### 4.2 宿主调度与安全接入要点
1. **直接复用现有 Tool / MCP 管线**：宿主把已启用插件注册的 `PluginToolDefinition` 适配为标准 Agent Tool，与 MCP Server 工具并列管理，**复用现有的权限弹窗、执行中状态卡片、取消按钮（触发 `AbortSignal`）与审计日志**。
2. **按需激活（`activation: "on-mention"`）**：避免安装 10 个插件后每轮对话都往模型塞几十个无关工具 Schema。默认仅当用户在本轮/当前会话 `@` 了该插件（或在工具开关里手动勾选）时，才把该插件工具注入本轮 LLM 请求。
3. **超时与熔断**：单次工具调用默认超时 `30s`（取消时同步触发 `ctx.signal`，让 `dbconsole` 立即执行 `KILL QUERY`）；若 worker 意外退出，宿主向模型返回明确错误并自动重启 worker 备下次调用。
4. **面板联动（`panels.reveal` + `panels.emit`）**：
   - AI 调用 `db_query` 查数后，worker 可选 `panels.emit("ai.queryResult", ...)` 把结果同步渲染到数据库面板表格。
   - AI 调用写工具（`db_create_object` / `db_alter_object` / `db_drop_object` / `db_insert_rows` / `db_update_rows` / `db_delete_rows` / 通用 `db_propose_write`）提议写操作时，worker 调用 `panels.reveal("dbconsole")` 并 `panels.emit("ai.proposeWrite", { sql, estimatedRows, operation, ... })`，由用户在数据库面板的危险确认弹窗内**手动输入操作动词**最终执行。

---

## 5. 能力三：`ai:complete`（可选二期：插件内复用宿主模型）

用于数据库工作台内的 `Ctrl+K` 自然语言生成 SQL 和「报错一键 AI 修复」，让用户无需在插件里单独配置 API Key。

### 5.1 接口定义

```ts
// 前端 mcode.host.call("ai.complete", params) 或 Worker bridge.host.call("ai.complete", params)
export interface AiCompleteParams {
  /** 系统提示词（如 SQL 方言与输出格式要求） */
  system?: string;
  /** 用户提示词（含精简表结构与自然语言需求，总长度上限 32 KiB） */
  prompt: string;
  /** 预期最大输出 Token（宿主封顶，如 <= 2048） */
  maxTokens?: number;
  /** 任务意图标签，便于宿主审计与限流展示（如 "generate_sql" / "fix_sql"） */
  purpose?: string;
}

export interface AiCompleteResult {
  text: string;
  model: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}
```

### 5.2 宿主护栏
- 使用宿主当前配置的轻量/默认模型执行单轮非持久化推理，**不产生新的主聊天会话记录**。
- 严格要求**仅在用户明确交互手势后触发**，宿主侧增加频率限制（如单插件每分钟最多 20 次请求，超限返回 `"rate_limited"`）。
- 可选支持流式事件回传，v1 阶段先做简单 Promise 返回即可满足 SQL 生成需求。

---

## 6. 端到端时序示例（`dbconsole` 在主对话中的完整闭环）

```mermaid
sequenceDiagram
    actor User as 用户（主聊天框）
    participant Host as Mcode 宿主
    participant LLM as 主对话 AI
    participant Worker as dbconsole worker.mjs
    participant Panel as dbconsole 面板 UI

    User->>Host: 输入 "@db:shop 查订单 ORD123 为何支付失败，并把测试单改回待支付"
    Host->>Worker: mention.search("shop") / mention.resolve("conn:prod/db:shop")
    Worker-->>Host: 返回轻量目录（MySQL 8.0 · 只读 + 表名/中文注释）
    Host->>LLM: 发送用户问题 + 业务代码 + <plugin_context> + 工具列表

    LLM->>Host: tool_call: plugin_dbconsole_db_describe_table("orders", "payments")
    Host->>Worker: 转发只读工具调用
    Worker-->>Host: 返回列定义与注释
    Host-->>LLM: 工具结果

    LLM->>Host: tool_call: plugin_dbconsole_db_query("SELECT ... LIMIT 20")
    Host->>Worker: 转发只读查询（worker 强制校验 SELECT + LIMIT）
    Worker-->>Panel: panels.emit("ai.queryResult", ...) 同步展示数据网格
    Worker-->>Host: 返回查询结果（或受脱敏开关控制）
    Host-->>LLM: 工具结果

    LLM->>Host: tool_call: plugin_dbconsole_db_propose_write("UPDATE orders SET status=0 WHERE id=99")
    Host->>Worker: 转发写操作提案（不直接执行！）
    Worker->>Host: panels.reveal("dbconsole")
    Worker->>Panel: panels.emit("ai.proposeWrite", { sql, estimatedRows: 1 })
    Worker-->>Host: 返回 "已推送至数据库工作台等待用户确认"
    Host-->>LLM: 告知 AI 已等待人工确认
    LLM-->>User: 解释故障原因，并提示在右侧工作台确认执行 UPDATE

    User->>Panel: 查看影响行数，输入 UPDATE 解锁并确认执行
    Panel->>Worker: mcode.plugin.request("execConfirmedWrite", ...)
    Worker-->>Panel: 执行成功并刷新结果
```

---

## 7. 宿主侧改造实施清单（Checklist）

建议按 P0 → P1 分两批推进，先跑通主聊天 `@db` 查数，再补插件内联生成：

### P0（打通主对话 `@db` + 受控查数/写提案）
- [x] **Schema 与权限审批**：在 `mcode-plugin.v1.schema.json` 与宿主校验层新增 `chat:mention`、`chat:tools` 能力及 `contributes.mentions` 字段；FNV-1a 审批指纹涵盖新增权限与 `mentions` 变更差异（`addedMentions`），并已补齐中英文风险说明文案。
- [x] **Worker Bridge 扩展**：在 `utilityProcess` 通信协议层新增 `mentions.register`、`tools.register`、`panels.reveal` 与 `abort`（`AbortSignal` 取消透传）。
- [x] **聊天输入框 `@` 集成**：输入 `@<prefix>` / `@<prefix>:` 聚合插件 `mention.search`，生成 `pluginMention` 标签，发送前并发 `mention.resolve` 并注入 `<plugin_context>`（含 `2s`/`3s` 超时与 `32 KiB`/`96 KiB` 大小护栏，失败弹窗确认是否继续发送）。
- [x] **Agent 工具注册桥接**：通过 `aiBridge.ts` + `mcode-plugins` loopback HTTP MCP 暴露给 Claude/Pi（`plugin_<id>_<name>` 命名空间、`on-mention` 按需激活、`AbortSignal` 取消透传、`readonly`/`write` 审批策略）。

### P1（体验闭环增强）
- [x] **宿主 `ai:complete` API**：新增 `ai:complete` 能力与 `mcode.host.call("ai.complete", ...)` 方法（`32 KiB` Prompt 上限、`maxTokens <= 2048`、`20 次/分钟` 限流、UI 点击手势校验），供插件内报错一键 AI 修复等复用。
- [x] **类型同步**：已同步更新两仓库的 `schemas/mcode-plugin.v1.schema.json`、`schemas/plugin-types.d.ts`、[`PLUGIN_SPEC.md`](../PLUGIN_SPEC.md) 与宿主 `docs/plugin-platform-v2-plan.md` / `pluginAuthorPrompt.ts`。
