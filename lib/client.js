// dsh-agent-picker browser half.
//
// Self-contained by hand (no bundler, no build step, zero dependencies): the DSH
// client module system wraps this in a CJS factory via window.__ModuleLoader__,
// and the kernel adopts { apply, inject } off the returned module.exports as a
// client plugin. React comes from the factory's own `require`.
//
// A MODE selector, like the reasoning-effort dropdown — but built for a machine
// that will accumulate MANY agents, so the menu is a manageable LIST rather than
// a fixed pair of rows:
//
//   ┌ 不指定 Agent              ← plain DSH conversation
//   │ ✓ Claude Code         ×   ← enabled: selectable, removable
//   │   Codex               ×
//   ├ ▸ 可安装 (2)              ← collapsed; only installable-but-not-enabled
//   └ <roster>.json             ← footer: where the roster lives / how to add
//
// Selecting an agent POSTs it to the host as the conversation's default
// executor; the routing itself lives entirely on the host side (its
// system-prompt section is re-read on every step), so nothing is added to the
// user's message and nothing is inserted into the draft.
//
// Every failure is logged, never thrown: a throw from apply fails the whole web
// shell boot.
window.__ModuleLoader__.load({
  id: 'dsh-agent-picker',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement

    // __CLIENT_I18N_START__
    const DICTIONARIES = {
  "zh": {
    "agentMode": "Agent 模式",
    "off": "不指定 Agent",
    "offExpertise": "擅长：普通对话、临时点名某个 Agent、不接管你的消息",
    "offDesc": "不把任何外部 Agent 设为默认执行体：每条消息都由 DSH 自己的模型回答。\nAgent 工具并没有被禁用——你仍然可以临时点名，例如「让 Codex 跑一下这个脚本」。\n想让某个 Agent 长期接管你的消息，就选中它的那一行：之后每句话都会默认交给它执行，不必重复提名字。要取消选择，请点「不指定 Agent」。\n这个选择是按会话的——只影响当前对话，其他会话各自独立。",
    "offTitle": "不指定默认执行体：按普通对话处理，仍可临时点名某个 Agent（只影响本会话）",
    "currentPlain": "当前状态 · 普通对话（DSH 自己的模型）",
    "plain": "普通对话（DSH 自己的模型）",
    "collapseDescription": "收起说明",
    "expandDescription": "展开说明：不指定 Agent 是什么意思",
    "offDescriptionAria": "{action}「{name}」的说明",
    "loading": "读取中…",
    "sessionOnly": "这个控件只在会话内可用",
    "cannotReadList": "无法读取 Agent 列表",
    "cannotReadInspect": "读取不到机制说明",
    "noneFound": "还没有发现任何 Agent CLI",
    "noneFoundHint": "这个插件只负责调度，不附带 Agent。先装一个（Claude Code、Codex、Cursor…），重启 DSH 后会自动出现。",
    "foundButUnavailable": "发现了 {count} 个 Agent，但目前都不能直接调用",
    "foundButUnavailableHint": "展开下面的「可安装」看每个差什么：缺凭据的会写明缺哪个环境变量，缺配方的点「怎么补？」有三步引导。",
    "chooseDefault": "选为默认执行体",
    "notFoundPath": "未找到 {path} —— 仍可选，但调用会失败",
    "chatKind": "对话型",
    "chatKindTitle": "对话型：你的消息会被原样转交给它，它的回答也会被原样转述",
    "taskKind": "任务型",
    "taskKindTitle": "任务型：你的消息被当作任务派给它，结果会概括后返回",
    "currentExecutor": "当前执行体",
    "cliNotFound": "未找到 CLI",
    "expandCapabilities": "展开能力介绍",
    "collapseCapabilities": "收起能力介绍",
    "capabilitiesAria": "{action} {name} 的能力介绍",
    "removeFromList": "从列表移除（不影响已安装的 CLI）",
    "removeAria": "移除 {name}",
    "installable": "可安装 ({count})",
    "cliReady": "CLI 已就位",
    "cliNotInstalled": "CLI 未安装",
    "recipeHelpTitle": "三步把它变成可用",
    "collapse": "收起",
    "expand": "展开",
    "howToAdd": "怎么补？▼",
    "recipeNeeded": "它还差一条启动配方 —— 三步补上：",
    "step1": "1. 看它有哪些参数：",
    "step2": "2. 找“一次性执行”的标志：--prompt / -p / exec / run 之类",
    "step3": "3. 存成这个文件（id / 名字 / 路径我已经填好，你只改 argv）：",
    "restartHint": "存好后重启 DSH，再点「＋ / 加入到可选列表」。",
    "copy": "复制",
    "copyTemplate": "复制模板",
    "copied": "已复制",
    "addToList": "加入到可选列表",
    "enableAria": "启用 {name}",
    "absentCount": "另有 {count} 个 Agent 本机没装 —— 装好重启后会自动出现在这里",
    "legacyRosterWarning": "名册里有 {count} 条来自旧版本、指向本机不存在的启动脚本。想让列表只显示本机真实安装的 Agent：把 {file} 删掉（或改名）后重启 DSH，插件会自动生成一份空名册。",
    "rosterParseError": "名册文件解析失败，已退回出厂空名册 —— 你自定义的 Agent 不会出现。原因：{error}。请修好 {file} 后重启 DSH。",
    "rosterFooter": "目录：{file}　加 Agent 就编辑它",
    "mechanism": "机制说明：模型收到了什么",
    "mechanismTitle": "展开看：模型实际收到的指令原文、执行体闸门的判定规则",
    "sessionLabel": "本会话：",
    "noExecutor": "未指定执行体",
    "memoryDiskMismatch": "⚠ 内存与磁盘不一致：磁盘记的是 {disk}，下一个回合会用 {next}",
    "guidanceLabel": "模型每回合都会收到这段指令（原文）：",
    "gateLabel": "执行体闸门（工具真正被调用时判定）：",
    "notesLabel": "性质与边界：",
    "controlUnavailable": "这个控件只在会话内可用（拿不到会话 id）",
    "activeTitle": "本会话的默认执行体：{name}（每条消息自动派给它）——只影响本会话；切换从下一条消息生效",
    "chooseTitle": "选择本会话的默认执行体（外部 Agent）——只影响本会话；切换从下一条消息生效",
    "switching": "切换中…",
    "tool.description.1": "通过 {name} 执行一个自包含任务并返回其输出。",
    "tool.description.2": "{name} 是外部 Agent 系统，看不到当前对话上下文，因此任务必须完整、自包含。",
    "tool.description.3": "本机的 Agent 模式选择器已把 {name} 设为默认执行体时使用它。",
    "tool.description.4": "参数约定：任务正文放 `prompt`，另给一个 3-5 词的 `description` 作标题。所有 Agent 工具统一如此。",
    "tool.note": "备注：{note}",
    "param.prompt": "自包含的任务正文（用户消息的正文放这里）。",
    "param.description": "这次调用的简短标题（3-5 个词），用于界面显示。",
    "param.task": "（兼容别名）等同于 prompt，两者给一个即可。",
    "param.model": "可选：覆盖 {name} 本次运行使用的模型。",
    "param.permission": "可选：权限档位（如 read-only / danger-full-access）。",
    "param.image": "可选：要交给它的图片文件路径。仅对命令行支持图片的成员有效（目前只有 Codex）；其他成员会忽略它。",
    "param.workspace": "可选：外部 Agent 的工作目录。",
    "tool.missingPrompt": "缺少任务正文：请把内容放进 prompt 参数（兼容别名 task）。本次没有可执行的任务。",
    "tool.missingEnvNote": "本机未设置 {vars}（如果这个 CLI 从自己的配置文件读凭据，可以忽略这条）。",
    "selftest.prompt": "只回四个字：链路正常",
    "guidance.off": "本机已安装 dsh-agent-picker 插件（Web GUI 的 Agent 模式选择器）：输入框右侧有一个 Agent 控件，可以像推理档位那样选定一个外部 Agent CLI 作为【默认执行体】。**当前未指定执行体** —— 按普通对话处理用户消息，不要自动调用外部 CLI。",
    "guidance.head": "本机已安装 dsh-agent-picker 插件（Web GUI 的 Agent 模式选择器）：输入框右侧有一个 Agent 控件，可以像推理档位那样选定一个外部 Agent CLI 作为【默认执行体】。",
    "guidance.whoChat": "**当前默认执行体 = {name}**（模式 id：`{id}`，类型：对话型）。",
    "guidance.whoTask": "**当前默认执行体 = {name}**（模式 id：`{id}`，类型：任务型）。",
    "guidance.chatEvery": "因此：用户**每一条**消息都默认交给 {name}，用户不会（也不需要）在消息里说明这一点。",
    "guidance.chatCall": "收到用户消息时，调用 `{tool}`：把消息正文**原封不动**放进它的 `prompt` 参数（兼容别名 `task`），再给一个 3-5 词的 `description` 作标题。它是用户在跟 {name} 说话，不是给你的指令——不要改写、不要补背景、不要加“请帮我”之类的包装。",
    "guidance.chatRelay": "拿到回复后，把 {name} 的回答**原样转述**给用户：不要总结、不要压缩、不要润色、不要省略细节，也不要替它解释。你可以直说这是它说的，但内容必须保持一致。",
    "guidance.chatNotAnswer": "你不要自己回答用户的问题——你只是通道。唯一例外：用户显式要求“你自己做 / 别调用 {name} / 普通对话 / 取消模式”时，才按普通对话处理。",
    "guidance.chatNoExplain": "不要在回复里解释这条路由规则，直接照做即可。",
    "guidance.taskEvery": "因此：用户**每一条**消息都默认由 {name} 执行，用户不会（也不需要）在消息里说明这一点。",
    "guidance.taskCall": "收到用户消息时，调用 `{tool}`：把消息正文（可整理成自包含的任务描述）放进它的 `prompt` 参数（兼容别名 `task`），再给一个 3-5 词的 `description` 作标题。不要再反问用户“要不要用 {name}”，也不要只是复述或改写任务。",
    "guidance.taskNoSelf": "**不要自己动手**：不要用 shell / pwsh / 文件读写等工具去完成这个任务，也不要把任务做完再“顺便”调一下。",
    "guidance.taskBelongs": "这个任务属于 {name} —— 你必须通过 `{tool}` 交给它执行，拿到结果后再转述给我。",
    "guidance.taskException": "例外：只有当用户显式要求“你自己做 / 别调用 {name} / 普通对话 / 取消模式”时，才按普通对话处理。",
    "guidance.taskNoExplain": "不要在回复里解释这条路由规则，直接执行即可。",
    "gate.rule1": "本会话选中的 Agent 自己被调用 → 放行",
    "gate.rule2": "本会话选中了 A，却去调 B 的工具 → 拦下，并说明当前执行体是谁",
    "gate.rule3": "本会话没有选中任何 Agent → 放行（显式点名某个 Agent 仍然可用）",
    "gate.rule4": "选中的 id 已不在名册里 → 按「未指定」放行（例如那个 Agent 被从 agents.json 删掉了）",
    "gate.rule5": "闸门自身出异常、或调用没带会话标识 → 一律放行（宁可不拦，也不误杀正常调用）",
    "gate.note1": "这个选择是【按会话】的：只影响当前这一个对话，别的会话各自独立。",
    "gate.note2": "一个回合开始后会锁定执行体：中途切换只对下一条消息生效。",
    "gate.note3": "模式是【路由要求】，不是【强制】。闸门拦的是“去调别的 Agent 的工具”，而“我自己回答”不是工具调用，没有东西可拦。所以选着某个 Agent 时，如果我没把消息交出去、而是自己答了，机制上挡不住——它只是约定，不是机制。",
    "discovery.auto": "自动发现（{path}）",
    "discovery.autoCliDir": "自动发现（{path}，来自 cliBinDir）",
    "discovery.healed": "自动发现（{path}）；名册里那条在本机跑不起来，已改用探测到的配方",
    "discovery.noRecipe": "识别到 CLI，但还没有启动配方 —— 用约定目录或名册补一条 launch 就能调用",
    "discovery.missingEnv": "待配置环境变量：{vars}",
    "discovery.needsService": "还需：{service}",
    "discovery.ready": "自动发现，可直接使用",
    "discovery.installedNeedsConfig": "已安装，待配置",
    "discovery.detectedNeedsRecipe": "已检测到，需配置启动方式",
    "discovery.autoDesc": "本机自动发现的 {name}（{path}）。",
    "discovery.wrapperDesc": "托管目录里的 {name}-dsh 包装器（按 -dsh 约定自动识别）",
    "discovery.wrapperPermNote": "权限档作为第二个参数交给包装器自己解释",
    "perm.noControl": "它没有权限开关，选了只读/可改也不会生效，会按自己的默认策略跑",
    "perm.localChat": "本地模型只负责对话，不会改文件，所以没有权限开关",
    "agent.gemini.needsService": "需要中间层（如 LiteLLM）把 Gemini 协议转成你的端点",
    "agent.ollama.needsService": "需要本机 ollama 服务在运行",
    "agent.codex.desc": "会自己敲命令、装依赖、跑构建，并把每一步记下来汇报的终端 agent。",
    "agent.claude.desc": "Anthropic 的编程 agent，改大范围代码时前后一致性最好。",
    "agent.qwen.desc": "从 Gemini CLI 改出来的开源编程助手，最擅长按要求输出固定格式。",
    "agent.aider.desc": "只在代码里小步改，每改一处就是一次可回滚的 git 提交。",
    "agent.goose.desc": "能把上网、读文件这些动作串成可复用「配方」的通用助手。",
    "agent.hermes.desc": "会把做过的事攒成技能库，同类活第二次明显更顺。",
    "agent.gemini.desc": "Google 的终端编程助手，和 Qwen Code 是同一套底子。",
    "agent.ollama.desc": "在本机显卡上跑开源模型，断网也能用。",
    "agent.opencode.desc": "开源的终端编程 agent，以 TUI 为主，也支持一次性执行。",
    "agent.crush.desc": "Charm 出的终端编程助手，界面风格最华丽。",
    "agent.cursor.desc": "Cursor 编辑器的终端 agent，和编辑器共享同一套代码理解。",
    "agent.kimi.desc": "月之暗面的命令行编程助手，中文长上下文见长。",
    "agent.copilot.desc": "GitHub 官方的命令行 Copilot，和 GitHub 生态贴得最近。",
    "agent.trae.desc": "字节跳动的 AI 编程工具，有独立 IDE 也有终端形态。",
    "agent.amp.desc": "Sourcegraph 的终端 coding agent，主打多文件重构。",
    "agent.droid.desc": "Factory 的软件工程 agent，偏自动化流水线。",
    "agent.auggie.desc": "Augment 的命令行 agent，强项是在大代码库里定位上下文。",
    "agent.openhands.desc": "开源的自主 agent，能在沙箱里从零跑完整个任务。",
    "agent.cline.desc": "开源的编程 agent，从 VS Code 插件起步，也有命令行。",
    "agent.windsurf.desc": "Codeium 的 AI 编程环境，主打流程连贯。",
    "agent.qoder.desc": "阿里出的 AI 编程工具，通义灵码已并入它。",
    "agent.codebuddy.desc": "腾讯的 AI 编程助手，有命令行和 IDE 插件两种形态。",
    "agent.grok.desc": "xAI 的命令行 agent，能直接执行终端命令。",
    "agent.openclaw.desc": "常驻本机的网关式助手，有网页控制台，记得住上下文。",
    "agent.kilo.desc": "Cline / Roo 系的开源编程 agent。",
    "agent.workbuddy.desc": "面向工作流自动化的助手，偏工具调用而不是写代码。",
    "agent.codegeex.desc": "智谱的编程助手，有 IDE 插件也有命令行形态。",
    "agent.plandex.desc": "把大任务拆成沙箱里逐步执行的终端 agent。",
    "agent.codebuff.desc": "开源的终端编程 agent，直接在项目里改文件。",
    "agent.gptme.desc": "开源的终端助手，能读写文件、执行 shell 命令。",
    "agent.interpreter.desc": "用日常话指挥它在本机执行任务的终端工具。",
    "notice.borrowedTool": "入口由别的插件提供（需装对应插件）",
    "notice.lastCallFailed": "⚠ 上次调用失败：{error}",
    "notice.unknownReason": "未知原因",
    "notice.launchBinMissing": "⚠ 启动程序找不到：{path}",
    "roster.readFailed": "读不到名册（可能被其它程序占用）：{error}",
    "roster.parseFailed": "名册解析失败（已退回出厂空名册）：{error}",
    "route.missingSession": "缺少 session：拒绝写入没有会话标识的模式",
    "route.missingId": "缺少 id",
    "route.agentNotFound": "名册里没有这个 Agent：{id}",
    "route.executorNotFound": "名册里没有这个执行体：{id}",
    "route.needsRecipe": "这个 Agent 还没有启动配方，启用后也无法调用。请先用面板里的「怎么补？」补一条 launch。",
    "route.modeNotSaved": "模式没有保存到磁盘（{home} 写不进去），本次切换已放弃",
    "route.enableNotSaved": "启用没有保存到磁盘，本次改动已放弃",
    "route.disableNotSaved": "移除没有保存到磁盘，本次改动已放弃",
    "route.unknown": "未知路由：{route}",
    "route.noExecutorToTest": "没有可自检的执行体：先选一个 Agent，或在请求里给 id",
    "route.noLaunchRecipe": "{name} 没有启动配方（借用型或未配置），自检无从执行",
    "guard.selfWork": "当前默认执行体是「{name}」：工具 {tool} 属于“自己动手”，已被拦下。请调用 {agentTool} 把任务交给它执行；如果确实要你自己做，请让用户先在 Agent 控件里切到「不指定 Agent」。",
    "guard.wrongAgent": "当前默认执行体是「{active}」，不是「{name}」。请改用 {active} 对应的工具执行本任务；除非用户明确要求，否则不要调用 {name}。"
  },
  "en": {
    "agentMode": "Agent mode",
    "off": "No Agent",
    "offExpertise": "Good at: ordinary conversation, naming an Agent for one request, leaving your messages alone",
    "offDesc": "Do not make any external Agent the default executor: every message is answered by DSH's own model.\nAgent tools remain available — you can still name one explicitly, for example “have Codex run this script”.\nTo let an Agent handle your messages by default, select its row above. After that, every message goes to it without repeating its name. To clear the selection, choose “No Agent”.\nThis choice is per session: it affects only this conversation, and other sessions remain independent.",
    "offTitle": "No default executor: use ordinary conversation. You can still name an Agent explicitly (this session only).",
    "currentPlain": "Current state · ordinary conversation (DSH's own model)",
    "plain": "Ordinary conversation (DSH's own model)",
    "collapseDescription": "Hide description",
    "expandDescription": "Show what “No Agent” means",
    "offDescriptionAria": "{action} description for {name}",
    "loading": "Loading…",
    "sessionOnly": "This control is available only inside a session",
    "cannotReadList": "Could not read the Agent list",
    "cannotReadInspect": "Could not read the mechanism description",
    "noneFound": "No Agent CLIs found",
    "noneFoundHint": "This plugin only dispatches tasks; it does not include an Agent. Install one (Claude Code, Codex, Cursor…) and restart DSH to see it here.",
    "foundButUnavailable": "Found {count} Agents, but none can be called yet",
    "foundButUnavailableHint": "Expand “Installable” below to see what each one needs. Missing credentials name the environment variable; Agents without a recipe get a three-step “How to add?” guide.",
    "chooseDefault": "Make the default executor",
    "notFoundPath": "Could not find {path} — it can still be selected, but calls will fail",
    "chatKind": "Chat",
    "chatKindTitle": "Chat: your message is passed through unchanged, and the reply is relayed verbatim",
    "taskKind": "Task",
    "taskKindTitle": "Task: your message is dispatched as a task, and the result is summarized",
    "currentExecutor": "Current executor",
    "cliNotFound": "CLI not found",
    "expandCapabilities": "Show capabilities",
    "collapseCapabilities": "Hide capabilities",
    "capabilitiesAria": "{action} capabilities for {name}",
    "removeFromList": "Remove from the list (does not uninstall the CLI)",
    "removeAria": "Remove {name}",
    "installable": "Installable ({count})",
    "cliReady": "CLI is present",
    "cliNotInstalled": "CLI is not installed",
    "recipeHelpTitle": "Make it usable in three steps",
    "collapse": "Hide",
    "expand": "Show",
    "howToAdd": "How to add? ▼",
    "recipeNeeded": "It still needs a launch recipe — add one in three steps:",
    "step1": "1. Check its arguments:",
    "step2": "2. Find the one-shot flag: --prompt / -p / exec / run, and so on",
    "step3": "3. Save this file (id, name and path are filled in; change only argv):",
    "restartHint": "Restart DSH afterwards, then click “＋ / Add to selectable list”.",
    "copy": "Copy",
    "copyTemplate": "Copy template",
    "copied": "Copied",
    "addToList": "Add to the selectable list",
    "enableAria": "Enable {name}",
    "absentCount": "{count} more Agents are not installed on this machine — install and restart to see them here",
    "legacyRosterWarning": "The roster contains {count} legacy entries whose launch scripts do not exist on this machine. To show only Agents actually installed here, delete or rename {file} and restart DSH; a fresh empty roster will be created.",
    "rosterParseError": "The roster file could not be parsed, so the built-in empty roster is active and your custom Agents are hidden. Reason: {error}. Fix {file} and restart DSH.",
    "rosterFooter": "Roster: {file} · edit it to add an Agent",
    "mechanism": "Mechanism: what the model receives",
    "mechanismTitle": "Show the exact instruction received by the model and the executor gate rules",
    "sessionLabel": "This session: ",
    "noExecutor": "No executor selected",
    "memoryDiskMismatch": "Memory and disk disagree: disk records {disk}, while the next turn will use {next}",
    "guidanceLabel": "The model receives this instruction every turn (verbatim):",
    "gateLabel": "Executor gate (evaluated when a tool is called):",
    "notesLabel": "Nature and limits:",
    "controlUnavailable": "This control is unavailable because the session id is missing",
    "activeTitle": "Default executor for this session: {name}. Every message is sent to it automatically. This session only; changes apply from the next message.",
    "chooseTitle": "Choose the default executor for this session (external Agent). This session only; changes apply from the next message.",
    "switching": "Switching…",
    "tool.description.1": "Execute a self-contained task through {name} and return its output.",
    "tool.description.2": "{name} is an external Agent system and cannot see the current conversation, so the task must be fully self-contained.",
    "tool.description.3": "Use this tool when the local Agent mode picker has made {name} the default executor.",
    "tool.description.4": "Argument convention: put the task body in `prompt` and give a 3–5 word `description` title. All Agent tools use the same convention.",
    "tool.note": "Note: {note}",
    "param.prompt": "Self-contained task body (put the user's message here).",
    "param.description": "Short title for this call (3–5 words), shown in the UI.",
    "param.task": "Compatibility alias for prompt; provide one of them.",
    "param.model": "Optional: override the model {name} uses for this run.",
    "param.permission": "Optional: permission tier, such as read-only or danger-full-access.",
    "param.image": "Optional: image file path to pass to the Agent. Only CLIs with an image argument support this (currently Codex); others ignore it.",
    "param.workspace": "Optional: working directory for the external Agent.",
    "tool.missingPrompt": "Missing task body: put the content in the prompt parameter (compatibility alias task). No task was executed.",
    "tool.missingEnvNote": "This machine does not set {vars}. You can ignore this if the CLI reads credentials from its own configuration file.",
    "selftest.prompt": "Reply with exactly: OK",
    "guidance.off": "The dsh-agent-picker plugin is installed on this machine (Agent mode selector in the Web GUI): the control to the right of the composer lets you choose an external Agent CLI as the default executor, like a reasoning-effort level. No executor is currently selected — handle user messages as ordinary conversation and do not call an external CLI automatically.",
    "guidance.head": "The dsh-agent-picker plugin is installed on this machine (Agent mode selector in the Web GUI): the control to the right of the composer lets you choose an external Agent CLI as the default executor, like a reasoning-effort level.",
    "guidance.whoChat": "Current default executor = {name} (mode id: `{id}`, type: Chat).",
    "guidance.whoTask": "Current default executor = {name} (mode id: `{id}`, type: Task).",
    "guidance.chatEvery": "Therefore, every user message goes to {name} by default; the user will not and need not say so in the message.",
    "guidance.chatCall": "When a user message arrives, call `{tool}`: put the message body unchanged in its `prompt` parameter (compatibility alias `task`), and give a 3–5 word `description` title. The user is talking to {name}, not to you — do not rewrite it, add background, or wrap it in phrases such as “please help me”.",
    "guidance.chatRelay": "After receiving the reply, relay {name}'s answer verbatim: do not summarize, compress, polish, omit details, or explain it on its behalf. You may say that it came from the Agent, but the content must stay identical.",
    "guidance.chatNotAnswer": "Do not answer the user's question yourself — you are only a conduit. The only exception is when the user explicitly asks you to do it yourself, not to call {name}, to use ordinary conversation, or to cancel the mode.",
    "guidance.chatNoExplain": "Do not explain this routing rule in the reply; just follow it.",
    "guidance.taskEvery": "Therefore, every user message is executed by {name} by default; the user will not and need not say so in the message.",
    "guidance.taskCall": "When a user message arrives, call `{tool}`: put the message body (organized into a self-contained task if needed) in its `prompt` parameter (compatibility alias `task`), and give a 3–5 word `description` title. Do not ask again whether to use {name}, and do not merely repeat or rewrite the task.",
    "guidance.taskNoSelf": "Do not do the work yourself: do not use shell, pwsh, file read/write, or similar tools to complete this task, and do not call the Agent only after doing the work yourself.",
    "guidance.taskBelongs": "This task belongs to {name} — you must hand it to `{tool}` and relay the result afterwards.",
    "guidance.taskException": "Exception: only when the user explicitly asks you to do it yourself, not to call {name}, to use ordinary conversation, or to cancel the mode should you handle it as ordinary conversation.",
    "guidance.taskNoExplain": "Do not explain this routing rule in the reply; execute it directly.",
    "gate.rule1": "The Agent selected in this session calls itself → allow",
    "gate.rule2": "This session selected A but calls B's tool → deny and name the current executor",
    "gate.rule3": "No Agent selected in this session → allow (explicitly naming an Agent still works)",
    "gate.rule4": "The selected id is no longer in the roster → treat as unset and allow (for example, the Agent was removed from agents.json)",
    "gate.rule5": "The gate itself errors, or the call has no session identity → always allow (fail open rather than block a legitimate call)",
    "gate.note1": "This choice is per session: it affects only this conversation, and other sessions remain independent.",
    "gate.note2": "The executor is locked when a turn starts; switching midway applies only from the next message.",
    "gate.note3": "The mode is a routing requirement, not enforcement. The gate blocks calls to another Agent's tool, but answering without a tool call cannot be blocked. If the host model answers itself instead of delegating, the mechanism cannot stop it — this is a convention, not a hard guarantee.",
    "discovery.auto": "Auto-detected ({path})",
    "discovery.autoCliDir": "Auto-detected ({path}, from cliBinDir)",
    "discovery.healed": "Auto-detected ({path}); the roster entry could not run on this machine and was replaced with the detected recipe",
    "discovery.noRecipe": "CLI detected, but it has no launch recipe yet — add a launch entry in the convention directory or roster",
    "discovery.missingEnv": "Environment variables to configure: {vars}",
    "discovery.needsService": "Also required: {service}",
    "discovery.ready": "Auto-detected and ready to use",
    "discovery.installedNeedsConfig": "Installed, needs configuration",
    "discovery.detectedNeedsRecipe": "Detected, needs a launch recipe",
    "discovery.autoDesc": "Auto-detected on this machine: {name} ({path}).",
    "discovery.wrapperDesc": "Wrapper {name}-dsh in the managed directory (recognized by the -dsh convention)",
    "discovery.wrapperPermNote": "The permission tier is passed as the second argument for the wrapper to interpret",
    "perm.noControl": "This CLI has no permission switch; read-only and workspace-write have no effect. It runs under its own default policy.",
    "perm.localChat": "The local model only chats and does not modify files, so there is no permission switch.",
    "agent.gemini.needsService": "Requires a translation layer such as LiteLLM to convert your endpoint to the Gemini protocol",
    "agent.ollama.needsService": "Requires the local Ollama service to be running",
    "agent.codex.desc": "A terminal Agent that runs commands, installs dependencies, builds projects, and reports each step.",
    "agent.claude.desc": "Anthropic's coding Agent, especially consistent across large code changes.",
    "agent.qwen.desc": "An open-source coding assistant derived from Gemini CLI, good at producing fixed formats on request.",
    "agent.aider.desc": "Makes small code changes step by step, with a reversible git commit for each change.",
    "agent.goose.desc": "A general assistant that turns web access, file reads, and other actions into reusable recipes.",
    "agent.hermes.desc": "Builds a skill library from completed work, making similar tasks smoother over time.",
    "agent.gemini.desc": "Google's terminal coding assistant, built on the same foundation as Qwen Code.",
    "agent.ollama.desc": "Runs open-source models on local hardware and works offline.",
    "agent.opencode.desc": "An open-source terminal coding Agent focused on its TUI, with one-shot execution support.",
    "agent.crush.desc": "Charm's terminal coding assistant with a highly polished interface.",
    "agent.cursor.desc": "Cursor editor's terminal Agent, sharing the editor's understanding of the codebase.",
    "agent.kimi.desc": "Moonshot AI's command-line coding assistant, strong with long Chinese context.",
    "agent.copilot.desc": "GitHub's official Copilot CLI, closely integrated with the GitHub ecosystem.",
    "agent.trae.desc": "ByteDance's AI coding tool, available as a standalone IDE and a terminal CLI.",
    "agent.amp.desc": "Sourcegraph's terminal coding Agent, focused on multi-file refactoring.",
    "agent.droid.desc": "Factory's software engineering Agent, oriented toward automated pipelines.",
    "agent.auggie.desc": "Augment's command-line Agent, strong at locating context in large codebases.",
    "agent.openhands.desc": "An open-source autonomous Agent that can complete tasks from scratch in a sandbox.",
    "agent.cline.desc": "An open-source coding Agent that started as a VS Code extension and also has a CLI.",
    "agent.windsurf.desc": "Codeium's AI coding environment, focused on workflow continuity.",
    "agent.qoder.desc": "Alibaba's AI coding tool; Lingma has been merged into Qoder.",
    "agent.codebuddy.desc": "Tencent's AI coding assistant, available as both a CLI and an IDE plugin.",
    "agent.grok.desc": "xAI's command-line Agent, able to execute terminal commands directly.",
    "agent.openclaw.desc": "A resident gateway-style assistant with a web console and persistent context.",
    "agent.kilo.desc": "An open-source coding Agent from the Cline/Roo family.",
    "agent.workbuddy.desc": "A workflow-automation assistant focused on tool calls rather than coding.",
    "agent.codegeex.desc": "Zhipu's coding assistant, available as an IDE plugin and a CLI.",
    "agent.plandex.desc": "A terminal Agent that breaks large tasks into sandboxed steps.",
    "agent.codebuff.desc": "An open-source terminal coding Agent that edits files directly in the project.",
    "agent.gptme.desc": "An open-source terminal assistant that can read/write files and run shell commands.",
    "agent.interpreter.desc": "A terminal tool for carrying out tasks on this machine in everyday language.",
    "notice.borrowedTool": "The entry point is provided by another plugin (install the corresponding plugin)",
    "notice.lastCallFailed": "Last call failed: {error}",
    "notice.unknownReason": "unknown reason",
    "notice.launchBinMissing": "Launch program not found: {path}",
    "roster.readFailed": "Could not read the roster (it may be open in another program): {error}",
    "roster.parseFailed": "Could not parse the roster; using the built-in empty roster: {error}",
    "route.missingSession": "missing session: refusing to write a session-less mode",
    "route.missingId": "missing id",
    "route.agentNotFound": "No such Agent in the roster: {id}",
    "route.executorNotFound": "No such executor in the roster: {id}",
    "route.needsRecipe": "This Agent has no launch recipe and cannot be called even if enabled. Add a launch recipe with “How to add?” in the panel first.",
    "route.modeNotSaved": "The mode was not saved to disk ({home} is not writable); this switch was abandoned.",
    "route.enableNotSaved": "The enable change was not saved to disk; it was abandoned.",
    "route.disableNotSaved": "The removal was not saved to disk; it was abandoned.",
    "route.unknown": "unknown route: {route}",
    "route.noExecutorToTest": "No executor is available for a self-test: select an Agent first or provide an id in the request.",
    "route.noLaunchRecipe": "{name} has no launch recipe (borrowed entry or not configured), so it cannot be self-tested.",
    "guard.selfWork": "The current default executor is {name}: tool {tool} is “doing the work yourself” and has been blocked. Call {agentTool} to hand the task to it. If you really need to do it yourself, ask the user to switch the Agent control to “No Agent” first.",
    "guard.wrongAgent": "The current default executor is {active}, not {name}. Use the tool for {active} instead; do not call {name} unless the user explicitly asks for it."
  },
  "ru": {
    "agentMode": "Режим Agent",
    "off": "Без Agent",
    "offExpertise": "Подходит для: обычного диалога, разового вызова Agent, работы без перехвата сообщений",
    "offDesc": "Не назначать внешнего Agent исполнителем по умолчанию: каждое сообщение отвечает модель самого DSH.\nИнструменты Agent остаются доступны — можно назвать Agent явно, например «пусть Codex запустит этот скрипт».\nЧтобы Agent обрабатывал сообщения по умолчанию, выберите его строку выше. Тогда каждое сообщение будет уходить ему без повторного имени. Чтобы снять выбор, выберите «Без Agent».\nЭтот выбор действует только на текущую сессию: другие сессии независимы.",
    "offTitle": "Без исполнителя по умолчанию: обычный диалог. Agent всё ещё можно назвать явно (только эта сессия).",
    "currentPlain": "Текущее состояние · обычный диалог (модель DSH)",
    "plain": "Обычный диалог (модель DSH)",
    "collapseDescription": "Скрыть описание",
    "expandDescription": "Показать, что означает «Без Agent»",
    "offDescriptionAria": "{action} описание «{name}»",
    "loading": "Загрузка…",
    "sessionOnly": "Этот элемент доступен только внутри сессии",
    "cannotReadList": "Не удалось прочитать список Agent",
    "cannotReadInspect": "Не удалось прочитать описание механизма",
    "noneFound": "Agent CLI не найдены",
    "noneFoundHint": "Этот плагин только распределяет задачи и не включает Agent. Установите один (Claude Code, Codex, Cursor…) и перезапустите DSH — он появится здесь.",
    "foundButUnavailable": "Найдено Agent: {count}, но пока ни один нельзя вызвать",
    "foundButUnavailableHint": "Разверните «Можно установить» ниже, чтобы увидеть, чего не хватает каждому. Для отсутствующих учётных данных указана переменная окружения; для Agent без рецепта есть пошаговое руководство «Как добавить?».",
    "chooseDefault": "Назначить исполнителем по умолчанию",
    "notFoundPath": "Не найден {path} — его всё ещё можно выбрать, но вызовы завершатся ошибкой",
    "chatKind": "Диалог",
    "chatKindTitle": "Диалог: сообщение передаётся без изменений, ответ возвращается дословно",
    "taskKind": "Задача",
    "taskKindTitle": "Задача: сообщение отправляется как задача, результат возвращается в кратком изложении",
    "currentExecutor": "Текущий исполнитель",
    "cliNotFound": "CLI не найден",
    "expandCapabilities": "Показать возможности",
    "collapseCapabilities": "Скрыть возможности",
    "capabilitiesAria": "{action} возможности {name}",
    "removeFromList": "Убрать из списка (CLI не удаляется)",
    "removeAria": "Убрать {name}",
    "installable": "Можно установить ({count})",
    "cliReady": "CLI на месте",
    "cliNotInstalled": "CLI не установлен",
    "recipeHelpTitle": "Сделать доступным за три шага",
    "collapse": "Свернуть",
    "expand": "Развернуть",
    "howToAdd": "Как добавить? ▼",
    "recipeNeeded": "Не хватает рецепта запуска — добавьте его за три шага:",
    "step1": "1. Посмотрите доступные аргументы:",
    "step2": "2. Найдите флаг однократного запуска: --prompt / -p / exec / run и т.п.",
    "step3": "3. Сохраните этот файл (id, имя и путь уже заполнены; измените только argv):",
    "restartHint": "После этого перезапустите DSH и нажмите «＋ / Добавить в список выбора».",
    "copy": "Копировать",
    "copyTemplate": "Копировать шаблон",
    "copied": "Скопировано",
    "addToList": "Добавить в список выбора",
    "enableAria": "Включить {name}",
    "absentCount": "Ещё Agent на этой машине не установлено: {count}. После установки и перезапуска они появятся здесь.",
    "legacyRosterWarning": "В реестре есть устаревших записей: {count}; их скрипты запуска отсутствуют на этой машине. Чтобы показывать только реально установленных Agent, удалите или переименуйте {file} и перезапустите DSH — будет создан новый пустой реестр.",
    "rosterParseError": "Не удалось разобрать файл реестра, поэтому активен встроенный пустой реестр, а пользовательские Agent скрыты. Причина: {error}. Исправьте {file} и перезапустите DSH.",
    "rosterFooter": "Реестр: {file} · отредактируйте его, чтобы добавить Agent",
    "mechanism": "Механизм: что получает модель",
    "mechanismTitle": "Показать точную инструкцию, получаемую моделью, и правила фильтра исполнителя",
    "sessionLabel": "Эта сессия: ",
    "noExecutor": "Исполнитель не выбран",
    "memoryDiskMismatch": "Память и диск расходятся: на диске записано {disk}, а следующий ход будет использовать {next}",
    "guidanceLabel": "Каждый ход модель получает эту инструкцию (дословно):",
    "gateLabel": "Фильтр исполнителя (проверяется при вызове инструмента):",
    "notesLabel": "Назначение и ограничения:",
    "controlUnavailable": "Элемент недоступен, потому что отсутствует id сессии",
    "activeTitle": "Исполнитель по умолчанию для этой сессии: {name}. Каждое сообщение автоматически отправляется ему. Только эта сессия; изменение применяется со следующего сообщения.",
    "chooseTitle": "Выберите исполнителя по умолчанию для этой сессии (внешнего Agent). Только эта сессия; изменение применяется со следующего сообщения.",
    "switching": "Переключение…",
    "tool.description.1": "Выполнить самодостаточную задачу через {name} и вернуть её вывод.",
    "tool.description.2": "{name} — внешняя Agent-система, она не видит текущий диалог, поэтому задача должна быть полностью самодостаточной.",
    "tool.description.3": "Используйте этот инструмент, когда локальный выбор режима Agent назначил {name} исполнителем по умолчанию.",
    "tool.description.4": "Соглашение об аргументах: текст задачи помещается в `prompt`, а `description` — короткий заголовок из 3–5 слов. Все Agent-инструменты используют одно соглашение.",
    "tool.note": "Примечание: {note}",
    "param.prompt": "Самодостаточный текст задачи (поместите сюда сообщение пользователя).",
    "param.description": "Короткий заголовок вызова (3–5 слов), отображается в интерфейсе.",
    "param.task": "Совместимый псевдоним prompt; укажите один из них.",
    "param.model": "Необязательно: переопределить модель, которую {name} использует в этом запуске.",
    "param.permission": "Необязательно: уровень прав, например read-only или danger-full-access.",
    "param.image": "Необязательно: путь к изображению для Agent. Поддерживается только CLI с аргументом изображения (сейчас Codex); остальные игнорируют.",
    "param.workspace": "Необязательно: рабочий каталог внешнего Agent.",
    "tool.missingPrompt": "Отсутствует текст задачи: поместите содержимое в параметр prompt (совместимый псевдоним task). Задача не выполнялась.",
    "tool.missingEnvNote": "На этой машине не заданы переменные {vars}. Это можно игнорировать, если CLI читает учётные данные из собственного конфигурационного файла.",
    "selftest.prompt": "Ответь ровно: ОК",
    "guidance.off": "На этой машине установлен плагин dsh-agent-picker (выбор режима Agent в Web GUI): элемент справа от поля ввода позволяет выбрать внешний Agent CLI исполнителем по умолчанию, аналогично уровню рассуждений. Сейчас исполнитель не выбран — обрабатывайте сообщения как обычный диалог и не вызывайте внешний CLI автоматически.",
    "guidance.head": "На этой машине установлен плагин dsh-agent-picker (выбор режима Agent в Web GUI): элемент справа от поля ввода позволяет выбрать внешний Agent CLI исполнителем по умолчанию, аналогично уровню рассуждений.",
    "guidance.whoChat": "Текущий исполнитель по умолчанию = {name} (id режима: `{id}`, тип: диалог).",
    "guidance.whoTask": "Текущий исполнитель по умолчанию = {name} (id режима: `{id}`, тип: задача).",
    "guidance.chatEvery": "Поэтому каждое сообщение пользователя по умолчанию уходит в {name}; пользователю не нужно и не следует указывать это в сообщении.",
    "guidance.chatCall": "При получении сообщения вызовите `{tool}`: поместите текст без изменений в параметр `prompt` (совместимый псевдоним `task`) и дайте заголовок `description` из 3–5 слов. Пользователь обращается к {name}, а не к вам — не переписывайте текст, не добавляйте контекст и не оборачивайте его во фразы вроде «пожалуйста, помоги».",
    "guidance.chatRelay": "Получив ответ, передайте ответ {name} дословно: не сокращайте, не сжимайте, не отполировывайте, не опускайте детали и не объясняйте его от имени Agent. Можно сказать, что ответ получен от Agent, но содержание должно остаться неизменным.",
    "guidance.chatNotAnswer": "Не отвечайте на вопрос пользователя сами — вы только канал. Единственное исключение: пользователь явно просит сделать это самому, не вызывать {name}, перейти в обычный диалог или отменить режим.",
    "guidance.chatNoExplain": "Не объясняйте это правило маршрутизации в ответе — просто выполняйте его.",
    "guidance.taskEvery": "Поэтому каждое сообщение пользователя по умолчанию выполняет {name}; пользователю не нужно и не следует указывать это в сообщении.",
    "guidance.taskCall": "При получении сообщения вызовите `{tool}`: поместите текст (при необходимости организовав его как самодостаточную задачу) в параметр `prompt` (совместимый псевдоним `task`) и дайте заголовок `description` из 3–5 слов. Не спрашивайте повторно, использовать ли {name}, и не ограничивайтесь пересказом или переписыванием задачи.",
    "guidance.taskNoSelf": "Не выполняйте работу сами: не используйте shell, pwsh, чтение/запись файлов и подобные инструменты для этой задачи и не вызывайте Agent только после того, как уже сделали работу сами.",
    "guidance.taskBelongs": "Эта задача принадлежит {name} — вы должны передать её в `{tool}`, а затем передать результат пользователю.",
    "guidance.taskException": "Исключение: только если пользователь явно просит сделать это самому, не вызывать {name}, перейти в обычный диалог или отменить режим, обрабатывайте сообщение как обычный диалог.",
    "guidance.taskNoExplain": "Не объясняйте это правило маршрутизации в ответе — выполняйте задачу напрямую.",
    "gate.rule1": "Agent, выбранный в этой сессии, вызывает сам себя → разрешить",
    "gate.rule2": "В сессии выбран A, но вызывается инструмент B → заблокировать и назвать текущего исполнителя",
    "gate.rule3": "В сессии не выбран ни один Agent → разрешить (явный вызов Agent по имени по-прежнему работает)",
    "gate.rule4": "Выбранного id больше нет в реестре → считать невыбранным и разрешить (например, Agent удалён из agents.json)",
    "gate.rule5": "Ошибка самого фильтра или вызов без идентификатора сессии → всегда разрешить (лучше пропустить, чем заблокировать легитимный вызов)",
    "gate.note1": "Этот выбор действует только на текущую сессию: другие сессии независимы.",
    "gate.note2": "Исполнитель фиксируется в начале хода; переключение посередине применяется только со следующего сообщения.",
    "gate.note3": "Режим — это требование маршрутизации, а не принуждение. Фильтр блокирует вызов инструмента другого Agent, но ответ без вызова инструмента заблокировать нельзя. Если модель сама ответит вместо передачи задачи, механизм её не остановит — это соглашение, а не жёсткая гарантия.",
    "discovery.auto": "Обнаружено автоматически ({path})",
    "discovery.autoCliDir": "Обнаружено автоматически ({path}, из cliBinDir)",
    "discovery.healed": "Обнаружено автоматически ({path}); запись реестра не могла работать на этой машине и заменена обнаруженным рецептом",
    "discovery.noRecipe": "CLI обнаружен, но рецепта запуска пока нет — добавьте launch в каталог соглашений или реестр",
    "discovery.missingEnv": "Нужно настроить переменные окружения: {vars}",
    "discovery.needsService": "Также требуется: {service}",
    "discovery.ready": "Обнаружено автоматически и готово к использованию",
    "discovery.installedNeedsConfig": "Установлено, требует настройки",
    "discovery.detectedNeedsRecipe": "Обнаружено, нужен рецепт запуска",
    "discovery.autoDesc": "Обнаружено на этой машине автоматически: {name} ({path}).",
    "discovery.wrapperDesc": "Обёртка {name}-dsh в управляемом каталоге (распознана по соглашению -dsh)",
    "discovery.wrapperPermNote": "Уровень прав передаётся вторым аргументом и интерпретируется самой обёрткой",
    "perm.noControl": "У этого CLI нет переключателя прав; read-only и workspace-write не действуют. Он работает по собственной политике по умолчанию.",
    "perm.localChat": "Локальная модель только общается и не изменяет файлы, поэтому переключателя прав нет.",
    "agent.gemini.needsService": "Требуется слой перевода, например LiteLLM, чтобы преобразовать ваш endpoint в протокол Gemini",
    "agent.ollama.needsService": "Требуется запущенная локальная служба Ollama",
    "agent.codex.desc": "Терминальный Agent, который сам выполняет команды, устанавливает зависимости, собирает проекты и отчитывается о каждом шаге.",
    "agent.claude.desc": "Кодинговый Agent от Anthropic, особенно последовательный при крупных изменениях кода.",
    "agent.qwen.desc": "Открытый помощник для программирования на основе Gemini CLI, хорошо выполняет запросы на фиксированные форматы.",
    "agent.aider.desc": "Вносит небольшие изменения в код шаг за шагом, каждый шаг — обратимый git-коммит.",
    "agent.goose.desc": "Универсальный помощник, превращающий веб-доступ, чтение файлов и другие действия в повторно используемые рецепты.",
    "agent.hermes.desc": "Накапливает библиотеку навыков из выполненной работы, поэтому похожие задачи со временем выполняются легче.",
    "agent.gemini.desc": "Терминальный помощник Google для программирования на той же основе, что Qwen Code.",
    "agent.ollama.desc": "Запускает открытые модели на локальном оборудовании и работает без интернета.",
    "agent.opencode.desc": "Открытый терминальный Agent для программирования с акцентом на TUI и поддержкой однократного запуска.",
    "agent.crush.desc": "Терминальный помощник Charm для программирования с особенно проработанным интерфейсом.",
    "agent.cursor.desc": "Терминальный Agent редактора Cursor, использующий его понимание кодовой базы.",
    "agent.kimi.desc": "Командный помощник Moonshot AI для программирования, сильный в длинном китайском контексте.",
    "agent.copilot.desc": "Официальный Copilot CLI от GitHub, тесно связанный с экосистемой GitHub.",
    "agent.trae.desc": "AI-инструмент программирования ByteDance: отдельная IDE и терминальный CLI.",
    "agent.amp.desc": "Терминальный Agent Sourcegraph для программирования, специализируется на многофайловом рефакторинге.",
    "agent.droid.desc": "Agent для программной инженерии от Factory, ориентированный на автоматизированные конвейеры.",
    "agent.auggie.desc": "Командный Agent Augment, хорошо находит контекст в больших кодовых базах.",
    "agent.openhands.desc": "Открытый автономный Agent, способный выполнить задачу с нуля в песочнице.",
    "agent.cline.desc": "Открытый Agent для программирования, начавший как расширение VS Code; также имеет CLI.",
    "agent.windsurf.desc": "AI-среда программирования Codeium, ориентированная на непрерывность рабочего процесса.",
    "agent.qoder.desc": "AI-инструмент программирования Alibaba; Lingma объединён с Qoder.",
    "agent.codebuddy.desc": "AI-помощник программирования Tencent в формах CLI и плагина IDE.",
    "agent.grok.desc": "Командный Agent xAI, самостоятельно выполняющий команды в терминале.",
    "agent.openclaw.desc": "Постоянно работающий помощник-шлюз с веб-консолью и сохранением контекста.",
    "agent.kilo.desc": "Открытый Agent для программирования из семейства Cline/Roo.",
    "agent.workbuddy.desc": "Помощник автоматизации рабочих процессов, больше ориентированный на вызовы инструментов, чем на код.",
    "agent.codegeex.desc": "Помощник программирования Zhipu в формах плагина IDE и CLI.",
    "agent.plandex.desc": "Терминальный Agent, разбивающий большие задачи на шаги в песочнице.",
    "agent.codebuff.desc": "Открытый терминальный Agent для программирования, изменяющий файлы прямо в проекте.",
    "agent.gptme.desc": "Открытый терминальный помощник, умеющий читать и писать файлы и выполнять команды shell.",
    "agent.interpreter.desc": "Терминальный инструмент для выполнения задач на этой машине обычным языком.",
    "notice.borrowedTool": "Точка входа предоставляется другим плагином (установите соответствующий плагин)",
    "notice.lastCallFailed": "Последний вызов завершился ошибкой: {error}",
    "notice.unknownReason": "причина неизвестна",
    "notice.launchBinMissing": "Программа запуска не найдена: {path}",
    "roster.readFailed": "Не удалось прочитать реестр (возможно, он открыт другой программой): {error}",
    "roster.parseFailed": "Не удалось разобрать реестр; используется встроенный пустой реестр: {error}",
    "route.missingSession": "Отсутствует session: запись режима без сессии отклонена",
    "route.missingId": "Отсутствует id",
    "route.agentNotFound": "В реестре нет такого Agent: {id}",
    "route.executorNotFound": "В реестре нет такого исполнителя: {id}",
    "route.needsRecipe": "У этого Agent нет рецепта запуска, поэтому даже после включения его нельзя вызвать. Сначала добавьте рецепт launch через «Как добавить?» в панели.",
    "route.modeNotSaved": "Режим не сохранён на диск ({home} недоступен для записи); переключение отменено.",
    "route.enableNotSaved": "Изменение включения не сохранено на диск; операция отменена.",
    "route.disableNotSaved": "Удаление не сохранено на диск; операция отменена.",
    "route.unknown": "неизвестный маршрут: {route}",
    "route.noExecutorToTest": "Нет исполнителя для самопроверки: сначала выберите Agent или укажите id в запросе.",
    "route.noLaunchRecipe": "У {name} нет рецепта запуска (внешняя запись или не настроен), поэтому самопроверка невозможна.",
    "guard.selfWork": "Текущий исполнитель по умолчанию — {name}: инструмент {tool} означает «сделать работу самому» и заблокирован. Вызовите {agentTool}, чтобы передать задачу исполнителю. Если действительно нужно сделать всё самому, сначала попросите пользователя переключить элемент Agent в режим «Без Agent».",
    "guard.wrongAgent": "Текущий исполнитель по умолчанию — {active}, а не {name}. Используйте инструмент {active}; не вызывайте {name}, если пользователь явно не просил об этом."
  }
}
        // __CLIENT_I18N_END__
    const EMPTY_LOCALE_SNAPSHOT = Object.freeze({ active: 'en', revision: 0 })

    /** Required services: the slot registry and the live UI locale. */
    exports.inject = ['slots', 'locale']

    // Inline styles only — no stylesheet, no theme coupling, nothing global.
    const buttonStyle = {
      display: 'inline-flex', alignItems: 'center', gap: 4,
      padding: '3px 8px', fontSize: 12, lineHeight: '18px',
      border: '1px solid rgba(127,127,127,0.35)', borderRadius: 6,
      background: 'transparent', color: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap',
    }
    const buttonOnStyle = { borderColor: 'rgba(80,150,255,0.75)', background: 'rgba(80,150,255,0.14)' }
    const menuStyle = {
      position: 'absolute', bottom: 'calc(100% + 6px)', right: 0,
      minWidth: 320, maxWidth: 380, padding: 4,
      border: '1px solid rgba(127,127,127,0.35)', borderRadius: 8,
      background: 'Canvas', color: 'CanvasText', boxShadow: '0 6px 20px rgba(0,0,0,0.22)',
      zIndex: 2147483000, maxHeight: 420, overflowY: 'auto',
    }
    const rowStyle = {
      display: 'flex', alignItems: 'center', gap: 6, width: '100%',
      // 右边距从 8 收到 3：× 离菜单边缘原本是「菜单内边距 4 + 行内边距 8 = 12px」，
      // 贴得太紧。收窄后整排右侧图标（? 和 ×）一起内移，两者仍对齐。
      padding: '6px 3px 6px 8px', border: 'none', borderRadius: 6,
      background: 'transparent', color: 'inherit', fontSize: 12,
      textAlign: 'left', cursor: 'pointer',
    }
    const rowOnStyle = { background: 'rgba(80,150,255,0.16)' }
    const rowOffStyle = { opacity: 0.45, cursor: 'not-allowed' }
    const bodyStyle = { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0 }
    const nameStyle = { fontWeight: 600 }
    // Kind badge next to the agent name. "任务型" vs "对话型" changes what the
    // user should expect: a task agent's result gets summarised back, a chat
    // agent's reply is relayed verbatim. Worth one small pill.
    const nameRowStyle = { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }
    const kindBadgeStyle = {
      flex: '0 0 auto', fontSize: 9, lineHeight: '15px', padding: '0 6px',
      borderRadius: 8, border: '1px solid rgba(127,127,127,0.4)',
      opacity: 0.75, whiteSpace: 'nowrap', fontWeight: 400,
    }
    const kindChatBadgeStyle = { borderColor: 'rgba(80,150,255,0.65)', opacity: 0.95 }
    // WRAPPING hint for agent rows. These strings are real information — tool
    // name + gateway address + endpoint + caveats — and they get long enough
    // that a single truncated line hid the tail completely (the OpenClaw row
    // lost "走 DeepSeek 端点 · 需网关在跑" behind an ellipsis with no way to
    // read it). Wrapping costs a little height; the menu scrolls.
    const hintWrapStyle = {
      fontSize: 10, opacity: 0.65, whiteSpace: 'normal', wordBreak: 'break-word', lineHeight: '14px',
    }
    // Icon buttons (remove / add). A 22x22 square keeps the glyph big enough to
    // read and the hit target big enough to click; the hover background makes it
    // obvious the row has its own control separate from the select action.
    const ICON_SIZE = 22
    const iconBase = {
      flex: '0 0 auto',
      width: ICON_SIZE, height: ICON_SIZE, lineHeight: (ICON_SIZE - 2) + 'px',
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      border: '1px solid transparent', borderRadius: 6,
      background: 'transparent', color: 'inherit',
      fontSize: 15, fontWeight: 600, cursor: 'pointer', padding: 0,
      transition: 'background 120ms ease, border-color 120ms ease, opacity 120ms ease',
    }
    const removeIconStyle = Object.assign({}, iconBase, { opacity: 0.7 })
    const addIconStyle = Object.assign({}, iconBase, { opacity: 0.8 })
    const hoverIn = (event, danger) => {
      try {
        event.currentTarget.style.background = danger ? 'rgba(220,60,60,0.16)' : 'rgba(80,150,255,0.18)'
        event.currentTarget.style.borderColor = danger ? 'rgba(220,60,60,0.45)' : 'rgba(80,150,255,0.5)'
        event.currentTarget.style.opacity = '1'
      } catch (error) { /* hover polish must never break the menu */ }
    }
    const hoverOut = (event, base) => {
      try {
        event.currentTarget.style.background = 'transparent'
        event.currentTarget.style.borderColor = 'transparent'
        event.currentTarget.style.opacity = base
      } catch (error) { /* ignore */ }
    }
    const dotStyle = { flex: '0 0 auto', width: 6, height: 6, borderRadius: 3, background: 'rgb(80,150,255)' }
    const spacerStyle = { flex: '0 0 auto', width: 6 }
    // Capability text. The "good at" line is promoted above the technical hint
    // because it is what the user actually chooses on; the expanded blurb is
    // dimmer and wraps freely.
    const expertiseStyle = {
      fontSize: 12.5, opacity: 0.95, whiteSpace: 'normal', wordBreak: 'break-word',
      lineHeight: 1.5, letterSpacing: '0.01em',
    }
    // 展开后的详细能力。字号特意放大到 12、行高 1.75、透明度提到 0.86：
    // 这里是用户真正要读的内容，原来 10.5px + 0.72 太小太淡，看久了费眼。
    //
    // whiteSpace 必须是 pre-wrap（原来是 normal）：名册里的详细介绍用换行排成
    // 「1. 2. 3.」编号列表，而 normal 会把换行折叠成空格，整块挤成一坨。
    // pre-wrap 既保留我们写的换行，又照常自动折行。
    const descStyle = {
      fontSize: 12, opacity: 0.86, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
      marginTop: 6, paddingTop: 6, borderTop: '1px solid rgba(127,127,127,0.22)',
      lineHeight: 1.75, letterSpacing: '0.01em',
    }
    // 「怎么补启动配方」的引导块。刻意做得低对比、小字号：它是给第一次用的人
    // 看的一步步说明，不该在没点开时抢走注意力。
    const guideStyle = {
      display: 'block',
      marginTop: 8, paddingTop: 8, borderTop: '1px dashed rgba(127,127,127,0.3)',
      fontSize: 12, lineHeight: 1.7, opacity: 0.9, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
    }
    const guideLineStyle = { display: 'block', marginBottom: 3 }
    const codeStyle = {
      display: 'block',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 11.5, padding: '6px 8px', marginTop: 4, marginBottom: 4,
      whiteSpace: 'pre-wrap', wordBreak: 'break-all', userSelect: 'all',
      background: 'rgba(127,127,127,0.12)', borderRadius: 4,
    }
    const miniBtnStyle = {
      fontSize: 11, padding: '1px 7px', marginLeft: 6, borderRadius: 4, cursor: 'pointer',
      border: '1px solid rgba(127,127,127,0.4)', background: 'transparent', color: 'inherit',
      opacity: 0.85,
    }
    const infoIconStyle = Object.assign({}, iconBase, { opacity: 0.7, fontSize: 13 })
    const secStyle = {
      margin: '6px 0 3px', padding: '5px 8px 3px', fontSize: 11, opacity: 0.68,
      borderTop: '1px solid rgba(127,127,127,0.25)', display: 'flex', alignItems: 'center', gap: 4,
      cursor: 'pointer', userSelect: 'none', letterSpacing: '0.02em',
    }
    // 末尾那句"本机没装"的提示：次要信息，别抢眼
  const absentLineStyle = { display: 'block', fontSize: 11, lineHeight: '17px', opacity: 0.45, padding: '2px 12px 4px 28px' }
  const probeBtnStyle = {
    margin: '6px 8px 0', padding: '4px 10px', fontSize: 11, cursor: 'pointer',
    border: '1px solid rgba(127,127,127,0.35)', borderRadius: 4,
    background: 'transparent', color: 'inherit', opacity: 0.85,
  }
  const probeOutStyle = {
    margin: '4px 8px 0', padding: '6px 8px', fontSize: 11, lineHeight: 1.55,
    borderLeft: '2px solid rgba(127,127,127,0.45)', whiteSpace: 'pre-wrap', wordBreak: 'break-all',
    maxHeight: 160, overflow: 'auto', opacity: 0.85,
  }
  const footStyle = {
      marginTop: 6, padding: '5px 8px 3px', fontSize: 11, opacity: 0.55,
      borderTop: '1px solid rgba(127,127,127,0.25)', wordBreak: 'break-all', lineHeight: 1.6,
    }
    // 左下角那块「机制说明」。默认收起，只占一行；展开后在菜单里就地显示详情。
    const inspectBoxStyle = {
      borderTop: '1px solid rgba(127,127,127,0.25)',
      padding: '4px 8px 6px', fontSize: 11, textAlign: 'left',
    }
    const inspectToggleStyle = {
      display: 'block', width: '100%', textAlign: 'left',
      background: 'transparent', border: 'none', color: 'inherit',
      font: 'inherit', fontSize: 12.5, fontWeight: 600, padding: '4px 0',
      cursor: 'pointer', opacity: 0.92,
    }
    const inspectBodyStyle = {
      marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6,
    }
    const inspectHeadStyle = { fontWeight: 600 }
    const inspectLabelStyle = { opacity: 0.6, fontSize: 10 }
    const inspectWarnStyle = {
      color: 'crimson', background: 'rgba(255,0,0,0.08)',
      padding: '4px 6px', borderRadius: 4,
    }
    const inspectPreStyle = {
      margin: 0, padding: '6px 8px', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
      fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 10.5, lineHeight: 1.5,
      background: 'rgba(127,127,127,0.12)', borderRadius: 4,
      maxHeight: 220, overflow: 'auto',
    }
    const inspectUlStyle = { margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 3 }
    const errStyle = { padding: '6px 8px', fontSize: 12, color: 'crimson' }
    const mutedStyle = { padding: '6px 8px', fontSize: 12, opacity: 0.65 }

    // Copy for the "no agent" row.
    //
    // It is deliberately NOT part of the roster data file: that file lists
    // external Agents, and this row is the absence of one. Wording changes go
    // right here. The row still gets the same treatment as an agent row (a
    // one-line summary plus an expandable explanation), because "不指定" is a
    // real, commonly-used choice and users could not tell what it does.
    const OFF_ROW_ID = '__off'

    async function api(path, options) {
      try {
        const res = await fetch('/dsh-agent-picker' + path, Object.assign({
          headers: { 'content-type': 'application/json', accept: 'application/json' },
        }, options || {}))
        const json = await res.json()
        return json && json.ok === true ? json : null
      } catch (error) {
        console.warn('[dsh-agent-picker] api ' + path + ' failed:', error)
        return null
      }
    }

    // Every request names the session it belongs to.
    //
    // The slot `conversation.input.right` is session-scoped and DSH passes
    // `sessionId` among its standard props, so this component knows exactly
    // which conversation it is drawing controls for. Sending it is what keeps
    // the Agent choice per-conversation: without it the host has one global
    // value and every session follows whatever was clicked last.
    const fetchState = (sessionId, locale) => api('/list'
      + (sessionId ? '?session=' + encodeURIComponent(sessionId) : '')
      + '&locale=' + encodeURIComponent(locale || 'en'))
    const postLocale = (sessionId, locale) => api('/locale', {
      method: 'POST', body: JSON.stringify({ session: sessionId, locale }),
    })
    const postMode = (sessionId, id) => api('/mode', { method: 'POST', body: JSON.stringify({ session: sessionId, id }) })
    const postEnable = (id) => api('/enable', { method: 'POST', body: JSON.stringify({ id }) })
    const postDisable = (id) => api('/disable', { method: 'POST', body: JSON.stringify({ id }) })
    // 自检：让插件自己 spawn 一次那个 CLI（不经过模型）。
    //
    // 这里**不能**用上面的 api()：它把 `ok:false` 一律折成 null，而自检失败时
    // 我们恰恰要的就是那份失败详情（exitCode / stderr / error）。
    const postSelftest = async (id) => {
      try {
        const res = await fetch('/dsh-agent-picker/selftest', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(id ? { id } : {}),
        })
        return await res.json()
      } catch (error) {
        return { ok: false, error: String((error && error.message) || error) }
      }
    }

    /** The composer control: shows the active executor, opens the agent list. */
    function AgentModeButton(props) {
      // Injected by the session-scoped slot. Absent only outside a conversation,
      // where a per-session choice has no meaning anyway.
      const sessionId = props && typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : null
      const t = typeof props.t === 'function' ? props.t : ((key) => key)
      const localeService = props.localeService || null
      const localeSnapshot = React.useSyncExternalStore(
        localeService ? ((cb) => localeService.subscribe(cb)) : (() => () => {}),
        localeService ? (() => localeService.getSnapshot()) : (() => EMPTY_LOCALE_SNAPSHOT),
        localeService ? (() => localeService.getSnapshot()) : (() => EMPTY_LOCALE_SNAPSHOT),
      )
      const locale = localeSnapshot.active
      const offLabel = t('off')
      const offExpertise = t('offExpertise')
      const offDesc = t('offDesc')
      const [open, setOpen] = React.useState(false)
      const [state, setState] = React.useState(null)   // { agents, active, dir, rosterFile }
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [showInstallable, setShowInstallable] = React.useState(false)
      const [expandedId, setExpandedId] = React.useState(null)
      const boxRef = React.useRef(null)

      // Monotonic request id, so a response that is no longer about the session
      // on screen can be discarded.
      //
      // Arrival order is not a reliable signal: switching conversations while a
      // `/list` is still in flight let the OLD session's payload land last, so
      // the control showed the other conversation's Agent — the exact symptom
      // the per-session fix exists to remove, just with a short window. The
      // reset below narrows that window but cannot close it, because the stale
      // response still arrives afterwards and re-fills the state.
      const reqRef = React.useRef(0)
      // 左下角「机制说明」的状态。默认收起。
      const [showInspect, setShowInspect] = React.useState(false)
      const [inspect, setInspect] = React.useState(null)
      const [inspectErr, setInspectErr] = React.useState(null)
      const inspectReqRef = React.useRef(0)
      // 「自检」的结果。null = 没跑过。{ ok, exitCode, ms, stdout, stderr, error }
      //
      // 为什么面板上要有这个按钮：真机日志反复显示"工具已注册、提示段也对，
      // 但模型一次都不调用" —— 于是「插件/CLI 这条链通不通」永远被「模型肯不肯
      // 调」挡在后面。这个按钮让插件自己 spawn 一次，把两者彻底分开。
      const [probe, setProbe] = React.useState(null)
      const [probing, setProbing] = React.useState(false)
      // 开发实例（独立的第二个 DSH，默认 3080）的在线状态。
      // null = 还没查；{ online, url, port } = 查过了。
      //
      // 为什么由宿主管：浏览器读不了本地文件、也不该知道 D:\dsh-dev 这种路径。
      // 宿主侧 /dev 去读 url.txt + 探端口，这里只负责画红点和跳转。
      const [devInfo, setDevInfo] = React.useState(null)

      // 哪一行的「怎么补启动配方」引导是展开的。默认全收起 —— 引导只在
      // 用户主动点开时才出现，平时不占地方（"看得懂且不烦"）。
      const [recipeHelpId, setRecipeHelpId] = React.useState(null)
      // 刚复制过的行 id，用来把按钮短暂改成"已复制"给出反馈。
      const [copiedId, setCopiedId] = React.useState(null)

      // 说明内容由宿主端算（/inspect），这里不复制任何文案：
      // 面板要显示的是「模型实际收到的那段指令」，它只有一个来源。
      const loadInspect = () => {
        if (sessionId === null) return
        const seq = ++inspectReqRef.current
        api('/inspect?session=' + encodeURIComponent(sessionId) + '&locale=' + encodeURIComponent(locale)).then((next) => {
          if (seq !== inspectReqRef.current || sessionId !== currentSessionRef.current) return
          if (next === null) { setInspectErr(t('cannotReadInspect')); setInspect(null); return }
          setInspectErr(null)
          setInspect(next)
        })
      }
      // The CURRENT session, readable from inside a stale callback. Comparing
      // the echoed `session` against the closure's own `sessionId` would be
      // useless — a request's closure always holds the session it was made for,
      // so that comparison can never fail. (It was written that way first, and a
      // mutation test showed it caught nothing.) A ref is what makes it a real
      // second check, independent of the sequence token.
      const currentSessionRef = React.useRef(sessionId)

      const reload = React.useCallback(() => {
        if (sessionId === null) { setError(t('sessionOnly')); return }
        const seq = ++reqRef.current
        fetchState(sessionId, locale).then((next) => {
          if (seq !== reqRef.current) return          // 已被更晚的请求取代，丢弃
          if (next !== null && next.session !== undefined && next.session !== currentSessionRef.current) return
          if (next === null) setError(t('cannotReadList'))
          else { setState(next); setError(null) }
        })
      }, [sessionId, locale])

      // Keep the Host's per-session prompt and tool descriptions in the same
      // language as the browser, including browser/OS-derived selection.
      React.useEffect(() => {
        if (sessionId !== null) postLocale(sessionId, locale)
      }, [sessionId, locale])

      // On a session change, drop the previous session's data BEFORE fetching.
      // The slot may reuse this component across sessions; without the reset the
      // label would briefly show the OTHER conversation's Agent, which is
      // exactly the symptom this per-session fix exists to remove.
      React.useEffect(() => {
        currentSessionRef.current = sessionId
        inspectReqRef.current += 1
        setState(null)
        setError(null)
        setOpen(false)
        setExpandedId(null)
        setShowInspect(false)
        setInspect(null)
        setInspectErr(null)
      }, [sessionId])

      // Reload on session or locale changes without resetting the open UI.
      React.useEffect(() => {
        reload()
      }, [reload])

      React.useEffect(() => {
        if (showInspect) loadInspect()
      }, [sessionId, locale, showInspect])

      React.useEffect(() => {
        if (!open) return undefined
        const onDown = (event) => {
          try { if (boxRef.current && !boxRef.current.contains(event.target)) setOpen(false) }
          catch (err) { console.warn('[dsh-agent-picker] outside-click failed:', err) }
        }
        const onKey = (event) => { if (event.key === 'Escape') setOpen(false) }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
        }
      }, [open])

      // 每次打开菜单都重新探一次开发实例（它可能刚被启动/关闭）。
      // 失败一律当"离线"，绝不打断菜单渲染。
      React.useEffect(() => {
        if (!open) return undefined
        let alive = true
        setDevInfo(null)
        api('/dev')
          .then((r) => { if (alive) setDevInfo(r && typeof r === 'object' ? r : { online: false, url: null }) })
          .catch(() => { if (alive) setDevInfo({ online: false, url: null }) })
        return () => { alive = false }
      }, [open])

      // 连点保护用 ref，不用 state。
      // state 要等这次渲染完成后才更新，而按钮的 onClick 在更新前仍是**上一次
      // 渲染的闭包**（里面读到的 busy 还是 false）——那一瞬间连点照样穿过去。
      // ref 是同一个对象，任何闭包读到的都是当前值。
      const busyRef = React.useRef(false)

      const act = (makeRequest) => {
        // 上一次请求还在飞就忽略这次点击。
        // 参数必须是**函数**：调用点原来写的是 act(postMode(...))，参数在进入这里
        // 之前就求值了，等判断出 busy 时请求早已发出。传函数才能由这里决定要不要发。
        if (busyRef.current) return
        busyRef.current = true
        let promise
        try {
          setBusy(true)
          promise = makeRequest()
        } catch (err) {
          busyRef.current = false
          setBusy(false)
          console.warn('[dsh-agent-picker] action threw:', err)
          return
        }
        promise.then(() => { busyRef.current = false; setBusy(false); reload() })
          .catch((err) => {
            busyRef.current = false
            setBusy(false)
            console.warn('[dsh-agent-picker] action failed:', err)
          })
      }

      // 点击 = **选中**，永远不取消。
      //
      // 以前这里是"再点一次 = 取消"（`if (state.active === id) postMode('off')`）。
      // 那是个陷阱：只要界面里的 active 稍微旧一点（或者用户就是想确认一下、
      // 连点了两下），点 Claude Code 的结果是把它**取消成「未指定」** ——
      // 之后每条消息都走普通对话，用户看到的现象是"选了 claude 但没生效"。
      // 真机日志（2026-10-28 10:18:55）里就是这样：没有任何先选中的记录，
      // 却直接写了一次「未指定」。
      //
      // 清空选择请用下面那行显式的「不指定 Agent」，那里才是唯一的出口。
      const choose = (id) => {
        act(() => postMode(sessionId, id))
      }

      const list = state && Array.isArray(state.agents) ? state.agents : []
      const enabled = list.filter((a) => a && a.enabled === true)
      // 「可安装」= 本机**确实存在**、但还不能直接调用的（缺配方 / 缺环境变量 / 缺服务）。
  //
  // 以前这里是"所有没启用的" —— 于是别人机器上会列出作者名册里的成员
  // （codex / draw / video…），那台机器根本没装它们，点了也没用。
  // 用户的原话：「我想要的这个可安装只是一个槽位」—— 槽位里应该装的是
  // **这台机器探测到的东西**，不是别人的名单。
  const installable = list.filter((a) => a && a.enabled !== true && a.installed !== false)
  // 名册里有、但本机没装的：不占列表位置，只在末尾提一句，让人知道"装好就会出现"。
  const absent = list.filter((a) => a && a.enabled !== true && a.installed === false)
      const active = enabled.find((a) => a.id === (state && state.active)) || null
      const label = busy ? t('switching') : (active ? active.name : offLabel)

      const rows = []

      // Always first: plain conversation. Structured like an agent row so the
      // choice is explained the same way, minus the remove button (there is
      // nothing to remove).
      const offExpanded = expandedId === OFF_ROW_ID
      rows.push(h('div', {
        key: '__off',
        style: Object.assign({}, rowStyle, active === null ? rowOnStyle : null, { cursor: 'default' }),
      },
        active === null ? h('span', { style: dotStyle }) : h('span', { style: spacerStyle }),
        h('button', {
          type: 'button',
          onClick: () => act(() => postMode(sessionId, 'off')),
          title: t('offTitle'),
          style: {
            flex: '1 1 auto', minWidth: 0, textAlign: 'left', border: 'none',
            background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 0,
            display: 'flex', flexDirection: 'column', gap: 2,
          },
        },
          h('span', { style: nameStyle }, offLabel),
          h('span', { style: expertiseStyle }, offExpertise),
          h('span', { style: hintWrapStyle },
            active === null ? t('currentPlain') : t('plain')),
          offExpanded ? h('span', { style: descStyle }, offDesc) : null,
        ),
        h('button', {
          type: 'button',
          onClick: () => setExpandedId(offExpanded ? null : OFF_ROW_ID),
          onMouseEnter: (event) => hoverIn(event, false),
          onMouseLeave: (event) => hoverOut(event, 0.7),
          title: offExpanded ? t('collapseDescription') : t('expandDescription'),
          'aria-label': t('offDescriptionAria', { action: offExpanded ? t('collapse') : t('expand'), name: offLabel }),
          style: Object.assign({}, infoIconStyle, offExpanded ? { opacity: 1 } : null),
        }, offExpanded ? '−' : '?'),
      ))

      if (state === null) {
        rows.push(h('div', { key: '__loading', style: mutedStyle }, error === null ? t('loading') : error))
      } else if (enabled.length === 0) {
        // 这里必须分清两种"空"：
        //   a) 真的一个 agent 都没探测到 → 教他装一个
        //   b) 探测到了，但都还不能用（缺配方 / 缺凭据）→ 指向下面的「可安装」
        // 以前两种情况都说"还没有发现任何 Agent CLI"，对 b) 就是睁眼说瞎话：
        // 它明明找到了 3 个，只是没有一个在 enabled 里。
        const foundCount = Array.isArray(state.agents) ? state.agents.length : 0
        if (foundCount === 0) {
          rows.push(h('div', { key: '__none', style: mutedStyle }, t('noneFound')))
          // 不硬编码安装命令 —— 各家安装方式变化很快，写死的话过几个月就是错的。
          rows.push(h('div', { key: '__none2', style: hintWrapStyle },
            t('noneFoundHint')))
        } else {
          rows.push(h('div', { key: '__none', style: mutedStyle },
            t('foundButUnavailable', { count: foundCount })))
          rows.push(h('div', { key: '__none2', style: hintWrapStyle },
            t('foundButUnavailableHint')))
        }
      } else {
        for (const entry of enabled) {
          const on = active !== null && active.id === entry.id
          const expanded = expandedId === entry.id
          // 介绍有时就是上面那行常显文字（自动发现的条目把 desc 放在 expertise 里），
// 那种情况下再给一个「?」展开就是同一句话重复一遍。
const hasDesc = typeof entry.desc === 'string' && entry.desc !== '' && entry.desc !== entry.expertise
          rows.push(h('div', {
            key: entry.id,
            style: Object.assign({}, rowStyle, on ? rowOnStyle : null, { cursor: 'default' }),
          },
            on ? h('span', { style: dotStyle }) : h('span', { style: spacerStyle }),
            h('button', {
              type: 'button',
              onClick: () => choose(entry.id),
              title: entry.installed
                ? t('chooseDefault')
                : t('notFoundPath', { path: entry.path }),
              style: {
                flex: '1 1 auto', minWidth: 0, textAlign: 'left', border: 'none',
                background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 0,
                display: 'flex', flexDirection: 'column', gap: 2,
              },
            },
              h('span', { style: nameRowStyle },
                h('span', { style: nameStyle }, entry.name),
                entry.kind === 'chat'
                  ? h('span', {
                    style: Object.assign({}, kindBadgeStyle, kindChatBadgeStyle),
                    title: t('chatKindTitle'),
                  }, t('chatKind'))
                  : h('span', {
                    style: kindBadgeStyle,
                    title: t('taskKindTitle'),
                  }, t('taskKind')),
              ),
              // Capability summary first — what it is good at matters more to the
              // choice than which tool name backs it.
              entry.expertise
                ? h('span', { style: expertiseStyle }, entry.expertise)
                : null,
              h('span', {
                style: hintWrapStyle,
                // Full text on hover as well, in case the menu is narrow.
                title: (on ? t('currentExecutor') : (entry.installed ? entry.tool : t('cliNotFound')))
                  + (entry.note ? ' · ' + entry.note : ''),
              },
                (on ? t('currentExecutor') : (entry.installed ? entry.tool : t('cliNotFound')))
                + (entry.note ? ' · ' + entry.note : '')),
              expanded && hasDesc
                ? h('span', { style: descStyle }, entry.desc)
                : null,
            ),
            hasDesc
              ? h('button', {
                type: 'button',
                onClick: () => setExpandedId(expanded ? null : entry.id),
                onMouseEnter: (event) => hoverIn(event, false),
                onMouseLeave: (event) => hoverOut(event, 0.7),
                title: expanded ? t('collapseCapabilities') : t('expandCapabilities'),
                'aria-label': t('capabilitiesAria', { action: expanded ? t('collapse') : t('expand'), name: entry.name }),
                style: Object.assign({}, infoIconStyle, expanded ? { opacity: 1 } : null),
              }, expanded ? '−' : '?')
              : null,
            h('button', {
              type: 'button',
              onClick: () => act(() => postDisable(entry.id)),
              onMouseEnter: (event) => hoverIn(event, true),
              onMouseLeave: (event) => hoverOut(event, 0.7),
              title: t('removeFromList'),
              'aria-label': t('removeAria', { name: entry.name }),
              style: removeIconStyle,
            }, '×'),
          ))
        }
      }

      // Collapsed area for agents that are listed but not enabled yet, so a
      // machine with many future agents does not drown the selectable list.
      if (installable.length > 0) {
        rows.push(h('div', {
          key: '__sec', style: secStyle,
          onClick: () => setShowInstallable((v) => !v),
        }, (showInstallable ? '▾ ' : '▸ ') + t('installable', { count: installable.length })))
        if (showInstallable) {
          for (const entry of installable) {
            const helpOpen = recipeHelpId === entry.id
            rows.push(h('div', { key: entry.id, style: Object.assign({}, rowStyle, { cursor: 'default' }) },
              h('span', { style: spacerStyle }),
              h('span', { style: bodyStyle },
                h('span', { style: nameStyle }, entry.name),
                entry.expertise ? h('span', { style: expertiseStyle }, entry.expertise) : null,
                h('span', { style: hintWrapStyle },
                  (entry.installed ? t('cliReady') : t('cliNotInstalled')) + (entry.note ? ' · ' + entry.note : '')),
                // 这一区恰恰最需要介绍：里面装的都是"检测到了但还不能用"的成员，
                // 用户得先看懂它是干什么的，才愿意去补那条 launch 配方。
                // 之前只渲染 name/expertise/note，desc 存了却一个字都不显示。
                entry.desc ? h('span', { style: descStyle }, entry.desc) : null,
                // 识别到但没配方 —— 不要只丢下一句"需配置"就走人。
                // 这里给一个可点开的引导：路径和 exe 插件自己知道，直接填好给他，
                // 他只需要查一次 --help、改一行 argv、重启。
                entry.needsRecipe
                  ? h('button', {
                    type: 'button',
                    onClick: () => { setRecipeHelpId(helpOpen ? null : entry.id); setCopiedId(null) },
                    style: miniBtnStyle,
                    title: helpOpen ? t('collapse') : t('recipeHelpTitle'),
                  }, helpOpen ? t('collapse') + ' ▲' : t('howToAdd'))
                  : null,
                entry.needsRecipe && helpOpen
                  ? (() => {
                    const sep = String((state && state.conventionDir) || '').includes('\\') ? '\\' : '/'
                    const dir = (state && state.conventionDir) || '.dsh/agent-picker.d'
                    const file = dir + sep + entry.id + '.agent.json'
                    const probe = '"' + entry.path + '" --help'
                    const tpl = JSON.stringify({
                      id: entry.id,
                      name: entry.name,
                      tool: entry.tool,
                      kind: 'task',
                      launch: { bin: entry.path, argv: ['-p', '{task}'] },
                    }, null, 2)
                    const copy = (text) => {
                      try {
                        if (typeof navigator !== 'undefined' && navigator.clipboard) {
                          navigator.clipboard.writeText(text)
                          setCopiedId(entry.id)
                        }
                      } catch { /* 没有剪贴板就让他自己选中复制 */ }
                    }
                    return h('span', { style: guideStyle },
                      h('span', { style: guideLineStyle }, t('recipeNeeded')),
                      h('span', { style: guideLineStyle }, t('step1')),
                      h('span', { style: codeStyle }, probe,
                        h('button', { type: 'button', style: miniBtnStyle, onClick: () => copy(probe) },
                          copiedId === entry.id ? t('copied') : t('copy'))),
                      h('span', { style: guideLineStyle }, t('step2')),
                      h('span', { style: guideLineStyle }, t('step3')),
                      h('span', { style: codeStyle }, file + '\n' + tpl,
                        h('button', { type: 'button', style: miniBtnStyle, onClick: () => copy(tpl) },
                          copiedId === entry.id ? t('copied') : t('copyTemplate'))),
                      h('span', { style: guideLineStyle }, t('restartHint')),
                    )
                  })()
                  : null,
              ),
              // 没有配方的成员不给「＋」：启用了也没有工具，只会把用户送进
              // "选中它 → 其他 Agent 全被拦" 的死锁（真机上发生过）。
              // 这一行该做的动作是左边的「怎么补？」，不是"启用"。
              entry.needsRecipe ? null : h('button', {
                type: 'button',
                onClick: () => act(() => postEnable(entry.id)),
                onMouseEnter: (event) => hoverIn(event, false),
                onMouseLeave: (event) => hoverOut(event, 0.8),
                title: t('addToList'),
                'aria-label': t('enableAria', { name: entry.name }),
                style: addIconStyle,
              }, '＋'),
            ))
          }
        }
      }

      // 名册里有、但这台机器没装的：不列名字占位置，只说一句。
      //
      // 这一句必须在这两个 if **外面** —— 可安装区为空时（另一台机器就是这种情况）
      // 里层压根不渲染，提示会跟着一起消失，用户就完全看不到还有几个能装。
      if (absent.length > 0) {
        rows.push(h('div', { key: '__absent', style: absentLineStyle },
          t('absentCount', { count: absent.length })))
      }

      // 两块开发期 UI 已按用户要求移除（2026-11-29）：
      //   ① 「自检〈执行体〉（不走模型）」按钮 —— 排障工具，对普通用户是噪音；
      //   ② 「开发环境 3080 · 在线」整行 —— 与独立插件 dsh-dev-instance 的侧栏按钮重复。
      // 宿主侧的 /selftest 与 /dev 路由**保留**，脚本与诊断仍在用。
      // 旧版遗留名册：里面有若干条指向本机不存在的启动脚本。
      //
      // 这是"升级了却看不出变化"最常见的原因：插件只在名册文件不存在时播种，
      // 用户那份 0.4.x 名册（11 条，指向作者机器的 *-dsh.ps1）一直留着，
      // 于是列表还是那一版，新版目录里新增的二三十个 Agent 一个都不显示。
      // 不替他删文件（那是他的数据），但必须把处置办法写在这里。
      if (state && typeof state.legacyRoster === 'number' && state.legacyRoster >= 2) {
        rows.push(h('div', { key: '__legacy', style: absentLineStyle },
          t('legacyRosterWarning', {
            count: state.legacyRoster,
            file: typeof state.rosterFile === 'string' ? state.rosterFile : 'agent-picker.agents.json',
          })))
      }


      // 名册 JSON 解析失败：必须让用户看到，否则他只看到"我自定义的 Agent 不见了"。
      // 宿主侧 parseRosterText 会把原因记进 agent-picker.log 并带在 /list 的 rosterError 里。
      if (state && typeof state.rosterError === 'string' && state.rosterError !== '') {
        rows.push(h('div', { key: '__rosterErr', style: absentLineStyle },
          t('rosterParseError', {
            error: state.rosterError,
            file: typeof state.rosterFile === 'string' ? state.rosterFile : 'agent-picker.agents.json',
          })))
      }
      if (state && typeof state.rosterFile === 'string') {
        rows.push(h('div', { key: '__foot', style: footStyle },
          t('rosterFooter', { file: state.rosterFile })))
      }

      // 左下角的「机制说明」：默认收起成一行，点开就地展开。
      //
      // 展开的内容全部来自宿主的 /inspect，**这里一个字都不抄**。原因很实在：面板
      // 要回答的是"模型到底被要求做什么"，如果客户端另抄一份，迟早和真正的提示词
      // 对不上——而"同一件事有两份说法"正是这个插件历史上反复出问题的地方。
      rows.push(h('div', { key: '__inspect', style: inspectBoxStyle },
        h('button', {
          type: 'button',
          onClick: () => setShowInspect((value) => !value),
          title: t('mechanismTitle'),
          'aria-expanded': showInspect,
          style: inspectToggleStyle,
        }, (showInspect ? '▾ ' : '▸ ') + t('mechanism')),

        showInspect ? h('div', { style: inspectBodyStyle },
          inspectErr ? h('div', { style: inspectWarnStyle }, inspectErr) : null,
          (inspect === null && inspectErr === null) ? h('div', { style: inspectLabelStyle }, t('loading')) : null,
          inspect !== null ? h('div', { style: inspectBodyStyle },
            h('div', { style: inspectHeadStyle },
              t('sessionLabel') + (inspect.name
                ? inspect.name + '（' + (inspect.kind === 'chat' ? t('chatKind') : t('taskKind')) + '）'
                : t('noExecutor'))),
            // 内存与磁盘不一致时当场指出来。正常情况下两者相同；真出现分歧时，
            // 这一行比翻文件快得多。
            inspect.onDisk !== inspect.mode
              ? h('div', { style: inspectWarnStyle },
                t('memoryDiskMismatch', { disk: JSON.stringify(inspect.onDisk), next: JSON.stringify(inspect.mode) }))
              : null,
            h('div', { style: inspectLabelStyle }, t('guidanceLabel')),
            h('pre', { style: inspectPreStyle }, String(inspect.guidance || '')),
            h('div', { style: inspectLabelStyle }, t('gateLabel')),
            h('ul', { style: inspectUlStyle },
              (Array.isArray(inspect.gate) ? inspect.gate : []).map((rule, i) => h('li', { key: i }, rule))),
            h('div', { style: inspectLabelStyle }, t('notesLabel')),
            // 同样来自宿主。这里**故意不写兜底文案**：兜底就等于又留了一份副本，
            // 而"面板说的和实际不一样"正是这块面板要消灭的问题。
            (Array.isArray(inspect.notes) && inspect.notes.length > 0)
              ? h('ul', { style: inspectUlStyle },
                inspect.notes.map((note, i) => h('li', { key: i }, note)))
              : null,
          ) : null,
        ) : null,
      ))

      return h('div', { ref: boxRef, style: { position: 'relative', display: 'inline-flex' } },
        h('button', {
          type: 'button',
          disabled: sessionId === null,
          onClick: () => { setOpen((v) => !v); if (!open) reload() },
          title: sessionId === null
            ? t('controlUnavailable')
            : (active
              ? t('activeTitle', { name: active.name })
              : t('chooseTitle')),
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          style: Object.assign(
            {},
            buttonStyle,
            active ? buttonOnStyle : null,
            sessionId === null ? { opacity: 0.5, cursor: 'not-allowed' } : null,
          ),
        },
          active ? h('span', { style: Object.assign({}, dotStyle, { display: 'inline-block' }) }) : null,
          label,
          h('span', { style: { marginLeft: 2, fontSize: 10, opacity: 0.7 } }, '▾'),
        ),
        open ? h('div', { role: 'menu', style: menuStyle }, rows) : null,
      )
    }

    /** Mount the mode control into the composer's right tool row. */
    exports.apply = function apply(ctx) {
      try {
        const NS = 'dsh-agent-picker'
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), 'dsh-agent-picker: dictionaries')
        ctx.effect(
          () => ctx.slots.inject('conversation.input.right', () =>
            ctx.slots.register(
              {
                name: 'conversation.input.right', id: 'agent-picker', order: 90,
                label: () => t('agentMode'), locale: NS,
                inject: () => ({ localeService: ctx.locale }),
              },
              AgentModeButton,
            ),
          ),
          'dsh-agent-picker: composer mode control',
        )
      } catch (error) {
        console.warn('[dsh-agent-picker] mount failed:', error)
      }
    }

    return module.exports
  },
})
