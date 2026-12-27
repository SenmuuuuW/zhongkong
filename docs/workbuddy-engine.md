# WorkBuddy 作为中控引擎（WorkBuddy Code CLI 无头模式）

目标：让 WorkBuddy 和 Claude Code、Codex、Antigravity 一样，成为中控能自动派单、自动读结果和用量的引擎，而不是 `zk workbuddy` 那种人在 WorkBuddy 窗口里手工转接、只做记账的流程（那套仍在，见 `docs/workbuddy-manual-handoff.md`）。

## 为什么走 WorkBuddy Code CLI

中控接 Claude Code / Codex 靠的是「官方命令行 + stream-json 运行记录 + 钩子」，不操控 GUI，也不碰内部接口。WorkBuddy 桌面端没有命令行入口，也没有可用的钩子配置；腾讯官方对外的可编程入口是 **WorkBuddy Code CLI**：

- 命令 `codebuddy`（别名 `cbc`），npm 包 `@tencent-ai/codebuddy-code`；也支持原生二进制安装。
- 无头模式：`-p`（`--print`）+ `--output-format stream-json` + `--verbose`；`--resume <sessionId>` 续会话；`--model`、`--effort`、`--max-turns`、`--tools` / `--allowedTools` / `--disallowedTools`、`--permission-mode`、`--settings`、`--add-dir`、`--strict-mcp-config`、`--mcp-config`、`--append-system-prompt` 等。
- 官方定价页写明 WorkBuddy 与 WorkBuddy Code 同一账号积分共享。
- 文档：<https://www.workbuddy.cn/docs/cli/headless>、<https://www.workbuddy.cn/docs/cli/codebuddy-code>、<https://www.codebuddy.cn/docs/workbuddy/Pricing>、<https://www.tencentcloud.com/document/product/1316/84468>（Hooks 配置参考）。

中控这边的约束不变：只调用官方公开命令，不读 WorkBuddy 桌面端的本地数据库、cookies、内部 IPC。

## 这个分支写了什么

分支 `feat/workbuddy-code-cli-engine`（基于 `feat/workbuddy-manual-handoff-forkbase`）：

1. `lib/workbuddy-engine.mjs`：WorkBuddy 引擎的「参数怎么拼、运行记录怎么读」核心。
   - `buildWorkbuddyCommand(job, prompt, cfg, platform, { addDir })` → `{ cmd, args, stdin, cwd, dropped }`，和一个引擎的 `buildCommand` 分支同形。
     - 固定 `--output-format stream-json --verbose --strict-mcp-config`，默认带 `--settings {"disableAllHooks":true}`（后台派活不触发用户自己的钩子，和 `CLAUDE_NO_HOOKS` 一个意思，`cfg.workbuddy.disableHooks === false` 可关）。
     - 只读方式：`--tools` / `--allowedTools` 只给 `Read,Glob,Grep`，能联网的方式（read / consult / plan / copy / ask，不含 finance / task-plan）再加 `WebSearch,WebFetch`；`--disallowedTools` 拦下 `Edit,Write,MultiEdit,NotebookEdit,Bash,PowerShell`；**显式带 `--permission-mode default`**（2026-12-27 真 CLI 实测：不带时本机 `~/.codebuddy/settings.json` 里的 `permissions.defaultMode=bypassPermissions` 会生效，init 报 `bypassPermissions`；带上后 init 报 `default`，Read/Glob/Grep 照常可用）；只读单可带 `--add-dir`（中控仓库根），finance / task-plan 不带。
     - 写代码（`mode: 'write'`）：`--permission-mode acceptEdits`（真机 init 报 `acceptEdits`，Edit/Write 可落盘），`--tools` 给 `Read,Glob,Grep,Edit,Write,MultiEdit`，拦下 `Bash,PowerShell,NotebookEdit`（测试由主控验收时跑，和 Claude 写单一致）。
     - 永远不加 `-y` / `--dangerously-skip-permissions`，不加 `--fallback-model`（不悄悄全放行、不悄悄换到别的可能收费的模型）。
     - `cfg.workbuddy.extraArgs` 走守卫：工具、权限、会话、设置、模型、服务 / 守护 / 沙箱类开关一律剔除并记进 `dropped`；`--max-turns` 这类普通选项保留。
   - `parseWorkbuddyStream(text)`：从 stream-json 里读出 `{ sessionId, model, reply, result, assistant, isError, errors, usage, credits, usageRows, tools, toolErrors, rawLines }`。`reply` 优先用 `result.result`，没有就用最后一段助手正文；`isError` 看 `result.is_error`、`subtype` 以 `error` 开头或 `error` 行（真 CLI 出错也退出码 0，错误正文只在 `result.result`，会同时收进 `errors`）；`usage` 与中控 Claude 工单的用量字段同形（input 含缓存写入、cached 单独列、thinking 单列）；`credits` 取 `result._meta['codebuddy.ai/sessionCost'].total.credits`（真机 1 次简单调用是 0.48）；真实事件时间戳是 `__timestamp`（Claude 风格才是 `timestamp`），`system/usage_update` 的用量在 `_meta['codebuddy.ai/turnUsage'].delta.usage`，和同一消息 id 的 `assistant.message.usage` 去重只留一行；非 JSON 行收进 `rawLines`，不当中断。
   - `WORKBUDDY_LIMITS`：列出「在 CLI `--help` / 真跑里见过的参数」「2026-12-27 真机验证过的项」和「还没验证的东西」，别把未验证的当事实。
2. `lib/platform.mjs`：`prepareModelCall` 支持 `workbuddy`（和 `claude` 一样：Mac/Linux 下任务正文跟在 `-p` 后当参数；Windows 下走标准输入，避开 32767 字符命令行上限）。**Windows 命令解析**：`defaultWinCommandPaths` / `resolveCommand` 认 `codebuddy.cmd`、`cbc.cmd`，先查 `%APPDATA%\npm`，没有再用 `npm prefix -g`；`npmScript` / `resolveWinFile` 支持 npm 垫片指向的无扩展名 node 入口（`node_modules/@tencent-ai/codebuddy-code/bin/codebuddy`，首行 node shebang 校验；不是 node 脚本的拒绝执行）。Windows 上 Node 22 直接 `spawn('codebuddy')` 会 ENOENT、直接 `spawn('codebuddy.cmd')` 会 EINVAL，所以这一步是真机跑通 `zk wb …` 的必要条件。
3. `test/workbuddy-engine.test.mjs`：9 条离线测试（只读单 / 审查与出报表 / 写代码 / Windows stdin 与配置缺省 / extraArgs 守卫 / stream-json 解析 / 无 result 回退与错误判定 / 真实 CLI 行形状与 credits / 真实错误形状）。不启动 `codebuddy`，不碰账号。
4. 接入 `zk` 工单管线（第二轮）：
   - `lib/core.mjs`：`ENGINE_NAME` 加 `workbuddy: 'WorkBuddy'`，`ID_PREFIX` 加 `workbuddy: 'wb'`；`DEFAULT_CONFIG.workbuddy = { command: 'codebuddy', model: 'deepseek-v4.1-flash', maxTurns: null, extraArgs: [], disableHooks: true }`；`defaultSelfModel` 加 workbuddy；新单号 `wb-…`、任务标签「WorkBuddy 写代码」等按 `JOB_LABEL` 自动派生。失败接力顺序 `ENGINE_ORDER_LIST` 仍是 `claude / codex / gemini` 三家，老配置不受影响（第三轮已把 WorkBuddy 加进 `C.ENGINES`，可当职位引擎和项目经理）。
   - `lib/zk.mjs`：`seatCommand` 加 `workbuddy` 分支（所有方式都走 `buildWorkbuddyCommand`，只读单带 `--add-dir 中控仓库根`，写代码不带）；`runJob` 的运行记录解析与收尾按 Claude 同形处理（`system/init`、`assistant`、`result` 行，`--resume` 续接）；`RESUME_TOOL` 加 `workbuddy: 'zk wb'`；`defaultModel` 返回 `cfg.workbuddy.model`。
   - `lib/zk.mjs` 新增派活子命令（`zk workbuddy` 仍是手工交接，不冲突）：
     - `zk wb write <项目目录> "任务"`：派 WorkBuddy 写代码，在独立 git 工作树里改（和 Claude / Codex 写单同一边界：`acceptEdits`，拦下 `Bash,PowerShell,NotebookEdit`，不加 `--add-dir`）。
     - `zk wb review <项目目录> ["说明"]`：只读审查（`--base` / `--round` 同 `codex-worker review`，审查结果读回复里的 JSON 块）。
     - `zk wb read <目录> "任务"`：只读调研 / 核查，含 `WebSearch,WebFetch`。
     - `zk wb ask <目录> "问题"`：咨询 / 第二意见（只读，含网页工具）。
     - `zk wb resume <工单号> "追加要求"`：沿用会话号续接（`--resume <sessionId>`，第 3 次返工起仍需 `--force`）。
     - 选项：`--model`、`--effort minimal|low|medium|high|xhigh|max`、`--task`、`--take`、`--skill`；主控专用（`requireMain`）。
   - `lib/history.mjs`：`jobLogData` 解析表加 `workbuddy: parseClaudeJob`（stream-json 和 Claude 同形），用量页 / 历史步骤能读出模型、用量、工具步骤和报错。
   - `test/workbuddy-jobs.test.mjs`：5 条离线端到端测试（`zk wb read` 只读参数 / 结果 / 用量 / 历史；`zk wb ask` 网页工具 + `resume`；`zk wb write` 独立工作树 + `acceptEdits`；把大贤者换成 WorkBuddy 后 `zk role` 派活走 WorkBuddy；`extraArgs` 守卫）；`test/fixture.mjs` 与 `test/auto-project.test.mjs` 的 lib 复制清单加上 `lib/workbuddy-engine.mjs`。
5. 当职位引擎 / 换项目经理 / 界面（第三轮）：
   - `lib/core.mjs`：`C.ENGINES.workbuddy` 加入角色引擎表（工作方式含 `self` 与全部外派方式）；`IMAGE_FAMILY.workbuddy = 'claude'`（工牌头像暂用 Claude 家族的图）；角色的「额度快用完时交给谁」允许 workbuddy。
   - `lib/zk.mjs`：`zk role <职位名> <目录> "任务" [--engine workbuddy]`、`zk role set <职位名> workbuddy [--mode …]`、`zk main workbuddy` 都可用；新单号 `wb-…`。
   - `lib/team-switch.mjs`：`ENGINE_IDS` 加 `workbuddy`（可停用 / 启用、可给职位换人）；`defaultAssign('workbuddy', mode)` 用 `cfg.workbuddy.model`；自动换人顺序把 workbuddy 排最后（不主动往它身上自动换，用户点名才用）；思考强度对它保留（CLI 支持 `--effort`）。停用 WorkBuddy 时没有默认职位受影响；四家全停才报「至少要留一家工具开着」。
   - `lib/main-switch.mjs`：`zk main workbuddy` / 页面换项目经理到 WorkBuddy——self 职位一起换成 WorkBuddy、外派不动、换回还原，停用/启用、接管说明都同别家；`openMain('workbuddy')` 不猜桌面端协议，返回 `ok:false, how:'manual'` 和第一句，界面提示手动打开 WorkBuddy 桌面端并复制第一句。`mainState` 空档排序把 workbuddy 排最后（不推荐往它换）。
   - `lib/setup.mjs`：WorkBuddy 安装检查只跑 `codebuddy --version`：不在 PATH → `missing`（修复命令 `npm install -g @tencent-ai/codebuddy-code`）；在 → `unknown`（**没有已核实的登录探测命令，不冒充已登录**）。`unknown` 视为可用：不自动停用、装好后自动解除自动停用、作为项目经理时引导第 1 步不拦、不触发十分钟重查。
   - `lib/health.mjs`、`lib/pause.mjs`、`lib/relay.mjs`：引擎清单加 workbuddy；额度巡检因读不到它的额度数据自动跳过；顶班能手动选它；`substituteModel('workbuddy')` 用配置模型。
   - `lib/models.mjs`：`/api/models` 的 `engines.workbuddy` 只列配置里的默认模型（`detected:false, fixed:true`，不编其它型号）。
   - 前端：`app.js` 引擎名 / 颜色 / 用量卡片（WorkBuddy 卡片只显示停用与在忙，写明「命令行不提供额度查询」）、`main-switch.js` 与 `team-switch.js` 的引擎清单、`roles.js` 的兜底模型、`history.js` 筛选（跟着引擎名走）、`style.css` 增加 `--workbuddy` 配色。
   - 测试：`test/setup.test.mjs`（WorkBuddy 假命令装好、其余三家断言照旧）、`test/team-switch.test.mjs`（四家全停才算停完；WorkBuddy 换职位 need-mode / 默认模型 / 命令行）、`test/main-switch.test.mjs`（换到 WorkBuddy、还原、手动打开兜底）、`test/workbuddy-jobs.test.mjs`（职位派活）。

### 还没接的线 / 已知限制

1. 自动失败接力（`failover.order` / `writeOrder`）仍是 `claude / codex / gemini` 三家各一次：WorkBuddy 不会被自动接力或自动顶班选中，只能用户点名（`zk cover … workbuddy`、换职位、换项目经理）。
2. 额度：读不到 WorkBuddy 额度，不参与「额度快用完」暂停、预警和项目经理推荐；用量页「额度」卡片对它是空的并写明原因。
3. 安装检查查不到登录态：`unknown` 只代表命令在；真实是否已登录、积分够不够要跑一单才知道。
4. 钩子（可选）：CodeBuddy CLI 的 hook 配置格式未在本机验证过；在验证前不靠钩子取状态，只用 stream-json 的运行记录。
5. 界面没有 WorkBuddy 专属工牌头像（暂借 Claude 家族图）；左侧栏的额度小点仍是三家（`lib/sidebar.mjs` 的 `QUOTA_ENGINES`），不显示 WorkBuddy 的「已停用」小点；`onboarding.js` 问「你还用哪些工具」仍只列三家。

## 真机验证记录（2026-12-27，DESKTOP-FEHB038，codebuddy 2.191.6）

- 安装：`npm install -g @tencent-ai/codebuddy-code@2.191.6`（分别装进用户 npm 全局 `%APPDATA%\npm` 和当前 Node 环境）。
- 登录：本机无 TTY 时用官方 `codebuddy --serve` 起 Web UI（`http://127.0.0.1:<port>/?password=…`），页面里点「国内站点登录」→ 浏览器打开 `https://www.codebuddy.cn/login/?platform=CLI&…` → 手机验证码登录；登录成功后 `~/.codebuddy` 写入官方凭据，后续无头 `-p` 直接可用。注意 `~/.codebuddy/models.json` 里已有自定义模型 `deepseek-flash`（apiKey 字面 `${DEEPSEEK_API_KEY}`）会让不带 `--model` 的调用 401；中控始终显式传 `--model deepseek-v4.1-flash`，不受影响。

| 项 | 实测结果 |
| --- | --- |
| 登录态 | 通过：官方账号登录后 `-p "只回复 ok" --output-format stream-json …` 返回 ok，init 里 `apiKeySource=copilot.tencent.com`，退出码 0，stderr 无报错 |
| 只读工具与权限 | 通过：`--tools Read,Glob,Grep --allowedTools … --disallowedTools … --permission-mode default` 下 Glob/Read 正常；模型只看到允许的工具，要求用 Bash/Write 时回复没有这两个工具、未创建文件。**修正**：必须显式 `--permission-mode default` 压过 `~/.codebuddy/settings.json` 的 `permissions.defaultMode=bypassPermissions`（不带时 init 报 `bypassPermissions`） |
| 写单 acceptEdits | 通过：`--permission-mode acceptEdits` 下 Write 创建 `hello.txt`、Read 读回成功（init 报 `acceptEdits`）；Bash/PowerShell/NotebookEdit 不在可用工具里 |
| `--add-dir` | 通过：只读单 `--add-dir` 指向仓库外目录时可 Read 该目录文件 |
| `--effort` | 通过：`--effort low` 正常跑完；帮助列出 `minimal, low, medium, high, xhigh, max`，与 `WORKBUDDY_EFFORTS` 一致 |
| `--resume` | 通过：续接同一 `session_id`，且模型记得上一轮内容（答出 `ok`） |
| `--settings {"disableAllHooks":true}` | 通过：CLI 不报错；主包里确认识别 `disableAllHooks` 设置项；输出里未出现用户 hooks 的内容 |
| stream-json 字段 | 通过（据此校正了 parser）：事件有 `system/init`、`system/status`、`system/usage_update`、`assistant`、`user`、`result`；真实时间戳叫 `__timestamp`；`usage_update` 没有顶层 `usage`，用量在 `_meta['codebuddy.ai/turnUsage'].delta.usage`（同一消息 id 的 `assistant.message.usage` 是同一份数字，已去重）；`result.usage` 是总量；`result._meta['codebuddy.ai/sessionCost'].total.credits` 是本单积分消耗（只回复 ok 这一次 0.48） |
| 失败形态 | 部分验证：不存在的模型 `--model not-a-model` 时 CLI **仍退出码 0**，`result.subtype=error_during_execution`、`is_error=true`，错误正文只在 `result.result`（`400 model [not-a-model] service info not found`）；parser 已把错误正文收进 `errors`。额度用完 / 限流的报错文案未验证 |
| Windows 命令解析 | 通过：Node 22 直接 `spawn('codebuddy')` 报 ENOENT、`spawn('codebuddy.cmd')` 报 EINVAL；`platform.mjs` 已改为解析 npm 的 `codebuddy.cmd` → `node` + 无扩展名入口 `bin/codebuddy`（校验 node shebang），`%APPDATA%\npm` 找不到回退 `npm prefix -g` |
| 中控真实端到端 | 通过（中控临时副本 + 真实账号）：`zk wb read` → done，结果 `REAL_READ_OK`，model `deepseek-v4.1-flash`，用量 input 16493 / cached 384 / output 5，warnings 空；`zk wb resume` 同一 `session_id` 答出 `REAL_READ_OK`；`zk wb write` 在隔离工作树创建 `wb-real.txt`（内容 `REAL_WRITE_OK`），主目录没有该文件，changes 列出 `?? wb-real.txt`，结果「已写入」 |

仍未验证、不声称的：

- 额度用尽 / 限流时的报错文案与 `subtype`；CLI 没有已核实的积分余额查询接口（所以界面仍不显示 WorkBuddy 额度）。
- 官方登录状态查询命令（`--help` 里没有；`--serve` 登录页能确认登录成功，但无头探测未找到），`zk setup --check` 仍把已安装的 WorkBuddy 记为 `unknown`，只能跑一单确认。
- hooks 回调格式（后台派活默认禁用 hooks，不靠钩子取状态）。