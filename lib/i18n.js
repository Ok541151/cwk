import { readFileSync } from 'node:fs'

/** Locales shipped by the plugin. English is the fallback for unknown tags. */
export const SUPPORTED_LOCALES = Object.freeze(['zh', 'en', 'ru'])

function loadLocale(locale) {
  const url = new URL(`../locale/${locale}.json`, import.meta.url)
  const { meta: _meta, ...dictionary } = JSON.parse(readFileSync(url, 'utf8'))
  return dictionary
}

/** Single source of truth for both the Host and the generated Client bundle. */
export const DICTIONARIES = Object.freeze({
  zh: loadLocale('zh'),
  en: loadLocale('en'),
  ru: loadLocale('ru'),
})

/** Map BCP 47 tags used by DSH or the browser onto a shipped locale. */
export function normalizeLocale(value) {
  const tag = String(value || '').trim().toLowerCase().replace(/_/g, '-')
  if (tag === '') return 'en'
  const primary = tag.split('-')[0]
  return SUPPORTED_LOCALES.includes(primary) ? primary : 'en'
}

/** Join localized note fragments with locale-appropriate punctuation. */
export function joinNotes(locale, parts) {
  return parts.filter((part) => typeof part === 'string' && part !== '').join(normalizeLocale(locale) === 'zh' ? '；' : '; ')
}

/** Translate one flat key, with `{name}`-style placeholders and English fallback. */
export function translate(locale, key, params) {
  const lang = normalizeLocale(locale)
  const template = DICTIONARIES[lang]?.[key]
    ?? DICTIONARIES.en?.[key]
    ?? key
  if (!params) return template
  return String(template).replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match)
}

/**
 * Resolve display fields for one roster entry.
 *
 * Literal `desc`/`expertise`/`note` values belong to the user's roster and stay
 * untouched. Built-in discoveries carry keys and structured note parts, so the
 * same entry can be rendered in any supported language without rewriting data.
 */
export function localizeEntry(entry, locale) {
  if (!entry || typeof entry !== 'object') return entry
  const desc = typeof entry.desc === 'string' && entry.desc !== ''
    ? entry.desc
    : (entry.descKey ? translate(locale, entry.descKey, entry.descParams) : '')
  const expertise = typeof entry.expertise === 'string' && entry.expertise !== ''
    ? entry.expertise
    : (entry.expertiseKey
      ? translate(locale, entry.expertiseKey, entry.expertiseParams)
      : desc)
  const notes = []
  if (typeof entry.note === 'string' && entry.note !== '') notes.push(entry.note)
  if (Array.isArray(entry.noteParts)) {
    for (const part of entry.noteParts) {
      if (typeof part === 'string' && part !== '') notes.push(part)
      else if (part && typeof part.key === 'string') {
        notes.push(translate(locale, part.key, part.params))
      }
    }
  }
  return { ...entry, desc, expertise, note: joinNotes(locale, notes) }
}

/** The exact model-facing instruction shown by the inspector and sent each turn. */
export function guidanceFor(entry, locale) {
  if (!entry) return translate(locale, 'guidance.off')
  const head = translate(locale, 'guidance.head')
  const who = translate(locale, entry.kind === 'chat' ? 'guidance.whoChat' : 'guidance.whoTask', {
    name: entry.name,
    id: entry.id,
  })
  if (entry.kind === 'chat') {
    return [
      head,
      who,
      translate(locale, 'guidance.chatEvery', { name: entry.name }),
      translate(locale, 'guidance.chatCall', { tool: entry.tool, name: entry.name }),
      translate(locale, 'guidance.chatRelay', { name: entry.name }),
      translate(locale, 'guidance.chatNotAnswer', { name: entry.name }),
      translate(locale, 'guidance.chatNoExplain'),
    ].join('\n')
  }
  return [
    head,
    who,
    translate(locale, 'guidance.taskEvery', { name: entry.name }),
    translate(locale, 'guidance.taskCall', { tool: entry.tool, name: entry.name }),
    translate(locale, 'guidance.taskNoSelf'),
    translate(locale, 'guidance.taskBelongs', { tool: entry.tool, name: entry.name }),
    translate(locale, 'guidance.taskException', { name: entry.name }),
    translate(locale, 'guidance.taskNoExplain'),
  ].join('\n')
}

/** Human-readable gate rules for the inspector. */
export function gateRules(locale) {
  return [1, 2, 3, 4, 5].map((n) => translate(locale, `gate.rule${n}`))
}

/** The gate's documented limits for the inspector. */
export function gateNotes(locale) {
  return [1, 2, 3].map((n) => translate(locale, `gate.note${n}`))
}

/** Localized model-facing description for a self-launched Agent tool. */
export function toolDescription(entry, locale) {
  const lines = [
    translate(locale, 'tool.description.1', { name: entry.name }),
    translate(locale, 'tool.description.2', { name: entry.name }),
    translate(locale, 'tool.description.3', { name: entry.name }),
    translate(locale, 'tool.description.4'),
  ]
  const localized = localizeEntry(entry, locale)
  if (localized.note) lines.push(translate(locale, 'tool.note', { note: localized.note }))
  return lines.join('\n')
}

/** Localized parameter descriptions for a self-launched Agent tool. */
export function toolParameters(entry, locale) {
  return {
    prompt: { type: 'string', description: translate(locale, 'param.prompt') },
    description: { type: 'string', description: translate(locale, 'param.description') },
    task: { type: 'string', description: translate(locale, 'param.task') },
    model: { type: 'string', description: translate(locale, 'param.model', { name: entry.name }) },
    permission: { type: 'string', description: translate(locale, 'param.permission') },
    image: { type: 'string', description: translate(locale, 'param.image') },
    workspace: { type: 'string', description: translate(locale, 'param.workspace') },
  }
}
