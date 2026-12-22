# sshconsole 验证工装（harness）

不依赖 Mcode 宿主，直接验证 `sshconsole` 插件的两条链路：

| 脚本 | 作用 | 覆盖 |
| --- | --- | --- |
| `build-vendor.mjs` | 在临时目录 `npm install` 固定版本的 `ssh2` / `@xterm/*` / `esbuild`，重新生成插件内的 `drivers/ssh2.mjs`、`vendor/xterm.js`、`vendor/xterm.css`，并生成测试用主机密钥 | 产物可复现（版本固定） |
| `test-worker.mjs` | 在进程内启动一个真实 SSH 服务（ssh2 `Server`：密码认证、bash shell、exec、文件系统 SFTP），用 mock bridge 激活 **真实 `worker.mjs`**，逐个调用面板处理器、post 事件、`@ssh` 提及与 6 个 AI 工具 | 113 项：档案校验、TOFU 指纹信任、认证失败、facts 采集、PTY shell + 启动目录 + resize + 快照、SFTP 全部操作（含符号链接解析与「删链接不动目标」）、分块上传（字节一致）/冲突/续传、下载（字节一致）/大小上限、审计、提及掩码、`exec_safe` 白名单（22 条拒绝 / 10 条放行）、`exec` 的 sudo 拒绝 / 取消 / 超时、`read_file` 二进制与敏感路径拒绝、`list_dir`、`write_file` 备份替换、档案级策略矩阵、**面板在场心跳**（面板消失 → 会话关闭且传输置错；快速重挂载与 AI 独立会话保留；新面板不继承旧会话） |
| `ui-main.cjs` + `ui-preload.cjs` + `stage.cjs` + `sshd.mjs` | 用 Mcode 宿主仓库自带的 Electron 37 + Sucrase 加载面板（`window.mcode` 由 preload 模拟并桥接到主进程里的 **真实 worker**），驱动 DOM / 键盘输入做端到端验证 | 40 项：空态 → 新建服务器弹窗 → 测试连接（指纹弹窗 → 信任 → 成功）→ 保存并连接 → 自动开终端 → 文件栏 → 终端输入回显 → 新建目录 → 拖放上传（进度 + 磁盘字节一致 + 列表刷新）→ AI 执行镜像到终端与历史坞 → 行嗅探高危命令二次确认（动词解锁后执行）→ 指纹变更阻断与重新信任 → **webview 重建后终端由 worker 环形缓冲恢复** → 主题 / 窄版布局 |

## 运行

```bash
# 0. 前置：Node ≥ 20；首次需要网络（npm install）
#    可选环境变量：SSHC_BUILD_DIR（临时目录，默认 <tmpdir>/sshconsole-build）
#                 SSHC_HOST_REPO（Mcode 宿主仓库，默认 D:/00-huangbh-project/my-claude-gui；用于 Electron 与 Sucrase）
#                 SSHC_SUCRASE（直接指定 sucrase 包路径）/ SSHC_ELECTRON（直接指定 electron.exe）
cd harness/sshconsole
node build-vendor.mjs        # 1. 生成 vendor 产物 + 测试主机密钥
node test-worker.mjs         # 2. worker 端到端（无需 Electron）
node stage.cjs               # 3. 用 Sucrase 转译 app.ts 到 <BUILD>/staged
# 4. 面板端到端（务必 unset ELECTRON_RUN_AS_NODE；窗口会显示在屏幕外）
env -u ELECTRON_RUN_AS_NODE "$SSHC_HOST_REPO/apps/desktop/node_modules/electron/dist/electron.exe" ui-main.cjs
```

## 踩过的坑（写工装时验证过）

- 隐藏的 `BrowserWindow`（`show:false`）会让 xterm.js 暂停渲染，`.xterm-rows` 永远为空：用 `show:true` + 屏幕外坐标（`x:-4000`）。
- 宿主把 worker 的 `panels.emit` 包成 `{ event, payload }` 在单一 `worker.event` 通道下发；preload 必须按这个形状分发。
- 经 IPC 传递的参数里不能带函数（`An object could not be cloned`）：`hostkey.trust` 只能发纯字段。
- 上传泵会被 ack 事件重入：`pumpChunks` 需要重入保护；`upsertTransfer` 不带 `state` 时不能覆盖任务状态。
- ssh2 服务端 `pty-req` 的事件名是 `pty`，`signal` 事件发在 `session` 上而不是 `accept()` 返回的 channel 上；测试 SFTP 服务需把相对路径解析到会话家目录（OpenSSH 语义）。
- Git Bash 的 `~/.bashrc` 会覆盖 `PS1`，断言提示符时不要依赖自定义提示符。
