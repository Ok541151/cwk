import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import {
  DICTIONARIES, SUPPORTED_LOCALES, normalizeLocale, translate, localizeEntry,
  guidanceFor, gateRules, gateNotes, toolDescription, toolParameters,
} from '../lib/i18n.js'
import { BUILTIN_AGENTS } from '../lib/discover.js'

const cjk = /[\u4e00-\u9fff]/

test('locale dictionaries have identical keys and non-empty values', () => {
  const expected = Object.keys(DICTIONARIES.en).sort()
  for (const locale of SUPPORTED_LOCALES) {
    assert.deepEqual(Object.keys(DICTIONARIES[locale]).sort(), expected, locale)
    for (const [key, value] of Object.entries(DICTIONARIES[locale])) {
      assert.equal(typeof value, 'string', `${locale}:${key}`)
      assert.notEqual(value.trim(), '', `${locale}:${key}`)
    }
  }
})

test('English and Russian runtime dictionaries contain no Chinese copy', () => {
  for (const locale of ['en', 'ru']) {
    for (const [key, value] of Object.entries(DICTIONARIES[locale])) {
      assert.equal(cjk.test(value), false, `${locale}:${key}`)
    }
  }
})

test('placeholders match across locales', () => {
  const keys = Object.keys(DICTIONARIES.en)
  for (const key of keys) {
    const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    const expected = placeholders(DICTIONARIES.en[key])
    for (const locale of SUPPORTED_LOCALES) {
      assert.deepEqual(placeholders(DICTIONARIES[locale][key]), expected, `${locale}:${key}`)
    }
  }
})

test('normalizeLocale maps BCP 47 tags and unknown languages', () => {
  assert.equal(normalizeLocale('ru-RU'), 'ru')
  assert.equal(normalizeLocale('zh_CN'), 'zh')
  assert.equal(normalizeLocale('en-US'), 'en')
  assert.equal(normalizeLocale('de'), 'en')
  assert.equal(normalizeLocale(''), 'en')
})

test('translate falls back to English and interpolates placeholders', () => {
  assert.equal(translate('ru', 'off'), DICTIONARIES.ru.off)
  assert.equal(translate('de', 'off'), DICTIONARIES.en.off)
  assert.equal(
    translate('ru', 'foundButUnavailable', { count: 3 }),
    DICTIONARIES.ru.foundButUnavailable.replace('{count}', '3'),
  )
})

test('all built-in Agents resolve in every shipped locale', () => {
  for (const spec of BUILTIN_AGENTS) {
    assert.equal(typeof spec.descKey, 'string', spec.id)
    for (const locale of SUPPORTED_LOCALES) {
      const text = translate(locale, spec.descKey)
      assert.notEqual(text, spec.descKey, `${locale}:${spec.id}`)
      assert.equal(cjk.test(text), locale === 'zh', `${locale}:${spec.id}`)
    }
  }
})

test('localizeEntry keeps custom prose and translates structured notes', () => {
  const custom = localizeEntry({
    desc: 'Custom description', expertise: 'Custom expertise', note: 'Custom note',
  }, 'ru')
  assert.equal(custom.desc, 'Custom description')
  assert.equal(custom.expertise, 'Custom expertise')
  assert.equal(custom.note, 'Custom note')

  const builtin = localizeEntry({
    desc: '', expertise: '', note: '', descKey: 'agent.qwen.desc',
    noteParts: [
      { key: 'discovery.auto', params: { path: 'C:\\qwen.cmd' } },
      { key: 'perm.noControl' },
    ],
  }, 'ru')
  assert.equal(builtin.desc, DICTIONARIES.ru['agent.qwen.desc'])
  assert.equal(builtin.expertise, DICTIONARIES.ru['agent.qwen.desc'])
  assert.match(builtin.note, /Обнаружено автоматически/)
  assert.doesNotMatch(builtin.note, cjk)
})

test('guidance, gate copy, and tool schemas are localized', () => {
  const entry = { id: 'qwen', name: 'Qwen Code', tool: 'cli_qwen_direct', kind: 'task' }
  for (const locale of ['en', 'ru']) {
    const guidance = guidanceFor(entry, locale)
    assert.match(guidance, /Qwen Code/)
    assert.match(guidance, /cli_qwen_direct/)
    assert.equal(cjk.test(guidance), false, locale)
    assert.equal(gateRules(locale).some((line) => cjk.test(line)), false, locale)
    assert.equal(gateNotes(locale).some((line) => cjk.test(line)), false, locale)
    assert.equal(cjk.test(toolDescription(entry, locale)), false, locale)
    const params = toolParameters(entry, locale)
    assert.equal(cjk.test(JSON.stringify(params)), false, locale)
  }
  assert.match(guidanceFor(null, 'ru'), /исполнитель не выбран/i)
  assert.match(guidanceFor({ ...entry, kind: 'chat' }, 'ru'), /дословно/i)
})

test('Host scanAgents localizes built-in entries without rewriting custom text', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agent-picker-i18n-'))
  const oldHome = process.env.DSH_HOME
  const oldDiscover = process.env.DSH_AGENT_PICKER_DISCOVER
  try {
    process.env.DSH_HOME = home
    process.env.DSH_AGENT_PICKER_DISCOVER = '0'
    const bin = join(home, 'qwen.cmd')
    writeFileSync(bin, '@echo off\r\n')
    writeFileSync(join(home, 'agent-picker.agents.json'), JSON.stringify({
      agents: [
        {
          id: 'qwen', name: 'Qwen Code', tool: 'cli_qwen_direct', bin,
          available: true, kind: 'task', descKey: 'agent.qwen.desc',
          expertiseKey: 'agent.qwen.desc',
          noteParts: [{ key: 'discovery.auto', params: { path: bin } }],
        },
        {
          id: 'custom', name: 'Custom', tool: 'cli_custom_direct', bin,
          available: true, kind: 'task', desc: 'Custom description',
          expertise: 'Custom expertise', note: 'Custom note',
        },
      ],
    }, null, 2))

    const { scanAgents } = await import('../lib/index.js')
    const scan = await scanAgents('session-1', 'ru')
    assert.equal(scan.locale, 'ru')
    const qwen = scan.agents.find((entry) => entry.id === 'qwen')
    const custom = scan.agents.find((entry) => entry.id === 'custom')
    assert.equal(qwen.desc, DICTIONARIES.ru['agent.qwen.desc'])
    assert.match(qwen.note, /Обнаружено автоматически/)
    assert.equal(custom.desc, 'Custom description')
    assert.equal(custom.expertise, 'Custom expertise')
    assert.match(custom.note, /Custom note/)
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    if (oldDiscover === undefined) delete process.env.DSH_AGENT_PICKER_DISCOVER
    else process.env.DSH_AGENT_PICKER_DISCOVER = oldDiscover
    rmSync(home, { recursive: true, force: true })
  }
})

test('locale refresh updates tool schemas without changing registration identity', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agent-picker-tool-identity-'))
  const oldHome = process.env.DSH_HOME
  try {
    process.env.DSH_HOME = home
    const bin = join(home, 'qwen.cmd')
    writeFileSync(bin, '@echo off\r\n')
    const { registerLaunchTools } = await import('../lib/index.js')
    const definitions = new Map()
    let registerCalls = 0
    let disposeCalls = 0
    const ctx = {
      tools: {
        registeredNames: new Set(),
        register(definition) {
          registerCalls += 1
          definitions.set(definition.name, definition)
          ctx.tools.registeredNames.add(definition.name)
          return () => {
            disposeCalls += 1
            definitions.delete(definition.name)
            ctx.tools.registeredNames.delete(definition.name)
          }
        },
      },
    }
    const entry = {
      id: 'qwen', name: 'Qwen Code', tool: 'cli_qwen_direct', kind: 'task',
      launch: { bin, argv: ['-p', '{task}'] },
      missingEnv: [],
    }
    const controller = registerLaunchTools(ctx, [entry], 'en')
    const definition = definitions.get('cli_qwen_direct')
    assert.ok(definition)
    assert.match(definition.description, /Execute a self-contained task/)

    // This is the identity a DSH ResolvedToolSet keeps for the current step.
    const admitted = new Map([['cli_qwen_direct', definition]])
    controller.setLocale('ru')
    assert.equal(registerCalls, 1)
    assert.equal(disposeCalls, 0)
    assert.equal(definitions.get('cli_qwen_direct'), definition)
    assert.equal(admitted.get('cli_qwen_direct'), definition)
    assert.match(definition.description, /Выполнить самодостаточную задачу/)
    assert.equal(definition.parameters.type, 'object')
    assert.match(definition.parameters.properties.prompt.description, /Самодостаточный текст задачи/)
    controller.dispose()
    assert.equal(disposeCalls, 1)
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    rmSync(home, { recursive: true, force: true })
  }
})

test('discovery self-heal preserves custom roster prose', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agent-picker-heal-'))
  const binDir = join(home, 'bin')
  mkdirSync(binDir, { recursive: true })
  const qwen = join(binDir, 'qwen.cmd')
  writeFileSync(qwen, '@echo off\r\n')
  const saved = {
    DSH_HOME: process.env.DSH_HOME,
    DSH_AGENT_PICKER_DISCOVER: process.env.DSH_AGENT_PICKER_DISCOVER,
    DSH_AGENT_PICKER_CLI_DIR: process.env.DSH_AGENT_PICKER_CLI_DIR,
  }
  try {
    process.env.DSH_HOME = home
    process.env.DSH_AGENT_PICKER_DISCOVER = '1'
    process.env.DSH_AGENT_PICKER_CLI_DIR = binDir
    writeFileSync(join(home, 'agent-picker.agents.json'), JSON.stringify({
      agents: [{
        id: 'qwen', name: 'Qwen Code', tool: 'cli_qwen_direct',
        bin: 'powershell.exe', available: true, kind: 'task',
        desc: 'CUSTOM DESCRIPTION', expertise: 'CUSTOM EXPERTISE', note: 'CUSTOM NOTE',
        launch: { bin: 'powershell.exe', argv: ['-File', 'missing.ps1', '{task}'] },
      }],
    }, null, 2))

    const { scanAgents } = await import('../lib/index.js')
    const scan = await scanAgents('session-heal', 'en')
    const entry = scan.agents.find((item) => item.id === 'qwen')
    assert.equal(entry.desc, 'CUSTOM DESCRIPTION')
    assert.equal(entry.expertise, 'CUSTOM EXPERTISE')
    assert.match(entry.note, /CUSTOM NOTE/)
    assert.match(entry.note, /roster entry could not run/)
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true })
  }
})

function loadClientBundle() {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  let registration
  const context = vm.createContext({
    console,
    window: {
      __ModuleLoader__: {
        load(value) { registration = value },
      },
    },
  })
  vm.runInContext(source, context, { filename: 'lib/client.js' })
  assert.ok(registration)
  const React = {
    createElement(type, props, ...children) {
      return { type, props: { ...(props || {}), children } }
    },
  }
  const exports = registration.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected require: ${name}`)
  })
  return { exports, React, registration }
}

test('client bundle embeds the same dictionaries and registers the locale namespace', () => {
  const { exports, registration } = loadClientBundle()
  assert.deepEqual(registration.id, 'dsh-agent-picker')
  assert.ok(exports.inject.includes('locale'))

  let active = 'en'
  const registered = []
  const slots = []
  const localeService = {
    bind: () => (key, params) => translate(active, key, params),
    register: (ns, dicts) => { registered.push({ ns, dicts }); return () => {} },
    getSnapshot: () => ({ active, revision: 1 }),
    subscribe: () => () => {},
  }
  const ctx = {
    locale: localeService,
    effect: (fn) => { fn(); return () => {} },
    slots: {
      inject: (_name, fn) => { fn(); return () => {} },
      register: (options, component) => { slots.push({ options, component }); return () => {} },
    },
  }
  exports.apply(ctx)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].ns, 'dsh-agent-picker')
  assert.equal(JSON.stringify(registered[0].dicts), JSON.stringify(DICTIONARIES))
  assert.equal(slots.length, 1)
  assert.equal(slots[0].options.locale, 'dsh-agent-picker')
  assert.equal(slots[0].options.label(), DICTIONARIES.en.agentMode)
  assert.equal(slots[0].options.inject().localeService, localeService)
})

test('client component subscribes to locale changes and renders en/ru copy', () => {
  const { exports, React } = loadClientBundle()
  let active = 'en'
  let revision = 1
  let subscribed = false
  const localeService = {
    getSnapshot: () => ({ active, revision }),
    subscribe: (cb) => { subscribed = true; return () => {} },
  }
  const t = (key, params) => translate(active, key, params)
  const ctx = {
    locale: {
      bind: () => t,
      register: () => () => {},
    },
    effect: (fn) => { fn(); return () => {} },
    slots: {
      inject: (_name, fn) => { fn(); return () => {} },
      register: (_options, component) => { ctx.component = component; return () => {} },
    },
  }
  exports.apply(ctx)

  let stateCalls = 0
  React.useState = (initial) => {
    stateCalls += 1
    return [stateCalls === 1 ? true : initial, () => {}]
  }
  React.useRef = (initial) => ({ current: initial })
  React.useCallback = (fn) => fn
  React.useEffect = () => {}
  React.useSyncExternalStore = (subscribe, getSnapshot) => {
    const off = subscribe(() => {})
    if (typeof off === 'function') off()
    return getSnapshot()
  }

  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join(' ')
    return textOf(node.props && node.props.children)
  }

  const props = { sessionId: 'session-1', t, localeService }
  const english = textOf(ctx.component(props))
  assert.match(english, /No Agent/)

  active = 'ru'
  revision += 1
  const russian = textOf(ctx.component(props))
  assert.match(russian, /Без Agent/)
  assert.equal(subscribed, true)
})
