import { readFileSync, writeFileSync } from 'node:fs'
import { DICTIONARIES, SUPPORTED_LOCALES } from '../lib/i18n.js'

const clientPath = new URL('../lib/client.js', import.meta.url)
const expectedKeys = Object.keys(DICTIONARIES.en).sort()
for (const locale of SUPPORTED_LOCALES) {
  const keys = Object.keys(DICTIONARIES[locale]).sort()
  if (JSON.stringify(keys) !== JSON.stringify(expectedKeys)) {
    throw new Error(`locale/${locale}.json keys differ from locale/en.json`)
  }
}

const start = '    // __CLIENT_I18N_START__'
const end = '    // __CLIENT_I18N_END__'
const source = readFileSync(clientPath, 'utf8')
const from = source.indexOf(start)
const to = source.indexOf(end, from)
if (from < 0 || to < 0) throw new Error('client i18n markers not found')
const block = `${start}\n    const DICTIONARIES = ${JSON.stringify(DICTIONARIES, null, 2)}\n    ${end}`
const next = source.slice(0, from) + block + source.slice(to + end.length)

if (process.argv.includes('--check')) {
  if (next !== source) {
    console.error('lib/client.js is out of sync with locale/*.json; run npm run build:i18n')
    process.exitCode = 1
  } else {
    console.log('client i18n is in sync')
  }
} else {
  writeFileSync(clientPath, next)
  console.log('synchronized lib/client.js from locale/*.json')
}
