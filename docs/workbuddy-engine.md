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
     - 只读方式：`--tools` / `--allowedTools` 只给 `Read,Glob,Grep`，能联网的方式（read / consult / plan / copy / ask，不含 finance / task-plan）再加 `WebSearch,WebFetch`；`--disallowedTools` 拦下 `Edit,Write,MultiEdit,NotebookEdit,Bash,PowerShell`；只读单可带 `--add-dir`（中控仓库根），finance / task-plan 不带。
     - 写代码（`mode: 'write'`）：`--permission-mode acceptEdits`，`--tools` 给 `Read,Glob,Grep,Edit,Write,MultiEdit`，拦下 `Bash,PowerShell,NotebookEdit`（测试由主控验收时跑，和 Claude 写单一致）。
     - 永远不加 `-y` / `--dangerously-skip-permissions`，不加 `--fallback-model`（不悄悄全放行、不悄悄换到别的可能收费的模型）。
     - `cfg.workbuddy.extraArgs` 走守卫：工具、权限、会话、设置、模型、服务 / 守护 / 沙箱类开关一律剔除并记进 `dropped`；`--max-turns` 这类普通选项保留。
   - `parseWorkbuddyStream(text)`：从 stream-json 里读出 `{ sessionId, model, reply, result, assistant, isError, errors, usage, usageRows, tools, toolErrors, rawLines }`。`reply` 优先用 `result.result`，没有就用最后一段助手正文；`isError` 看 `result.is_error`、`subtype` 以 `error` 开头或 `error` 行；`usage` 与中控 Claude 工单的用量字段同形（input 含缓存写入、cached 单独列、thinking 单列）；非 JSON 行收进 `rawLines`，不当中断。
   - `WORKBUDDY_LIMITS`：列出「在 CLI `--help` 里见过的参数」和「还没验证的东西」，别把未验证的当事实。
2. `lib/platform.mjs`：`prepareModelCall` 支持 `workbuddy`（和 `claude` 一样：Mac/Linux 下任务正文跟在 `-p` 后当参数；Windows 下走标准输入，避开 32767 字符命令行上限）。
3. `test/workbuddy-engine.test.mjs`：7 条离线测试（只读单 / 审查与出报表 / 写代码 / Windows stdin 与配置缺省 / extraArgs 守卫 / stream-json 解析 / 无 result 回退与错误判定）。不启动 `codebuddy`，不碰账号。

### 还没接的线（下一阶段，按顺序）

这些都还没改，所以现在 `zk` 的工单流水线还不会把活派给 WorkBuddy：

1. `lib/core.mjs`：`ENGINE_NAME` / `ENGINES` / `ID_PREFIX`（建议 `wb`）加 `workbuddy`；`validateOrder` 的失败接力顺序仍只认 Claude Code、Codex、Antigravity 三家（不能因为加了第四家就让老配置报错）；`config.workbuddy` 默认值（`command: "codebuddy"`、`model`、`maxTurns`、`extraArgs`）；`defaultModel` 增加 workbuddy 分支。
2. `lib/zk.mjs`：
   - `seatCommand` / `buildCommand` 加 `workbuddy` 分支，直接调 `buildWorkbuddyCommand`；
   - `runJob` 的 `logLine` 与收尾分支按 claude 同形解析（用 `parseWorkbuddyStream` 或把 `kind === 'workbuddy'` 并进 claude 分支），会话号写入 `job.session`，`--resume` 续接；
   - `dispatchedScoped`、`jobContext`、模型默认值、额度报错识别按 claude 同形；
   - 派活子命令：`zk workbuddy` 这个名字已经是手工交接，需要另起（比如 `zk workbuddy-code write|review|read|ask`）。
3. `lib/history.mjs`：`jobLogData` 的解析表里给 `workbuddy` 挂上和 claude 同形的解析；`lib/models.mjs` 的模型清单（`deepseek-v4.1-flash` 等 ASK 返回值）。
4. `lib/health.mjs`、`lib/setup.mjs`、`lib/pause.mjs`、`lib/relay.mjs`、`lib/usage.mjs`：CLI 是否安装 / 是否登录的检测、冷却与暂停循环、额度（CLI 没有公开额度查询的话就记 `unknown` / 无数据，不编造）。
5. 界面：`ENGINE_IDS`（team-switch / main-switch）、头像库、总览与历史页；以及 `test/wording.test.mjs`、`test/settings.test.mjs` 里和三家有关的断言。
6. 钩子（可选）：CodeBuddy CLI 的 hook 配置格式未在本机验证过；在验证前不靠钩子取状态，只用 stream-json 的运行记录。

## 登录后要验证的（都还没跑过真 CLI）

隔离审查里只跑过 `codebuddy --version` / `--help`（位置：`dot-projects\zhongkong-long-task-handoff-20261223\codebuddy-cli-audit-20261224\isolated-npm-2.191.6`），没登录、没调用模型。要接进中控之前，需要本人登录后逐条核对：

| 项 | 怎么验 | 现在状态 |
| --- | --- | --- |
| 登录态 | `codebuddy -p "只回复 ok"` 能正常返回 | 未验证 |
| `-p` 下只读工具是否可用 | 带 `--tools Read,Glob,Grep --allowedTools ...` 让它读一个小文件；被拦下说明需要别的授权写法 | 未验证（官方文档说没有 `-y` 时需授权的操作会被拦下） |
| `--settings {"disableAllHooks":true}` | 确认不报错且不触发 `~/.codebuddy/settings.json` 里的钩子 | 未验证 |
| stream-json 行形状 | 实跑一次，核对 `system/init`、`assistant`、`result`、`usage_update`、错误行的字段名和 `parseWorkbuddyStream` 一致 | 未验证（现在是照 `--help` 和官方文档写的） |
| 额度与计费 | 跑前跑后看积分变化；额度用尽时报什么错、`subtype` 是什么 | 未验证 |
| 模型名 | `--model deepseek-v4.1-flash` / `hy4` 等实际可用及倍率 | 未验证 |