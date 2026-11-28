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

    /** Required services: the slot registry. */
    exports.inject = ['slots']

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
    const OFF_LABEL = '不指定 Agent'
    const OFF_EXPERTISE = '擅长：普通对话、临时点名某个 Agent、不接管你的消息'
    const OFF_DESC = '不把任何外部 Agent 设为默认执行体：每条消息都由 DSH 自己的模型回答。'
      + '注意 Agent 工具并没有被禁用——你仍然可以临时点名，例如「让 Codex 跑一下这个脚本」。'
      + '想让某个 Agent 长期接管你的消息，就选中上面那一行：之后你每说一句话都默认交给它执行，'
      + '不必再重复提它的名字。（再次点它即可取消。）'
      + '★ 这个选择是【按会话】的——只影响当前这个对话，其他会话各自独立。'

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
    const fetchState = (sessionId) => api('/list' + (sessionId ? '?session=' + encodeURIComponent(sessionId) : ''))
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
        api('/inspect?session=' + encodeURIComponent(sessionId)).then((next) => {
          if (next === null) { setInspectErr('读取不到机制说明'); setInspect(null); return }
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
        if (sessionId === null) { setError('这个控件只在会话内可用'); return }
        const seq = ++reqRef.current
        fetchState(sessionId).then((next) => {
          if (seq !== reqRef.current) return          // 已被更晚的请求取代，丢弃
          if (next !== null && next.session !== undefined && next.session !== currentSessionRef.current) return
          if (next === null) setError('无法读取 Agent 列表')
          else { setState(next); setError(null) }
        })
      }, [sessionId])

      // On a session change, drop the previous session's data BEFORE fetching.
      // The slot may reuse this component across sessions; without the reset the
      // label would briefly show the OTHER conversation's Agent, which is
      // exactly the symptom this per-session fix exists to remove.
      React.useEffect(() => {
        currentSessionRef.current = sessionId
        setState(null)
        setError(null)
        setOpen(false)
        setExpandedId(null)
        reload()
      }, [reload])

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
      const label = busy ? '切换中…' : (active ? active.name : '不指定 Agent')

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
          title: '不指定默认执行体：按普通对话处理，仍可临时点名某个 Agent（只影响本会话）',
          style: {
            flex: '1 1 auto', minWidth: 0, textAlign: 'left', border: 'none',
            background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 0,
            display: 'flex', flexDirection: 'column', gap: 2,
          },
        },
          h('span', { style: nameStyle }, OFF_LABEL),
          h('span', { style: expertiseStyle }, OFF_EXPERTISE),
          h('span', { style: hintWrapStyle },
            active === null ? '当前状态 · 普通对话（DSH 自己的模型）' : '普通对话（DSH 自己的模型）'),
          offExpanded ? h('span', { style: descStyle }, OFF_DESC) : null,
        ),
        h('button', {
          type: 'button',
          onClick: () => setExpandedId(offExpanded ? null : OFF_ROW_ID),
          onMouseEnter: (event) => hoverIn(event, false),
          onMouseLeave: (event) => hoverOut(event, 0.7),
          title: offExpanded ? '收起说明' : '展开说明：不指定 Agent 是什么意思',
          'aria-label': (offExpanded ? '收起 ' : '展开 ') + OFF_LABEL + ' 的说明',
          style: Object.assign({}, infoIconStyle, offExpanded ? { opacity: 1 } : null),
        }, offExpanded ? '−' : '?'),
      ))

      if (state === null) {
        rows.push(h('div', { key: '__loading', style: mutedStyle }, error === null ? '读取中…' : error))
      } else if (enabled.length === 0) {
        // 这里必须分清两种"空"：
        //   a) 真的一个 agent 都没探测到 → 教他装一个
        //   b) 探测到了，但都还不能用（缺配方 / 缺凭据）→ 指向下面的「可安装」
        // 以前两种情况都说"还没有发现任何 Agent CLI"，对 b) 就是睁眼说瞎话：
        // 它明明找到了 3 个，只是没有一个在 enabled 里。
        const foundCount = Array.isArray(state.agents) ? state.agents.length : 0
        if (foundCount === 0) {
          rows.push(h('div', { key: '__none', style: mutedStyle }, '还没有发现任何 Agent CLI'))
          // 不硬编码安装命令 —— 各家安装方式变化很快，写死的话过几个月就是错的。
          rows.push(h('div', { key: '__none2', style: hintWrapStyle },
            '这个插件只负责调度，不附带 Agent。先装一个（Claude Code、Codex、Cursor…），重启 DSH 后会自动出现。'))
        } else {
          rows.push(h('div', { key: '__none', style: mutedStyle },
            '发现了 ' + foundCount + ' 个 Agent，但目前都不能直接调用'))
          rows.push(h('div', { key: '__none2', style: hintWrapStyle },
            '展开下面的「可安装」看每个差什么：缺凭据的会写明缺哪个环境变量，缺配方的点「怎么补？」有三步引导。'))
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
                ? '选为默认执行体'
                : ('未找到 ' + entry.path + ' —— 仍可选，但调用会失败'),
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
                    title: '对话型：你的消息会被原样转交给它，它的回答也会被原样转述',
                  }, '对话型')
                  : h('span', {
                    style: kindBadgeStyle,
                    title: '任务型：你的消息被当作任务派给它，结果会概括后返回',
                  }, '任务型'),
              ),
              // Capability summary first — what it is good at matters more to the
              // choice than which tool name backs it.
              entry.expertise
                ? h('span', { style: expertiseStyle }, entry.expertise)
                : null,
              h('span', {
                style: hintWrapStyle,
                // Full text on hover as well, in case the menu is narrow.
                title: (on ? '当前执行体' : (entry.installed ? entry.tool : '未找到 CLI'))
                  + (entry.note ? ' · ' + entry.note : ''),
              },
                (on ? '当前执行体' : (entry.installed ? entry.tool : '未找到 CLI'))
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
                title: expanded ? '收起能力介绍' : '展开能力介绍',
                'aria-label': (expanded ? '收起 ' : '展开 ') + entry.name + ' 的能力介绍',
                style: Object.assign({}, infoIconStyle, expanded ? { opacity: 1 } : null),
              }, expanded ? '−' : '?')
              : null,
            h('button', {
              type: 'button',
              onClick: () => act(() => postDisable(entry.id)),
              onMouseEnter: (event) => hoverIn(event, true),
              onMouseLeave: (event) => hoverOut(event, 0.7),
              title: '从列表移除（不影响已安装的 CLI）',
              'aria-label': '移除 ' + entry.name,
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
        }, (showInstallable ? '▾ ' : '▸ ') + '可安装 (' + installable.length + ')'))
        if (showInstallable) {
          for (const entry of installable) {
            const helpOpen = recipeHelpId === entry.id
            rows.push(h('div', { key: entry.id, style: Object.assign({}, rowStyle, { cursor: 'default' }) },
              h('span', { style: spacerStyle }),
              h('span', { style: bodyStyle },
                h('span', { style: nameStyle }, entry.name),
                entry.expertise ? h('span', { style: expertiseStyle }, entry.expertise) : null,
                h('span', { style: hintWrapStyle },
                  (entry.installed ? 'CLI 已就位' : 'CLI 未安装') + (entry.note ? ' · ' + entry.note : '')),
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
                    title: helpOpen ? '收起' : '三步把它变成可用',
                  }, helpOpen ? '收起 ▲' : '怎么补？▼')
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
                      h('span', { style: guideLineStyle }, '它还差一条启动配方 —— 三步补上：'),
                      h('span', { style: guideLineStyle }, '1. 看它有哪些参数：'),
                      h('span', { style: codeStyle }, probe,
                        h('button', { type: 'button', style: miniBtnStyle, onClick: () => copy(probe) },
                          copiedId === entry.id ? '已复制' : '复制')),
                      h('span', { style: guideLineStyle }, '2. 找“一次性执行”的标志：--prompt / -p / exec / run 之类'),
                      h('span', { style: guideLineStyle }, '3. 存成这个文件（id / 名字 / 路径我已经填好，你只改 argv）：'),
                      h('span', { style: codeStyle }, file + '\n' + tpl,
                        h('button', { type: 'button', style: miniBtnStyle, onClick: () => copy(tpl) },
                          copiedId === entry.id ? '已复制' : '复制模板')),
                      h('span', { style: guideLineStyle }, '存好后重启 DSH，它就会出现在上面的可选列表里。'),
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
                title: '加入到可选列表',
                'aria-label': '启用 ' + entry.name,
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
          '另有 ' + absent.length + ' 个 Agent 本机没装 —— 装好重启后会自动出现在这里'))
      }

      // 「自检」：让插件自己 spawn 一次当前执行体，不经过模型。
      //
      // 真机上卡了很久的正是这一点：工具注册了、提示段也写了"必须调用"，
      // 但模型一次都不调 —— 于是"插件/CLI 通不通"永远被"模型肯不肯调"挡住。
      // 这个按钮把两件事分开：它跑通 = 链路没问题，剩下的就是模型侧的事。
      if (state) {
        const activeId = typeof state.active === 'string' ? state.active : null
        const firstEnabled = Array.isArray(state.agents)
          ? (state.agents.find((a) => a && a.enabled === true) || null)
          : null
        const probeId = activeId || (firstEnabled ? firstEnabled.id : null)
        const probeName = probeId
          ? ((Array.isArray(state.agents) && (state.agents.find((a) => a && a.id === probeId) || {}).name) || probeId)
          : null
        rows.push(h('div', { key: '__probeBtn' },
          h('button', {
            type: 'button',
            style: probeBtnStyle,
            disabled: probing === true || probeId === null,
            onClick: () => {
              if (probing === true || probeId === null) return
              act(() => { setProbing(true); setProbe(null) })
              postSelftest(probeId)
                .then((r) => act(() => { setProbe(r); setProbing(false) }))
                .catch((err) => act(() => { setProbe({ ok: false, error: String((err && err.message) || err) }); setProbing(false) }))
            },
          },
            probing === true
              ? '自检中…（最多 90 秒）'
              : (probeId === null ? '自检：先选一个 Agent' : '自检 ' + probeName + '（不走模型）'))))

        if (probe) {
          const lines = []
          if (probe.ok === true) {
            lines.push('✓ 链路通：' + (probe.name || probeId) + ' 已启动并返回')
            lines.push('  退出码 ' + probe.exitCode + ' · 用时 ' + probe.ms + 'ms')
            if (probe.stdout) lines.push('  输出：' + String(probe.stdout).slice(0, 200))
          } else {
            lines.push('✗ 链路不通' + (typeof probe.exitCode === 'number' ? '（退出码 ' + probe.exitCode + '）' : ''))
            if (probe.error) lines.push('  error：' + String(probe.error).slice(0, 300))
            if (probe.stderr) lines.push('  stderr：' + String(probe.stderr).slice(0, 300))
            if (probe.bin) lines.push('  bin：' + probe.bin)
          }
          rows.push(h('div', { key: '__probeOut', style: probeOutStyle }, lines.join('\n')))
        }
      }

      // 「开发环境」：显示独立的第二个 DSH（默认 3080）在线与否，点一下直接跳过去。
      //
      // 这是给我自己（开发者）用的：改插件代码在那个独立实例里验证，不碰桌面版。
      // 只在宿主真的答了 /dev 时才渲染 —— 老版本宿主没有这个路由，多画一行反而
      // 让人以为是坏了。
      if (devInfo) {
        const online = devInfo.online === true
        const port = typeof devInfo.port === 'number' ? devInfo.port : 3080
        const canOpen = online && typeof devInfo.url === 'string' && devInfo.url !== ''
        rows.push(h('div', {
          key: '__devRow',
          style: {
            margin: '6px 8px 0', padding: '5px 8px', fontSize: 11,
            display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
            borderTop: '1px solid rgba(127,127,127,0.25)', opacity: 0.9,
          },
        },
          h('span', { style: { color: online ? '#3fbf5f' : 'rgba(127,127,127,0.7)', fontSize: 13, lineHeight: 1 } }, '●'),
          h('span', null, '开发环境 ' + port + ' · ' + (online ? '在线' : '离线')),
          canOpen
            ? h('button', {
              type: 'button',
              style: {
                marginLeft: 'auto', padding: '3px 9px', fontSize: 11, cursor: 'pointer',
                border: '1px solid rgba(127,127,127,0.35)', borderRadius: 4,
                background: 'transparent', color: 'inherit',
              },
              onClick: () => {
                try { window.open(devInfo.url, '_blank', 'noopener,noreferrer') }
                catch (err) { console.warn('[dsh-agent-picker] open dev failed:', err) }
              },
            }, '打开 ›')
            : h('span', { style: { marginLeft: 'auto', opacity: 0.55 } }, '双击桌面「DSH 开发实例」启动'),
        ))
      }

      // 旧版遗留名册：里面有若干条指向本机不存在的启动脚本。
      //
      // 这是"升级了却看不出变化"最常见的原因：插件只在名册文件不存在时播种，
      // 用户那份 0.4.x 名册（11 条，指向作者机器的 *-dsh.ps1）一直留着，
      // 于是列表还是那一版，新版目录里新增的二三十个 Agent 一个都不显示。
      // 不替他删文件（那是他的数据），但必须把处置办法写在这里。
      if (state && typeof state.legacyRoster === 'number' && state.legacyRoster >= 2) {
        rows.push(h('div', { key: '__legacy', style: absentLineStyle },
          '名册里有 ' + state.legacyRoster + ' 条来自旧版本、指向本机不存在的启动脚本。'
          + '想让列表只显示本机真实安装的 Agent：把 '
          + (typeof state.rosterFile === 'string' ? state.rosterFile : 'agent-picker.agents.json')
          + ' 删掉（或改名）后重启 DSH，插件会自动生成一份空名册。'))
      }


      // 名册 JSON 解析失败：必须让用户看到，否则他只看到"我自定义的 Agent 不见了"。
      // 宿主侧 parseRosterText 会把原因记进 agent-picker.log 并带在 /list 的 rosterError 里。
      if (state && typeof state.rosterError === 'string' && state.rosterError !== '') {
        rows.push(h('div', { key: '__rosterErr', style: absentLineStyle },
          '名册文件解析失败，已退回出厂空名册 —— 你自定义的 Agent 不会出现。' 
          + '原因：' + state.rosterError 
          + '（改好 ' + (typeof state.rosterFile === 'string' ? state.rosterFile : 'agent-picker.agents.json') + ' 后重启 DSH）'))
      }
      if (state && typeof state.rosterFile === 'string') {
        rows.push(h('div', { key: '__foot', style: footStyle },
          '目录：' + state.rosterFile + '　加 Agent 就编辑它'))
      }

      // 左下角的「机制说明」：默认收起成一行，点开就地展开。
      //
      // 展开的内容全部来自宿主的 /inspect，**这里一个字都不抄**。原因很实在：面板
      // 要回答的是"模型到底被要求做什么"，如果客户端另抄一份，迟早和真正的提示词
      // 对不上——而"同一件事有两份说法"正是这个插件历史上反复出问题的地方。
      rows.push(h('div', { key: '__inspect', style: inspectBoxStyle },
        h('button', {
          type: 'button',
          onClick: () => {
            const next = !showInspect
            setShowInspect(next)
            if (next) loadInspect()
          },
          title: '展开看：模型实际收到的指令原文、执行体闸门的判定规则',
          'aria-expanded': showInspect,
          style: inspectToggleStyle,
        }, (showInspect ? '▾ ' : '▸ ') + '机制说明：模型收到了什么'),

        showInspect ? h('div', { style: inspectBodyStyle },
          inspectErr ? h('div', { style: inspectWarnStyle }, inspectErr) : null,
          (inspect === null && inspectErr === null) ? h('div', { style: inspectLabelStyle }, '读取中…') : null,
          inspect !== null ? h('div', { style: inspectBodyStyle },
            h('div', { style: inspectHeadStyle },
              '本会话：' + (inspect.name
                ? inspect.name + '（' + (inspect.kind === 'chat' ? '对话型' : '任务型') + '）'
                : '未指定执行体')),
            // 内存与磁盘不一致时当场指出来。正常情况下两者相同；真出现分歧时，
            // 这一行比翻文件快得多。
            inspect.onDisk !== inspect.mode
              ? h('div', { style: inspectWarnStyle },
                '⚠ 内存与磁盘不一致：磁盘记的是 ' + JSON.stringify(inspect.onDisk)
                + '，下一个回合会用 ' + JSON.stringify(inspect.mode))
              : null,
            h('div', { style: inspectLabelStyle }, '模型每回合都会收到这段指令（原文）：'),
            h('pre', { style: inspectPreStyle }, String(inspect.guidance || '')),
            h('div', { style: inspectLabelStyle }, '执行体闸门（工具真正被调用时判定）：'),
            h('ul', { style: inspectUlStyle },
              (Array.isArray(inspect.gate) ? inspect.gate : []).map((rule, i) => h('li', { key: i }, rule))),
            h('div', { style: inspectLabelStyle }, '性质与边界：'),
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
            ? '这个控件只在会话内可用（拿不到会话 id）'
            : (active
              ? ('本会话的默认执行体：' + active.name + '（每条消息自动派给它）——只影响本会话；切换从下一条消息生效')
              : '选择本会话的默认执行体（外部 Agent）——只影响本会话；切换从下一条消息生效'),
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
        ctx.effect(
          () => ctx.slots.inject('conversation.input.right', () =>
            ctx.slots.register(
              { name: 'conversation.input.right', id: 'agent-picker', order: 90, label: 'Agent mode' },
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
