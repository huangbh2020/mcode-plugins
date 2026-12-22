# SSH 服务器工作台（sshconsole）功能设计（v1.0 + 体验修订）

> 状态：**v1.0 已实现**（`worker.mjs` + `app.ts` + 预打包 `drivers/ssh2.mjs`、`vendor/xterm.js`）。验证工装见 [`../harness/sshconsole/`](../harness/sshconsole/README.md)：worker 端到端 113 项、Electron 面板端到端 40 项。
>
> 交互设计图：[`design.html`](design.html)（自包含单文件，可直接双击打开预览；左下角「⚙ 设计图预览控制」可切换主题、三档布局、已连接/空态、文件栏显隐、底部坞、以及全部弹窗与交互演示）
>
> 视觉与交互语言对齐 `todos` v3.0 / `dbconsole` v2（同一套 CSS 变量、双主题、圆角、浮层/弹窗/Toast 体系）。
>
> **v1.0.1 交互修订（2026-12-22）**：
> 1. **连接永远是显式动作**——冷启动打开面板、保存服务器、单击服务器都不会自动连接；连接入口为：双击/Enter 服务器、行悬停「连接」按钮、头部「连接」主按钮、终端遮罩卡「连接 / 重试 / 重新连接」（失败原因就地展示）、右键菜单。「保存并连接」为新建时的主按钮，编辑时默认「保存」。
> 2. **切换其他宿主标签页保持会话与页面现场**——移除 15s 面板心跳失联自动踢断会话的逻辑，切到其他标签页（对话 / 代码 / 数据库等）数分钟后返回不再断开 SSH 连接或杀死终端；完整保留终端滚动缓冲、当前选中服务器/终端标签、文件栏路径/前进后退栈/筛选/选中/滚动位置与历史搜索态，同时修复缺失 `#btnForward` 导致启动报错、旧数据未加载及新增按钮无响应的问题。
> 3. **文件栏**——双击/Enter 进入文件夹（含指向目录的符号链接，链接行显示目标的权限与大小）；行内操作按钮改为融入行的扁平图标（悬停替换大小/时间两列，无悬浮胶囊）；右键菜单（行 / 空白 / 服务器 / 排序）；新增后退/前进（含鼠标侧键）、可输入的路径栏（Ctrl+L，Tab 补全）、名称/大小/时间排序（记忆）、Alt+↑ 上级、F2/F5/Delete；删除符号链接只删链接本身；刷新保持滚动位置与选中。
> 4. 终端遮罩卡只出现在未连接时，不再遮挡已连接但无终端的界面（改为一行轻提示）；打开历史坞在启动时即加载。

---

## 1. 定位

把日常「连 Linux 服务器 → 敲命令 / 传文件 / 看日志 / 改配置 / 发版」的完整工作流搬进 Mcode，与数据库工作台形成对称的「服务器工作台」：

- **四大支柱（对应需求）**
  1. **文件上传**：SFTP 远程文件浏览器 + 拖放/多选上传 + 分块流式传输 + 进度/冲突/续传 + 下载与基础远程文件操作。
  2. **终端命令操作**：真正的交互式终端（xterm.js，PTY，支持 `vim`/`top`/`tmux` 等全屏程序），多 shell 标签，断线重连不丢现场。
  3. **服务器登录数据保存**：服务器档案（主机/端口/用户/认证/环境标签/跳板机）+ 凭据经宿主 `safeStorage` 加密保存，或「不保存凭据、每次连接临时输入」；主机指纹 TOFU 校验与变更阻断。
  4. **开放给 AI 的能力接口**：主聊天框 `@ssh` 提及 + 6 个受控工具（只读白名单命令 / 任意命令审批 / 读文件 / 列目录 / 写文件），全部走宿主 `chat:tools` 审批管线并镜像到面板与审计日志。
- **严格安全边界**：所有 SSH/SFTP IO 在 `trusted-worker` 后台进程完成；凭据只在 worker 内存解密使用，绝不明文落盘；AI 执行能力受档案级策略约束（生产默认仅只读白名单）；高危命令二次确认（动词解锁）；所有人与 AI 的命令全量审计。

---

## 2. 信息架构与空间优化

```text
┌──────────┬─────────────────┬────────────────────────────────────────────────┐
│ 导航轨    │ 远程文件（SFTP）  │ 主工作区                                        │
│ 204px    │ 272px 可折叠      │ · 生产警示条（红线 + AI 策略 + 危险命令提示）      │
│          │ · 路径栏/上级/刷新│ · 服务器头：名称 · user@host · 系统信息 · 状态/操作 │
│ 服务器    │ · 上传▾/新建/隐藏 │ · 终端标签栏：[⌨ shell-1][⌨ shell-2][+] │ AI │ 传输 │ 历史 │
│  (编辑/   │   文件/搜索       │ · 终端（xterm.js，固定深色配色）                  │
│   复制/   │ · 文件列表        │ · 底部坞（可折叠）：传输队列 / 历史（含 AI 调用）   │
│   删除)  │   名称·大小·权限·  │ · 状态栏：连接时长·延迟 · shell · utf-8 · 尺寸     │
│          │   所有者·时间      │                                                │
│ 常用命令  │ · 拖放上传浮层     │                                                │
│ 片段(1.1)│                  │                                                │
└──────────┴─────────────────┴────────────────────────────────────────────────┘
```

**三档响应式**（`app.readContext` 的 `placement` + 容器宽度共同决定，与 dbconsole 一致）：

| 档位 | 宽度 | 布局 |
| --- | --- | --- |
| 宽版 mainTab | ≥1040px | 导航轨 + 远程文件栏 + 主工作区（默认 `defaultPlacement: "mainTab"`） |
| 中版 medium | 700–1039px | 隐藏导航轨；服务器头左侧出现「服务器 ▾」切换 chip；文件栏按需从右侧滑出（默认隐藏） |
| 窄版 sidebar | <700px | 单列：服务器 chip 条 + 终端标签 + 终端 + 坞；文件栏为覆盖式抽屉 |

各栏宽度、折叠状态、底部坞高度与当前标签记入 `storage:own`，下次打开自动恢复。

---

## 3. 核心功能模块

### 3.1 服务器档案与登录数据保存（需求三）

**导航轨列表项**：状态点（绿●已连接 / 灰●断开 / 红●失败）+ 服务器名 + 环境小徽标（生产红 / 预发橙 / 测试蓝 / 本地绿）+「经跳板」小图标；悬停显示 **编辑 / 复制 / 删除**。

**新建 / 编辑服务器弹窗**：
- **基本信息**：名称、主机、端口（默认 22）、用户名；顶部支持粘贴 `user@host:22` / `ssh://user@host:22` 自动拆分。
- **环境标签**（四宫格）：生产 / 预发 / 测试 / 本地。选择「生产」时自动把 **AI 策略** 置为「仅只读白名单」、开启 **危险命令二次确认**。
- **认证方式**（Tab 切换）：
  - **密码**：密码（加密保存或临时输入）。
  - **私钥**：二选一 ——「本机私钥文件」（填路径如 `~/.ssh/id_ed25519`，由 worker 直接读取，**私钥本身不入库**）或「粘贴私钥内容」（支持 OpenSSH 新格式 / PEM / PKCS#8 / PuTTY PPK，加密后存入凭据槽）；可选口令（passphrase）。
  - **SSH Agent**：复用本机 `ssh-agent` / Pageant，无需保存任何私钥。
  - **键盘交互**：服务端 `keyboard-interactive` 时自动应答保存的密码；OTP 类提示由面板弹窗转交用户输入（v1.1）。
- **凭据保存策略**：☑ 系统加密保存（宿主 `safeStorage`）/ ☐ **不保存凭据，每次连接时临时输入**（仅驻留 worker 内存，断开即毁）。
- **高级选项**（折叠区）：跳板机（选择一个已保存的服务器作为bastion，v1 单跳）、连接后自动 `cd` 目录、连接后自动打开终端、Keepalive 间隔、连接超时、终端类型（`xterm-256color`）。
- **AI 策略**：`禁止` / `仅只读白名单` / `每次审批`（默认：生产 → 只读白名单；其他 → 每次审批）。
- **危险命令二次确认**：默认生产开启（`rm -rf` / `mkfs` / `dd` / `shutdown` / `reboot` / `systemctl stop` 核心单元 / `chmod -R 777` / `> /dev/sd*` / 强制推送 等）。
- 底部：**测试连接**（内联反馈：耗时 · 认证方式 · 主机指纹 `SHA256:…` · 已知/首次）→ **保存并连接**。

**主机指纹校验（TOFU）**：
- 首次连接：弹「主机指纹确认」弹窗，展示 `host:port`、密钥类型（ED25519 / RSA / ECDSA）与 `SHA256:` 指纹，提示「若担心中间人攻击请联系管理员核对」；用户点「信任并继续」后写入插件私有指纹库。
- 再次连接：自动比对；**指纹变更 → 硬阻断**，弹红色警告弹窗（旧指纹 vs 新指纹），需手动输入主机名才能信任新指纹。
- 可选：同时读取本机 `~/.ssh/known_hosts`（含 `@cert-authority` 与哈希主机名）作为信任来源（v1.1 完整支持）。

**凭据与数据存储规划**（规避 `storage:own` 单值 64 KiB / 总计 4 MiB 限制）：

| 数据 | 位置 | 说明 |
| --- | --- | --- |
| 服务器档案元数据（不含秘密） | `storage:own` → `profiles:meta` | ≤16 KiB；含环境、认证类型、私钥**路径**、跳板、策略、最近连接时间与缓存的服务器事实 |
| 密码 / 口令 / 粘贴的私钥内容 | `settings.connectionSecrets`（`sensitive: true`，宿主 safeStorage） | JSON：`{ [profileId]: { password?, passphrase?, privateKey? } }`，与 dbconsole 一致 |
| 主机指纹库 | `storage:own` → `ssh:knownHosts` | `{ "host:port": { keyType, sha256, firstSeenAt } }` |
| 审计历史 | `storage:own` → `history:shard:<n>` 环形分片 | 最多 1,000 条，每条 ≤2 KiB（命令 + 退出码 + 截断输出） |
| UI 状态 / 终端滚动缓冲尾部 | `persist:` 分区 localStorage | 滚动缓冲每流 ≤512 KiB（最多 6 流），打 `bootId` 标签，跨侧栏↔主区移动时还原 |
| 常用命令片段（v1.1） | `storage:own` → `snippets:meta` | — |

### 3.2 终端命令操作（需求二）

- **真终端**：xterm.js（预打包 `vendor/xterm.mjs`，含 fit / search / web-links 插件）+ ssh2 `shell` 通道带 PTY（`pty-req`，`xterm-256color`）；支持 `vim`/`top`/`htop`/`tmux`/`less` 等全屏与交互程序；窗口尺寸变化即时 `setWindow` 同步；UTF-8 二进制安全传输（worker→面板 base64 分块）。
- **多 shell 标签**：同一服务器可开多个 shell 通道（`shell-1`、`shell-2`…），`Ctrl+Shift+T` 新建、`Ctrl+Shift+W` 关闭、`Ctrl+Tab` 切换。
- **复制粘贴**：`Ctrl+Shift+C/V`（可设置 `Ctrl+C` 选中即复制）、右键粘贴、选区自动复制可选项；滚动缓冲默认 10,000 行，支持 `Ctrl+F` 搜索。
- **AI 执行镜像**：AI 通过工具执行的命令以独立样式的「AI 块」追加到当前终端（命令 · 工具名 · 审批状态 · 退出码 · 耗时 · 输出），用户始终能看到 AI 在服务器上做了什么。
- **断线重连不丢现场**：worker 为每个 shell 流保留 64 KiB 环形输出缓冲；面板在侧栏↔主区移动（webview 重建）或断线重连后 `term.snapshot` 重放，恢复滚动缓冲与命令上下文；worker 空闲回收（10 分钟）后 `bootId` 变化，旧缓冲降级为灰色「历史输出」只读展示。
- **保活**：ssh2 `keepaliveInterval` 15s；面板在终端标签可见时每 60s 发送 `ping` 心跳，防止纯观看输出（如 `tail -f`）时 worker 被判定空闲回收。
- **危险命令二次确认**：
  - 结构化入口（命令片段执行、AI 工具、历史回填）**精确拦截**；自由输入终端做 **行嗅探**（跟踪当前行缓冲，回车前判定； heuristic，可在设置中关闭；生产默认开启）。
  - 命中后弹出确认弹窗：服务器与环境警示、命令原文（高危片段高亮）、风险原因标签（`sudo` / `rm -rf` / `递归` / `根路径` / `系统服务` / `磁盘写入` …）、**输入命令首词解锁**（如 `rm`）才能执行。
- **常用命令片段**（v1.1）：导航轨置顶片段 + 片段库，支持 `:param` 占位（如 `tail -n :lines logs/app.log`），一键发送到终端。

### 3.3 文件上传与管理（需求一）

- **远程文件浏览器（SFTP）**：路径栏 + 上级 / 刷新 / 隐藏文件 / 新建（文件/文件夹）/ **上传 ▾（文件 / 文件夹）**；当前目录搜索；列表展示名称 · 大小 · 权限 · 所有者 · 修改时间；文件夹置顶，可按名称/大小/时间排序；符号链接显示 `→ 目标`；敏感文件（`.env`、`*.pem`、`id_rsa*`）显示 🔒 标记并禁止通过 AI 工具读取。
- **上传**：
  - 入口：工具栏「上传」、**拖放文件/文件夹到文件栏**（`webkitGetAsEntry` 递归展开目录）、从本地资源管理器复制粘贴。
  - 协议：面板按 64 KiB 分块读取 `File.slice()` → `mcode.plugin.post("xfer.chunk")` → worker `sftp.open/write/close` 顺序写入；**4 块确认窗口**流控（worker `xfer.ack` 回执），避免 IPC 洪泛。
  - 进度：每文件进度条 + 速度 + 剩余时间；队列并发 2；可取消 / 重试 / 清除已完成。
  - **冲突策略**：目标已存在 → 覆盖 / 跳过 / 保留两者（自动重命名 `app (1).jar`），可「应用到全部」。
  - **断点续传**：上传中断后检测远端已写入字节数，询问「从 32.1 MB 处续传」。
  - 单文件上限：面板分块路径 2 GiB；若宿主提供原生文件选择扩展（见 §5.8）则无上限。
- **下载**：单文件/多选下载；worker `createReadStream` 分块推送，面板聚合 Blob 触发保存（上限 512 MiB，超限提示改用其他方式）；文件夹打包下载（`tar -czf -` 流式）v1.5。
- **远程文件操作**：新建文件 / 新建文件夹 / 重命名 / 删除（含递归删除目录二次确认）/ **修改权限**（八进制输入 + rwx 复选 + 递归）/ 复制路径 / **「在终端中 cd 到此目录」**（向活动 shell 发送 `cd '<path>'`）/ 用 `tail -f` 在新终端打开日志。
- **传输坞**：底部坞「传输」标签集中展示队列；上传/下载完成后 Toast 提示并可「打开所在目录」。

### 3.4 历史坞与审计

- 「历史」标签：时间 · 来源（`你 · shell-1` / `AI · exec_safe` / `AI · exec ✓已审批`）· 命令 · 退出码 · 耗时；按来源筛选（全部 / 我的 / AI）；支持搜索；行操作：**回填到终端**、**复制**。
- 所有执行（人类终端行嗅探到的命令、片段、AI 工具）写入 worker 审计（storage 分片环形），面板关闭时依然记录。

---

## 4. AI 能力接口（需求四）

> 接入方式完全复用宿主 `pluginApi 1.1` 的 `chat:mention` / `chat:tools`（见 `../PLUGIN_SPEC.md` §4.6 与 `dbconsole/HOST_SPEC.md`），**无需改宿主**。所有工具 `activation: "on-mention"`（本会话 `@ssh` 后才注入）。

### 4.1 `@ssh` 提及（两阶段上下文，防 Token 爆炸）

- `@ssh` 搜索：已保存服务器（分组「服务器」，带环境徽标与连接状态）；v1.1 增加最近目录与命令片段。
- `@ssh:生产 web-01` 解析：**不触发连接**，读取档案缓存的服务器事实（OS / 内核 / 架构 / CPU·内存 / 默认 shell / 最近路径 / 连接状态 / AI 策略），并给出工具使用说明与 `suggestedTools`。首次真实连接时 worker 用一次廉价 exec（`uname -srm`、`/etc/os-release`、`nproc`、`uptime -p`）采集事实并回写档案。
- 主机 IP 默认掩码（`47.98.•••.34`，设置 `aiMaskHost`），AI 只需 `profileId`。

### 4.2 受控工具（6 个，对外名 `plugin_sshconsole_<name>`）

| 工具名 | 风险 | 职责与硬性约束 |
| --- | --- | --- |
| `list_hosts` | readonly | 列出已保存服务器（`profileId`、名称、环境、用户、连接状态、AI 策略、缓存事实）。不知道 `profileId` 时先调它 |
| `exec_safe` | readonly | 执行**白名单只读命令**（见 §4.3）：仅允许命令头白名单 + 受控管道，禁止 `;` `&&` `||` `$()` 反引号 `>` `>>` `<` `&` 换行 与 `sudo`，敏感路径黑名单，20s 超时，输出 32 KiB 上限（头尾截断） |
| `exec` | write | 任意命令（可带 `cwd`、`timeout≤25s`、`env`）。宿主审批卡门控 + **档案级 AI 策略校验**（生产默认拒绝并提示改用 `exec_safe` 或请用户在终端执行）；`sudo` 默认拒绝；执行过程与输出镜像到面板 AI 块 + 审计；`ctx.signal` 取消时向远端发送 `SIGTERM` |
| `read_file` | readonly | 读远程文本文件（`offset`/`limit` 行数，≤64 KiB，自动检测二进制并拒绝），敏感路径黑名单 |
| `list_dir` | readonly | SFTP 列目录（名称、类型、大小、权限、所有者、mtime，≤200 条，可按关键字过滤） |
| `write_file` | write | 写入/覆盖远程**小文本文件**（≤256 KiB），覆盖前自动生成带时间戳的 `.bak` 备份，面板「AI 活动」中提供**一键回滚**；宿主审批卡门控 |

- 结果格式：`{ exitCode, signal, durationMs, stdout, stderr, truncated }` 的 Markdown/JSON；`isError` 用于非零退出/被策略拦截，并在文案中引导模型换用正确的工具。
- v1.1 增量：`upload_file`（把本地工作区文件上传到远端，write）、`exec_detached` + `task_status`（后台长任务轮询）。

### 4.3 `exec_safe` 白名单设计（为何可标 `readonly`）

- **命令头白名单**（约 40 个）：`ls cat head tail grep rg wc stat file which whereis type echo pwd whoami id hostname uname uptime date df du free ps pgrep pstree ss netstat ip ifconfig lsblk mount lspci lscpu lsusb journalctl crontab -l`；带子命令限制的：`find`（禁 `-delete/-exec/-ok/-fprint`）、`top`（仅 `-b -n1`）、`systemctl`（仅 `status/list-units/list-unit-files/is-active/cat`）、`docker`（仅 `ps/logs/inspect/images/stats --no-stream`）、`git`（仅 `status/log/diff/show/branch/remote -v/rev-parse`）、版本查询（`nginx -t`、`node -v`、`python3 -V`、`java -version`）。
- **明确禁止**：`env`/`printenv`/`set`/`history`（泄露环境变量与命令历史）、任何解释器/编辑器/复用器（`sh -c`、`bash`、`python`、`perl`、`node`、`vim`、`nano`、`tmux`、`screen`）、`sudo`/`su`/`nohup`/`xargs`/`eval`/`exec`。
- **管道**：允许 `|`，但每一段都必须命中白名单（`ps aux | grep node` ✅，`cat x | sh` ❌）。
- **全局禁止**：`;` `&&` `||` `$(` 反引号 `{` `}` `(` `)` `<` `>` `>>` `&` `$`、反斜杠与换行（阻断命令串联、替换、重定向与分组；`awk` 因需要 `{}` 不列入白名单）。
- **敏感路径黑名单**（对 `cat/head/tail/grep/find/ls` 的参数做匹配）：`~/.ssh` `.env*` `*.pem` `*.key` `id_rsa*` `id_ed25519*` `/etc/shadow` `~/.aws` `~/.gnupg` `~/.netrc` `~/.npmrc` `~/.pgpass` `~/.kube/config` `*credential*` `*secret*` `*.kdbx`，命中直接拒绝并说明原因。
- **成本护栏**：`find`/`du` 强制追加 `-x`/`--one-file-system` 建议并 20s 超时；`top` 仅 `-b -n1`。

### 4.4 档案级 AI 策略矩阵

| 档案 `aiPolicy` | `list_hosts` / `list_dir` / `read_file` / `exec_safe` | `exec` / `write_file`（write） |
| --- | --- | --- |
| `disabled` 禁止 | 全部拒绝（提示用户在服务器设置中开启） | 拒绝 |
| `readonly` 仅只读白名单（**生产默认**） | 允许 | 拒绝，提示「该服务器仅允许只读命令，请在终端手动执行或请用户调整策略」 |
| `ask` 每次审批（非生产默认） | 允许 | 宿主审批卡（`[sshconsole · write] 在「生产 web-01」执行命令`）→ 用户批准后执行 |

审批卡文案由插件提供「可读描述」（服务器名 + 环境 + 命令首行），宿主按 `write` 规则统一弹卡；插件不绕过、不假设任何 Provider。

### 4.5 写操作闭环（以 `exec` 为例）

```text
AI: tool_call plugin_sshconsole_exec({ profileId:"p_prod01", cmd:"systemctl restart app", reason:"应用内存泄漏需重启" })
  → 宿主：激活门控（本会话已 @ssh）→ 风险门控（write → 审批卡：用户看到 服务器/环境/命令/理由）
  → worker：策略校验（aiPolicy≠readonly/disabled，sudo 拒绝）→ 记审计「AI · 等待审批→已批准」
  → worker：client.exec(cmd, { pty:false }) → 逐块 panels.emit("ai.activity") 镜像到面板 AI 块
  → worker：退出码/输出 → 返回模型（≤32 KiB）+ 审计完成
  → 面板：终端出现「AI · exec · 已审批 ✓ · exit 0 · 1.2s」块；历史坞新增一行
```

`write_file`：先 `sftp.rename` 原文件为 `<name>.bak-20261219-183001`（不存在则跳过）→ 写临时文件 → `rename` 原子替换 → 返回备份路径；面板 AI 活动卡片提供「回滚到备份」。

### 4.6 隐私与安全红线

1. **凭据永不出 worker**：密码/私钥仅在 worker 内存解析；工具返回、`@ssh` 上下文、审计日志中一律不出现凭据与私钥内容。
2. **敏感路径双保险**：UI 侧 🔒 标记提示；工具侧黑名单硬拒绝（AI 无法读 `.env` / `~/.ssh`）。
3. **生产默认只读**：生产档案 `aiPolicy=readonly` + 危险命令二次确认 + 顶部红线警示条；`exec` 被拒时模型会收到明确指引而不是静默失败。
4. **全量审计**：人类与 AI 的每条命令（含被拦截的）都记录来源、会话、退出码与耗时，历史坞可筛选「AI」一目了然。
5. **主机指纹变更阻断**：防止连接被劫持后把凭据与 AI 能力交给假冒主机。

---

## 5. 技术架构与 Mcode 平台规范落地

```text
┌─ sandboxed webview (panel.html + app.ts + vendor/xterm.mjs) ───────────────────────┐
│  导航轨(服务器/片段) │ 远程文件栏(SFTP UI) │ 终端标签(xterm) + 底部坞(传输/历史)        │
│  mcode.plugin.request("sftp.list" …) / post("term.input" | "xfer.chunk") ──────────┐  │
│  mcode.on("worker.event") ◀── term.data / xfer.ack / xfer.progress / ai.activity  │  │
└───────────────────────────────────────────────────────────────────────────────────┼──┘
                                                                                  ▼
┌─ Mcode Host ─────────────────────────────────────────┐   worker.mjs (Node utilityProcess, trusted)
│  @ssh 提及 → mention.search / resolve（读缓存事实，不连）─▶ │   ├─ 连接池：ssh2 Client × profile（keepalive / 跳板 / 指纹校验）
│  AI 工具 → 激活门控 + 审批卡(write) → tools handler ─────▶ │   ├─ Shell 通道表（pty / resize / 64 KiB 环形输出缓冲）
│  settings.connectionSecrets ← safeStorage 加密 ─────────▶ │   ├─ SFTP 通道：列目录 / 增删改 / 权限 / 分块读写(ack 窗口)
│  storage:own（档案 / 指纹库 / 历史分片）◀──────────────────│   ├─ exec 通道：exec_safe 白名单校验 / exec 策略校验 / 超时 + SIGTERM
└───────────────────────────────────────────────────────┘   ├─ 凭据解析（仅内存）+ known_hosts 指纹库
                                                              ├─ 审计（storage 分片）+ AI 活动镜像（panels.emit）
                                                              └─ drivers/ssh2.mjs（预打包单文件 ESM ≈600 KB）
```

### 5.1 关键架构决策（对齐 `PLUGIN_SPEC.md` 约束）

1. **SSH 库：预打包 `ssh2` 单文件 ESM**（`drivers/ssh2.mjs`，esbuild `--platform=node --format=esm --bundle`，外置可选原生依赖 `cpu-features` / `sshcrypto`，Node 内置 `net/crypto/fs/dns/zlib` 保持 external）。预计 550–700 KB，远低于静态资源 10 MiB 上限；做法与 dbconsole 的 `mysql.mjs`（1.07 MB）/ `pg.mjs` 完全一致。

   | 方案 | 优点 | 缺点 | 结论 |
   | --- | --- | --- | --- |
   | 系统 `ssh/scp/sftp` CLI + `child_process` | 复用 `~/.ssh/config`、agent、known_hosts | Windows 需启用可选功能；PTY 需 `node-pty`（原生，禁）；输出解析脆弱 | 否决（v2 可作「兼容模式」） |
   | 手写 SSH 协议 | 零依赖 | KEX / 加密 / 认证 / 通道工作量巨大 | 否决 |
   | **ssh2 预打包** | 纯 JS、API 完整（shell/exec/sftp/forward/jump）、支持 OpenSSH 新格式/PEM/PKCS#8/PPK 私钥、bcrypt 口令、键盘交互、agent | 不支持 FIDO（`sk-*`）密钥、GSSAPI、PKCS#11 | **采用** |

2. **终端：预打包 xterm.js**（`vendor/xterm.mjs`：core + fit + search + web-links，≈250 KB，CSS 内联进 `styles.css`）。手写 ANSI→DOM 渲染无法正确处理全屏程序的光标寻址与备用屏幕，否决。终端配色固定深色（与系统终端一致），随主题切换的只有外框与状态栏。
3. **凭据双轨存储**：与 dbconsole 同款 `settings.connectionSecrets`（`sensitive: true`）加密槽 + 「不保存凭据」临时输入（`passwordOverride` 仅驻留 worker 内存）；私钥优先「本机文件路径」由 worker 读取，避免私钥入库。
4. **会话生命周期**：worker 独立于 webview，SSH 会话可跨侧栏↔主区移动存活，但不能跨 worker 空闲回收（10 分钟）；用 `bootId` 标记 + 每流 64 KiB 环形缓冲 + 面板 60s 心跳解决「移动面板丢现场」与「观看输出被回收」。
5. **传输协议**：上传 64 KiB 分块 + 4 块 ack 窗口；下载 worker 分块推送、面板 Blob 聚合（≤512 MiB）；base64 承载保证二进制安全。
6. **零外部依赖**：前端仅原生 Web API + 预打包 vendor；不依赖 CDN。
7. **已知限制**：ssh2 不支持 FIDO 硬件密钥、GSSAPI、PKCS#11（需外部终端）；Windows OpenSSH agent 命名管道在 ssh2 1.11+ 支持路径直连、Pageant 内置支持，v1 验证；宿主快捷键可能与终端冲突（`Ctrl+Shift+*` 由 webview 优先处理，与 todos/dbconsole 一致）。
8. **可选宿主扩展（建议，非阻塞）**：新增 `dialog.pickFiles` / `dialog.saveFile` 能力，返回本地绝对路径后由 trusted worker 直接读写 —— 上传/下载不再经 IPC 分块、无大小上限、支持原生多选与文件夹选择；宿主未升级时自动降级为 `<input type=file>` + 分块 + Blob 下载。

### 5.2 面板 ↔ Worker 协议清单

| 方向 | 方法 / 事件 | 说明 |
| --- | --- | --- |
| 面板→worker（request） | `ssh.listProfiles` `ssh.saveProfile` `ssh.deleteProfile` `ssh.test` `ssh.connect` `ssh.disconnect` `ssh.getState` | 档案与连接；`getState` 返回 `{ sessions, bootId, streams }` 供重挂恢复 |
| | `term.open` `term.close` `term.resize` `term.snapshot` | shell 通道管理；`snapshot` 重放环形缓冲 |
| | `sftp.list` `sftp.stat` `sftp.mkdir` `sftp.touch` `sftp.rename` `sftp.delete` `sftp.chmod` `sftp.realpath` | 远程文件操作 |
| | `xfer.start` `xfer.end` `xfer.cancel` `xfer.download` `xfer.list` | 传输控制 |
| | `history.list` `history.clear` `auth.answer` `hostkey.trust` `ping` | 历史 / 认证应答 / 信任指纹 / 心跳 |
| 面板→worker（post） | `term.input {streamId, data}` `xfer.chunk {transferId, seq, b64}` | 高频单向流 |
| worker→面板（emit） | `ssh.sessionChanged` `ssh.hostKeyUnknown` `ssh.hostKeyChanged` `auth.required` `auth.prompt` | 连接与认证交互 |
| | `term.data {streamId, b64}` `term.exited` | 终端输出与退出 |
| | `xfer.ack` `xfer.progress` `xfer.chunk`（下载）`xfer.done` `xfer.conflict` `xfer.failed` | 传输 |
| | `ai.activity {tool, profileId, cmd, phase, output, exitCode}` | AI 执行镜像 |

### 5.3 清单规划（`mcode-plugin.json`）

```jsonc
{
  "id": "sshconsole",
  "version": "1.0.0",
  "pluginApi": 1,
  "execution": "trusted-worker",
  "main": "worker.mjs",
  "capabilities": ["ui:panel", "storage:own", "settings:own", "chat:mention", "chat:tools"],
  "contributes": { "mentions": [{ "id": "ssh", "prefix": "ssh", "title": { "zh": "服务器", "en": "Server" }, "icon": "terminal", … }] },
  "panels": [{ "id": "sshconsole", "entry": "panel.html", "icon": "icon.svg", "allowMainTab": true, "defaultPlacement": "mainTab" }],
  "settings": [
    { "key": "connectionSecrets", "type": "string", "sensitive": true, "default": "{}" },   // 加密凭据槽
    { "key": "confirmDangerousCommand", "type": "boolean", "default": true },               // 高危命令二次确认
    { "key": "aiDefaultPolicy", "type": "select", "default": "auto" },                     // auto: 生产只读 / 其他每次审批
    { "key": "aiMaskHost", "type": "boolean", "default": true },                           // @ssh 上下文掩码 IP
    { "key": "scrollbackLines", "type": "number", "default": 10000 },
    { "key": "copyOnSelect", "type": "boolean", "default": false },
    { "key": "keepaliveSec", "type": "number", "default": 15 },
    { "key": "maxDownloadMiB", "type": "number", "default": 512 }
  ]
}
```

`ai:complete` 不在 v1.0（「✨ 解释报错」为 v1.1 可选增量，新增时触发审批指纹重审并清晰披露）。

---

## 6. 里程碑规划

| 版本 | 范围 |
| --- | --- |
| **v1.0（核心底座 · 已实现）** | 服务器档案管理（`user@host` 粘贴、环境标签、密码/私钥/Agent/键盘交互、不保存凭据、单跳板机、测试连接）；主机指纹 TOFU + 变更阻断；xterm 多 shell 终端（PTY、尺寸同步、复制粘贴、搜索、跨布局/重连现场保留、心跳保活、行嗅探高危命令二次确认）；SFTP 文件浏览器（隐藏文件/筛选）+ 拖放/文件夹上传 + 分块流控 + 冲突策略 + 断点续传 + 单文件下载 + 新建/重命名/删除/权限/在终端 cd / tail；传输坞 + 历史坞（审计，AI `write_file` 一键回滚）；`@ssh` 提及 + 6 个受控工具 + 档案级 AI 策略 + `exec_safe` 白名单 + 面板 AI 镜像；双主题三档响应式 |
| **v1.1（体验增强）** | 常用命令片段库（`:param` 占位）；终端行嗅探危险确认增强；`write_file` 备份回滚 UI；多选/文件夹下载（`tar` 流式）；`~/.ssh/config` 一键导入；系统 `known_hosts` 校验；OTP 键盘交互弹窗；`upload_file` 工具；「✨ 解释报错」（`ai:complete`） |
| **v1.5（网络与规模）** | 本地/远程端口转发（可配合数据库工作台连线上库，仅提供本地端口，无硬耦合）；多跳；后台长任务（`exec_detached` + 轮询）；大文件原生落盘（需宿主 `dialog.*` 扩展）；远程文件预览/小文件编辑 |
| **v2.0（运维工作流）** | 多服务器并行执行与结果对比；部署工作流（上传 → 备份 → 执行 → 健康检查 → 回滚）；服务器监控面板（CPU/内存/磁盘采样图表） |

---

## 7. 设计图交互清单（[`design.html`](design.html)）

- **左下「⚙ 设计图预览控制」**：深色/浅色主题；宽版/中版/窄版；已连接/未连接空态；文件栏显隐；底部坞（传输/历史/收起）。
- **核心演示**：终端输入高危命令（行嗅探 → 二次确认 → 动词解锁 → 执行）；模拟 AI `exec`（审批 → 执行 → 终端 AI 块 + 历史行）；模拟上传（覆盖冲突 → 进度/速度/剩余 → 完成）；拖放上传浮层；`rm -rf` 根路径最高级警示。
- **弹窗预览**：新建/编辑服务器（认证四 Tab、凭据保存策略、AI 策略、高级选项）；首次连接主机指纹确认；主机指纹变更阻断；修改文件权限；上传覆盖冲突。
- **页面内可直接操作**：导航轨切换服务器；文件栏排序/隐藏文件/选中行操作；终端标签切换；坞标签切换；历史来源筛选。

---

## 8. 已定事项（评审结论）

1. 插件 id `sshconsole`「服务器工作台」，提及前缀 `@ssh`，工具对外名 `plugin_sshconsole_*`。
2. 终端与 SSH 库采用预打包 vendor 文件：`drivers/ssh2.mjs`（ssh2 2.0.0，326 KB）与 `vendor/xterm.js`（@xterm/xterm 6.0.0 + addon-fit 0.11 + addon-search 0.16 + addon-web-links 0.12，377 KB），由 `harness/sshconsole/build-vendor.mjs` 固定版本生成（可复现，字节一致）。
3. `exec_safe` 以「白名单 + 受控管道 + 敏感路径黑名单」标为 `readonly` 免审批放行（工装覆盖 22 条拒绝 / 10 条放行）。
4. 生产档案默认 `aiPolicy=readonly`、非生产默认 `ask`；`@ssh` 上下文 IP 掩码默认开启。
5. v1.0 走面板分块路径（下载上限 512 MiB 可配）；宿主 `dialog.pickFiles/saveFile` 扩展不阻塞，列入 v1.5。

## 9. 实现与验证

- 代码：`worker.mjs`（SSH/SFTP/exec/传输/审计/提及/工具，约 1.9k 行）、`app.ts`（面板，`tsc --strict` 零错误；类型声明 `vendor/xterm.d.ts` 仅用于编辑器/CI，宿主不会加载）、`panel.html`、`styles.css`。
- 工装（[`../harness/sshconsole/`](../harness/sshconsole/README.md)）：
  - `test-worker.mjs`：进程内 ssh2 `Server`（密码认证 / bash shell / exec / 文件系统 SFTP）+ mock bridge 激活真实 worker，95 项断言。
  - `ui-main.cjs`：Electron 37 + Sucrase 加载面板，`window.mcode` 由 preload 模拟并桥接到真实 worker，40 项断言（含 webview 重建后终端恢复、指纹变更阻断、高危命令动词解锁、拖放上传字节一致）。
- 已知限制（v1）：`exec` 非交互通道不支持 `sudo`；大文件下载经面板内存聚合（≤512 MiB）；Windows OpenSSH agent 命名管道与 Pageant 依赖 ssh2 自身支持，未在工装中覆盖。
