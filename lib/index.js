/**
 * dsh-agent-picker — host half.
 *
 * Makes an external Agent CLI the DEFAULT EXECUTOR for the conversation, like a
 * reasoning-effort level rather than a per-message command.
 *
 * The agent roster is DATA, not code: `agents.json` beside this package lists
 * every agent (id / name / tool / bin / available), so adding a new CLI is an
 * edit to that file — no plugin change needed. An agent is offered as an active
 * choice only once it has actually been enabled on this machine (see
 * `enabledIds()`); agents that are merely listed show up in the UI's
 * "installable" area instead.
 *
 * How the routing works (verified against this DSH build, not guessed):
 *   - The browser half owns the UI and POSTs the chosen mode to
 *     `/dsh-agent-picker/mode`.
 *   - This half persists it to `<DSH_HOME>/agent-picker.json` and re-registers
 *     its system-prompt section so the section names the active executor.
 *   - `dsh-agent-loop` `preStep()` calls `systemPrompt.assemble()` and
 *     `renderContextSections()` on EVERY step, so the text is re-read each turn:
 *     changing it takes effect on the next user message, with no message
 *     rewriting and no visible marker in the transcript.
 *
 * Safety rule: never throw out of apply(). The web shell fails the whole boot
 * when a plugin's apply throws (that is how dsh-agent-team-gui once took every
 * third-party plugin down).
 *
 * @module dsh-agent-picker
 */

import { access, appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { discoverAgents, resolveOnPath, resolveInDir, defaultSearchDirs } from './discover.js'
import {
  normalizeLocale, translate, localizeEntry, guidanceFor, gateRules, gateNotes,
  toolDescription, toolParameters, joinNotes,
} from './i18n.js'

/**
 * Required services: the web route registry, the prompt band, and — for agents
 * that declare an inline `launch` recipe — the tool registry and subprocess.
 */
export const inject = ['webServer', 'systemPrompt', 'tools', 'subprocess']

/**
 * Executor kinds, the extension point that makes this plugin hold MANY agents.
 *
 * A roster entry is executable in exactly one of two ways:
 *
 *   tool    — DSH already has a tool for it (that is how dsh-sub-cli's managed
 *             `cli_claude_direct` / `cli_codex_direct` work: they carry session
 *             continuity, verification and permission tiers we must not
 *             reimplement). The picker only names the tool in its prompt
 *             section; it does not own execution.
 *   launch  — the entry carries its own headless command line, and this plugin
 *             registers the tool itself (`cli_<id>_direct`) so the agent is
 *             callable without touching any other plugin. This is the path for
 *             agents DSH has never heard of, e.g. OpenClaw.
 *
 * Adding a new agent is therefore a roster edit in either case; only a
 * genuinely new *execution shape* would need code here.
 */
const LAUNCH_TOOL_SUFFIX = '_direct'

/**
 * DSH exposes the locale service only in the browser. The client reports its
 * active locale through `/locale`; until that arrives we use an explicit
 * override, the Host preference when available, or English.
 */
let activeLocale = normalizeLocale(process.env.DSH_AGENT_PICKER_LOCALE)
const sessionLocales = new Map()
const MAX_SESSION_LOCALES = 500
let refreshLaunchToolsForLocale = () => {}

function localeForSession(key) {
  const normalizedKey = sessionKeyOf(key)
  return normalizedKey !== null && sessionLocales.has(normalizedKey)
    ? sessionLocales.get(normalizedKey)
    : activeLocale
}

function rememberSessionLocale(key, locale) {
  const normalizedKey = sessionKeyOf(key)
  const next = normalizeLocale(locale)
  if (normalizedKey !== null) {
    sessionLocales.set(normalizedKey, next)
    if (sessionLocales.size > MAX_SESSION_LOCALES) {
      const oldest = sessionLocales.keys().next().value
      if (oldest !== undefined) sessionLocales.delete(oldest)
    }
  }
  if (activeLocale !== next) {
    activeLocale = next
    try { refreshLaunchToolsForLocale() } catch { /* locale must never break routing */ }
  }
  return next
}

/**
 * Upper bound for a `setTimeout` delay: 2^31-1 ms.
 *
 * Node OVERFLOWS past this and fires the callback IMMEDIATELY (with a
 * TimeoutOverflowWarning), so a roster with a very large `timeoutMs` would
 * invert the intent and kill every call instantly. A deadline is clamped
 * instead, which is at worst "effectively no deadline".
 */
const MAX_TIMER_DELAY_MS = 2147483647

/** The roster file that ships beside this package (used only to seed). */
function packagedRosterFile() {
  return fileURLToPath(new URL('../agents.json', import.meta.url))
}

/**
 * Where the managed CLI wrappers live.
 *
 * Portable by default: `$DSH_AGENT_PICKER_CLI_DIR` wins, else `~/dsh-clis/bin`
 * (which is what dsh-sub-cli uses on this deployment, so nothing changes for an
 * existing install). A roster entry may also point anywhere with an absolute
 * path — see `expandLauncherToken` below.
 */
export function cliBinDir() {
  const configured = process.env.DSH_AGENT_PICKER_CLI_DIR
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
  return path.join(os.homedir(), 'dsh-clis', 'bin')
}

/**
 * Expand a `{cliDir}`-prefixed argv token, and resolve a BARE wrapper filename
 * against `cliBinDir()`.
 *
 * Why this exists: a published roster cannot hardcode `C:\Users\<who>\...`.
 * Instead a recipe writes the wrapper's NAME and the plugin resolves it here:
 *   `codex-dsh.ps1`            -> `<cliBinDir>/codex-dsh.ps1`
 *   `{cliDir}/codex-dsh.ps1`   -> `<cliBinDir>/codex-dsh.ps1`
 * Anything that already looks like a path (drive letter, leading `/`, `\`, `.`)
 * is left untouched, so an operator can still pin an absolute path by hand.
 */
function expandLauncherToken(token) {
  if (token.startsWith('{cliDir}')) {
    return path.join(cliBinDir(), token.slice('{cliDir}'.length).replace(/^[\\/]+/, ''))
  }
  if (/^[A-Za-z]:[\\/]/.test(token) || /^[\\/]/.test(token) || token.startsWith('.')) return token
  if (!/(^|[\\/])[^\\/]+\.(ps1|cmd|bat|exe|sh)$/i.test(token)) return token
  // A BARE wrapper filename always resolves under cliBinDir -- deliberately NOT
  // gated on existsSync. If the wrapper is missing we want the accurate
  // "找不到可执行文件 <abs path>" error from the resolver below, instead of
  // handing the child a bare name that PowerShell then hunts for on PATH and
  // fails on in a confusing way.
  return path.join(cliBinDir(), token)
}


/** The dsh home directory (`$DSH_HOME`, else ~/.dsh). */
function dshHome() {
  return process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
}

/**
 * The USER-EDITABLE roster. Deliberately not inside the package: the package
 * lives in the profile's node_modules (a copy, refreshed on every reinstall),
 * so edits there would be lost. This path is stable and safe to hand-edit.
 */
export function rosterFile() {
  return path.join(dshHome(), 'agent-picker.agents.json')
}

/** Where the selected mode + enabled roster are persisted. */
function stateFile() {
  return path.join(dshHome(), 'agent-picker.json')
}

/**
 * Raw fallback roster used when `agents.json` is missing or malformed, so a
 * broken data file degrades to something usable instead of an empty picker.
 *
 * Do not use this array directly — always go through `FALLBACK_ROSTER` below,
 * which runs it through the same normalizer as a real roster file.
 */
// 出厂名册是空的 —— 这是有意的。
//
// 曾经这里（和 agents.json 里）装的是作者本人机器上的 11 个成员：每条都写死
// `available: true`，并把 launch 指向作者自己的 `~/_dsh-clis/bin/*-dsh.ps1` 包装脚本。
// 那套东西在别的电脑上有两个致命后果：
//
//   1. 界面把作者装了、别人没装的东西一律列成"可安装" —— 列表和本机实际情况无关；
//   2. 就算本机有同名 CLI 也调不动，因为它找的是那个不存在的包装脚本。
//
// 正确做法是让 lib/discover.js 的 BUILTIN_AGENTS 来决定：它扫描本机 PATH / cliBinDir
// / ~/.local/bin，用各 CLI 自己的原生参数（并携带权限档 → 原生 flag 的映射），
// `ready` 按本机实际情况计算。名册仍然可用 —— 但它是"用户的自定义覆盖层"，
// 不是出厂默认值。约定目录 $DSH_HOME/agent-picker.d/*.agent.json 同理。
const RAW_FALLBACK_ROSTER = []

// Defaults for a launch recipe. Bounding the child is a resource concern, not a
// cosmetic one: without a deadline a hung agent owns the turn forever, and
// without a byte cap a chatty one is retained in memory without limit.
//
// Declared BEFORE `FALLBACK_ROSTER` on purpose: that const is built at module
// load and goes through `parseLaunch`, so these must already be initialized or
// the module throws a temporal-dead-zone error on import.
const DEFAULT_LAUNCH_TIMEOUT_MS = 900000
const DEFAULT_LAUNCH_GRACE_MS = 30000
const DEFAULT_LAUNCH_MAX_BYTES = 200000

// Keys that must never reach an external agent. Mirrors the host's own
// SENSITIVE_ENV_PATTERN; `DSH_*` is handled separately in buildChildEnv.
const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/i

/**
 * The fallback roster, normalized through the SAME path as a real roster file.
 *
 * This is not cosmetic. `readRosterSync` / `readRoster` / `parseRosterText` all
 * fall back to this list when the data file is missing or unparseable, and they
 * used to return the raw literals above. Those literals carry a `launch` recipe
 * that had never been through `parseLaunch`, so its defaults silently did not
 * exist:
 *
 *   stdio.stdout = {}   -> maxBytes undefined
 *
 * The subprocess collector uses the caller's spec verbatim
 * (`new OutputCollector(mode.maxBytes, ...)`) and tests overflow with
 * `bytes + chunk.length > maxBytes`. Compared against `undefined` that is
 * always false, so NOTHING was ever trimmed: one runaway or merely chatty
 * agent would have its entire stdout retained in memory with no cap. The
 * deadline and grace defaults were lost the same way.
 *
 * One JSON typo in `agents.json` reaches this path — and the menu footer
 * actively invites the user to edit that file. Normalizing here means there is
 * exactly one way an agent entry gets built, so the fallback cannot drift from
 * the real thing again.
 */
const FALLBACK_ROSTER = RAW_FALLBACK_ROSTER.map(normalizeEntry).filter(Boolean)

/** Whether a file exists; never throws. */
async function exists(file) {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

/**
 * Normalize one `launch` recipe, or null when there is nothing usable.
 *
 * `argv` is an argument template; `{task}` / `{model}` / `{permission}` /
 * `{image}` are filled in by `runLaunch`. `{permflags}` is special: it expands
 * into SEVERAL arguments taken from `permFlags[<permission>]`, or from
 * `defaultPermFlags` when no permission was given — so one template can carry a
 * per-CLI permission mapping without the caller knowing each CLI's flags.
 *
 * Returning a fully-populated object is what makes the defaults above reach the
 * subprocess — an entry that skipped this step used to run with an undefined
 * output cap.
 */
function parseLaunch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (typeof raw.bin !== 'string' || raw.bin === '') return null
  const argvRaw = Array.isArray(raw.argv) ? raw.argv.filter((a) => typeof a === 'string') : ['{task}']
  const env = {}
  if (raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
    for (const [key, value] of Object.entries(raw.env)) {
      if (typeof value === 'string') env[key] = value
    }
  }
  const keepEnv = Array.isArray(raw.keepEnv) ? raw.keepEnv.filter((k) => typeof k === 'string') : []
  const positive = (value, fallback) =>
    (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback)
  const argvList = (value) =>
    (Array.isArray(value) ? value.filter((a) => typeof a === 'string') : [])
  const permFlags = {}
  if (raw.permFlags && typeof raw.permFlags === 'object' && !Array.isArray(raw.permFlags)) {
    for (const [key, value] of Object.entries(raw.permFlags)) {
      const list = argvList(value)
      if (list.length > 0) permFlags[key] = list
    }
  }
  return {
    bin: raw.bin,
    argv: argvRaw.length > 0 ? argvRaw : ['{task}'],
    env,
    keepEnv,
    permFlags,
    defaultPermFlags: argvList(raw.defaultPermFlags),
    timeoutMs: positive(raw.timeoutMs, DEFAULT_LAUNCH_TIMEOUT_MS),
    graceMs: positive(raw.graceMs, DEFAULT_LAUNCH_GRACE_MS),
    maxBytes: positive(raw.maxBytes, DEFAULT_LAUNCH_MAX_BYTES),
  }
}

/**
 * Environment for one launched agent.
 *
 * Handing the subprocess layer an explicit env does not ADD to the inherited
 * one, it OVERRIDES it (the runner deletes same-named inherited keys, then
 * pushes ours) — so the scrubbing the host would have done has to be repeated
 * here, or it silently does not happen. Two families are dropped: secrets, and
 * every `DSH_*` value, because those are harness facts (`DSH_HOME`,
 * `DSH_SESSION_ID`, `DSH_SUBPROCESS_*`), not the agent's business — handing an
 * external process the session identity is not a cosmetic leak. `keepEnv`
 * remains the escape hatch.
 */
export function buildChildEnv(launch) {
  const out = {}
  const keep = new Set((launch.keepEnv || []).map((k) => k.toUpperCase()))
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (!keep.has(upper) && (SENSITIVE_ENV_PATTERN.test(key) || upper.startsWith('DSH_'))) continue
    out[key] = value
  }
  for (const [key, value] of Object.entries(launch.env || {})) out[key] = value
  return out
}

// cmd.exe re-parses the entire command line, so an argument containing any of
// these is split or redirected before the child ever sees it. `^` is cmd's own
// escape: cmd removes it and the child receives the literal character.
const forCmd = (s) => s.replace(/[&|<>^]/g, '^$&')

/**
 * Resolve, spawn and collect one launch recipe.
 *
 * Resolution order matters: prefixing the unified dir would turn an absolute
 * path into a nonsense path, so absolute paths are tried as-is first.
 *
 * @returns a plain result object; never throws.
 */
/**
 * Translate a permission level into this CLI's own flags.
 *
 * When no level was given (or the level is not in the map) this falls back to
 * `defaultPermFlags`. That fallback is not cosmetic: a headless CLI with no
 * explicit approval posture either refuses to write files (codex defaults to
 * `read-only`) or blocks waiting for an approval nobody can click.
 */
function resolvePermFlags(launch, permission) {
  const key = String(permission == null ? '' : permission).trim().toLowerCase()
  const map = launch.permFlags || {}
  if (key !== '' && Array.isArray(map[key]) && map[key].length > 0) return map[key]
  return Array.isArray(launch.defaultPermFlags) ? launch.defaultPermFlags : []
}

/**
 * 子进程输出里出现"解不开的本地化报错"时，附一句说明。
 *
 * 成因（真机确认）：cmd.exe 按系统代码页（简中是 936/GBK）输出，宿主按 UTF-8
 * 解码，于是「系统找不到指定的路径。」变成一串 U+FFFD 和错字。
 * 这是**宿主侧的解码行为**，插件拿不到原始字节，无法无损还原 —— 所以只做两件事：
 *   ① 让模型/用户知道"这不是乱码故障，是一句系统报错"；
 *   ② 给出最常见的含义，省得每次都靠猜。
 *
 * 不谎报：原文照旧保留在前面，说明追加在后面。
 */
function noteUndecodable(text) {
  if (typeof text !== 'string' || text === '') return text
  const bad = (text.match(/\uFFFD/g) || []).length
  if (bad < 2) return text
  return text + '（上面这段是系统命令的本地化报错，编码不兼容、无法解码；按经验通常是"找不到指定的程序或路径"）'
}

async function runLaunch(ctx, launch, { task, model, permission, image, workspace, signal }) {
  // 已经取消的调用不要再拉起进程。
  //
  // 用户点了停止、或这一轮已经结束时，宿主的 signal 是 aborted 状态；此时再
  // spawn 一个 CLI，进程没人读输出、也没人收尸 —— 只会留下孤儿进程和账单。
  // 直接如实回报，比"启动了但结果没人要"干净。
  if (signal && signal.aborted) {
    return { ok: false, error: '本次调用已被取消，没有启动任何进程' }
  }
  const permFlags = resolvePermFlags(launch, permission)
  const args = []
  for (const token of launch.argv) {
    // `{permflags}` expands into SEVERAL arguments: one level can be two tokens
    // (`-s read-only`). Everything else is a 1:1 string template.
    if (token === '{permflags}') {
      for (const flag of permFlags) args.push(flag)
      continue
    }
    args.push(
      expandLauncherToken(token)
        .split('{task}').join(task)
        .split('{model}').join(model || '')
        .split('{permission}').join(permission || '')
        // `{image}` is an optional image path. Only entries whose argv mentions it
        // get one; others simply never see the token. Measured: Codex is the only
        // CLI here that accepts an image (`-i/--image`), and DSH hands the model a
        // real path for a user attachment, so this can be wired end to end.
        .split('{image}').join(image || ''),
    )
  }

  // 空占位符不许变成"空参数"。
  //
  // 用户没指定模型 / 图片时，`--model {model}` 会展开成 `--model ""`。很多 CLI
  // 把空串当成一个真实（非法）的值 —— 于是"没传这个参数"悄悄变成了"传了个坏值"。
  // 实测 argv 里真的出现过空字符串。
  //
  // 处理：丢掉空参数；如果它前面紧跟一个 `--flag` 形式的字面量，也一起丢掉，
  // 免得留下一个没有值的开关。
  for (let i = args.length - 1; i >= 0; i--) {
    if (args[i] !== '') continue
    args.splice(i, 1)
    if (i > 0 && /^--?[A-Za-z][\w-]*$/.test(args[i - 1])) args.splice(i - 1, 1)
  }

  let resolved = null
  for (const candidate of [launch.bin, path.join(cliBinDir(), launch.bin)]) {
    try {
      resolved = await ctx.subprocess.resolveExecutable(candidate, undefined, signal)
    } catch {
      resolved = null
    }
    if (resolved) break
  }
  if (!resolved) {
    return { ok: false, error: `找不到可执行文件 ${launch.bin}（已查找统一目录 ${cliBinDir()}）` }
  }

  // Windows: an npm/batch shim (.cmd/.bat) cannot be spawned directly.
  //
  // It has to go through cmd.exe, which re-parses the whole command line — so
  // ONLY this branch gets `^`-escaping. A real executable receives argv
  // verbatim, and escaping there would corrupt its arguments instead.
  let argv = [resolved, ...args]
  if (/\.(cmd|bat)$/i.test(resolved)) {
    // Literal 'cmd.exe', not ComSpec: the offline verification pins the exact
    // argv shape (`['cmd.exe','/d','/c', …]`), and PATH resolution of the
    // literal is what the original did.
    argv = ['cmd.exe', '/d', '/c', resolved, ...args.map(forCmd)]
  }

  // Default to '.', not undefined: the offline verification pins the cwd handed
  // to the subprocess layer, and omitting it would let the runner pick its own.
  const cwd = workspace || '.'
  const env = buildChildEnv(launch)
  const io = {
    stdin: 'ignore',
    stdout: { maxBytes: launch.maxBytes },
    stderr: { maxBytes: launch.maxBytes },
  }

  // Arm the deadline here, in this layer.
  //
  // The subprocess layer has no overall timeout — only `graceMs`, which is "how
  // long to wait after a termination request before killing", not a deadline.
  // A wedged agent (a gateway that never answers, say) would otherwise own the
  // turn forever with nothing to stop it. Relaying the caller's abort signal
  // and the deadline into ONE controller means "the user stopped it" and "it
  // timed out" travel the same, already-proven abort path.
  const deadlineMs = Math.min(launch.timeoutMs, MAX_TIMER_DELAY_MS)
  const control = new AbortController()
  const relayAbort = () => control.abort()
  if (signal) {
    if (signal.aborted) control.abort()
    else signal.addEventListener('abort', relayAbort, { once: true })
  }
  let timedOut = false
  const deadline = setTimeout(() => {
    timedOut = true
    control.abort()
  }, deadlineMs)
  // Deliberately NOT unref'd. An unref'd timer does not keep the loop alive, so
  // if nothing else is pending the deadline is simply skipped and the call hangs
  // forever — which is the exact failure this deadline exists to prevent. The
  // timer cannot outlive the call anyway: `release()` below always clears it,
  // and while a real child is running its process handle holds the loop open.

  const release = () => {
    clearTimeout(deadline)
    if (signal) signal.removeEventListener('abort', relayAbort)
  }

  let handle
  try {
    handle = ctx.subprocess.spawn({ argv, cwd, env, signal: control.signal, stdio: io, graceMs: launch.graceMs })
  } catch (error) {
    release()
    return { ok: false, error: '无法启动 ' + launch.bin + '：' + String((error && error.message) || error) }
  }

  // 硬兜底：即使宿主没响应我们发的中止信号，也**不能**让这一轮永远挂着。
  //
  // 正常的契约是「abort 信号 → 宿主杀掉子进程 → done 落地」。但那是宿主的
  // 承诺，不是我们的保证：只要它没做到，`await handle.done` 就是无限等待，
  // 整个对话轮次跟着卡死 —— 而且用户看到的是"没反应"，最难排查的一种。
  //
  // 所以这里再套一层保险：等到 deadline + graceMs + 1 秒还没有结果，就自己
  // 收场并如实报告"宿主未响应中止"。它不该被触发；一旦触发，说明上游有 bug，
  // 而这一层保证我们仍然能给出一个明确的失败原因。
  const hardMs = Math.min(deadlineMs + Math.max(0, launch.graceMs || 0) + 1000, MAX_TIMER_DELAY_MS)
  let hardTimer = null
  let outcome
  try {
    outcome = await Promise.race([
      handle.done,
      new Promise((_resolve, reject) => {
        hardTimer = setTimeout(() => {
          try { if (handle && typeof handle.kill === 'function') handle.kill() } catch { /* ignore */ }
          const err = new Error('宿主未响应中止信号（等了 ' + Math.round(hardMs / 1000) + ' 秒）')
          err.__pickerHardTimeout = true
          reject(err)
        }, hardMs)
      }),
    ])
  } catch (error) {
    if (hardTimer) clearTimeout(hardTimer)
    release()
    const hard = error && error.__pickerHardTimeout === true
    return {
      ok: false,
      aborted: hard || timedOut,
      error: timedOut || hard
        ? (launch.bin + ' 超过 ' + Math.round(deadlineMs / 1000) + ' 秒未返回，已中止'
          + (hard ? '（宿主未响应中止信号，已由插件强制收场）' : ''))
        : (launch.bin + ' 运行中断：' + String((error && error.message) || error)),
    }
  }
  if (hardTimer) clearTimeout(hardTimer)
  release()

  // The kill also settles `done` normally, so the deadline has to be checked on
  // the success path too — otherwise a timed-out run would be reported as a
  // plain non-zero exit and the real reason would be lost.
  if (timedOut) {
    return { ok: false, error: launch.bin + ' 超过 ' + Math.round(deadlineMs / 1000) + ' 秒未返回，已中止' }
  }

  const read = (key) => {
    try {
      const collected = handle.collected && handle.collected[key]
      if (!collected) return { text: '', lossy: false, spillPath: null }
      const got = collected.readFrom(0) || {}
      return {
        text: typeof got.text === 'string' ? got.text : '',
        lossy: got.lossy === true,
        spillPath: typeof got.spillPath === 'string' ? got.spillPath : null,
      }
    } catch {
      return { text: '', lossy: false, spillPath: null }
    }
  }
  const stdoutRead = read('stdout')
  const stderrRead = read('stderr')
  const stdout = stdoutRead.text
  const stderr = stderrRead.text
  const exitCode = outcome && typeof outcome.exitCode === 'number' ? outcome.exitCode : null
  // `argv` 一并返回：失败时调用方要把它写进日志，好判断"参数拼得对不对"。
  // 只读用途，调用方只在 !ok 时展示，且会把正文替换成占位符。
  const out = { ok: exitCode === 0, exitCode, argv: args.slice(), stdout, stderr: stderr.trim() }

  // Report truncation instead of hiding it.
  //
  // `readFrom(0)` is LOSSY once the collector had to drop anything: it then
  // returns the retained TAIL window, not the delta from byte 0. This code used
  // to keep only `.text`, so a run whose output exceeded `maxBytes` (default
  // 200 KB) came back looking like a complete answer — and `ok` is decided by
  // the exit code, so it even reported success. For a chat agent, whose reply
  // the host model is told to relay VERBATIM, that silently hands the user a
  // truncated reply as if it were the whole thing.
  if (stdoutRead.lossy || stderrRead.lossy) {
    out.truncated = true
    out.truncatedNote =
      `输出超过上限（${launch.maxBytes} 字节），下面只有**末尾**的部分，开头已被丢弃`
      + (stdoutRead.spillPath ? `。完整输出见：${stdoutRead.spillPath}` : '，且无法恢复（未启用落盘溢出）')
      + '。不要把这里的内容当作完整结果；必要时让任务把结果写到文件再分段读取。'
  }

  if (!out.ok && out.error === undefined) {
    // A failure must always say WHY. Without this, a killed-but-talkative run
    // returned `ok:false` with no `error` at all, and the reason was simply lost.
    const tail = stderr.trim().split('\n').slice(-4).join(' | ')
    const rawError = tail !== ''
      ? tail
      : (exitCode === null
        ? '外部 Agent 被中止，没有正常退出（也没有输出错误信息）'
        : stderr.trim() === ''
          ? '外部 Agent 没有返回任何内容'
          : '退出码 ' + exitCode + '（详情见 stdout）')
    // 解不开的本地化报错附一句说明（见 noteUndecodable 的注释）
    out.error = noteUndecodable(rawError)
  }
  return out
}

/**
 * The roster's tool names, whichever executor kind they use.
 *
 * `tool` entries borrow a tool from another plugin (Claude Code / Codex), and
 * `launch` entries get theirs registered by this plugin — but they are the SAME
 * kind of thing from the selector's point of view: "the tool that runs agent X".
 */
function agentToolNames(roster) {
  const names = new Map()
  for (const entry of roster) {
    const name = entry.launch ? (entry.tool || ('cli_' + entry.id + LAUNCH_TOOL_SUFFIX)) : entry.tool
    if (typeof name === 'string' && name !== '') names.set(name, entry)
  }
  return names
}

/**
 * 闸门规则的「人话版」，只给 UI 的机制说明面板显示用。
 *
 * ⚠️ 它和紧跟着的 `agentToolGuard` 是**同一套语义的两处表达**：改闸门时这里必须
 * 一起改。没法自动生成——那些规则是 `if` 语句，不是数据。放在紧邻位置，是为了让
 * 改动的人一眼就看到它。
 *
 * （而「模型收到的指令原文」那一项**不是**这样：它由 `/inspect` 直接调用
 * `modeGuidance()` 得到，和提示段共用同一个函数，所以不可能漂移。）
 */
// Gate rules and notes are localized from the shared dictionaries by
// `gateRules(locale)` / `gateNotes(locale)` when `/inspect` is served.

/**
 * A synchronous accept/deny check for one agent-backed tool call.
 *
 * SEMANTICS (mode "B", chosen by the user 2026-09-21):
 *   - an agent is selected IN THIS SESSION, and it IS the one being called -> allow
 *   - an agent is selected in this session, but a DIFFERENT one is called   -> deny
 *   - NO agent selected in this session                                     -> allow
 *
 * "This session" is essential: the choice is per conversation, so the predicate
 * resolves it from the execution's own agent (`exec.agent`) rather than from one
 * process-wide value. A call from a session that never chose anything is the
 * unset case, never another session's choice.
 *
 * The last case matters: "不指定" means plain conversation, not "forbid all
 * agents". A user who explicitly asks for Codex by name in plain conversation
 * must still get it. The mode only decides the DEFAULT executor; it does not
 * take away explicit requests.
 *
 * HARD REQUIREMENT (this is what broke the whole tool system once): DSH's
 * `tools.guard()` takes a **synchronous** predicate and calls it as
 * `guard(exec)`; it does no awaiting. An `async` guard returns a Promise, so
 * `guard(exec)` throws `guard is not a function` — and because a plain-context
 * guard applies to EVERY tool in the Host, that single mistake rejects every
 * tool call in the app, not just this plugin's.
 *
 * Therefore this function must (a) be a plain function, and (b) do no I/O. It
 * reads the active mode from the caller's in-memory cache, which `apply()`
 * keeps in sync with the state file.
 *
 * @param exec - tool execution request; `exec.name` is the tool being called and
 *   `exec.agent` identifies the session that is calling. `exec.signal` carries the
 *   turn identity used to lock the choice for the whole turn.
 * @param lookupMode - (exec) => active mode id for that turn, or null.
 *   Synchronous. Production passes `modeForTurn` (turn-locked); `cachedGuardMode`
 *   is the underlying live read, used directly by tests.
 * @returns undefined to allow, or a reason string to deny.
 */
export function agentToolGuard(roster, lookupMode) {
  const owned = agentToolNames(roster)
  // Every id the roster knows. Used below to recognise a mode that refers to an
  // agent which no longer exists.
  const knownIds = new Set(roster.map((e) => (e && typeof e.id === 'string' ? e.id : '')).filter((x) => x !== ''))
  const activeNameOf = (id) => {
    const found = roster.find((e) => e.id === id)
    return found ? found.name : id
  }
  // Diagnostics for the one blind spot this design has: if the execution
  // carries no session identity, the gate cannot tell "this session chose
  // nothing" from "we cannot tell which session this is", and it fails open.
  // That is the right default (never block a legitimate call), but it must be
  // VISIBLE — otherwise a mode that silently stopped applying would look like
  // the plugin doing nothing. One line per tool name, not per call.
  const seen = new Set()
  let sawStale = false
  // 同上：缺配方导致"不能当执行体"这种情况也只记一次。
  let sawUnusable = false
  // 放行过哪些工具（每个只记一次）—— 用来区分"模型没调用"和"调用了但别处失败"。
  const allowedSeen = new Set()
  // 自查工具被拦时也只记一次，别刷屏
  const selfWorkDenied = new Set()
  return (exec) => {
    try {
      const name = exec && typeof exec.name === 'string' ? exec.name : ''
      const entry = owned.get(name)
      // 先算"这个会话选的是谁" —— 下面的自查工具拦截需要它。
      const activeNow = lookupMode(exec)
      const activeEntryNow = activeNow === null || activeNow === undefined
        ? null
        : (roster.find((e) => e && e.id === activeNow) || null)
      // 选中了**任务型**执行体时，模型不许自己动手。
      //
      // 只拦 SELF_WORK_TOOLS（shell / 写文件之类）；read / grep / glob 照常放行。
      // needsRecipe 的成员不可调用，那种情况不拦（否则用户什么都干不了）。
      const selfWorkBlocked = Boolean(
        activeEntryNow
        && activeEntryNow.kind !== 'chat'
        && activeEntryNow.needsRecipe !== true,
      )
      if (!entry) {
        if (!selfWorkBlocked || !SELF_WORK_TOOLS.has(name)) return undefined
        if (!selfWorkDenied.has(name)) {
          selfWorkDenied.add(name)
          diagnose(`闸门：拦下自查工具 ${name}（当前执行体是「${activeEntryNow.name}」，任务应交给它）`)
        }
        return translate(localeForSession(sessionKeyOf(exec)), 'guard.selfWork', {
          name: activeEntryNow.name,
          tool: name,
          agentTool: activeEntryNow.tool || ('cli_' + activeEntryNow.id + LAUNCH_TOOL_SUFFIX),
        })
      }
      // The execution's own agent identifies the session that is calling.
      const key = sessionKeyOf(exec)
      if (key === null && !seen.has(name)) {
        seen.add(name)
        diagnose(`闸门：${name} 的调用没有会话标识（按未指定放行）——若模式看起来不生效，先查这里`)
      }
      const active = lookupMode(exec)
      // No default executor: plain conversation, explicit requests go through.
      if (active === null || active === undefined) return undefined
      // A mode id that is no longer in the roster is NOT a default executor.
      //
      // Reachable by the workflow the roster file itself invites: agents.json is
      // user-editable, so deleting an agent (or renaming its id) leaves every
      // session that had chosen it holding a mode that resolves to nothing. The
      // prompt section already renders that as "未指定" (`entryForCached` ->
      // null). The gate MUST agree: otherwise the model is told "no executor,
      // just talk", while every explicit "use Claude Code" is refused with a
      // reason naming an agent the section just said does not exist. Treat it
      // exactly as unset.
      if (!knownIds.has(active)) {
        if (!sawStale) {
          sawStale = true
          diagnose(`闸门：会话里记录的默认执行体「${active}」不在名册中（按未指定放行）——通常是它已从 agents.json 删除`)
        }
        return undefined
      }
      // 与 entryForCached / scanAgents 同一条规则：needsRecipe 的成员没有工具，
      // 不能当默认执行体。它的 id 还在名册里，所以上面那条"不在名册"的检查
      // 抓不到它 —— 必须单独判一次，否则三个读者会对同一件事给出不同答案。
      const activeEntry = roster.find((e) => e.id === active)
      if (activeEntry && activeEntry.needsRecipe === true) {
        if (!sawUnusable) {
          sawUnusable = true
          diagnose(`闸门：默认执行体「${activeNameOf(active)}」没有启动配方（工具不存在）—— 按未指定放行，避免把其他 Agent 一起封死`)
        }
        return undefined
      }
      // 还有一种"没有工具"的情况：名册给了配方，但**注册那一步把它跳过了** ——
      // 配方里引用的启动脚本在本机不存在（真机诊断 2026-10-24 就是这种：
      // dsh-clis\bin 整个目录都不存在，10 个条目的 *.ps1 全缺）。
      //
      // 这种条目的 needsRecipe 是 false（它确实有配方），于是上面那条放行抓不到它。
      // 结果就是用户遇到的"不能对话"：会话里选中的 qwen 没有工具，闸门却坚持
      // "请改用 Qwen Code 对应的工具"，而那个工具根本不存在 —— 什么都调不了。
      //
      // 判据优先用**配置事实**（配方引用的脚本在不在），它不依赖任何全局状态，
      // 单独测这个函数时也成立；注册集合只在它已经有内容时才作为第二重校验。
      const toolNameOf = (e) => (e && e.tool) || ('cli_' + (e && e.id) + '_direct')
      const refsMissing = activeEntry && activeEntry.launch ? launchMissingRefs(activeEntry.launch) : []
      const notRegistered = REGISTERED_LAUNCH_TOOLS.size > 0
        && activeEntry
        && activeEntry.launch
        && !REGISTERED_LAUNCH_TOOLS.has(toolNameOf(activeEntry))
      if (activeEntry && (refsMissing.length > 0 || notRegistered)) {
        if (!sawUnusable) {
          sawUnusable = true
          diagnose(`闸门：默认执行体「${activeNameOf(active)}」没有可用工具`
            + (refsMissing.length ? `（配方引用的 ${refsMissing.join(', ')} 在本机不存在）` : '（注册没成功）')
            + ' —— 按未指定放行，避免把其他 Agent 一起封死')
        }
        return undefined
      }
      if (active === entry.id) {
        // 放行也记一行（同一个工具名只记一次）。
        //
        // 这是"模型到底有没有试图调用"的唯一证据：它调了、闸门放行、但后面
        // 没留下"调用"日志 → 失败发生在 execute 之前（宿主层）；它压根没调 →
        // 不会有这行。2026-10-26 的报告里两者都没有，正好说明模型一次都没试。
        if (!allowedSeen.has(entry.id)) {
          allowedSeen.add(entry.id)
          diagnose(`闸门：放行 ${name}（当前执行体「${activeNameOf(active)}」就是它）`)
        }
        return undefined
      }
      const activeName = activeNameOf(active)
      return translate(localeForSession(sessionKeyOf(exec)), 'guard.wrongAgent', {
        active: activeName,
        name: entry.name,
      })
    } catch {
      // A guard that throws must never block the turn; fail open.
      return undefined
    }
  }
}

/**
 * Append a startup diagnostic line to `<DSH_HOME>/agent-picker.log`.
 *
 * DSH gives a web plugin no reachable log sink (there is no log file for it and
 * console output goes to the Electron main process), so a registration failure
 * is otherwise completely invisible. This is deliberately best-effort: a
 * diagnostic must never be able to break the plugin or a tool call.
 *
 * `DSH_AGENT_PICKER_LOG` overrides the destination. The offline harness sets it
 * so its own noisy startup runs do not pollute the deployment's log — otherwise
 * the one file you rely on when something breaks fills up with test output.
 */
/**
 * 本进程里**真正注册成功**的 Agent 工具名。
 *
 * 闸门需要这个，而不是再猜一遍配置：名册给了配方、但配方引用的启动脚本在本机
 * 不存在时，registerLaunchTools 会跳过注册；此时若闸门仍按"它有工具"处理，
 * 就会把会话锁死（真机上的"不能对话"就是这么来的）。
 */
const REGISTERED_LAUNCH_TOOLS = new Set()
/** 本插件自己的版本号（从 package.json 读；装在 node_modules 里也一样成立）。 */
const PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  } catch { return 'unknown' }
})()

/**
 * 这个启动程序在本机存在吗？
 *
 * 绝对路径 → 直接看文件；裸名 → 先在 PATH 上找，再在"管理目录"（cliBinDir）里找。
 * 探测层和管理目录必须用同一套判断，否则会出现"探测器说找到了、这里说没装"的
 * 自相矛盾 —— 那种矛盾会让一条本来可用的条目凭空消失。
 */
function launchPresent(bin) {
  if (typeof bin !== 'string' || bin.trim() === '') return false
  if (path.isAbsolute(bin)) return existsSync(bin)
  return Boolean(resolveOnPath(bin, process.env) || resolveInDir(bin, cliBinDir(), process.env))
}

/**
 * 一条配方 argv 里"像文件"的引用（展开 `{cliDir}` 之后）。
 *
 * 存在的理由：`launch.bin` 是 `powershell.exe` 时，任何 Windows 上都能找到它，
 * 于是"这条配方能跑"会被判成 true —— 但真正要执行的 `codex-dsh.ps1` 可能根本
 * 不存在。真机诊断报告（2026-10-22）里就是这样：工具注册成功、列表里也有，
 * 用户一点就报错。
 *
 * 两条"别误伤"的规矩：
 *   1. 先展开 `{cliDir}/x.ps1` 这类占位符再判断 —— 拿原始模板查文件永远查不到，
 *      会把好好的配方误判成坏配方并覆盖掉。
 *   2. 相对路径（`./x.ps1`、`sub\x.ps1`）不参与判断 —— 相对于谁说不清，宁可放过。
 */
function launchRefTokens(launch) {
  const out = []
  if (!launch || !Array.isArray(launch.argv)) return out
  for (const raw of launch.argv) {
    if (typeof raw !== 'string' || raw === '') continue
    let t = raw
    try { t = expandLauncherToken(raw) } catch { t = raw }
    if (t.includes('{')) continue // 还有没展开的占位符 → 不是纯文件引用
    if (!/\.(ps1|cmd|bat|exe|sh|bash|mjs|cjs|js)$/i.test(t)) continue
    const hasSep = /[\\/]/.test(t)
    if (hasSep && !path.isAbsolute(t)) continue // 相对路径：不判断
    out.push(t)
  }
  return out
}

/** 配方里引用的文件，哪些在本机找不到。 */
/** 配方里引用的文件，哪些在本机找不到（argv 里的脚本 token）。 */
function launchMissingRefs(launch) {
  return launchRefTokens(launch).filter((t) => !launchPresent(t))
}

/**
 * `launch.bin` 本身在本机能不能解析到。
 *
 * ⚠ 不要用 expandLauncherToken：它对裸文件名（powershell.exe）会按设计映射到
 *   <cliBinDir>/powershell.exe（那是 argv 的语义），于是"bin = powershell.exe"
 *   会被判成缺失 —— 实测那样会把真名册 11 条删掉 10 条。
 *
 * 而且这个结论**只用于提示，不用于删除**：删用户条目风险太高，
 * 说清楚"这个条目的启动程序找不到"就够了。
 */
function launchBinMissing(launch) {
  try {
    if (!launch || typeof launch.bin !== 'string' || launch.bin === '') return null
    let bin = launch.bin
    if (bin.startsWith('{cliDir}')) bin = expandLauncherToken(bin)
    if (bin.includes('{')) return null
    const hasSep = /[\\/]/.test(bin)
    if (hasSep && !path.isAbsolute(bin)) return null
    return launchPresent(bin) ? null : bin
  } catch {
    return null
  }
}

function diagnose(line) {
  try {
    const override = process.env.DSH_AGENT_PICKER_LOG
    const file = (typeof override === 'string' && override.trim() !== '')
      ? override.trim()
      : path.join(dshHome(), 'agent-picker.log')
    const stamp = new Date().toISOString()
    // **同步**追加，不是 fire-and-forget。
    //
    // 异步 appendFile 会短暂持有一个文件句柄 —— 平时无害，但任何"删掉 DSH_HOME"
    // 的动作（测试套件清理临时目录、用户重置插件状态）都会撞上 EPERM，而 Windows
    // 上 rmSync 的 maxRetries 对这种 EPERM 并不生效：删不掉就是删不掉。
    // 每次开机只写十几行、每行一百多字节，同步写完全不必心疼。
    appendFileSync(file, `[${stamp}] ${line}\n`, 'utf8')
  } catch { /* ignore */ }
  try { console.log('[dsh-agent-picker] ' + line) } catch { /* ignore */ }
}

/**
 * Register executor tools for every roster entry that declares an inline
 * `launch` recipe. Entries carrying `tool` are skipped on purpose: that tool
 * belongs to another plugin, and shadowing a registered name is a bug.
 *
 * Never throws — a bad recipe degrades to "this one agent is not callable".
 */
export function registerLaunchTools(ctx, roster, locale = activeLocale) {
  const disposers = []
  const owned = []
  diagnose(`registerLaunchTools: roster=${Array.isArray(roster) ? roster.length : 'not-array'} 项`)
  if (!ctx || typeof ctx.tools?.register !== 'function') {
    diagnose('registerLaunchTools: 中止 —— ctx.tools.register 不是函数')
    return { setLocale() {}, dispose() {} }
  }
  const taken = ctx.tools.registeredNames instanceof Set ? ctx.tools.registeredNames : null
  diagnose(`registerLaunchTools: registeredNames 可见=${taken !== null}${taken ? ' 现有=' + taken.size : ''}`)

  for (const entry of roster) {
    if (!entry.launch) {
      diagnose(`  跳过 ${entry.id}：无 launch 配方（借用 ${entry.tool}）`)
      continue
    }
    // 配方里引用的启动脚本在本机不存在 → **不要注册这个工具**。
    //
    // 真机诊断（2026-10-24）：那台机器上 C:\Users\<用户>\dsh-clis\bin 整个目录
    // 都不存在，名册里 10 个条目的 launch 全是
    //   powershell.exe -File qwen-dsh.ps1 …
    // 旧的判断只看 launch.bin（powershell.exe，永远存在），于是 11 个工具全部
    // 注册成功 —— 用户在列表里选中 qwen，闸门放行，调用必然报
    // "qwen-dsh.ps1 不存在"。这是最难受的一种失败：能点，但必错。
    //
    // 宁可让它"不可选"，也不要给一个必炸的按钮。
    const missingRefs = launchMissingRefs(entry.launch)
    if (missingRefs.length > 0) {
      diagnose(`  跳过 ${entry.id}：配方引用的 ${missingRefs.join(', ')} 在本机不存在 —— 注册了也只会报错`)
      continue
    }
    const toolName = entry.tool || ('cli_' + entry.id + LAUNCH_TOOL_SUFFIX)
    if (taken !== null && taken.has(toolName)) {
      // 名字被占用 = 这个工具**已经存在**（由别的插件提供，比如 dsh-sub-cli 的
      // cli_claude_direct）。所以它算"有工具"，闸门不该因为"我们没注册"而放行。
      REGISTERED_LAUNCH_TOOLS.add(toolName)
      diagnose(`  跳过 ${entry.name}：工具名 ${toolName} 已被占用（视为可用，闸门照常管）`)
      continue
    }
    try {
      diagnose(`  正在注册 ${toolName} …`)
      const definition = defineTool({
        name: toolName,
        description: toolDescription(entry, locale),
        // `prompt` is canonical. It is intentionally not schema-required so a
        // call using the legacy alias `task` still reaches execute().
        parameters: toolParameters(entry, locale),
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args, exec) {
          const a = args || {}
          const pick = (v) => (typeof v === 'string' && v !== '' ? v : '')
          const prompt = pick(a.prompt) || pick(a.task)
          if (prompt === '') {
            return {
              agent: entry.id,
              name: entry.name,
              ok: false,
              error: translate(localeForSession(sessionKeyOf(exec)), 'tool.missingPrompt'),
            }
          }
          // 调用前后各记一行 —— 这是整整查了六轮才补上的空白。
          //
          // 之前 agent-picker.log 只记"注册了什么"，而**一次调用成功还是失败、
          // 进程退出码是什么、stderr 说了什么，一个字都没有**。于是真机报告
          // 只能证明"插件按设计在工作"，却证明不了"点了之后发生了什么"，
          // 每一轮都只能靠猜。
          //
          // 正文不记（可能很长、也可能是隐私），只记字数和最终 argv。
          const t0 = Date.now()
          try {
            diagnose(`调用 ${entry.id}：${entry.launch.bin} · 正文 ${prompt.length} 字`
              + (a.model ? ' · model=' + a.model : '')
              + (a.permission ? ' · permission=' + a.permission : ''))
          } catch { /* ignore */ }
          const result = await runLaunch(ctx, entry.launch, {
            task: prompt,
            model: pick(a.model),
            permission: pick(a.permission),
            image: pick(a.image),
            workspace: pick(a.workspace),
            signal: exec && exec.signal,
          })
          try {
            const ms = Date.now() - t0
            const err = typeof result?.error === 'string' ? result.error : ''
            const se = typeof result?.stderr === 'string' ? result.stderr.trim() : ''
            const so = typeof result?.stdout === 'string' ? result.stdout.trim() : ''
            diagnose(`返回 ${entry.id}：ok=${result && result.ok === true}`
              + (typeof result?.exitCode === 'number' ? ' exit=' + result.exitCode : '')
              + ' 用时=' + ms + 'ms'
              + (err ? ' · error=' + err.slice(0, 300).replace(/\s+/g, ' ') : '')
              + (se && (result?.ok !== true) ? ' · stderr=' + se.slice(0, 300).replace(/\s+/g, ' ') : '')
              // 失败时 **stdout 也记**。
              //
              // 2026-10-29 的教训：codex 那次失败只留下 stderr 的
              // "Reading additional input from stdin..."，而它真正想说的话
              // 很可能在 stdout —— 只记一半等于让人对着半句话猜。
              + (so && (result?.ok !== true) ? ' · stdout=' + so.slice(0, 300).replace(/\s+/g, ' ') : ''))
            // 失败时把**展开后的 argv** 也记下来（正文换成占位符）。
            //
            // 这是判断"参数顺序/取值对不对"唯一的硬证据：`-p {permflags} {task}`
            // 展开成什么、有没有空参数、flag 拼得对不对，一眼就能看出来 ——
            // 否则只能对着"执行失败"四个字猜。
            if (result?.ok !== true && Array.isArray(result?.argv)) {
              const shown = result.argv.map((t) => {
                const s = String(t)
                if (s === prompt) return '<正文>'
                return s.length > 60 ? s.slice(0, 60) + '…' : s
              })
              diagnose(`  argv ${entry.id}：${JSON.stringify(shown)}`)
            }
          } catch { /* ignore */ }
          // 记一笔这次的结果：成功清掉标记，像"程序不存在"就记下来给下次扫描看。
          // 这是悬空 shim 唯一能补救的地方 —— 探测阶段验不出来。
          await noteLaunchOutcome(
            entry.id,
            result && result.ok === true,
            looksLikeMissing(result && result.error, result && result.stderr),
            result && result.error,
          )
          // ⚠ 返回给宿主的对象里**必须去掉 argv**。
          //
          // argv 是给日志用的（失败时好判断参数拼得对不对），但它的最后一个
          // 元素就是任务正文。原样返回等于把用户那段话再复制一遍交给模型：
          // 结果体积翻倍、模型还会把同一段内容看两遍。这一条是自检时抓出来的
          // —— 0.5.5 的第一版真的漏了。
          const { argv: _argvForLog, ...visible } = result
          // 失败时把"缺环境变量"这件事一并说清楚。
          //
          // 否则用户只看到 CLI 自己吐的一串帮助/报错文本（gemini 那次就是这样：
          // 真正的错因是缺 GEMINI_API_KEY，界面上却是一屏参数说明）。
          const noteParts = []
          if (Array.isArray(entry.missingEnv) && entry.missingEnv.length > 0) {
            noteParts.push(translate(localeForSession(sessionKeyOf(exec)), 'tool.missingEnvNote', {
              vars: entry.missingEnv.join(', '),
            }))
          }
          return {
            agent: entry.id,
            name: entry.name,
            ...visible,
            ...(noteParts.length > 0 ? { note: joinNotes(localeForSession(sessionKeyOf(exec)), noteParts) } : {}),
          }
        },
      })
      const registered = ctx.tools.register(definition)
      owned.push({ entry, definition })
      disposers.push(registered)
      // 记进"真正注册成功的集合"—— 闸门靠它判断选中的执行体到底有没有工具。
      REGISTERED_LAUNCH_TOOLS.add(toolName)
      const nowTaken = ctx.tools.registeredNames instanceof Set ? ctx.tools.registeredNames.has(toolName) : null
      diagnose(`  注册成功 ${toolName} -> ${entry.name}；registeredNames 现在包含它=${nowTaken}；disposer=${typeof registered}`)
    } catch (error) {
      diagnose(`  注册 ${entry.name} 失败: ${error && error.stack ? error.stack : String(error)}`)
    }
  }
  return {
    /**
     * Update only the localized schema fields on the existing definitions.
     * Re-registering would change registration identity and invalidate a
     * ResolvedToolSet already admitted for the current step.
     */
    setLocale(nextLocale) {
      for (const { entry, definition } of owned) {
        definition.description = toolDescription(entry, nextLocale)
        const localized = toolParameters(entry, nextLocale)
        const properties = definition.parameters && definition.parameters.properties
        if (properties && typeof properties === 'object') {
          for (const [name, spec] of Object.entries(localized)) {
            if (properties[name] && typeof properties[name] === 'object') {
              properties[name].description = spec.description
            }
          }
        }
      }
    },
    dispose() {
      for (const dispose of disposers) {
        try { if (typeof dispose === 'function') dispose() } catch { /* ignore */ }
      }
      // 卸载后这些名字不再代表"有工具"，否则重载后闸门会误判。
      for (const entry of roster) {
        try { REGISTERED_LAUNCH_TOOLS.delete((entry && entry.tool) || ('cli_' + (entry && entry.id) + '_direct')) } catch { /* ignore */ }
      }
    },
  }
}

/**
 * SYNCHRONOUS roster read, for the boot path.
 *
 * Why this exists (verified the hard way, from the diagnostic log):
 *   `cannot get required service "tools" in inactive context`
 * The executor effect is created and then torn down again moments later during
 * boot. Registering from a `readRoster().then(...)` callback therefore ran
 * AFTER that ctx went inactive: `ctx.tools.register()` returned a disposer and
 * logged success, but the definition landed in a dead context, so the agent's
 * registry view never contained the tool and every call failed with
 *   unknown tool "cli_openclaw_direct"
 *
 * The fix is to finish registration inside `apply()`, with no await in between.
 * `tools.guard()` survives the async path (it is context-independent), which is
 * why the guard reported success while the tool did not — that asymmetry was the
 * clue. Reading a small local JSON synchronously at boot is the right trade;
 * the API-facing `readRoster()` below stays async and authoritative.
 */
/**
 * The CONVENTION DIRECTORY: drop-in agent recipes.
 *
 * Kept next to the roster under `$DSH_HOME` so it follows the DSH install rather
 * than a fixed drive letter, and so two profiles on one machine do not share it
 * by accident. Anyone shipping an agent writes one `*.agent.json` here instead
 * of asking the user to edit a roster or a shell script.
 */
export function conventionDir() {
  return path.join(dshHome(), 'agent-picker.d')
}

/**
 * Layer the CONVENTION DIRECTORY on top of the roster.
 *
 * Any installer, script or sibling plugin can drop one self-describing file per
 * agent into:
 *
 *     $DSH_HOME/agent-picker.d/*.agent.json
 *
 * and the agent shows up without this plugin knowing anything about it. That is
 * the whole point: the picker stays generic, and whoever ships an agent owns its
 * recipe. Shape — same fields as a roster entry:
 *
 *     { "id": "my-agent", "name": "My Agent", "bin": "my-agent.ps1",
 *       "argv": ["-File", "{cliDir}/my-agent.ps1", "{task}"], "kind": "task" }
 *
 * A bare `bin`/`argv` filename is resolved against `cliBinDir()` by
 * `expandLauncherToken`, so a drop-in file stays machine-independent.
 *
 * Precedence: the roster still wins by id — an operator's hand-written entry is
 * never overridden by a drop-in file. Broken files are skipped individually and
 * reported, never fatal: one bad drop-in must not take the picker down.
 */
function loadConventionEntries() {
  const dir = conventionDir()
  let names
  try {
    if (!existsSync(dir)) return []
    names = readdirSync(dir).filter((f) => /\.agent\.json$/i.test(f))
  } catch (error) {
    console.warn('[dsh-agent-picker] convention dir unreadable (' + dir + '):', error)
    return []
  }
  const out = []
  for (const n of names) {
    const file = path.join(dir, n)
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      // Accept a single entry or an { agents: [...] } wrapper.
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.agents) ? parsed.agents : [parsed])
      for (const item of list) {
        const entry = normalizeEntry(item)
        if (entry) { entry.__from = 'convention:' + n; out.push(entry) }
        else console.warn('[dsh-agent-picker] convention file ' + n + ' has an unusable entry (needs id + name)')
      }
    } catch (error) {
      console.warn('[dsh-agent-picker] convention file ' + n + ' skipped:', String(error && error.message))
    }
  }
  if (out.length > 0) {
    console.log('[dsh-agent-picker] 约定目录并入 ' + out.length + ' 项：' + out.map((e) => e.id).join(', '))
  }
  return out
}

/**
 * Layer agent DISCOVERY on top of the roster.
 *
 * The roster is an override layer, not the whole story: an agent that is merely
 * INSTALLED on this machine should show up without anyone hand-writing a recipe.
 * Precedence, highest first:
 *
 *   1. the roster (packaged template or the user's own file)  <- wins, by id
 *   2. the convention dir ($DSH_HOME/agent-picker.d)          <- drop-in recipes
 *   3. discovered agents (PATH + cliBinDir)                   <- fills the gaps
 *   4. FALLBACK_ROSTER                                        <- already applied
 *
 * Nothing discovered may shadow a rostered id, so a hand-written recipe (with
 * its endpoint env, image argument, longer timeout…) always keeps control.
 *
 * An entry surfaced here is marked `available` only when it is actually
 * USABLE: the command resolved AND every env var it needs is present AND it
 * needs no background service. Otherwise it still appears, with a note saying
 * what is missing — a picker that silently hides a just-installed agent is
 * worse than one that shows it as "needs configuration".
 *
 * Escape hatch: `DSH_AGENT_PICKER_DISCOVER=0` turns BOTH extra layers off, which
 * is what the offline suites use so they keep asserting on the roster alone.
 */
function mergeDiscovered(roster) {
  const flag = process.env.DSH_AGENT_PICKER_DISCOVER
  if (flag === '0' || flag === 'false') return roster

  // --- layer 2: convention dir ---
  let merged = roster
  try {
    const conv = loadConventionEntries()
    if (conv.length > 0) {
      const have = new Set(merged.map((e) => e.id))
      merged = merged.concat(conv.filter((e) => !have.has(e.id)))
    }
  } catch (error) {
    console.warn('[dsh-agent-picker] convention layer failed (roster used):', error)
  }

  // --- layer 3: discovery ---
  let found
  try {
    // Where to look beyond PATH. cliBinDir is where managed wrappers live and is
    // NOT on PATH on this deployment (without it, codex is invisible). The
    // `~/.local/bin` convention is where pipx/uv and several agent installers
    // drop their launchers (aider lives there here) — also not on PATH.
    found = discoverAgents(process.env, [
      cliBinDir(),
      path.join(os.homedir(), '.local', 'bin'),
    ])
  } catch (error) {
    console.warn('[dsh-agent-picker] agent discovery failed (roster used as-is):', error)
    return merged
  }
  const have = new Set(merged.map((e) => e.id))
  // 名册里那条的启动目标在本机到底在不在 → 用模块级 launchPresent / launchMissingRefs
  // （下面注册工具时也要用同一套判断，所以不能再写一份局部的）
  const healed = []
  const extra = []
  for (const d of found) {
    // Anything that actually EXISTS on this machine goes into the list — including
    // the agents we can recognise but have no verified launch recipe for. Skipping
    // those (`continue` on empty argv) is why a machine could have Cursor installed
    // and show nothing at all: the user could not even tell it had been detected.
    if (!d.found || !d.exe) continue
    const hasRecipe = Array.isArray(d.argv) && d.argv.length > 0
    if (have.has(d.id)) {
      // 名册优先 —— 但只在它**在本机真能跑起来**的时候才优先。
      //
      // 这是 0.5.0 在真机上翻车的根因：那台机器装着新版，却有一份 0.4.1 时期
      // 留下的 agent-picker.agents.json —— claude 在里面是"借用型"（没有 launch），
      // 别的成员指向作者机器上的 *.ps1 包装器（本机根本没有）。名册优先级最高，
      // 于是这些条目永远坏着：日志一直"跳过 claude：无 launch 配方"，
      // 而自动发现明明已经找到了能用的 claude / qwen，却被这一行扔掉。
      //
      // 现在的规则：
      //   · 名册这条能跑（launch 存在且目标真的在）→ 完全不动它。
      //     用户可能故意指向自己的包装器（比如那个塞了 CODEX_HOME 的 codex 脚本），
      //     那种自定义不能被覆盖。
      //   · 名册这条跑不起来（没有 launch / 目标是本机不存在的绝对路径）
      //     且发现层有可用配方 → 用发现到的配方补上，并在说明里讲明白。
      //
      // 注意：**说明性字段也一起刷新**。曾经只补了 launch，结果列表上还挂着
      // 作者机器上的旧文案（"本地 CLI 2.1.278 · 走 DeepSeek 端点"）和旧版那种
      // "擅长：……（上网 ✅ 看图 ✅ 文档 ✅ 说话 ✅）"。用户的原话是：
      // 「检测别人电脑里有什么 agent 再自动把名字写上去，加上介绍也是同理」——
      // 名字和介绍同样属于"应该按这台机器的事实填"的部分。
      const existing = merged.find((e) => e.id === d.id)
      // "这条名册在本机能不能真的跑起来" —— 光看 launch.bin 不够。
      //
      // 真机诊断报告（2026-10-22，另一台电脑）：那份 0.4.x 名册里 codex/qwen 等
      // 条目的 launch 是
      //   powershell.exe -NoProfile -ExecutionPolicy Bypass -File codex-dsh.ps1 …
      // launch.bin 是 powershell.exe —— **任何 Windows 上都有**，于是判定"能跑"、
      // 自愈不触发；而真正要执行的 codex-dsh.ps1 在那台机器上根本不存在，
      // 一调用就失败。用户看到的现象是"工具明明注册了，点了却报错"。
      //
      // 所以还要检查 argv 里引用的脚本/可执行文件在不在。
      //
      // 两条"别误伤"的规矩（自检时想到的）：
      //   1. 先把 `{cliDir}/x-dsh.ps1` 这类占位符**展开**再判断 —— 拿原始模板去
      //      查文件永远查不到，会把好好的配方误判成坏配方并覆盖掉。
      //   2. 相对路径（`./x.ps1`、`sub\x.ps1`）不参与判断 —— 相对于谁说不清，
      //      宁可放过，也不要凭猜去覆盖用户的配置。
      //      只判断"绝对路径"和"裸文件名 + 脚本/可执行扩展名"两种。
      const rosterWorks = existing && existing.launch
        ? launchPresent(existing.launch.bin) && launchMissingRefs(existing.launch).length === 0
        : false
      if (existing && hasRecipe && !rosterWorks) {
        healed.push(d.id)
        // 把自愈后的最终配方记下来 —— 真机报告里最缺的第二样东西：
        // 知道"修好了"，却看不出修成了什么（bin 是哪个、argv 长什么样）。
        // 下一条报告只要贴这段，就能直接判断"配的对不对"，不用再猜。
        try {
          const finalArgv = d.argv.includes('{task}') ? d.argv.slice() : d.argv.concat(['{task}'])
          diagnose(`  自愈 ${d.id} -> ${d.exe} ${JSON.stringify(finalArgv)}`)
        } catch { /* ignore */ }
        merged = merged.map((e) => (e.id !== d.id ? e : {
          ...e,
          name: d.name || e.name,
          bin: d.exe,
          // ⚠ 必须过一遍 parseLaunch 补齐默认值，不能手搓一个"半成品"对象。
          //
          // 真机证据（2026-10-29 04:36:43）：自愈出来的 claude 一调用就报
          //   subprocess graceMs must be a positive finite number
          // 因为这里只写了 bin/argv/permFlags，`graceMs`/`timeoutMs`/`maxBytes`
          // 全是 undefined，而宿主 spawn 对 graceMs 是强校验 —— 直接拒绝启动。
          //
          // 这个 bug 从 0.5.x 就存在，却一直没暴露：作者本机 11 条都手写配方
          // （走 parseLaunch，默认值齐全），只有"名册里那行跑不起来、被自动发现
          // 接管"的机器才会踩到 —— 也就是另一台机器的 claude。
          launch: parseLaunch({
            bin: d.exe,
            argv: d.argv.includes('{task}') ? d.argv.slice() : d.argv.concat(['{task}']),
            permFlags: d.permFlags || undefined,
            defaultPermFlags: d.defaultPermFlags || undefined,
          }),
          // 自愈出来的条目同样要把"缺哪个环境变量"带上（否则 /selftest 拿不到），
          missingEnv: Array.isArray(d.missingEnv) ? d.missingEnv : [],
          needsRecipe: false,
          kind: d.kind === 'chat' ? 'chat' : 'task',
          // Preserve user-authored roster prose. Built-in keys fill only empty
          // fields; diagnostic discovery notes are appended after the user's note.
          desc: e.desc || '',
          descKey: e.desc ? null : (d.descKey || null),
          descParams: e.desc ? null : (d.descParams || null),
          expertise: e.expertise || '',
          expertiseKey: e.expertise ? null : (d.descKey || null),
          expertiseParams: e.expertise ? null : (d.descParams || null),
          note: e.note || '',
          noteParts: [
            { key: 'discovery.healed', params: { path: d.exe } },
            ...(d.permNoteKey ? [{ key: d.permNoteKey }] : []),
            ...(d.ready ? [] : [
              ...(d.missingEnv && d.missingEnv.length
                ? [{ key: 'discovery.missingEnv', params: { vars: d.missingEnv.join(', ') } }]
                : []),
              ...(d.needsServiceKey ? [{ key: d.needsServiceKey }] : []),
              ...(!d.missingEnv?.length && !d.needsServiceKey
                ? [{ key: 'discovery.installedNeedsConfig' }]
                : []),
            ]),
          ],
        }))
      } else if (existing && d.descKey && !existing.desc && !existing.descKey) {
        // A working legacy roster entry has no description yet. Fill it from
        // the built-in translation keys without overwriting user prose.
        merged = merged.map((e) => (e.id !== d.id ? e : {
          ...e,
          descKey: d.descKey,
          descParams: d.descParams || null,
          expertiseKey: d.descKey,
        }))
      }
      continue
    }
    const missing = d.missingEnv ? d.missingEnv.join(', ') : ''
    const noteParts = [{
      key: d.exeFrom === 'cliDir' ? 'discovery.autoCliDir' : 'discovery.auto',
      params: { path: d.exe },
    }]
    // 权限档对它无效时如实写出来，否则界面等于在骗人
    if (d.permNoteKey) noteParts.push({ key: d.permNoteKey })
    if (!hasRecipe) {
      noteParts.push({ key: 'discovery.noRecipe' })
    } else if (!d.ready) {
      if (missing) noteParts.push({ key: 'discovery.missingEnv', params: { vars: missing } })
      if (d.needsServiceKey) noteParts.push({ key: d.needsServiceKey })
    }
    extra.push({
      id: d.id,
      name: d.name,
      tool: 'cli_' + d.id + '_direct',
      bin: d.exe,
      // 没有配方就不可调用，所以这里必须 false —— 它会落到「可安装」区，
      // 并带上"需配置启动方式"的说明，而不是假装能用。
      available: hasRecipe && d.ready,
      kind: d.kind === 'chat' ? 'chat' : 'task',
      expertise: '',
      expertiseKey: d.descKey || (hasRecipe
        ? (d.ready ? 'discovery.ready' : 'discovery.installedNeedsConfig')
        : 'discovery.detectedNeedsRecipe'),
      note: '',
      noteParts,
      // 这个 Agent 声明需要、但本机没设置的环境变量。
      // 以前只拼进 note 文字里（所以 /selftest 拿不到），现在作为独立字段保留：
      // 界面可以据此说清"失败是因为缺 key"，而不是甩一屏 CLI 帮助文本。
      missingEnv: Array.isArray(d.missingEnv) ? d.missingEnv : [],
      // Built-in description keys are resolved by `/list`; the generic
      // fallback also stays a key so it follows the UI language.
      desc: '',
      descKey: d.descKey || 'discovery.autoDesc',
      descParams: d.descParams || { name: d.name, path: d.exe },
      // 没有配方 → 前端要把它渲染成"可引导补齐"的状态，而不是死路一条
      needsRecipe: !hasRecipe,
      launch: hasRecipe
        ? {
          bin: d.exe,
          // Do NOT drop the last element: the builtin argv already ends with
          // `{task}`, and the tokens BEFORE it carry the permission /
          // non-interactive flags. Slicing the tail off silently discarded them,
          // which is how a discovered codex ended up running as `read-only`.
          argv: d.argv.includes('{task}') ? d.argv.slice() : d.argv.concat(['{task}']),
          permFlags: d.permFlags || undefined,
          defaultPermFlags: d.defaultPermFlags || undefined,
        }
        : undefined,
    })
  }
  if (healed.length > 0) {
    // 用 diagnose 而不是裸 console.log：console.log 只会进 harness.log，
    // 而真机诊断报告收的是 agent-picker.log —— 最该被看到的一行反而漏在外面。
    diagnose('用自动发现的配方修好了名册里 ' + healed.length + ' 项在本机跑不起来的条目：' + healed.join(', '))
  }
  if (extra.length === 0) return merged
  const out = merged.concat(extra.map(normalizeEntry).filter(Boolean))
  console.log('[dsh-agent-picker] 自动发现并入 ' + extra.length + ' 项：' + extra.map((e) => e.id).join(', '))
  return out
}

function readRosterSync() {
  const target = rosterFile()
  try {
    if (!existsSync(target)) {
      try {
        const seed = readFileSync(packagedRosterFile(), 'utf8')
        mkdirSync(dshHome(), { recursive: true })
        writeFileSync(target, seed, 'utf8')
        console.log('[dsh-agent-picker] seeded roster -> ' + target)
      } catch (error) {
        console.warn('[dsh-agent-picker] roster seed failed (will use fallback):', error)
      }
    }
    return mergeDiscovered(parseRosterText(readFileSync(target, 'utf8')))
  } catch (error) {
    console.warn('[dsh-agent-picker] roster sync read failed, using fallback:', error)
    // 读失败也要让用户看得见（和"解析失败"同等对待）。
    // 真机场景：名册被别的程序独占打开 → 这里 catch 到 EBUSY/EACCES，
    // 之前只 console.warn 就退回空名册，界面上一片空白、没有任何解释。
    lastRosterError = String((error && error.message) || error)
    diagnose('名册读取失败（已退回出厂空名册）：' + lastRosterError)
    return mergeDiscovered(FALLBACK_ROSTER)
  }
}

/**
 * Turn one raw roster entry into the shape the rest of the plugin uses.
 *
 * Returns null for an entry that cannot be identified. This is the ONLY place
 * an agent entry is built — the fallback list and every roster file both come
 * through here — so a field added below cannot be missing on one path while
 * present on the other. (It used to be inline in `parseRosterText`, with the
 * fallback returned un-normalized: see the note on `FALLBACK_ROSTER`.)
 */
function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  if (typeof entry.id !== 'string' || typeof entry.name !== 'string') return null
  return {
    id: entry.id,
    name: entry.name,
    tool: typeof entry.tool === 'string' ? entry.tool : ('cli_' + entry.id + '_direct'),
    bin: typeof entry.bin === 'string' ? entry.bin : (entry.id + '.cmd'),
    available: entry.available === true,
    note: typeof entry.note === 'string' ? entry.note : '',
    // Capability fields for the menu. `expertise` is the one-line "good at"
    // summary shown under the name; `desc` is the fuller blurb revealed by
    // expanding the row. Both optional — older rosters simply lack them.
    expertise: typeof entry.expertise === 'string' ? entry.expertise : '',
    desc: typeof entry.desc === 'string' ? entry.desc : '',
    // Built-in discoveries keep translation keys instead of pre-translated
    // prose. User-roster literals above always win and remain untouched.
    descKey: typeof entry.descKey === 'string' ? entry.descKey : null,
    descParams: entry.descParams && typeof entry.descParams === 'object' ? entry.descParams : null,
    expertiseKey: typeof entry.expertiseKey === 'string' ? entry.expertiseKey : null,
    expertiseParams: entry.expertiseParams && typeof entry.expertiseParams === 'object' ? entry.expertiseParams : null,
    noteParts: Array.isArray(entry.noteParts)
      ? entry.noteParts.filter((part) => typeof part === 'string'
        || (part && typeof part === 'object' && typeof part.key === 'string'))
      : [],
    permNoteKey: typeof entry.permNoteKey === 'string' ? entry.permNoteKey : null,
    needsServiceKey: typeof entry.needsServiceKey === 'string' ? entry.needsServiceKey : null,
    autoWrapper: entry.autoWrapper === true,
    // Execution KIND, which decides how the host model treats a user message
    // when this agent is the active executor:
    //   'task' (default) - the message is a self-contained task to delegate.
    //   'chat'           - the message is ordinary speech; the agent's reply
    //                      must be relayed VERBATIM, not summarized.
    // Default to 'task': every agent we shipped before this field existed is
    // a task executor, so an old roster keeps its behaviour exactly.
    kind: entry.kind === 'chat' ? 'chat' : 'task',
    // Inline executor recipe. Only present for agents DSH has no tool for;
    // entries that carry `tool` are executed by whichever plugin owns it.
    // Always normalized (or null), never the raw literal: the launch recipe's
    // defaults are what bound the child's output, so skipping this step is a
    // resource bug, not a cosmetic one.
    launch: parseLaunch(entry.launch),
    // 识别到了、但我们没有验证过的启动配方 —— 用户补一条 launch 才能真正调用。
    // 只有自动发现会置 true（见 mergeDiscovered）；手写名册默认 false，
    // 因为手写条目要么带配方、要么本来就是在借用别的插件注册的工具。
    needsRecipe: entry.needsRecipe === true,
    // 这个 Agent 声明需要、但本机没设置的环境变量。
    //
    // ⚠ 必须在这里保留：normalizeEntry 是白名单，不列出来的字段会在
    // `parseRosterText` 那一步被**静默丢掉**。真机上就是这么丢的 —— 自动发现
    // 明明把"待配置环境变量：GEMINI_API_KEY"拼进了 note，但 /selftest 拿到的
    // 条目上根本没有 missingEnv 字段，于是自检失败时界面只能显示 CLI 自己的输出。
    missingEnv: Array.isArray(entry.missingEnv)
      ? entry.missingEnv.filter((x) => typeof x === 'string' && x !== '')
      : [],
  }
}

/**
 * 清理旧版残留：把名册里"启动配方指向本机不存在的脚本"的条目删掉。
 *
 * 为什么必须自动做（用户的原话）：
 *   「我想要的是机器上有什么就显示什么，第一版残留的应该去除，
 *     那是旧版本，不是现在的版本该有的样子」
 *
 * 0.4.x 时代的名册里塞着 11 条指向**作者机器**包装器（`*-dsh.ps1`）的条目。
 * 插件只在名册不存在时播种，存在就永不覆盖 —— 这条规则本身是对的（那是用户
 * 的数据），但它导致升级后列表还是那一版：9 条永远"跳过"，画图/视频这种根本
 * 不是 Agent 的条目也占着位置。光给提示不够，得自己收拾。
 *
 * 三条安全边界：
 *   1. 只删**能证明跑不起来**的（argv 里引用的脚本在本机不存在）。
 *      没有任何 launch 的"借用型"条目不碰 —— 它的工具可能由别的插件提供。
 *   2. 删之前把原文件**完整备份**（`<名册>.legacy-<时间戳>.bak`）。
 *   3. 没有可删的就不写文件（作者本机那种全都能跑的情况，一个字节都不动）。
 *
 * 删掉之后发现层会重新把本机真实存在的 CLI 加进来（用目录里的文案），
 * 所以用户看到的是"这台机器上有什么"，而不是"上一版的清单"。
 */
function pruneLegacyRoster() {
  const target = rosterFile()
  try {
    if (!existsSync(target)) return { dropped: [] }
    const raw = readFileSync(target, 'utf8')
    const text = String(raw ?? '').replace(/^\uFEFF/, '')
    let doc
    try { doc = JSON.parse(text) } catch { return { dropped: [] } }
    const list = doc && Array.isArray(doc.agents) ? doc.agents : null
    if (list === null || list.length === 0) return { dropped: [] }

    const kept = []
    const dropped = []
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') { kept.push(entry); continue }
      // 逃生阀：条目上写 "keep": true 就永不自动清理。
      //
      // 有人会先写好配方再装 CLI（尤其是指向 {cliDir} 的那些），自动删掉这种
      // 半成品会让人白写一遍。给一个显式的"别动我"开关，比让人去翻 .bak 强。
      if (entry.keep === true) { kept.push(entry); continue }
      const missing = entry.launch ? launchMissingRefs(entry.launch) : []
      if (missing.length > 0) { dropped.push({ id: String(entry.id ?? '?'), missing }); continue }
      kept.push(entry)
    }
    if (dropped.length === 0) return { dropped: [] }

    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '')
    const backup = target + '.legacy-' + stamp + '.bak'
    try { writeFileSync(backup, raw, 'utf8') } catch { /* 备份失败就不要删 */ return { dropped: [], backupFailed: true } }
    const out = Object.assign({}, doc, { agents: kept })
    writeFileSync(target, JSON.stringify(out, null, 2), 'utf8')
    diagnose(`清理旧版名册：删除 ${dropped.length} 条本机跑不起来的条目（${dropped.map((d) => d.id).join(', ')}）；原文件已备份到 ${backup}`)
    return { dropped: dropped.map((d) => d.id), backup }
  } catch (error) {
    diagnose(`清理旧版名册失败（已跳过，不影响使用）：${error && error.message ? error.message : String(error)}`)
    return { dropped: [] }
  }
}

/**
 * Parse + normalize a roster document; shared by the sync and async readers.
 *
 * Exported so the offline verification can assert on the fallback path
 * directly — the bug this guards against (fallback entries skipping
 * normalization, and so running with an unbounded output cap) is invisible on
 * the happy path where `agents.json` parses correctly.
 */
// 最近一次名册解析失败的原因（null = 没出错）。
//
// 为什么要暴露出来：名册 JSON 手改坏了（少个逗号、少个引号）时，插件会**静默**
// 退回出厂空名册 —— 用户只看到"我自定义的 Agent 不见了"，日志里也找不到原因
// （原来只 console.warn 到 harness.log，面板和 agent-picker.log 都没有）。
let lastRosterError = null

/** 读出最近一次名册错误（给 /list 用）。 */
export function getRosterError() {
  return lastRosterError
}

export function parseRosterText(raw) {
  try {
    // 先剥掉 UTF-8 BOM。
    //
    // Windows 上这个太常见了：用记事本保存、或者 PowerShell 的 Out-File /
    // Set-Content 写出来的 UTF-8 文件，开头会带 U+FEFF。JSON.parse 遇到它会
    // 直接抛 SyntaxError，于是**整份名册被丢弃**、退回出厂空名册 ——
    // 用户会看到"我明明写了名册，插件却当没有"。
    // （我自己的验证脚本就踩到了：造模拟名册时用 Out-File 写，插件解析失败。）
    const text = String(raw ?? '').replace(/^\uFEFF/, '')
    // 解析成功 → 清掉上一次的错误标记（否则面板会一直显示旧的警告）
    lastRosterError = null
    const parsed = JSON.parse(text)
    const list = parsed && Array.isArray(parsed.agents) ? parsed.agents : null
    if (list === null) return FALLBACK_ROSTER
    const clean = list.map(normalizeEntry).filter(Boolean)
    return clean.length > 0 ? clean : FALLBACK_ROSTER
  } catch (error) {
    lastRosterError = String((error && error.message) || error)
    diagnose(`名册解析失败（已退回出厂空名册）：${lastRosterError}`)
    console.warn('[dsh-agent-picker] roster parse failed, using fallback:', error)
    return FALLBACK_ROSTER
  }
}

/**
 * Read the user roster, seeding it from the packaged template on first run.
 * Never throws: a broken or missing roster degrades to the fallback list.
 */
async function readRoster() {
  const target = rosterFile()
  try {
    if (!(await exists(target))) {
      // First run: seed a copy the user can edit, then use the packaged content.
      try {
        const seed = await readFile(packagedRosterFile(), 'utf8')
        await mkdir(dshHome(), { recursive: true })
        await writeFile(target, seed, 'utf8')
        console.log('[dsh-agent-picker] seeded roster -> ' + target)
      } catch (error) {
        console.warn('[dsh-agent-picker] roster seed failed (will use fallback):', error)
      }
    }
    return mergeDiscovered(parseRosterText(await readFile(target, 'utf8')))
  } catch (error) {
    console.warn('[dsh-agent-picker] roster read failed, using fallback:', error)
    // 读失败也要让用户看得见（和"解析失败"同等对待）。
    // 真机场景：名册被别的程序独占打开 → 这里 catch 到 EBUSY/EACCES，
    // 之前只 console.warn 就退回空名册，界面上一片空白、没有任何解释。
    lastRosterError = String((error && error.message) || error)
    diagnose('名册读取失败（已退回出厂空名册）：' + lastRosterError)
    return mergeDiscovered(FALLBACK_ROSTER)
  }
}

/**
 * Turn any of the shapes DSH hands us into a session key.
 *
 * The plugin meets session identity in four different wrappers depending on the
 * call site: a bare id string (the HTTP route), an agent object with `id`
 * (`context.agent` during prompt assembly), a context carrying `agent`, and a
 * tool execution (`exec.agent`). Normalising here keeps every caller honest and
 * gives one answer to "which session is this?".
 *
 * @returns the key, or null when the caller carries no session identity.
 */
export function sessionKeyOf(candidate) {
  let value = candidate
  if (value !== null && typeof value === 'object' && value.agent !== undefined && value.agent !== null) {
    value = value.agent
  }
  if (value !== null && typeof value === 'object') {
    // An agent object carries BOTH its own `id` and its `session`. The browser
    // names a SESSION (`conversation.input.right` hands out `sessionId`), so the
    // session identity is the one that must match. Prefer it, and fall back to
    // `id` for the plain `{ id }` shapes the tests and routes use.
    const session = value.session
    if (session !== null && typeof session === 'object' && typeof session.id === 'string' && session.id !== '') {
      return session.id
    }
    value = value.id
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * Best-effort description of an assembly/execution context, for diagnostics.
 * Reports BOTH candidate identities when they differ, because a mismatch
 * between the agent id and the session id would silently break per-session
 * isolation and is otherwise invisible.
 */
function describeSessionContext(candidate) {
  const raw = candidate !== null && typeof candidate === 'object' && candidate.agent !== undefined
    ? candidate.agent
    : candidate
  if (raw === null || typeof raw !== 'object') return `非对象(${typeof raw})`
  const agentId = typeof raw.id === 'string' ? raw.id : '(无)'
  const sessionId = raw.session !== null && typeof raw.session === 'object' && typeof raw.session.id === 'string'
    ? raw.session.id
    : '(无)'
  const chosen = sessionKeyOf(candidate) ?? '(取不到)'
  return `选中=${chosen}  agent.id=${agentId}  session.id=${sessionId}` +
    (agentId !== '(无)' && sessionId !== '(无)' && agentId !== sessionId ? '  ⚠ 两者不一致' : '')
}

/** Most recent session choices kept on disk; older ones are pruned. */
const MAX_SESSION_MODES = 200

/**
 * Read the whole state document; never throws.
 *
 * Shape: `{ modes: { "<sessionKey>": { id, at } }, enabled[], disabled[] }`
 *
 * `modes` is keyed by SESSION on purpose. It used to be one global `id`, which
 * meant switching the Agent in one conversation silently switched it in every
 * other conversation — sessions are meant to be independent, so the choice now
 * lives with the session that made it. A legacy global `id` is deliberately
 * dropped: sessions start unset rather than inheriting someone else's choice.
 */
/** Normalise a parsed state document into the canonical shape. Pure. */
function parseStateDocument(parsed) {
  const modes = {}
  const source = parsed && parsed.modes && typeof parsed.modes === 'object' ? parsed.modes : {}
  for (const [key, value] of Object.entries(source)) {
    if (typeof key !== 'string' || key === '') continue
    const id = typeof value === 'string' ? value : (value && typeof value.id === 'string' ? value.id : null)
    if (id === null || id === '' || id === 'off') continue
    const at = value && typeof value.at === 'string' && value.at !== '' ? value.at : ''
    modes[key] = { id, at }
  }
  return {
    modes,
    enabled: parsed && Array.isArray(parsed.enabled) ? parsed.enabled.filter((x) => typeof x === 'string') : [],
    // `disabled` records agents the user explicitly removed. Without it the
    // auto-enable rule (available && installed) would silently resurrect a
    // removed agent, making the menu's remove button appear to do nothing.
    disabled: parsed && Array.isArray(parsed.disabled) ? parsed.disabled.filter((x) => typeof x === 'string') : [],
  }
}

async function readState() {
  try {
    return parseStateDocument(JSON.parse(await readFile(stateFile(), 'utf8')))
  } catch {
    return { modes: {}, enabled: [], disabled: [] }
  }
}

/**
 * SYNCHRONOUS state read, for the boot path.
 *
 * The prompt section reads the mode cache on every assembly, and the cache is
 * primed at boot. Loading it through a promise leaves a window where an
 * assembly sees an EMPTY map — and if that effect is torn down before the
 * promise lands (which DSH really does during boot), the cache stays empty
 * forever and EVERY session silently reads as "未指定", disabling the mode
 * altogether. Same class of failure as the async tool registration documented in
 * AGENT-TOOLS.md 16.7: on the boot path, promise callbacks run against a context
 * that may already be gone. Read it synchronously instead.
 */
function readStateSync() {
  try {
    return parseStateDocument(JSON.parse(readFileSync(stateFile(), 'utf8')))
  } catch {
    return { modes: {}, enabled: [], disabled: [] }
  }
}

/**
 * Persist the state document; never throws.
 *
 * ATOMIC on purpose. A plain `writeFile` truncates first and writes second, so
 * an interrupted write (app killed mid-save, which really happened here) leaves
 * a 0-byte file. The plugin tolerates that (readState falls back to defaults),
 * but the user silently loses which agents they had enabled. Writing to a
 * sibling temp file and renaming makes the swap atomic: readers see either the
 * old document or the new one, never a half-written one.
 */
async function writeState(next) {
  const target = stateFile()
  const tmp = target + '.tmp'
  try {
    await mkdir(dshHome(), { recursive: true })
    const modes = {}
    const entries = Object.entries(next && next.modes && typeof next.modes === 'object' ? next.modes : {})
    // Keep only the most recently touched sessions: otherwise a long-lived
    // harness accumulates one entry per conversation, forever.
    entries.sort((a, b) => String((b[1] && b[1].at) || '').localeCompare(String((a[1] && a[1].at) || '')))
    for (const [key, value] of entries.slice(0, MAX_SESSION_MODES)) {
      if (typeof key !== 'string' || key === '') continue
      const id = value && typeof value.id === 'string' ? value.id : null
      if (id === null || id === '' || id === 'off') continue
      modes[key] = {
        id,
        // Treat an empty string as missing: readState yields '' for legacy
        // entries that never carried a timestamp, and keeping that would make
        // the prune order meaningless.
        at: (value && typeof value.at === 'string' && value.at !== '') ? value.at : new Date().toISOString(),
      }
    }
    const body = JSON.stringify({
      modes,
      enabled: Array.isArray(next.enabled) ? next.enabled : [],
      disabled: Array.isArray(next.disabled) ? next.disabled : [],
      at: new Date().toISOString(),
    }, null, 2)
    await writeFile(tmp, body, 'utf8')
    await rename(tmp, target)
    return true
  } catch (error) {
    console.warn('[dsh-agent-picker] state write failed:', error)
    try { await rm(tmp, { force: true }) } catch { /* ignore */ }
    // 必须把失败说出去。
    // 原来这里什么都不返回（成功失败都是 undefined），调用方无从分辨，于是
    // 磁盘满/权限错时：本进程按新模式工作（缓存已改）、重启后静默回退，而用户
    // 看到的是"切换成功"。这是"一条路有值、另一条路没值"的写侧版本。
    return false
  }
}

/**
 * Serialize state mutations.
 *
 * Every writer is a read-modify-write over a shared document. Now that the
 * choice is PER SESSION, two conversations can legitimately write at the same
 * moment (two browser tabs, or a switch in one while another loads) — and two
 * overlapping read-modify-write cycles lose one of the updates, silently
 * dropping a session's choice. Node is single-threaded but `await` interleaves,
 * so the fix is an explicit queue: each mutation runs to completion before the
 * next begins.
 */
let stateQueue = Promise.resolve()
function withStateLock(task) {
  const run = stateQueue.then(task, task)
  // Keep the chain alive even when a task rejects (every caller catches).
  stateQueue = run.then(() => undefined, () => undefined)
  return run
}

/** The mode chosen in one session; null when that session has not chosen. */
export async function readMode(sessionKey) {
  const key = sessionKeyOf(sessionKey)
  if (key === null) return null
  const state = await readState()
  const hit = state.modes[key]
  return hit ? hit.id : null
}

/**
 * Set (or clear) the mode for ONE session. Never throws.
 *
 * @returns `{ id, persisted }`. `id` is the normalised value that was applied
 *   (null means cleared). `persisted` says whether it actually reached the disk.
 *   Callers MUST consult it before updating the in-memory cache: memory and disk
 *   disagreeing means the switch works until the next restart and then silently
 *   reverts, which the user experiences as "it just forgets my choice".
 */
export function writeMode(sessionKey, id) {
  const key = sessionKeyOf(sessionKey)
  if (key === null) return Promise.resolve({ id: null, persisted: false })
  const normalized = id === '' || id === 'off' || id === undefined || id === null ? null : String(id)
  return withStateLock(async () => {
    const state = await readState()
    const modes = { ...state.modes }
    if (normalized === null) delete modes[key]
    else modes[key] = { id: normalized, at: new Date().toISOString() }
    const persisted = await writeState({ modes, enabled: state.enabled, disabled: state.disabled })
    return { id: normalized, persisted }
  })
}

/** Convenience wrapper used by tests/tools. */
export function dshHomePath() {
  return dshHome()
}

/**
 * Build the agent list the UI needs, merging roster data with real state.
 *
 * Precedence (this order matters — getting it wrong made the remove button a
 * no-op): an explicit user decision always wins over the auto-enable rule.
 *  1. id in `disabled`  -> NOT enabled (the user removed it; stay removed)
 *  2. id in `enabled`   -> enabled (the user added it back)
 *  3. roster says available AND the wrapper file exists -> enabled (auto)
 *  4. otherwise         -> not enabled (offered in the "可安装" area)
 */
/**
 * Is this member actually runnable on THIS machine?
 *
 * This used to be `exists(path.join(cliBinDir(), entry.bin))` — which only ever
 * looked inside the managed wrapper directory. Two things broke because of that:
 *
 *   - A CLI the user installed themselves (on PATH, e.g. `claude` in
 *     a managed dir) was reported as "not installed", so it never showed
 *     up as usable even though it was right there.
 *   - A discovered entry carries an ABSOLUTE exe path, and joining it onto
 *     cliBinDir produced a nonsense path, so every discovered member was
 *     "not installed" too.
 *
 * So: absolute path → just stat it; bare name → cliBinDir first (managed
 * wrappers live there and are not on PATH), then PATH with PATHEXT semantics.
 */
/**
 * 调用失败记忆（悬空 shim 的补救）。
 *
 * 背景：探测只能看"文件在不在"。用 `npm i -g` 装过某个 CLI、之后又把包删了，
 * `claude.cmd` 这类 shim 会留下来，但它指向的 `xxx.exe` 已经不在了 ——
 * 探测判定"已安装"，用户点下去才报"系统找不到指定的路径"。
 *
 * DSH 的工具运行时没有枚举接口，探测阶段没法验证一个 .cmd 背后还在不在
 * （也不想在启动时去跑一堆 --version：慢，还会挂）。所以退一步：**失败后记住**，
 * 下次扫描把这件事写进那一行的说明里；下次调用成功就自动清掉。
 *
 * 单独一个文件，不进 state.json —— state 的写入点有好几处，往里加字段要动所有
 * 调用点；这个信息是纯提示，不值得承担那个风险。
 */
function brokenFile() {
  return path.join(dshHome(), 'agent-picker.broken.json')
}

async function readBroken() {
  try {
    const raw = await readFile(brokenFile(), 'utf8')
    const doc = JSON.parse(raw)
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {}
  } catch {
    return {}
  }
}

/**
 * 这条失败记录算不算"条目坏了"。
 *
 * 记录里 broken === false 表示"失败但不像程序缺失"（任务报错、未登录、缺 key）。
 * 那种情况必须**不显示** ⚠ —— 否则一个健康但任务失败的 Agent 会被误标成坏掉。
 * 老记录没有 broken 字段（0.7.9 之前写的），按"坏"处理，保持原行为。
 */
function isBrokenRecord(record) {
  if (!record || typeof record !== 'object') return false
  return record.broken !== false
}

/**
 * 「自己动手」类工具：能直接替用户把活干完的那些。
 *
 * 选中任务型执行体时，闸门会拦下它们 —— 这是 0.7.13 的硬修复。
 * 真机证据：用户选了 Claude Code、发"用 shell 执行 echo …"，宿主模型自己用 pwsh 跑了，
 * 还在回复里承认「这条是我用 pwsh 直接跑的，没经过 Claude Code」。只加提示词不够，
 * 这里必须物理拦住，否则"默认执行体"形同虚设。
 *
 * 刻意**不**拦 read / grep / glob：把任务描述写准确需要读一点上下文，这不算"替执行体干活"。
 */
const SELF_WORK_TOOLS = new Set([
  'pwsh', 'powershell', 'bash', 'sh', 'shell', 'zsh', 'cmd', 'terminal', 'run_command',
  'write', 'edit', 'apply_patch', 'multiedit',
])

/** 一次调用结束后更新那张表：成功就清掉，失败就记下最近一次原因。 */
async function noteLaunchOutcome(id, ok, looksMissing, reason) {
  // 串行化：这是"读 → 改 → 写"，两个调用同时失败时会互相覆盖，丢掉一条记录。
  // 复用 state 那条队列 —— 两者都是小文件操作，串起来没有交叉依赖。
  return withStateLock(async () => {
    try {
      const map = await readBroken()
      if (ok) {
        if (map[id] === undefined) return
        delete map[id]
      } else if (looksMissing) {
        map[id] = { at: new Date().toISOString(), error: '找不到可执行文件（shim 可能已悬空）', broken: true }
      } else {
        // 失败但不像"程序没了"（任务报错、未登录、缺 key……）。
        //
        // 以前这里直接 return：于是旧记录**永远留着**。真机：claude 的 shim 修好
        // 之后失败原因变成了"未登录"，面板却还在说"找不到可执行文件" —— 过期原因
        // 比没有提示更糟，用户会照着它去修根本不存在的问题。
        // 现在记下**最近一次的真实原因**，并标 broken:false（面板据此不显示 ⚠）。
        map[id] = {
          at: new Date().toISOString(),
          error: String(reason || '最近一次调用失败').replace(/\s+/g, ' ').slice(0, 200),
          broken: false,
        }
      }
      await mkdir(dshHome(), { recursive: true })
      await writeFile(brokenFile(), JSON.stringify(map, null, 2), 'utf8')
    } catch { /* 记不上就算了，绝不能影响工具调用本身 */ }
  })
}

/**
 * 这次的失败看起来像"程序本身不存在"吗？
 *
 * 判定要严，否则会误伤：一个 agent 正常干活时，stderr 里也完全可能出现
 * "No such file" / "cannot find the file"（它自己在抱怨某个任务相关的文件不存在）。
 * 那种情况**不该**被记成"悬空 shim"，否则用户会看到一个莫名其妙的警告。
 *
 * 所以只认三种**与任务内容无关**的信号：
 *   ① 我们自己解析失败时的措辞（`找不到可执行文件 …`）—— 无歧义；
 *   ② 宿主 spawn 层报的 ENOENT —— 也是"程序不存在"；
 *   ③ Windows 的"系统找不到指定的路径/文件"，且**整段输出很短** ——
 *      真正的任务报错通常带一堆上下文（文件名、行号、它的自查建议），
 *      不会短到只剩这一句。
 */
function looksLikeMissing(error, stderr) {
  const text = (String(error || '') + '\n' + String(stderr || '')).trim()
  if (text === '') return false
  if (/找不到可执行文件/.test(text)) return true
  if (/\bspawn\s+ENOENT\b/i.test(text)) return true
  if (text.length <= 200 && /系统找不到指定的(路径|文件)|cannot find the (file|path) specified/i.test(text)) return true
  // ④ 本地化系统报错的**乱码形态**：GBK 文本被按 UTF-8 解码后含多个 U+FFFD。
  //
  // 真机（2026-11-28）：claude.CMD 指向不存在的 claude.exe，cmd 输出
  // 「系统找不到指定的路径。」→ 解码成乱码 → 上面那条中文/英文正则一个都匹配不到
  // → 这次失败**永远不被记录** → 面板一直显示"可调用"，下次还照样失败。
  //
  // 判据刻意保守：短（≤200）+ 至少 2 个替换字符。误判的代价只是"面板多一句
  // 上次调用失败"，不会拦调用；漏判的代价是用户反复踩同一个坏 shim。
  if (text.length <= 200 && (text.match(/\uFFFD/g) || []).length >= 2) return true
  return false
}

async function isInstalled(entry, dir) {
  const bin = typeof entry.bin === 'string' ? entry.bin : ''
  if (bin === '') return false
  if (path.isAbsolute(bin)) return exists(bin)
  if (await exists(path.join(dir, bin))) return true
  try {
    if (resolveOnPath(bin, process.env) !== null) return true
    // 和探测层用**同一批**"不在 PATH 上的安装位置"。
    //
    // 不统一就会出现自相矛盾：探测说找到了 claude（在 %APPDATA%\npm），
    // 这里却说"没装" —— 于是界面显示"未找到 CLI"，而新的主列表过滤又会把它
    // 藏起来。一个工作正常的条目凭空消失，比显示错更糟。
    for (const d of defaultSearchDirs(process.env)) {
      if (resolveInDir(bin, d, process.env) !== null) return true
    }
    return false
  } catch {
    return false
  }
}

export async function scanAgents(sessionKey, locale = activeLocale) {
  const dir = cliBinDir()
  const roster = await readRoster()
  const state = await readState()
  const enabledSet = new Set(state.enabled)
  const disabledSet = new Set(state.disabled)
  // The active executor is per session: report the one THIS session chose.
  // A mode pointing at a needsRecipe member reports as "unset" — it has no tool
  // to dispatch to, so calling it the default executor would be a lie the gate
  // then enforces by blocking everything else. `entryForCached` and the gate
  // apply the same rule; all three readers have to agree or the two halves of
  // the plugin disagree about what this session is doing.
  const key = sessionKeyOf(sessionKey)
  const displayLocale = normalizeLocale(locale || localeForSession(key))
  const chosenId = key !== null && state.modes[key] ? state.modes[key].id : null
  const chosenEntry = chosenId === null ? null : (roster.find((e) => e.id === chosenId) || null)
  // 面板要能看出"这个会话选的是谁"，即使它本机没装也必须认得出（否则用户没法切走）。
  // 所以这里只排除 needsRecipe（没有配方，根本不可调用这一类）。
  //
  // "选中的执行体没有可用工具"要不要锁死会话，是**闸门**的职责，由它按注册结果
  // 判断并放行（见 agentToolGuard）；不在这一层把 active 抹成 null，否则面板会
  // 显示"未指定"，和用户实际选的东西对不上。
  // 面板要能看出"这个会话选的是谁"，即使它**本机没装**也必须认得出（否则用户没法切走）。
  // 所以这里保留 chosenId —— 但有两个例外必须抹成 null：
  //   ① needsRecipe：识别到了却没有配方，根本不可调用；
  //   ② 名册里根本没有这个 id（历史脏数据：条目被删了、状态还留着）。
  // ②这条是真机挖出来的：状态里 modes 指向已删除的 agent 时，面板显示它"被选中"，
  // 而提示段对同一会话说的是"当前未指定执行体" —— 两半自相矛盾。
  // （注释自己也写了：all three readers have to agree。）
  const active = chosenEntry === null || chosenEntry.needsRecipe === true ? null : chosenId

  const agents = []
  const brokenMap = await readBroken()
  for (const entry of roster) {
    // 配方里引用的启动脚本不存在 → 和"没装"同等对待。
    //
    // 否则会出现自相矛盾：`bin`（比如 `qwen-dsh.cmd`）恰好能解析到，于是判成
    // "已安装"、进主列表、可以选；但那条 launch 真正要跑的 `qwen-dsh.ps1` 不在，
    // 工具也会被 registerLaunchTools 跳过 —— 选中它就等于选中一个没有工具的
    // 执行体，闸门随即把其他 Agent 全拦下（真机上"不能对话"就是这么来的）。
    const missingRefs = launchMissingRefs(entry.launch)
    const installed = missingRefs.length === 0 && await isInstalled(entry, dir)
    // needsRecipe 的成员**不可调用**：它没有启动配方，注册不出工具。
    //
    // 界面（不给「＋」）和接口（/enable 返回 409）都挡了，但 state.json 是
    // 用户可手改的文件 —— 那条路没有门。一旦它进了主列表、被选成默认执行体，
    // 闸门会认为它拥有工具，于是把其他 Agent 全拦下：真机上的死锁就是这样来的。
    // 所以读取侧也要拒绝：有配方才谈得上"启用"。
    const selectable = entry.needsRecipe !== true
    const enabledRaw = !selectable
      ? false
      : (disabledSet.has(entry.id)
        ? false
        : (enabledSet.has(entry.id) || (entry.available && installed)))
    // 本机压根没装的名册条目，不该出现在「可选」列表里。
    //
    // 真机反馈（2026-10-20）：那台机器上只有 claude 和 codex，列表里却还挂着
    // Qwen Code —— 因为列表来自**旧名册**（0.4.1 遗留的 11 条），不是这台机器
    // 的事实。用户的原话是"检测别人电脑里有什么 agent 再自动写上去"，所以
    // "这台机器没有的"就不该占位置。
    //
    // 两个例外：
    //   · 它正被当前会话选中 → 必须显示，否则用户没有入口把它切走。
    //
    // 规则就是"没装就别占位置"，**不区分借用型和自有配方**。
    // 早先想过给借用型开豁免（"万一别的插件提供这个工具呢"），但那样旧名册
    // 里所有没 launch 的条目都会一直挂在列表上 —— 正是用户抱怨的那个现象。
    // 而"别的插件提供的工具"这种情况，只要对应的 CLI 在本机，`isInstalled`
    // 就能通过 bin 找到它；真找不到的，本来就调不动，藏起来才诚实。
    const isActiveRow = active === entry.id
    const enabled = isActiveRow
      ? selectable
      : (enabledRaw && !installed ? false : enabledRaw)
    const view = localizeEntry(entry, displayLocale)
    agents.push({
      id: entry.id,
      name: entry.name,
      tool: entry.tool,
      // 条目没有自己的 launch 配方 → 它的工具由**别的插件**注册。DSH 的工具运行时
      // 没有枚举接口，我们无法确认那个插件在场（实测：没装时工具就根本不存在，
      // 而用户已经在选择器里选中了它，看起来像"插件坏了"）。这里如实标出来，
      // 不改闸门语义 —— 改动闸门会削弱一条已测过的隔离不变量。
      //
      // 另外把"上次调用失败"也拼进来：悬空的 npm shim 会在这一步暴露
      // （文件在、目标程序没了），而那正是探测阶段验不出来的东西。
      note: joinNotes(displayLocale, [
        entry.launch === null && String(entry.note || '').includes('入口由别的插件') === false
          ? translate(displayLocale, 'notice.borrowedTool')
          : '',
        isBrokenRecord(brokenMap[entry.id])
          ? translate(displayLocale, 'notice.lastCallFailed', {
            error: String(brokenMap[entry.id].error || translate(displayLocale, 'notice.unknownReason')),
          })
          : '',
        // 启动程序本身找不到（bin 写错、或被卸载了）。只提示，不删条目 ——
        // 删用户数据风险太高（真名册里 10 条的 bin 都是 powershell.exe，
        // 曾经被误判成缺失，差点整份清空）。
        launchBinMissing(entry.launch)
          ? translate(displayLocale, 'notice.launchBinMissing', { path: launchBinMissing(entry.launch) })
          : '',
        view.note,
      ]) || '',
      // 前端可以用它画一个醒目的标记；没有失败记录时为 false
      launchedBroken: isBrokenRecord(brokenMap[entry.id]),
      // 这条名册的启动配方指向本机不存在的脚本（旧版遗留）→ 前端据此给一句
      //"删掉名册改用自动发现"的建议。判据和注册那一步用的是同一个。
      launchBroken: launchMissingRefs(entry.launch).length > 0,
      // Must be forwarded here too: readRoster() parses them, but the scan
      // result is what the browser half actually receives.
      expertise: view.expertise,
      desc: view.desc,
      locale: displayLocale,
      // Forwarded so the menu can label the row "任务型" / "对话型".
      kind: entry.kind,
      // True when this plugin registers the executor itself (inline `launch`),
      // as opposed to borrowing a tool another plugin owns.
      selfLaunched: entry.launch !== null,
      installed,
      enabled,
      // 前端据此决定那一行要不要变成"点开看怎么补配方"的引导
      needsRecipe: entry.needsRecipe === true,
      // 展示用的可执行文件路径。
      //
      // 绝对路径原样显示；**裸命令名要按 PATH 解析**（2026-11-29 修）：
      // 自动识别的包装器 bin 是 `powershell.exe` 这种裸名字，原来直接
      // path.join(托管目录, 'powershell.exe')，于是面板显示成
      // `…\dsh-clis\bin\powershell.exe` —— 那文件根本不存在，纯属误导。
      // 托管目录里的真实文件留给"找不到 PATH 时"兜底。
      path: (() => {
        const bin = entry.bin || ''
        if (path.isAbsolute(bin)) return bin
        try {
          const onPath = resolveOnPath(bin, process.env)
          if (onPath) return onPath
        } catch { /* 落到下面的托管目录兜底 */ }
        return path.join(dir, bin)
      })(),
    })
  }
  return {
    dir,
    rosterFile: rosterFile(),
    // 旧版遗留名册的条数 —— 名册里"配方指向本机不存在的启动脚本"的条数。
    //
    // 为什么需要这个数字：插件只在名册文件**不存在**时播种，存在就永远不动 ——
    // 这是对的（那是用户的文件）。但 0.4.x 时代的名册里塞着 11 条指向作者机器
    // 包装器（`*-dsh.ps1`）的条目，升级后一条都跑不起来，用户看到的列表却还是
    // 那一版，于是"为什么新版加的二三十个 Agent 一个都没出现"。
    // 前端拿这个数字给一句明确的处置建议，比我在这里猜他想要什么强。
    legacyRoster: agents.filter((a) => a && a.launchBroken === true).length,
    // 引导文案要告诉用户"存成哪个文件"，所以路径必须由这里给出，
    // 不能让客户端自己拼（拼错了他会存到一个没人读的地方）。
    conventionDir: conventionDir(),
    agents,
    active,
    session: key,
    locale: displayLocale,
    enabled: [...enabledSet],
    disabled: [...disabledSet],
  }
}

/**
 * The model-facing instruction for the active mode.
 *
 * Written as an operator instruction to the host model: it names the tool to use
 * and forbids asking again, so the user can simply type.
 *
 * The wording branches on the agent's KIND, because the two cases genuinely
 * differ and getting it wrong is user-visible:
 *   - task agents (Codex / Claude Code): the user's message IS the work order.
 *     Summarising the result is fine; that is what the user wants.
 *   - chat agents (OpenClaw): the user is talking, and the agent already keeps
 *     its own continuous conversation. The host model is only a pipe, so it must
 *     relay the reply VERBATIM. Paraphrasing here silently rewrites another
 *     agent's words — the user asked to talk to OpenClaw, not to a summary of it.
 */
export function modeGuidance(entry, locale = activeLocale) {
  return guidanceFor(entry, locale)
}

/**
 * In-process caches for the SYNCHRONOUS readers.
 *
 * Both the prompt section's text function and the tool guard run on hot paths
 * where I/O is impossible (the guard must not even return a Promise). So the
 * roster and every session's choice are kept in memory, primed at boot and
 * updated on each accepted write.
 *
 * `cachedModes` is keyed by session, mirroring the on-disk shape: one entry per
 * conversation. A missing key means "this session has not chosen", which is the
 * unset state — never another session's value.
 */
let cachedRoster = []
let cachedModes = new Map()

/** Install the roster the readers validate against. */
export function cacheRoster(roster) {
  cachedRoster = Array.isArray(roster) ? roster : []
}

/**
 * 判断某个 id 是不是"当前看到的"成员：内存缓存优先，其次磁盘名册。
 *
 * 为什么缓存优先：`scanAgents()` 每次都会把最新扫描结果写回缓存放（新装的 CLI、
 * 刚被发现的 copilot 等），而磁盘名册可能还是几分钟前的。校验要是只认磁盘，
 * 就会出现"界面里明明有这个成员，接口却说名册里没有"的 404。
 */
/**
 * 判断某个 id 是不是"当前看到的"成员。
 *
 * 顺序：**磁盘名册优先**（`readRoster()` 会把自动发现的结果并进去，是最新的），
 * 只有读不到、或读到空名册（出厂 agents.json 就是空的）时才退回内存缓存。
 *
 * 反过来（缓存优先）会漏掉刚被发现的成员：真机上 scanAgents 扫到了 copilot，
 * 但缓存还是启动时那份快照，于是 /enable 报"名册里没有"。
 */
function effectiveRoster(diskRoster) {
  if (Array.isArray(diskRoster) && diskRoster.length > 0) return diskRoster
  const cached = Array.isArray(cachedRoster) ? cachedRoster : null
  if (cached !== null && cached.length > 0) return cached
  return null
}


/** Replace the whole session→mode map (boot). Synchronous. */
export function cacheModes(modes) {
  const source = modes && typeof modes === 'object' ? modes : {}
  const entries = Object.entries(source).filter(([key, value]) => {
    if (typeof key !== 'string' || key === '') return false
    const id = value && typeof value.id === 'string' ? value.id : null
    return id !== null && id !== '' && id !== 'off'
  })
  // 与写侧同一条上界规则，只保留最近用过的 MAX_SESSION_MODES 个会话。
  //
  // 写侧一直有这条上界，读侧没有：写出去的永远是 ≤200 条，但**读进来的**照单全收。
  // 状态文件被手工编辑过、或来自旧版本时，缓存就会无界增长——两侧对"能装多少"
  // 给出不同答案，正是这一轮反复出现的那种"两条路不一致"。
  entries.sort((a, b) => String((b[1] && b[1].at) || '').localeCompare(String((a[1] && a[1].at) || '')))
  cachedModes = new Map()
  for (const [key, value] of entries.slice(0, MAX_SESSION_MODES)) cachedModes.set(key, value.id)
  // 与 syncGuardMode 的日志配对：一个记"整体替换"，一个记"单条更新"，
  // 合起来就能还原任意时刻缓存里有什么、是哪一步变成这样的。
  diagnose(`缓存载入：${cachedModes.size} 个会话的默认执行体（源自磁盘）`)
}

/** Update ONE session's cached choice. Synchronous on purpose. */
export function syncGuardMode(sessionKey, id) {
  const key = sessionKeyOf(sessionKey)
  if (key === null) return null
  const normalized = id === '' || id === 'off' || id === undefined || id === null ? null : String(id)
  if (normalized === null) cachedModes.delete(key)
  else cachedModes.set(key, normalized)
  // 记一行：这是**唯一**能在不落盘的情况下改变内存缓存的地方。
  //
  // 加它的原因是一次真实的排查：2026-09-22 晚上发现「提示段说默认执行体是 X，而磁盘
  // 上这个会话根本没有记录」——界面（读磁盘）显示"不指定"，模型（读内存）却被告知是
  // X。两条路都读各自的来源、各自都"没错"，但用户会看到自相矛盾的画面。
  // 当时无法从进程外面判定缓存是被谁、在什么时候改的。这条日志就是为下次准备的：
  // 每次缓存变动都有时间戳和值，能直接对上磁盘文件的写入时间。
  //
  // 量很小：一次 UI 切换一行。
  diagnose(`缓存更新：会话 ${key} 的默认执行体 = ${normalized === null ? '（未指定）' : normalized}`)
  return normalized
}

/**
 * The choice for one session, read LIVE from the cache (no turn locking).
 *
 * This is the primitive `modeForTurn` builds on. Production readers (the prompt
 * section and the tool guard) deliberately call `modeForTurn` instead, so that a
 * mode switch cannot change the executor of a message already being processed.
 * Exposed mainly so tests can exercise both the live and the locked behaviour.
 */
export function cachedGuardMode(sessionKey) {
  const key = sessionKeyOf(sessionKey)
  if (key === null) return null
  return cachedModes.get(key) ?? null
}

/**
 * Mode SNAPSHOTS, one per turn: `AbortSignal` -> mode id (or null).
 *
 * The mode is LOCKED for the whole turn. Without this, a switch made while an
 * agent is still thinking would apply to the very turn that is in flight: DSH
 * re-assembles the system prompt on EVERY step and evaluates the guard on EVERY
 * tool call, so mid-turn the section text and the gate would both flip — and a
 * call that was legitimate a second earlier could be denied. That is
 * disorienting: you send one message and get two different executors.
 *
 * The turn-level `AbortSignal` identifies a turn exactly, and the SAME object
 * reaches both readers:
 *   - the prompt assembly context (`assembleContextFor(agent, signal)`)
 *   - every tool execution (`exec.signal`, built in `executeToolCalls`)
 * so whichever runs first pins the mode and the rest of the turn reuses it.
 * A new turn gets a new signal, so a switch takes effect on the next message.
 *
 * A WeakMap: a turn's snapshot must not outlive the turn.
 */
const turnModeSnapshots = new WeakMap()

/**
 * The mode governing the CURRENT TURN.
 *
 * Reads the session's mode once per turn and pins it, so a change made while the
 * agent is still thinking applies to the NEXT turn, never to the one in flight.
 * Accepts any shape carrying a session identity plus an optional `signal` — both
 * the assembly context and the tool execution qualify.
 */
export function modeForTurn(candidate) {
  const key = sessionKeyOf(candidate)
  if (key === null) return null
  const signal = candidate !== null && typeof candidate === 'object' ? candidate.signal : null
  if (signal !== null && signal !== undefined && typeof signal === 'object') {
    if (turnModeSnapshots.has(signal)) return turnModeSnapshots.get(signal)
    const snapshot = cachedGuardMode(key)
    turnModeSnapshots.set(signal, snapshot)
    return snapshot
  }
  // No turn identity (tests, or a direct call): read live, exactly as before.
  return cachedGuardMode(key)
}

/** Roster entry for an id, from the in-memory roster (synchronous). */
function entryForCached(id) {
  if (id === null || id === undefined) return null
  const found = cachedRoster.find((e) => e.id === id) || null
  // needsRecipe 的成员没有可调用的工具，不能当执行体 —— 按"未指定"处理。
  // 否则提示段会告诉模型"你的执行体是 X"，而 X 的工具根本不存在：模型要么
  // 卡住，要么被闸门拦掉其他所有 Agent（真机上的死锁）。
  if (found && found.needsRecipe === true) return null
  return found
}

/**
 * Mount the routes and the dynamic prompt section.
 * @param ctx - context carrying webServer and systemPrompt.
 */
export function apply(ctx) {
  // 第一行就记版本 —— 真机诊断报告里最缺的就是这个。
  //
  // 2026-10-24 那份报告给了一切（名册、状态、where、npm 目录、codex 目录），
  // 却没有一处能看出**跑的是哪个版本**。于是"该有的修复到底装没装"只能靠猜，
  // 而 0.5.1→0.5.3 之间恰好每一步都在改判定逻辑。
  diagnose(`启动：dsh-agent-picker v${PLUGIN_VERSION} · node ${process.version} · ${process.platform} · DSH_HOME=${dshHome()}`)

  // The Host has no locale service, but an explicit UI preference is stored in
  // the `locale` settings entry. Adopt it when Settings is present; the browser
  // bridge below remains authoritative for browser-derived locales.
  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['settings'], (child) => {
        const adoptPreference = () => {
          try {
            const row = child.settings.describe().find((item) => String(item.ns) === 'locale')
            const preference = row && row.value && row.value.preference
            if (typeof preference === 'string' && preference !== '') {
              const next = normalizeLocale(preference)
              if (activeLocale !== next) {
                activeLocale = next
                try { refreshLaunchToolsForLocale() } catch { /* ignore */ }
              }
            }
          } catch { /* Settings is optional; English remains the fallback. */ }
        }
        adoptPreference()
        child.on('settings/document-updated', (ns) => {
          if (String(ns) === 'locale') adoptPreference()
        })
      })
    }
  } catch { /* Optional Host settings integration. */ }

  // 先收拾旧版残留，再读名册 —— 顺序不能反：readRosterSync 会缓存合并结果，
  // 先读就会把准备删掉的条目一起缓存进去。
  try { pruneLegacyRoster() } catch { /* 已自带兜底 */ }
  // Prime the roster synchronously, before anything can ask for a section text.
  cacheRoster(readRosterSync())

  // --- dynamic, PER-SESSION prompt section ----------------------------------
  // ONE registration whose `text` is a FUNCTION of the assembly context.
  //
  // This is the fix for the cross-session bleed. The old code re-registered a
  // single static string whenever the mode changed, so it could only ever
  // express one global choice — switching the Agent in one conversation
  // switched it in every other conversation too. DSH calls a function-typed
  // `text` on every assembly with `{ agent, scope: agent }`, so the section can
  // now answer per session, which is what "sessions are independent" requires.
  const diagnosedKeys = new Set()
  // 同一句"解析成了什么"只记一次，避免每轮都刷屏。
  const diagnosedTexts = new Set()
  const sectionText = (context) => {
    try {
      const key = sessionKeyOf(context)
      // One diagnostic per session key, so we can confirm that DSH's agent
      // identity matches the id the browser sends. Logged once per key, never
      // per step, so a long conversation cannot flood the log.
      if (key === null) {
        if (!diagnosedKeys.has('__no-key__')) {
          diagnosedKeys.add('__no-key__')
          diagnose('提示段装配：上下文里没有会话标识（会按「未指定」处理）——若模式看起来不生效，先查这里')
        }
      } else if (!diagnosedKeys.has(key)) {
        diagnosedKeys.add(key)
        diagnose(`提示段装配：会话键 = ${key} ｜ ${describeSessionContext(context)}`)
      }
      const resolvedId = modeForTurn(context)
      const resolvedEntry = entryForCached(resolvedId)
      // 把解析结果和工具名写出来，两者才分得开。
      //
      // ⚠ 这一整段日志必须**自己吞掉异常**。
      //
      // 它跑在外层 try 里，而外层 catch 的兜底是 "降级成未指定" —— 也就是说
      // 日志里任何一个手滑（比如 cachedRoster 不是数组）都会把提示段变成
      // "未指定"，模型于是不调用任何 Agent。那正是我们在查的症状，绝不能由
      // 一段诊断代码自己制造出来。诊断可以失败，路由不能。
      try {
        if (key !== null) {
          // 复用上面已经算好的 resolvedId —— 不要再调一次 modeForTurn。
          // 它带"回合内锁定"语义（第一次见到某个 signal 就把当时的选择记下来），
          // 一次装配里连调两次纯属给自己添乱；而且它可能拿到 undefined，
          // 用 === null 判会漏掉，所以统一在下面判断。
          const chosen = resolvedId === null || resolvedId === undefined ? '无' : String(resolvedId)
          const roster = Array.isArray(cachedRoster) ? cachedRoster : []
          // 区分三种"没解析出执行体"：
          //   · 真的没选（无）
          //   · 选了但条目里没有可用配方（needsRecipe）→ 按未指定处理，这是设计
          //   · 选了但名册里查不到（被删/改名）→ 按未指定处理，这也是设计
          const known = chosen !== '无' ? roster.find((e) => e.id === chosen) : null
          const mark = resolvedEntry
            ? resolvedEntry.name + '（' + (resolvedEntry.tool || '') + '）'
            : (chosen === '无'
              ? '未指定'
              : (known && known.needsRecipe === true
                ? '未指定（' + chosen + ' 没有可用配方）'
                : '未指定（名册里没有 ' + chosen + '）'))
          const line = '提示段：' + mark + ' · 选中=' + chosen
          if (!diagnosedTexts.has(line)) {
            diagnosedTexts.add(line)
            diagnose(line)
          }
        }
      } catch { /* 诊断失败不影响路由 */ }
      return modeGuidance(resolvedEntry, localeForSession(key))
    } catch (error) {
      // This runs inside DSH's prompt assembly: throwing here would fail the
      // whole turn, so fall back to the neutral "no executor" text and say so.
      diagnose(`提示段装配失败（已降级为未指定）：${error && error.message ? error.message : String(error)}`)
      return modeGuidance(null, activeLocale)
    }
  }

  ctx.effect(() => {
    let disposeSection = null
    try {
      disposeSection = ctx.systemPrompt.section({
        name: 'plugin:agent-picker',
        order: 216,
        text: sectionText,
      })
      // Logged because this registration can silently fail: DSH applies plugins
      // more than once during boot, and a duplicate section name in the same
      // layer THROWS. The catch below swallows that — and a swallowed duplicate
      // is indistinguishable from "the section is gone", which would disable the
      // mode without a single error. One line makes it visible.
      diagnose('提示段已注册（order=216，text 为函数）')
    } catch (error) {
      diagnose(`提示段注册失败（可能是重名/重复挂载）：${error && error.message ? error.message : String(error)}`)
    }
    return () => {
      try { if (typeof disposeSection === 'function') disposeSection() } catch { /* ignore */ }
      disposeSection = null
    }
  }, 'dsh-agent-picker: prompt section')

  // Load every session's choice at boot — SYNCHRONOUSLY, before returning.
  //
  // Not an effect with a promise: the section text function reads this map on
  // every assembly, and an async load leaves a window where the map is empty.
  // Worse, DSH tears effects down and rebuilds them during boot, so a pending
  // promise could resolve against a dead context and the map would stay empty
  // forever — every session would silently read as "未指定". A synchronous read
  // of a small local JSON removes the whole class of problem.
  cacheModes(readStateSync().modes)

  // --- executor tools for roster entries that bring their own command line ---
  // Agents whose tool belongs to another plugin (Claude Code / Codex via
  // dsh-sub-cli) are deliberately left alone; only self-described launchers get
  // a tool registered here.
  //
  // CRITICAL: everything here is SYNCHRONOUS, on purpose. This effect is created
  // and torn down again during boot, so registering from a promise callback ran
  // against an already-inactive ctx: the call returned a disposer and looked
  // successful, but the definition went into a dead context and the agent never
  // saw the tool ("unknown tool", while the guard — which is context-free —
  // registered fine). Do not reintroduce an await between here and register().
  ctx.effect(() => {
    let tools = null
    let disposeGuard = null
    diagnose('executor effect：开始同步读名册')
    const roster = readRosterSync()
    diagnose(`名册读取完成：${roster.length} 项 -> ${roster.map((e) => e.id + (e.launch ? '(launch)' : '')).join(', ')}`)
    // Prime the synchronous guard's roster cache before registering either.
    cacheRoster(roster)
    const refreshTools = () => {
      try {
        if (tools === null) tools = registerLaunchTools(ctx, roster, activeLocale)
        else tools.setLocale(activeLocale)
      } catch (error) {
        diagnose(`执行体工具本地化失败（locale=${activeLocale}）：${error && error.message ? error.message : String(error)}`)
      }
    }
    refreshLaunchToolsForLocale = refreshTools
    refreshTools()

    // Guard is registered alongside the tools so "only the chosen agent may
    // run" holds for borrowed tools (Claude Code / Codex) as well.
    // SIGNATURE: agentToolGuard(roster, lookupMode) -> (exec) => reason|undefined.
    // It must stay synchronous; see the warning on agentToolGuard.
    // The lookup is `modeForTurn`, not the raw cache: one message must run under
    // ONE executor even if the user switches while it is still thinking.
    if (typeof ctx.tools?.guard === 'function') {
      try {
        const predicate = agentToolGuard(roster, modeForTurn)
        if (typeof predicate !== 'function') {
          throw new Error('agentToolGuard did not return a function')
        }
        const result = ctx.tools.guard(predicate)
        disposeGuard = typeof result === 'function' ? result : null
        diagnose(`执行体闸门已注册；disposer=${typeof result}`)
      } catch (error) {
        // Never let the guard take the tool system down with it: a failed
        // registration only loses the extra hard gate, not tool calls.
        diagnose(`执行体闸门注册失败（不影响工具调用）：${error && error.message ? error.message : String(error)}`)
      }
    } else {
      diagnose('执行体闸门未注册：ctx.tools.guard 不是函数')
    }
    return () => {
      refreshLaunchToolsForLocale = () => {}
      try { if (tools !== null) tools.dispose() } catch { /* ignore */ }
      try { if (typeof disposeGuard === 'function') disposeGuard() } catch { /* ignore */ }
    }
  }, 'dsh-agent-picker: executor tools')

  // --- routes ---------------------------------------------------------------
  ctx.effect(() => {
    // 没有 webServer 时**不能抛**。
    //
    // DSH 的启动是全有全无的：任何一个插件在加载阶段抛异常，整个进程就退出 ——
    // 用户看到的是"DSH 打不开"，而不会知道是哪个插件干的。而 webServer 并非
    // 所有装配都提供（headless / 只跑 CLI 的场景就没有）。
    // 缺它只影响"面板读不到列表"，模型侧的提示段和执行体照常工作，
    // 所以这里安静跳过，并留一行日志说明。
    if (!ctx.webServer || typeof ctx.webServer.register !== 'function') {
      diagnose('没有 webServer：跳过路由注册（面板不可用，但提示段与执行体仍然有效）')
      return () => {}
    }
    const json = (res, status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(payload))
    }
    const readBody = (req) => new Promise((resolve) => {
      let raw = ''
      req.on('data', (chunk) => { raw += chunk; if (raw.length > 65536) raw = raw.slice(0, 65536) })
      req.on('end', () => resolve(raw))
      req.on('error', () => resolve(''))
    })

    // 「开发环境」探针：读开发实例写出的 url.txt，再 TCP 探一下端口是否在听。
    //
    // 为什么放在宿主侧：浏览器里的客户端**读不了本地文件**，也不该知道
    // D:\dsh-dev 这种路径。宿主读文件 + 探端口，客户端只负责显示红/绿和跳转。
    //
    // 路径可由环境变量 DSH_AGENT_PICKER_DEV_DIR 覆盖（默认 D:\dsh-dev），
    // 找不到 url.txt 时退回默认端口 3080 —— 一律不抛，端口不通就当离线。
    const probePort = (host, port, timeoutMs) => new Promise((resolve) => {
      let settled = false
      const done = (value) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      let socket
      try {
        socket = net.connect({ host, port })
      } catch {
        done(false)
        return
      }
      const cleanup = () => { try { socket.destroy() } catch { /* ignore */ } }
      socket.setTimeout(timeoutMs, () => { cleanup(); done(false) })
      socket.once('connect', () => { cleanup(); done(true) })
      socket.once('error', () => { cleanup(); done(false) })
    })

    const readDevInstance = async () => {
      const dir = process.env.DSH_AGENT_PICKER_DEV_DIR || 'D:\\dsh-dev'
      let url = null
      let port = 3080
      try {
        const file = path.join(dir, 'url.txt')
        if (existsSync(file)) {
          const raw = readFileSync(file, 'utf8').trim()
          if (/^https?:\/\//.test(raw)) {
            url = raw
            const m = /:(\d{2,5})(?:[/?]|$)/.exec(raw)
            if (m) port = Number(m[1])
          }
        }
      } catch { /* 读不到就当没有 */ }
      const online = await probePort('127.0.0.1', port, 400)
      return { online, url, port, dir }
    }

    const handler = async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://dsh')
        const route = url.pathname.replace(/^\/dsh-agent-picker/, '')
        // The browser names its session explicitly. Everything below is scoped
        // to it, which is what keeps one conversation's choice from leaking into
        // another's.
        const session = url.searchParams.get('session')
        const locale = normalizeLocale(url.searchParams.get('locale') || localeForSession(sessionKeyOf(session)))

        if (route === '/list') {
          const scan = await scanAgents(session, locale)
          json(res, 200, { ok: true, ...scan, rosterError: getRosterError() })
          return
        }

        // GET /dev —— 开发实例（默认 3080）在线状态 + 可直接打开的带 token 地址。
        //
        // 只读、不改任何状态。返回的 url 含开发实例的访问 token，所以这里只在
        // 访问者本身也是本机时才有意义（DSH 的 web 服务默认只绑回环地址）。
        if (route === '/dev') {
          try {
            const info = await readDevInstance()
            json(res, 200, {
              ok: true,
              online: info.online === true,
              url: info.url,
              port: info.port,
              dir: info.dir,
            })
          } catch (error) {
            json(res, 200, { ok: true, online: false, url: null, port: 3080, error: String((error && error.message) || error) })
          }
          return
        }

        // 只读：把「模型实际收到了什么」交给 UI 显示。
        //
        // 关键点是**面板不复制任何文案**：`guidance` 来自 `modeGuidance()`，也就是
        // 提示段每次装配时调用的同一个函数。UI 里看到的字，就是模型收到的字；改了
        // 提示词，面板跟着变，不可能出现"面板说的和实际不一样"。
        //
        // 顺带把「内存」和「磁盘」两个值都报出去：正常情况下它们相同，一旦不同，
        // 面板会当场指出来——这类分歧以前只能靠人肉对比文件才能发现。
        if (route === '/inspect') {
          const key = sessionKeyOf(session)
          const disk = await readState()
          const onDisk = key !== null && disk.modes[key] ? disk.modes[key].id : null
          const live = key !== null ? cachedGuardMode(key) : null
          const entry = entryForCached(live)
          json(res, 200, {
            ok: true,
            session: key,
            mode: live,
            name: entry ? entry.name : null,
            kind: entry ? entry.kind : null,
            onDisk,
            guidance: modeGuidance(entry, locale),
            gate: gateRules(locale),
            notes: gateNotes(locale),
            turnLocked: true,
            locale,
          })
          return
        }

        // The browser is the only component that knows the actual active
        // locale (including browser/OS-derived selection). Report it on mount
        // and whenever DSH's language switch changes.
        if (route === '/locale' && req.method === 'POST') {
          const body = await readBody(req)
          let parsed = null
          try { parsed = JSON.parse(body || '{}') } catch { parsed = null }
          const key = sessionKeyOf(parsed && parsed.session ? parsed.session : session)
          const next = rememberSessionLocale(key, parsed && parsed.locale)
          json(res, 200, { ok: true, locale: next, session: key })
          return
        }

        // POST /selftest  —— 让插件**自己**跑一次那个 CLI，完全不经过模型。
        //
        // 为什么必须有这个：2026-10-29 / 11-01 两份真机日志都显示
        // "工具已注册、提示段也对（提示段：Claude Code（cli_claude_direct）），
        //  但日志里一条『调用』都没有" —— 模型根本没去调。
        // 于是「插件对不对」和「模型肯不肯调」两件事纠缠在一起，谁也说不清。
        //
        // 这个路由把前者单独拎出来：拿当前选中的条目，用同一份 launch 配方
        // spawn 一次极短的任务，把 ok / exitCode / 耗时 / stdout / stderr 原样返回。
        //   · ok=true  → 插件与 CLI 这条链是通的，问题 100% 在模型侧
        //   · ok=false → 直接看到 stderr，改配方
        // 不写状态、不改选择，只跑一次就扔。
        if (route === '/selftest' && req.method === 'POST') {
          const body = await readBody(req)
          let parsed = null
          try { parsed = JSON.parse(body || '{}') } catch { parsed = null }
          const wantId = parsed && typeof parsed.id === 'string' && parsed.id !== '' ? parsed.id : null
          const key = sessionKeyOf(session)
          const live = key !== null ? cachedGuardMode(key) : null
          const id = wantId || live
          if (id === null || id === undefined) {
            json(res, 400, { ok: false, error: translate(locale, 'route.noExecutorToTest') })
            return
          }
          const roster = Array.isArray(cachedRoster) ? cachedRoster : []
          const entry = roster.find((e) => e && e.id === id) || null
          if (!entry) {
            json(res, 404, { ok: false, error: translate(locale, 'route.agentNotFound', { id }) })
            return
          }
          if (!entry.launch || typeof entry.launch.bin !== 'string' || entry.launch.bin === '') {
            json(res, 409, { ok: false, error: translate(locale, 'route.noLaunchRecipe', { name: entry.name }) })
            return
          }
          // 自检用一份**独立**的配方：真配方可能给 15 分钟，自检只需要 90 秒。
          //
          // 也接受请求里带 timeoutMs（3 秒 ~ 120 秒），两个用处：
          //   · 慢吞吞的 CLI 可以放宽；
          //   · 测试能用一个短超时真实验证"到点会被掐掉"，而不是只断言参数存在。
          const wantTmo = Number(parsed && parsed.timeoutMs)
          const tmo = Number.isFinite(wantTmo) && wantTmo >= 3000 ? Math.min(wantTmo, 120000) : 90000
          const probe = Object.assign({}, entry.launch, {
            timeoutMs: tmo,
            graceMs: entry.launch.graceMs || 30000,
            maxBytes: 200000,
          })
          const t0 = Date.now()
          const r = await runLaunch(ctx, probe, { task: translate(locale, 'selftest.prompt'), permission: '', model: '', image: '', workspace: '' })
          const ms = Date.now() - t0
          const head = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '')
          diagnose(`自检 ${entry.id}：ok=${r && r.ok === true} exit=${r && r.exitCode} 用时=${ms}ms`
            + (r && r.ok !== true ? ' · error=' + head(r.error, 200) + ' · stderr=' + head(r.stderr, 200) : ''))
          // 自检也要记账 —— 否则用户点了「自检」看到失败，面板却什么都不记，
          // 下次选它还是一样盲选。（真机：claude 的 shim 悬空，自检红了，
          // 但 launchedBroken 一直是 false。）
          try {
            await noteLaunchOutcome(
              entry.id,
              r && r.ok === true,
              looksLikeMissing(r && r.error, r && r.stderr),
              r && r.error,
            )
          } catch { /* 记账失败不影响自检结果 */ }
          json(res, 200, {
            ok: r && r.ok === true,
            id: entry.id,
            name: entry.name,
            bin: probe.bin,
            argv: Array.isArray(r && r.argv) ? r.argv : undefined,
            exitCode: r && typeof r.exitCode === 'number' ? r.exitCode : null,
            ms,
            stdout: head(r && r.stdout, 600),
            stderr: head(r && r.stderr, 600),
            error: head(r && r.error, 600),
            // 这个 Agent 声明需要、但本机没设置的环境变量。
            //
            // 以前这些只在面板的"待配置"一行里显示，自检失败时用户只能看到
            // CLI 自己吐的一串帮助文本，看不出"其实是缺 key"。
            missingEnv: Array.isArray(entry.missingEnv) ? entry.missingEnv : [],
          })
          return
        }

        if (route === '/mode' && req.method === 'POST') {
          const body = await readBody(req)
          let parsed = null
          try { parsed = JSON.parse(body || '{}') } catch { parsed = null }
          const id = parsed && typeof parsed.id === 'string' ? parsed.id : 'off'
          const target = parsed && typeof parsed.session === 'string' ? parsed.session : session
          if (sessionKeyOf(target) === null) {
            json(res, 400, { ok: false, error: translate(locale, 'route.missingSession') })
            return
          }
          // 只允许 "off" 或名册里真实存在的 id。
          //
          // 真机抓到过：传一个不存在的 id 进来，接口回 200 并把
          // {"id":"不存在的agent"} **写进了状态文件**，那个会话从此指向一个
          // 不存在的执行体 —— 提示段、闸门、工具查找全都要跟着兜这种脏数据。
          // 宁可当场 404，也不要让脏 id 落盘。
          if (id !== 'off') {
            let disk = null
            try { disk = await readRoster() } catch { disk = null }
            const roster = effectiveRoster(disk)
            if (roster !== null && !roster.some((e) => e && e.id === id)) {
              json(res, 404, { ok: false, error: translate(locale, 'route.executorNotFound', { id }) })
              return
            }
          }

          const stored = await writeMode(target, id)
          // 写盘失败时**不**更新缓存。
          // 更新了就会内存与磁盘分歧：本进程按新模式跑、重启后静默回退，用户看到的
          // 却是"切换成功"。宁可明确失败（内存保持磁盘的真相），也不要这种假成功。
          if (!stored.persisted) {
            json(res, 500, {
              ok: false,
              error: translate(locale, 'route.modeNotSaved', { home: dshHomePath() }),
            })
            return
          }
          // Keep the synchronous readers current before the next turn/tool call.
          syncGuardMode(target, stored.id)
          json(res, 200, { ok: true, id: stored.id, session: sessionKeyOf(target) })
          return
        }

        // Enable an agent (persist it into the roster's enabled set) without
        // necessarily switching to it. Used by the UI's "可安装" section.
        if (route === '/enable' && req.method === 'POST') {
          const body = await readBody(req)
          let parsed = null
          try { parsed = JSON.parse(body || '{}') } catch { parsed = null }
          const id = parsed && typeof parsed.id === 'string' ? parsed.id : null
          if (id === null) { json(res, 400, { ok: false, error: translate(locale, 'route.missingId') }); return }
          // 拒绝启用"识别到、但没有启动配方"的成员。
          //
          // 这种成员不会被注册成工具（没有配方可注册）。一旦它进了 enabled，
          // 就会出现在主列表里、可以被选为默认执行体 —— 而闸门认为它拥有工具，
          // 于是把其他所有 Agent 都拦下。真机上出现过一模一样的死锁：选中
          // Claude Code 之后什么都跑不了，连绕过办法都没有。
          // 客户端也把「＋」对这类成员藏了；这里是第二道门 ——
          // 接口不能比界面更宽松。
          try {
            let disk = null
            try { disk = await readRoster() } catch { disk = null }
            const roster = effectiveRoster(disk)
            const target = roster === null ? null : roster.find((e) => e && e.id === id)
            if (roster !== null && !target) {
              json(res, 404, { ok: false, error: translate(locale, 'route.agentNotFound', { id }) })
              return
            }
            if (target && target.needsRecipe === true) {
              json(res, 409, {
                ok: false,
                error: translate(locale, 'route.needsRecipe'),
              })
              return
            }
          } catch { /* 名册读不到就按旧行为放行，别让诊断性检查挡住操作 */ }
          const result = await withStateLock(async () => {
            const state = await readState()
            const enabled = state.enabled.includes(id) ? state.enabled : [...state.enabled, id]
            // Clear any earlier "removed" mark, otherwise the explicit-enable
            // branch would be overruled by the disabled set on the next scan.
            const disabled = state.disabled.filter((x) => x !== id)
            const persisted = await writeState({ modes: state.modes, enabled, disabled })
            return { enabled, disabled, persisted }
          })
          if (!result.persisted) {
            json(res, 500, { ok: false, error: translate(locale, 'route.enableNotSaved') })
            return
          }
          json(res, 200, { ok: true, enabled: result.enabled, disabled: result.disabled })
          return
        }

        // Remove an agent from the picker: record it in `disabled` so the
        // auto-enable rule cannot resurrect it, drop it from `enabled`, and drop
        // it from every session that had chosen it (an agent that is gone from
        // the menu must not remain anyone's silent default executor).
        if (route === '/disable' && req.method === 'POST') {
          const body = await readBody(req)
          let parsed = null
          try { parsed = JSON.parse(body || '{}') } catch { parsed = null }
          const id = parsed && typeof parsed.id === 'string' ? parsed.id : null
          if (id === null) { json(res, 400, { ok: false, error: translate(locale, 'route.missingId') }); return }
          // 名册里没有就不写：否则 disabled 会攒满根本不存在的成员
          // （真机抓到过 disabled: ["nope"]）。读不到名册时退回内存缓存，
          // 缓存也没有就放行 —— 磁盘故障不该被误报成 404。
          {
            let disk = null
            try { disk = await readRoster() } catch { disk = null }
            const roster = effectiveRoster(disk)
            if (roster !== null && !roster.some((e) => e && e.id === id)) {
              json(res, 404, { ok: false, error: translate(locale, 'route.agentNotFound', { id }) })
              return
            }
          }
          const result = await withStateLock(async () => {
            const state = await readState()
            const enabled = state.enabled.filter((x) => x !== id)
            const disabled = state.disabled.includes(id) ? state.disabled : [...state.disabled, id]
            const modes = {}
            for (const [k, v] of Object.entries(state.modes)) {
              if (v && v.id === id) continue
              modes[k] = v
            }
            const persisted = await writeState({ modes, enabled, disabled })
            return { enabled, disabled, modes, persisted }
          })
          if (!result.persisted) {
            json(res, 500, { ok: false, error: translate(locale, 'route.disableNotSaved') })
            return
          }
          // Refresh the synchronous views from what was actually persisted.
          cacheModes(result.modes)
          json(res, 200, { ok: true, enabled: result.enabled, disabled: result.disabled })
          return
        }

        json(res, 404, { ok: false, error: translate(locale, 'route.unknown', { route }) })
      } catch (error) {
        try { json(res, 500, { ok: false, error: String(error?.message ?? error) }) } catch { /* ignore */ }
      }
    }

    return ctx.webServer.register({ kind: 'prefix', path: '/dsh-agent-picker', handler })
  }, 'dsh-agent-picker: routes')
}

