# dbconsole 验证工装（harness）

不依赖 Mcode 宿主，直接验证 `dbconsole` 插件的真实链路：**面板（真实 `app.ts`）→ 真实 `worker.mjs` → 真实 SQLite 文件**。

| 脚本 | 作用 |
| --- | --- |
| `stage.cjs` | 用宿主仓库自带的 Sucrase 把 `app.ts` 转译成 `app.js`，连同 `panel.html` / `styles.css` 放到 `<BUILD>/staged` |
| `ui-main.cjs` | 用宿主仓库自带的 Electron 加载面板（`window.mcode` 由 preload 模拟，桥接到主进程里**真实的 worker**），准备两个都含 `users` / `orders` 表的 SQLite 库（`a.db` / `b.db`）并预先保存为「库A / 库B」两个连接，驱动 DOM 做端到端验证 |
| `ui-preload.cjs` | `window.mcode` 模拟层（与 `harness/sshconsole` 相同） |

## 运行

```bash
cd harness/dbconsole
node stage.cjs
env -u ELECTRON_RUN_AS_NODE "$DBC_HOST_REPO/apps/desktop/node_modules/electron/dist/electron.exe" ui-main.cjs
```

环境变量（均可省略）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DBC_BUILD_DIR` | `<tmpdir>/dbconsole-build` | 暂存目录（staged / sandbox / 日志 / 截图） |
| `DBC_HOST_REPO` | `D:/00-huangbh-project/my-claude-gui` | Mcode 宿主仓库，用于 Sucrase 与 Electron |
| `DBC_SUCRASE` | — | 直接指定 sucrase 包路径 |
| `DBC_ONLY` | `all` | `bug` = 只跑缺陷复现；`feat` = 只跑 1.5 功能；`shot` = 只截屏 |
| `DBC_TEST` | — | 只跑标题包含该字符串的场景（如 `DBC_TEST=F4`） |

退出码：全部通过为 `0`。窗口显示在屏幕外（`x:-4000`）。

## 覆盖范围

**缺陷复现（在 1.4.0 上失败、1.5.0 上通过）**

| 编号 | 缺陷 |
| --- | --- |
| B1 | 在库A 标签里写的 `INSERT`，点了库B 之后运行，写进了库B |
| B2 | 库A 的结果网格在切到库B 后仍可编辑，保存时 `UPDATE` 打到了库B 的同名表 |
| B3 | 冷启动打开面板，未经点击即处于「已连接」 |
| B3b | 切换其他宿主标签页或侧边栏 ↔ 主区互切（webview 重建）后，连接被断开或页面状态（SQL、结果、筛选条、单元格预览、树搜索/展开、表结构抽屉）丢失 |
| B4 | 断开后点「运行」静默重连 |
| B5 | 查询期间新开 / 切换标签，结果落到了别的标签 |
| B6 | 不同库的同名表复用同一个标签 |

**1.5 功能**：绑定显示与运行一致性（F1）、点数据源新开标签且不改写原标签（F2）、选择器改绑（F3）、断开后「连接并执行」（F4）、重开面板保留草稿但未连接（F5）、跨连接并行（F6）、同连接互斥（F7）、历史回填到原数据库（F8）、只读拦截 CTE 写语句（F9）、全部运行遇错即停（F10）、删除连接后标签解绑（F11）、AI 结果分标签且不抢焦点（F12）、AI 提案在指定库执行并按需连接（F13）、连接失效后提示而非静默重连（F14）、面板关闭释放会话而 AI 会话保留（F15）、帧心跳（F16）、侧栏布局（F17）、旧草稿迁移（F18）、写语句中途断线不自动重跑（F19）。

类型检查：`tsc --noEmit --skipLibCheck --target es2022 --lib es2022,dom,dom.iterable dbconsole/app.ts`（TypeScript 取宿主仓库 `node_modules/.pnpm/typescript@*`），应为 0 错误。

## 写工装时踩过的坑

- **worker 跑在 Electron 主进程，而 `node:sqlite` 是同步 API**：查询执行期间主进程被阻塞，`webContents.executeJavaScript` 会排到查询之后。要在查询执行途中操作界面（切标签、再点运行），必须在页面内用 `setTimeout` 驱动，不能由工装从主进程发点击。
- **「慢查询」要按机器校准**：固定迭代次数的递归 CTE 在快机器上不到 250 ms 就结束，竞态场景会假失败；工装先实测 100 万次迭代耗时，再反推到 ≥ 1.2 s。
- **场景隔离要同时清两处存储**：插件把宿主 KV 的读取镜像到 localStorage，并在 KV 键缺失时回退到该镜像——只清 KV 会被镜像写回，只清 localStorage 会被 KV 还原。并且要**先关旧画面再清**，否则旧画面关闭途中会把防抖的标签草稿再写一遍。
- **「侧栏布局」需要窄窗口**：插件按 `placement + 容器宽度` 决定布局，`placement: "sidebar"` 配 1500 px 宽仍然是宽版布局。
- Electron 会把 IPC handler 中被 reject 的 promise 打印成 `Error occurred in handler for 'mcode:req'`——那是场景故意制造的失败（如不存在的表），不是工装故障。
