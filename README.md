# dsh-agent-picker

[中文](README.md) | [English](README.en.md) | [Русский](README.ru.md)

**Agent 模式选择器** —— 在 DSH（DeepSeek Harness）Web 界面的输入框右侧加一个控件，
像选推理档位那样选定一个**外部 Agent CLI**作为当前会话的默认执行体。

它把"有哪些外部 Agent、各自怎么启动"做成**数据**（`agents.json`），
所以加一个新 Agent **只需加一条数据，不必改代码**。

> **从旧版本升上来？** 先看 [CHANGELOG](./CHANGELOG.md) —— 0.5.0 的行为和 0.4.1
> 有明显区别（列表变成"你这台机器上装了什么"）。

## 语言

插件界面、Agent 介绍、工具说明和模型提示会跟随 DSH 界面的当前语言，立即切换，无需刷新页面。内置中文、英文、俄文三种语言；自定义名册里的原文不会被翻译。

---

## 它解决什么问题

DSH 本身能调用外部 CLI，但"调哪一个"通常要写死在配置里。这个插件把选择权交回给你：
输入框右边一个下拉，选谁，这个会话后续的消息就默认交给谁。名册驱动的设计意味着
**同一个插件能挂任意多个 Agent**，包括你自己写的。

## 安装

```bash
dsh plugin add dsh-agent-picker
```

装完重启 DSH。插件第一次启动会把自带的 `agents.json` 复制一份到
`$DSH_HOME/agent-picker.agents.json`（默认 `~/.dsh/`），**之后你改的是这一份**，
插件升级不会覆盖它。

## 名册：怎么加一个新 Agent

编辑 `$DSH_HOME/agent-picker.agents.json`，往 `agents` 数组里加一条：

| 字段 | 说明 |
|---|---|
| `id` | 唯一标识 |
| `name` | 显示名 |
| `tool` | DSH 里对应的工具名 |
| `bin` | 包装器文件名（用于"是否已安装"的探测） |
| `available` | 初始可用性建议；发现条目还需满足：可执行文件存在、有 `argv` 配方、所需环境变量齐全、无需额外服务 |
| `kind` | `task`=任务型（结果可概括）／`chat`=对话型（原样转述） |
| `expertise` | 菜单里显示的「擅长」一行 |
| `note` | 健康状态／接线说明 |
| `desc` | 展开后的详细能力介绍 |
| `launch` | **可选**。自带执行配方：`bin` / `argv` / `env` / `keepEnv` / `timeoutMs` / `graceMs` / `maxBytes`。写了它，本插件会注册 `tool`（如果未指定，则 `cli_<id>_direct`）；已存在的同名工具不会被覆盖 |
| `launch.keepEnv` | **可选**。要从父进程继承的环境变量名白名单（**名字里带 `KEY`/`TOKEN`/`SECRET`/`PASSWORD` 的变量默认会被剥离**，靠环境变量授权的 CLI 必须写在这里） |
| `keep` | **可选**。写 `true` 表示**永不自动清理**（见下面"旧版残留会自动清理"） |

改完**重启 DSH** 生效。

### 自动识别 `<名字>-dsh` 包装器（0.7.14 起）

托管/额外目录（`$DSH_AGENT_PICKER_CLI_DIR`、`~/.local/bin`、常见 npm 目录）里形如
`<名字>-dsh.cmd` / `<名字>-dsh.ps1` 的文件会被**自动识别成 Agent**，并按约定生成配方：

| 目录里有 | 生成的配方 |
|---|---|
| `<名字>-dsh.ps1`（**优先**） | `bin=powershell.exe`，`argv=[-NoProfile,-ExecutionPolicy,Bypass,-File,<路径>,{task},{permission}]` |
| 只有 `<名字>-dsh.cmd` | `bin` 用它，`argv=[{task}, {permission}]`（靠 `%*` 透传） |

> 为什么优先 `.ps1`：实测 `codex-dsh.cmd` 直接调用会挂 200 秒不返回，
> 而 `powershell -File codex-dsh.ps1` 6.4 秒正常 —— `.cmd` 那层 `%*` 转发
> 对含中文/空参数的调用不可靠。

所以往目录里丢一个 `foo-dsh.ps1`，**重启后菜单里就会出现 Foo**、可直接切换调用，
不必改名册。与内置条目重名时**内置优先**，不会重复添加；无关文件（`notes.txt` 等）不收。

### 旧版残留会自动清理（0.6.0 起）

插件只在你**没有**名册文件时才生成一份，存在就永不覆盖。但旧版本留下的名册里
常有一批指向别的机器路径的条目（比如 `*-dsh.ps1`）——它们在新机器上永远跑不起来，
却一直占着列表。所以每次启动会做一件事：

- 把名册里**能证明跑不起来**的条目删掉（判据：配方 `argv` 引用的脚本在本机不存在）
- **删之前完整备份**到 `<名册>.legacy-<时间戳>.bak`，想找回就改回文件名
- **没有 `launch` 的"借用型"条目绝不碰**（工具可能由别的插件提供）
- **一条都不用删时，文件一个字节都不动**
- 想保护某一条？在它里面加 `"keep": true`

### `launch.argv` 的路径规则（重要）

名册是**跨机器**的，所以**不要写死绝对路径**。`argv` 里写带支持扩展名
（`.ps1` / `.cmd` / `.bat` / `.exe` / `.sh`）的 wrapper 文件名即可，插件会在运行时按下面顺序解析：

```
codex-dsh.ps1            ->  <cliBinDir>/codex-dsh.ps1
{cliDir}/codex-dsh.ps1   ->  <cliBinDir>/codex-dsh.ps1
C:\some\where\x.ps1      ->  原样保留（你想钉死绝对路径时用）
```

`cliBinDir` 的取值：环境变量 **`DSH_AGENT_PICKER_CLI_DIR`** 优先，
否则默认 `~/dsh-clis/bin`（与 `dsh-sub-cli` 的约定一致）。

### 占位符

`argv` 里可用的占位符：`{task}`（任务正文）、`{permflags}`、`{permission}`、`{model}`、`{image}`。
`{model}` 和 `{image}` 只有在 `argv` 中存在对应标记时才会生效；内置配方目前不使用它们。

**`{permflags}` 是特殊的**：它会展开成**多个**参数，取值来自名册里的
`permFlags[<权限档>]`；没指定权限档时取 `defaultPermFlags`。
所以一条模板就能携带"权限档 → 这个 CLI 自己的 flag"的映射，调用方不必知道每个 CLI 的语法。

**`{image}` 只对命令行真的支持图片参数的 CLI 有意义**（例如 Codex 的 `-i/--image`）。
其余 CLI 就算它自己有读图能力，也**不是**靠这个占位符——那种情况请把图片路径写进任务正文，
让那个 Agent 用自己的读文件工具去读。

## 你需要自备什么

这个插件**只负责调度，不附带任何 Agent**。安装受支持/可识别的 CLI 后，它会被自动发现并列入列表；任意 CLI 需要名册或约定目录中的记录。

探测顺序：托管/额外目录（`~/dsh-clis/bin`，可用 `DSH_AGENT_PICKER_CLI_DIR` 覆盖，以及常见 npm/pipx 目录）
→ `PATH` → Codex 的深层安装目录。`*-dsh` 包装器只在托管/额外目录中扫描，
不在 `PATH` 或 Codex 深层安装目录中扫描。

**出厂名册是空的，这是有意的** —— 内置成员来自本机探测，用户条目来自名册/约定目录；
当前选中的条目即使 CLI 未找到也会保留显示。因此别人机器上的列表取决于他装了什么，
以及他的名册和当前选择。

## 各 Agent 的兼容性（实测声明）

内置识别 **31 个** Agent 名字。分两类：

- **11 个带启动配方** → 探测到并满足环境变量/服务前提后可直接调用
- **20 个只识别** → 探测到会出现在列表里（带名字和介绍），但需要你补一条启动配方才能真正调用

> 为什么不全给配方：启动参数写错比不写更糟 —— 那会变成"列表里能点，一点就报错"。
> 所以只有参数经过验证的才给配方，其余诚实标成"需配置"。

### ✅ 有启动配方（探测到并满足前提后调用）

| Agent | 启动参数 | 权限映射 | 参数验证 |
|---|---|---|---|
| **Aider** | `{permflags} --message {task}` | `--dry-run` / `--yes-always` | `--help` 复核 ✓ |
| **Qwen Code** | `-p {permflags} {task}` | `--approval-mode plan` / `yolo` | `--help` 复核 ✓ |
| **Gemini CLI** | `{permflags} {task}`（任务为位置参数） | `--approval-mode plan` / `yolo` | `--help` 复核 ✓ |
| **Goose** | `run -t {task}` | — | `--help` 复核 ✓ |
| **Hermes** | `-z {task}` | — | `--help` 复核 ✓ |
| **Codex** | `exec --skip-git-repo-check {permflags} {task}` | `-s read-only` / `workspace-write` / `danger-full-access` | 取自已跑通的包装脚本 |
| **Claude Code** | `-p {permflags} {task}` | `--permission-mode plan` / `acceptEdits` / `bypassPermissions` | 取自官方参数（未本机复核） |
| **Ollama** | `run qwen3:4b {task}` | — | 见下方条件 |
| **opencode** | `run {task}` | — | 官方文档给出 `run` 子命令；**未实机跑过** |
| **Cursor CLI** | `-p {permflags} --trust {task}` | `--mode plan` / `--force` | 官方 `--help` 实测记录 ✓ |
| **Kimi** | `-p {task}` | 非交互模式自带 auto 权限 | 官方文档 ✓ |

### 🔍 只识别、不给配方（会显示"已检测到，需配置启动方式"）

`GitHub Copilot CLI` · `Trae` · `Amp` · `Droid` · `Augment Code` ·
`OpenHands` · `Cline` · `Windsurf` · `Qoder` · `CodeBuddy` · `Grok CLI` ·
`CodeGeeX` · `Plandex` · `CodeBuff` · `gptme` · `Open Interpreter` ·
(`OpenClaw` · `Kilo Code` · `Crush` · `WorkBuddy`)

这些出现在列表里时是这样的：

```
○ GitHub Copilot CLI     已检测到，需配置启动方式
  自动发现（…\copilot.CMD）；识别到 CLI，但还没有启动配方
  ─────────────────────────────────────────────
  GitHub 官方的命令行 Copilot，和 GitHub 生态贴得最近。
  —— 用约定目录或名册补一条 launch 就能调用
```

### 怎么补一条配方（插件里有现成引导）

**不用翻这份文档** —— 在列表里点那一行的 **「怎么补？▼」**，会就地展开三步：

1. **查出它的参数** —— 命令里已经填好这个 CLI 的真实路径，一键复制：
   `"C:\...\copilot.CMD" --help`
2. **找“一次性执行”的标志** —— `--prompt` / `-p` / `exec` / `run` 这类
3. **存成约定目录里的文件** —— 路径和模板都由插件给出，`id` / 名字 / `bin` 已填好，
   你只改 `argv` 这一行，模板可一键复制：

```json
{
  "id": "copilot",
  "name": "GitHub Copilot CLI",
  "tool": "cli_copilot_direct",
  "kind": "task",
  "launch": { "bin": "C:\\你的路径\\copilot.CMD", "argv": ["-p", "{task}"] }
}
```

存好后**重启 DSH**，再点「＋ / 加入到可选列表」把它加入主列表。

> 引导是**纯提示**，不写盘、不拦截 —— 现在不想配也完全可以，那一行就安静待着。

### 关于探测名的取舍

探测名越短越容易**误报**（机器上有个同名的无关程序，就会被当成某个 agent）。
所以内置发现名有一条硬规则：**只接受至少 4 个字符的探测名** —— `amp` 是唯一例外，
因为它是 Sourcegraph 官方 CLI 名。`Pi`、`Roo Code` 这类既有条目因此被移除，
而不是靠猜名字去凑数量。

另外 **Crush 目前只识别、不给配方**：Charm 的仓库里有一个未关闭的 issue 在请求
“非交互批处理模式”（`charmbracelet/crush#1030`），说明 `crush run <任务>` 这条路
当时并不存在。猜一个不存在的子命令 = 用户点了必报错，所以宁可不给。

#### 查过、但没收进目录的（都有原因）

| 工具 | 为什么没加 |
|---|---|
| **iFlow CLI** | 官方文档写明 **2026-04-17 已停止服务**，并要求迁移到 Qoder |
| **通义灵码（Lingma）** | 已并入 **Qoder**，所以只留 `qoder` 一条，不重复 |
| **文心快码 / Zulu-CLI** | 只查到产品名，**没查到确切命令名**；写错等于死条目 |
| **ZCode** | 旧版本里有这一条，但探测名始终无法核实 —— 0.5.1 已移除 |

原则：**名字可以少，但不能猜**。少一个的代价是"没被发现"，写错一个的代价是
"列表里出现一条永远点不动的东西"。

### ⚠️ 需要额外条件

| Agent | 条件 |
|---|---|
| **Aider** | 需要 `OPENAI_API_KEY` / `OPENAI_API_BASE` |
| **Ollama** | 本机要有 ollama 服务在跑；配方里模型名写死为 `qwen3:4b`，装的是别的模型请改名册或约定目录 |
| **Gemini CLI** | 需要 `GEMINI_API_KEY`，还要协议翻译层（如 LiteLLM）把你的端点转成 Gemini 协议 |
| **Qwen Code** | 需要 `DEEPSEEK_API_KEY`（它自己读 `~/.qwen/.env`） |
| **Goose** | 需要 `GOOSE_PROVIDER` / `GOOSE_MODEL` / `OPENAI_API_KEY` / `OPENAI_HOST` |

> ⚠️ **上表里名字带 `KEY` 的变量，默认不会被传给子进程**（见下面"安全边界"一节）。
> 如果你就是靠环境变量给它授权，请在名册该条目里显式白名单：
>
> ```json
> "launch": {
>   "bin": "goose",
>   "argv": ["run", "-t", "{task}"],
>   "keepEnv": ["OPENAI_API_KEY", "OPENAI_HOST", "GOOSE_PROVIDER", "GOOSE_MODEL"]
> }
> ```
>
> 不写 `keepEnv` 也能用 —— 只要那个 CLI 自己把凭据存在配置文件里（Claude Code、Codex 桌面版都是这种）。

### 平台支持（诚实版）

| 平台 | 状态 |
|---|---|
| **Windows** | ✅ 作者日常在用；探测、权限映射、调用路径都实测过 |
| **macOS / Linux** | ⚠️ **代码按 POSIX 写，但没有真机跑过** |

macOS/Linux 上已经钉死的部分（有断言守着）：

- 命令在 PATH 上是**裸名**，不会去试 `.COM/.EXE/.BAT/.CMD`
  —— 这条曾经写错，会让非 Windows 的探测结果**恒为空**
- 绝对路径（如 `/usr/local/bin/claude`）原样作为 `argv[0]`，不会被拼到别的目录下
- 非 `.cmd/.bat` 的路径**不**走 `cmd.exe` 包装、**不**做 `^` 转义
- 任务正文原样到达（中文 / 空格 / 引号都不动）

还没验的部分：各 CLI 自己在 POSIX 上的行为。**如果你在 Mac/Linux 上试过，把结果
告诉我** —— 尤其是"探测到了但启动报错"这种，那是我最需要的信息。

### ❗ 已知陷阱：**探测到 ≠ 能调用**

别只看它出现在列表里就以为能用。三种典型情况：

1. **没配方的**（上面那 20 个）。列表里会明确写「已检测到，需配置启动方式」——
   它只是"我看到了你装了这个"，不是"我能用它"。
2. **悬空的 npm shim**（最常见）。用 `npm i -g` 装过某个 CLI、之后又把包删了，
   `claude.cmd` 这类 shim 会留下，但它指向的 `xxx.exe` 已经不在了。
   探测只检查 shim 文件存在 → 判定"已安装"；调用时子进程报 **"系统找不到指定的路径"**。
   → 处理：重装那个 CLI，或删掉残留 shim。
3. **缺凭据 / 缺服务**。这类成员在「可安装」区标「已安装，待配置」并写明缺什么。

**自查这个 shim 还活着吗**：

```powershell
Get-Content (Get-Command <cmd>).Source     # 查看 shim 内容，找到目标 exe，再检查该路径是否存在
```

## 参数与权限

工具参数里有一个可选的 `permission`，取值 `read-only` / `workspace-write` / `danger-full-access`。

**它会被翻译成每个 CLI 自己的参数**（见上表），不是本插件自己实施的控制：

- **不传时用默认档**（Codex 是 `workspace-write`，Aider/Qwen/Claude 是自动批准那一档）。
  这不是偏好问题：无头执行没有人去点「允许」，默认档必须是"不会卡在审批上"的那个，
  否则每次调用都会等到超时。
- 想精确控制就显式传 `permission`，或者写自己的名册配方（`permFlags`）。

## 参数约定

所有 Agent 工具的正文参数统一叫 **`prompt`**（配一个 3–5 词的 `description` 作标题；
`task` 是兼容别名）。新加 Agent 请沿用，别另起名字。

## 兼容性

当前版本未声明 `dsh.compatibility` 或 `engines.dsh`。它使用 `ctx.webServer`、
`ctx.systemPrompt`、`ctx.tools`、`ctx.subprocess`，并可选读取 `ctx.settings` 中的显式
`locale.preference`；客户端还需要 DSH 提供 `@deepseek-ai/dsh-client-locale`、
`@deepseek-ai/dsh-client-ui-conversation` 以及服务 `ctx.locale` / `ctx.slots`。

> 背景：DSH 0.1.7 移除了旧的 `settings.register()` / `installSection()` 入口。
> 本插件不调用这些 API；可选的 settings 集成只使用 `describe()` 和
> `settings/document-updated`。

## 选中执行体后，模型不能自己动手（0.7.13 起）

选的是**任务型**执行体时，插件会在工具闸门上把"自己动手"类工具拦下来：

```
pwsh / powershell / bash / sh / shell / zsh / cmd / terminal / run_command
write / edit / apply_patch / multiedit
```

**为什么必须拦**（真机教训）：不拦的话，宿主模型会直接用 `pwsh` 把活干完，
还会在回复里承认"这条是我自己跑的，没经过 X"——"默认执行体"就形同虚设。

被拦时模型收到的是一条明确的拒绝理由（点名当前执行体 + 应该调用哪个工具），
所以它会转向调用 CLI，而不是硬做。

只读工具（`read` / `grep` / `glob` / 图片读取）**不拦**：把任务描述写准确需要读上下文。
想自己动手就切到「不指定 Agent」，闸门随即放行。

## 安全声明（请务必读）

**这个插件的本质是：按你的配置，在本机启动外部程序并执行任务。**

它不是沙箱，也不是审核者。请清楚以下几点：

### 1. 它具备"在本机执行程序"的能力

被选为默认执行体后，插件会启动对应的 CLI 进程，并**继承你的用户权限**（能读写你能读写的文件）。
所以"把任务交给哪个 Agent"这件事，等同于"允许哪个程序在你这台机器上干活"。

### 2. 三条可能的滥用面

| 面 | 说明 |
|---|---|
| **名册文件** | `$DSH_HOME/agent-picker.agents.json` 里 `launch.bin` / `launch.argv` 写什么，插件就执行什么。**拿到该文件写权限的人，等于拿到本机执行权。** |
| **约定目录** | `$DSH_HOME/agent-picker.d/*.agent.json` 是**任何有写权限的程序都能丢文件进来**的落地目录。它带来的正是"装了就自动出现"的便利，也是它的风险面。 |
| **自动探测** | 插件会在 `cliBinDir`、常见 npm/pipx 目录、`PATH` 和 Codex 深层安装目录里找已知名字的命令（`codex` / `claude` / `aider` …）。**同目录下放一个同名恶意程序，就会被选中。** |

### 3. 插件做了什么缓解

- 启动子进程时**默认剥离敏感环境变量**：名字里含 `KEY` / `TOKEN` / `SECRET` / `PASSWORD` 一类
  以及所有 `DSH_*` 都不传（避免把会话身份交给外部进程）。例外可通过 `launch.keepEnv` 显式列出；
  `launch.env` 是受信任配置，会在过滤后直接加入，可包含上述变量。
- 每个 Agent 都有**超时上限**（默认 15 分钟，可按成员覆盖）与**每个输出流的上限**（默认 200,000 字节），
  防止一个挂住的子进程拖垮会话。
- 缺环境变量或需要常驻服务的 Agent，会标为"待配置"而**不是**静默执行。

### 4. 你的责任

- 用之前**看一眼** `agent-picker.agents.json` 和 `agent-picker.d/` 里到底有什么
- **只安装你信任的 Agent CLI**。插件不审核、不签名、也不沙箱化它们
- 不要把名册文件或约定目录**共享给不可信的人或程序**
- 若你在多用户机器上使用，注意 `$DSH_HOME` 的目录权限

> 一句话：**你交给它多少个 Agent，就等于打开了多少条本机执行通道。** 请按这个前提使用。

## 许可

MIT —— 见 [LICENSE](./LICENSE)。

Copyright (c) 2026 dsh-agent-picker contributors

你可以自由使用、修改、再分发（保留版权声明即可）。本插件**不附带任何 Agent**，
调度的是你自己安装的第三方 CLI，那些工具各自的许可与费用由你自行遵守。

## 开发

```bash
git clone https://github.com/Ok541151/cwk.git
cd cwk
```

```bash
npm run check:i18n
npm test
npm pack --dry-run
```

测试通过本地 loader 为 `@deepseek-ai/dsh-tools` 提供 stub，不要求链接宿主副本。

