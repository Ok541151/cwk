[中文](README.md) | [English](README.en.md) | [Русский](README.ru.md)

# dsh-agent-picker

**Agent mode selector** adds a control to the right of the input box in the DSH (DeepSeek Harness) Web interface, letting you select an **external Agent CLI** as the default executor for the current session, just like choosing a reasoning level.

It turns “which external Agents are available and how each one is launched” into **data** (`agents.json`), so adding a new Agent requires **only a new data entry, not a code change**.

> **Upgrading from an older version?** Start with the [CHANGELOG](./CHANGELOG.md) — the behavior of 0.5.0 differs significantly from 0.4.1 (the list now reflects “what is installed on your machine”).

## Languages

The plugin UI, Agent descriptions, tool descriptions, and model guidance follow the DSH interface language and switch immediately without a page reload. Chinese, English, and Russian are built in. Literal text from a custom roster is left unchanged.

---

## What problem does it solve?

DSH can invoke external CLIs on its own, but “which one to invoke” usually has to be hard-coded in the configuration. This plugin gives that choice back to you: select an Agent from the drop-down on the right of the input box, and that session's following messages go to them by default. The roster-driven design means **the same plugin can support any number of Agents**, including ones you write yourself.

## Installation

```bash
dsh plugin add dsh-agent-picker
```

Restart DSH after installation. On its first start, the plugin copies its bundled `agents.json` to `$DSH_HOME/agent-picker.agents.json` (by default, `~/.dsh/`). **From then on, this is the copy you edit**, and plugin upgrades will not overwrite it.

## Roster: how to add a new Agent

Edit `$DSH_HOME/agent-picker.agents.json` and add an entry to the `agents` array:

| Field | Description |
|---|---|
| `id` | Unique identifier |
| `name` | Display name |
| `tool` | Corresponding tool name in DSH |
| `bin` | Wrapper filename (used to probe whether it is “installed”) |
| `available` | Initial availability recommendation; discovered entries also require an existing executable, an `argv` recipe, all required environment variables, and no extra service |
| `kind` | `task` = task-oriented (results can be summarized) / `chat` = conversation-oriented (relayed verbatim) |
| `expertise` | The “specialties” line shown in the menu |
| `note` | Health status / setup notes |
| `desc` | Detailed capability description shown when expanded |
| `launch` | **Optional**. A built-in execution recipe: `bin` / `argv` / `env` / `keepEnv` / `timeoutMs` / `graceMs` / `maxBytes`. When present, the plugin registers `tool` (or `cli_<id>_direct` when omitted); an existing tool with the same name is not overwritten |
| `launch.keepEnv` | **Optional**. A whitelist of environment variable names to inherit from the parent process (**variables whose names contain `KEY`/`TOKEN`/`SECRET`/`PASSWORD` are stripped by default**, so CLIs authorized through environment variables must be listed here) |
| `keep` | **Optional**. Set to `true` to **never clean it up automatically** (see “Legacy leftovers are cleaned up automatically” below) |

**Restart DSH** after making changes for them to take effect.

### Automatic detection of `<name>-dsh` wrappers (since 0.7.14)

In managed/extra directories (`$DSH_AGENT_PICKER_CLI_DIR`, `~/.local/bin`, and common npm directories), files named like `<name>-dsh.cmd` / `<name>-dsh.ps1` are **automatically recognized as Agents**, with recipes generated according to convention:

| Present in the directory | Generated recipe |
|---|---|
| `<name>-dsh.ps1` (**preferred**) | `bin=powershell.exe`, `argv=[-NoProfile,-ExecutionPolicy,Bypass,-File,<path>,{task},{permission}]` |
| Only `<name>-dsh.cmd` | Use it as `bin`, with `argv=[{task}, {permission}]` (passed through via `%*`) |

> Why prefer `.ps1`: in testing, calling `codex-dsh.cmd` directly hung for 200 seconds without returning, whereas `powershell -File codex-dsh.ps1` completed normally in 6.4 seconds — the `.cmd` layer's `%*` forwarding is unreliable for calls containing Chinese text or empty arguments.

So all you need to do is drop a `foo-dsh.ps1` into the directory, and **Foo will appear in the menu after a restart**, ready to select and invoke without editing the roster. If its name conflicts with a built-in entry, **the built-in entry takes precedence** and no duplicate is added; unrelated files (such as `notes.txt`) are ignored.

### Legacy leftovers are cleaned up automatically (since 0.6.0)

The plugin generates a roster only when you **do not** already have one, and never overwrites an existing file. However, rosters left behind by older versions often contain entries pointing to paths on another machine (such as `*-dsh.ps1`). They will never run on the new machine, yet continue to occupy space in the list. That is why every startup performs the following:

- Removes entries from the roster that **can be proven not to run** (criterion: the script referenced by the recipe's `argv` does not exist on this machine)
- **Creates a complete backup before deletion** at `<roster>.legacy-<timestamp>.bak`; rename the file back if you want to restore it
- **Never touches “borrowed” entries without `launch`** (their tools may be provided by another plugin)
- **Does not change a single byte of the file when there is nothing to delete**
- Want to protect an entry? Add `"keep": true` to it

### Path rules for `launch.argv` (important)

The roster is **portable across machines**, so **do not hard-code absolute paths**. Use a wrapper filename without a path and with a supported extension (`.ps1` / `.cmd` / `.bat` / `.exe` / `.sh`) in `argv`; the plugin resolves it at runtime in the following order:

```
codex-dsh.ps1            ->  <cliBinDir>/codex-dsh.ps1
{cliDir}/codex-dsh.ps1   ->  <cliBinDir>/codex-dsh.ps1
C:\some\where\x.ps1      ->  kept as-is (use this when you want to pin an absolute path)
```

`cliBinDir` is determined as follows: the environment variable **`DSH_AGENT_PICKER_CLI_DIR`** takes precedence; otherwise, the default is `~/dsh-clis/bin` (consistent with the `dsh-sub-cli` convention).

### Placeholders

Available placeholders in `argv`: `{task}` (task body), `{permflags}`, `{permission}`, `{model}`, `{image}`. `{model}` and `{image}` take effect only when the corresponding token is present in `argv`; built-in recipes do not currently use them.

**`{permflags}` is special**: it expands into **multiple** arguments, with values taken from `permFlags[<permission-tier>]` in the roster; if no permission mode is specified, `defaultPermFlags` is used. This lets a single template carry a mapping from “permission mode → this CLI's own flags,” so callers do not need to know each CLI's syntax.

**`{image}` is meaningful only for CLIs that genuinely support an image argument on the command line** (for example, Codex's `-i/--image`). Other CLIs do **not** use this placeholder, even if they can read images themselves. In that case, put the image path in the task body and let the Agent read it with its own file-reading tools.

## What you need to provide

This plugin **only handles orchestration; it does not bundle any Agents**. A supported/recognizable CLI is discovered and listed automatically; an arbitrary CLI needs a roster or convention-directory entry.

Detection order: managed/extra directories (`~/dsh-clis/bin`, overridable with `DSH_AGENT_PICKER_CLI_DIR`, plus common npm/pipx directories) → `PATH` → Codex deep-install directories. `*-dsh` wrappers are scanned only in managed/extra directories, not in `PATH` or Codex deep-install directories.

**The factory roster is empty by design** — built-in members come from local detection, user entries come from the roster/convention directory, and the currently selected entry stays visible even if its CLI is missing. The list therefore depends on installed CLIs, the roster, and the current selection.

## Agent compatibility (tested claims)

The plugin recognizes **31** Agent names out of the box. They fall into two categories:

- **11 with launch recipes** → callable after detection once environment/service prerequisites are met
- **20 detection-only** → appear in the list when detected (with a name and description), but require a launch recipe before they can actually be called

> Why not provide recipes for all of them: an incorrect launch argument is worse than none at all — it results in “clickable in the list, but an error on every click.” That is why recipes are provided only for verified arguments; the rest are honestly labeled “configuration required.”

### ✅ Launch recipes included (callable after detection and prerequisites)

| Agent | Launch arguments | Permission mapping | Argument verification |
|---|---|---|---|
| **Aider** | `{permflags} --message {task}` | `--dry-run` / `--yes-always` | Rechecked with `--help` ✓ |
| **Qwen Code** | `-p {permflags} {task}` | `--approval-mode plan` / `yolo` | Rechecked with `--help` ✓ |
| **Gemini CLI** | `{permflags} {task}` (positional task) | `--approval-mode plan` / `yolo` | Rechecked with `--help` ✓ |
| **Goose** | `run -t {task}` | — | Rechecked with `--help` ✓ |
| **Hermes** | `-z {task}` | — | Rechecked with `--help` ✓ |
| **Codex** | `exec --skip-git-repo-check {permflags} {task}` | `-s read-only` / `workspace-write` / `danger-full-access` | Taken from a working wrapper script |
| **Claude Code** | `-p {permflags} {task}` | `--permission-mode plan` / `acceptEdits` / `bypassPermissions` | Taken from official parameters (not verified locally) |
| **Ollama** | `run qwen3:4b {task}` | — | See the requirements below |
| **opencode** | `run {task}` | — | Official documentation lists the `run` subcommand; **not tested on a real machine** |
| **Cursor CLI** | `-p {permflags} --trust {task}` | `--mode plan` / `--force` | Verified against the official `--help` ✓ |
| **Kimi** | `-p {task}` | Auto permission in non-interactive mode | Official documentation ✓ |

### 🔍 Detection only, no recipe (shows “Detected, needs a launch recipe”)

`GitHub Copilot CLI` · `Trae` · `Amp` · `Droid` · `Augment Code` ·
`OpenHands` · `Cline` · `Windsurf` · `Qoder` · `CodeBuddy` · `Grok CLI` ·
`CodeGeeX` · `Plandex` · `CodeBuff` · `gptme` · `Open Interpreter` ·
(`OpenClaw` · `Kilo Code` · `Crush` · `WorkBuddy`)

When these appear in the list, they look like this:

```
○ GitHub Copilot CLI     Detected, needs a launch recipe
  Auto-detected (…\copilot.CMD); CLI found, but no launch recipe yet
  ─────────────────────────────────────────────
  GitHub's official Copilot CLI, closely integrated with the GitHub ecosystem.
  —— add a launch entry in the convention directory or roster to call it
```

### How to add a recipe (built-in guidance in the plugin)

**No need to dig through this document** — click **“How to add? ▼”** on that row in the list, and three steps will expand inline:

1. **Find its arguments** — the real path to this CLI is already filled into the command; copy it with one click:
   `"C:\...\copilot.CMD" --help`
2. **Look for a “one-shot execution” flag** — such as `--prompt` / `-p` / `exec` / `run`
3. **Save it as a file in the convention directory** — the plugin provides the path and template, with `id` / name / `bin` already filled in. You only change the `argv` line; the template can be copied with one click:

```json
{
  "id": "copilot",
  "name": "GitHub Copilot CLI",
  "tool": "cli_copilot_direct",
  "kind": "task",
  "launch": { "bin": "C:\\your\\path\\copilot.CMD", "argv": ["-p", "{task}"] }
}
```

After saving, **restart DSH**, then click **“＋ / Add to selectable list”** to move it into the main list.

> The guidance is **informational only**: it does not write to disk or block anything. If you do not want to configure it now, that is perfectly fine; the row will simply remain there.

### Trade-offs in detection names

Shorter detection names are more prone to **false positives** (an unrelated program with the same name on the machine may be mistaken for an Agent). That is why built-in detection names follow one hard rule: **only names with at least 4 characters are accepted** — `amp` is the sole exception because it is Sourcegraph's official CLI name. Existing entries such as `Pi` and `Roo Code` were therefore removed rather than padding the count by guessing names.

In addition, **Crush is currently detection-only, with no recipe**: the Charm repository has an open issue requesting a “non-interactive batch mode” (`charmbracelet/crush#1030`), indicating that the `crush run <task>` path did not exist at the time. Guessing a nonexistent subcommand would guarantee an error when clicked, so the recipe is intentionally omitted.

#### Checked but not included (and why)

| Tool | Why it was not added |
|---|---|
| **iFlow CLI** | The official documentation states that **service ended on 2026-04-17** and asks users to migrate to Qoder |
| **Lingma** | Already merged into **Qoder**, so only the `qoder` entry is kept, without duplication |
| **Wenxin KuaiMa / Zulu-CLI** | Only the product name could be found, **not the exact command name**; an incorrect name would create a dead entry |
| **ZCode** | Present in an older version, but its detection name could never be verified — removed in 0.5.1 |

The principle: **there can be fewer names, but none should be guessed**. The cost of missing one is “not detected”; the cost of getting one wrong is “an entry in the list that can never be clicked successfully.”

### ⚠️ Additional requirements

| Agent | Requirement |
|---|---|
| **Aider** | Requires `OPENAI_API_KEY` / `OPENAI_API_BASE` |
| **Ollama** | The ollama service must be running locally; the recipe hard-codes the model name as `qwen3:4b`, so if you installed a different model, change the roster or convention directory |
| **Gemini CLI** | Requires `GEMINI_API_KEY` and a protocol translation layer (such as LiteLLM) to convert your endpoint to the Gemini protocol |
| **Qwen Code** | Requires `DEEPSEEK_API_KEY` (it reads `~/.qwen/.env` itself) |
| **Goose** | Requires `GOOSE_PROVIDER` / `GOOSE_MODEL` / `OPENAI_API_KEY` / `OPENAI_HOST` |

> ⚠️ **Variables whose names contain `KEY` in the table above are not passed to the child process by default** (see “Security notice” below).
> If you rely on environment variables for authorization, explicitly whitelist them in that roster entry:
>
> ```json
> "launch": {
>   "bin": "goose",
>   "argv": ["run", "-t", "{task}"],
>   "keepEnv": ["OPENAI_API_KEY", "OPENAI_HOST", "GOOSE_PROVIDER", "GOOSE_MODEL"]
> }
> ```
>
> It can also work without `keepEnv`, provided the CLI stores its own credentials in a configuration file (Claude Code and the Codex desktop app both work this way).

### Platform support (honest version)

| Platform | Status |
|---|---|
| **Windows** | ✅ Used daily by the author; detection, permission mapping, and invocation paths have all been tested |
| **macOS / Linux** | ⚠️ **Written for POSIX, but not tested on a real machine** |

The parts already pinned down on macOS/Linux (protected by assertions):

- Commands are **bare names** on PATH; the plugin does not try `.COM/.EXE/.BAT/.CMD`
  — this was once implemented incorrectly, which made detection results **permanently empty** on non-Windows systems
- Absolute paths (such as `/usr/local/bin/claude`) are used unchanged as `argv[0]`, without being appended to another directory
- Paths other than `.cmd/.bat` are **not** wrapped in `cmd.exe` and undergo **no** `^` escaping
- The task body arrives unchanged (Chinese text / spaces / quotes are left intact)

What has not been verified: each CLI's own behavior on POSIX. **If you have tried this on Mac/Linux, tell me the results** — especially cases where “detection succeeds but invocation fails,” because that is the information I need most.

### ❗ Known pitfall: **detected ≠ callable**

Do not assume an Agent works just because it appears in the list. Three typical cases:

1. **No recipe** (the 20 entries above). The list explicitly says “Detected, needs a launch recipe” — it only means “I can see that you installed this,” not “I can use it.”
2. **Dangling npm shims** (the most common case). If you installed a CLI with `npm i -g` and later removed the package, a shim such as `claude.cmd` may remain even though the `xxx.exe` it points to is gone. Detection only checks whether the shim file exists → reports “installed”; when invoked, the child process reports **“The system cannot find the path specified.”**
   → Fix: reinstall that CLI or remove the leftover shim.
3. **Missing credentials / missing service**. Such members are marked “installed, configuration required” in the “installable” section, with a note explaining what is missing.

**Check whether this shim is still alive**:

```powershell
Get-Content (Get-Command <cmd>).Source     # inspect the shim contents, find the target exe, then check whether that path exists
```

## Parameters and permissions

The tool parameters include an optional `permission`, with possible values `read-only` / `workspace-write` / `danger-full-access`.

**It is translated into each CLI's own arguments** (see the table above); it is not a control enforced by this plugin itself:

- **If omitted, the default mode is used** (Codex uses `workspace-write`; Aider/Qwen/Claude use their auto-approval mode).
  This is not a preference issue: in headless execution, nobody is there to click “Allow,” so the default mode must be one that “will not get stuck on approval”; otherwise, every invocation would time out.
- For precise control, pass `permission` explicitly or write your own roster recipe (`permFlags`).

## Parameter conventions

The body parameter for every Agent tool is uniformly named **`prompt`** (paired with a 3–5 word `description` as the title; `task` is a compatibility alias). Please follow this convention when adding an Agent rather than inventing another name.

## Compatibility

This version declares neither `dsh.compatibility` nor `engines.dsh`. It uses `ctx.webServer`, `ctx.systemPrompt`, `ctx.tools`, and `ctx.subprocess`, and optionally reads an explicit `locale.preference` through `ctx.settings`. The client half also requires DSH to provide `@deepseek-ai/dsh-client-locale`, `@deepseek-ai/dsh-client-ui-conversation`, and the `ctx.locale` / `ctx.slots` services.

> Background: DSH 0.1.7 removed the old `settings.register()` / `installSection()` entry points. This plugin does not call them; the optional settings integration uses only `describe()` and `settings/document-updated`.

## Once an executor is selected, the model cannot act on its own (since 0.7.13)

When the selected executor is **task-oriented**, the plugin blocks “do it yourself” tools at the tool gate:

```
pwsh / powershell / bash / sh / shell / zsh / cmd / terminal / run_command
write / edit / apply_patch / multiedit
```

**Why this must be blocked** (a lesson from real-machine testing): without the block, the host model would simply do the work directly with `pwsh` and then admit in its reply, “I ran this myself; it did not go through X” — making the “default executor” effectively meaningless.

When a tool is blocked, the model receives a clear rejection reason (naming the current executor and specifying which tool to call), so it turns to the CLI instead of forcing the work through.

Read-only tools (`read` / `grep` / `glob` / image reading) are **not blocked**: writing an accurate task description requires reading context.
If you want the model to act on its own, switch to “No Agent,” and the gate will immediately let it through.

## Security notice (please read)

**The essence of this plugin is that, according to your configuration, it starts external programs on your machine and executes tasks.**

It is not a sandbox or a reviewer. Please keep the following points clearly in mind:

### 1. It has the ability to execute programs on your machine

Once selected as the default executor, the plugin starts the corresponding CLI process and **inherits your user permissions** (it can read and write the files you can read and write). Therefore, “which Agent to give a task to” is equivalent to “which program to allow to work on your machine.”

### 2. Three possible abuse surfaces

| Surface | Description |
|---|---|
| **Roster file** | In `$DSH_HOME/agent-picker.agents.json`, the plugin executes whatever `launch.bin` / `launch.argv` specify. **Anyone with write access to this file effectively has code execution privileges on your machine.** |
| **Convention directory** | `$DSH_HOME/agent-picker.d/*.agent.json` is a drop-in directory that **any program with write access to it can add files to**. Its convenience—“installed means automatically listed”—is also its risk surface. |
| **Automatic detection** | The plugin searches `cliBinDir`, common npm/pipx directories, `PATH`, and Codex deep-install directories for commands with known names (`codex` / `claude` / `aider` …). **A malicious program with the same name placed in the same directory will be selected.** |

### 3. What the plugin does to mitigate risk

- **Strips sensitive environment variables by default** when starting child processes: names containing `KEY` / `TOKEN` / `SECRET` / `PASSWORD` or similar, and all `DSH_*` variables, are not passed through (to avoid handing session identity to an external process). Exceptions can be listed explicitly in `launch.keepEnv`; `launch.env` is trusted configuration and is added after filtering, so it may contain those variables.
- Every Agent has a **timeout limit** (15 minutes by default, overridable per member) and a **per-stream output limit** (200,000 bytes by default), preventing a hung child process from bringing down the session
- Agents that require environment variables or long-running services are marked “configuration required” rather than **silently** executed

### 4. Your responsibility

- **Take a look** at what is actually in `agent-picker.agents.json` and `agent-picker.d/` before using the plugin
- **Install only Agent CLIs you trust**. The plugin does not review, sign, or sandbox them
- Do **not share the roster file or convention directory with untrusted people or programs**
- If you use a multi-user machine, pay attention to the directory permissions on `$DSH_HOME`

> In one sentence: **each Agent you give it is another local execution channel you open.** Use it with that premise in mind.

## License

MIT — see [LICENSE](./LICENSE).

Copyright (c) 2026 dsh-agent-picker contributors

You are free to use, modify, and redistribute it (just retain the copyright notice). This plugin **does not bundle any Agents**; it orchestrates third-party CLIs that you install yourself, and you are responsible for complying with those tools' respective licenses and fees.

## Development

```bash
git clone https://github.com/Ok541151/cwk.git
cd cwk
```

```bash
npm run check:i18n
npm test
npm pack --dry-run
```

The test loader supplies a local stub for `@deepseek-ai/dsh-tools`; no link to the host copy is required.
