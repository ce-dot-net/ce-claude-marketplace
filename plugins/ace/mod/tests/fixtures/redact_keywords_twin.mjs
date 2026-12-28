// node plugins/ace/mod/tests/fixtures/redact_keywords_twin.mjs: exit 1 when a shared JSON file of tests-fixtures/redact-keywords/ and its generated
// .ts twin drift (the key word list: mod/lib/redact_key_words.ts; the case file: redact_keywords_cases.ts). The mod test runner loads code files
// only and cannot read the .json, so this check runs outside it.
import { readFileSync } from 'node:fs'
const dir = new URL('.', import.meta.url)
const json = (f) => readFileSync(new URL('../../../tests-fixtures/redact-keywords/' + f, dir), 'utf8')
const ts = (f) => readFileSync(new URL(f, dir), 'utf8')
const bad = []
const w = /^export const TEXT = (".*")$/m.exec(ts('../../lib/redact_key_words.ts'))
if (!w || JSON.parse(w[1]) !== json('key_words_v2.json')) bad.push('key_words_v2.json / lib/redact_key_words.ts')
const c = /^export default (".*")$/m.exec(ts('redact_keywords_cases.ts'))
if (!c || JSON.parse(c[1]) !== json('cases_keywords_v2.json')) bad.push('cases_keywords_v2.json / redact_keywords_cases.ts')
if (bad.length) { console.error('differ, regenerate both: ' + bad.join(', ')); process.exit(1) }
console.log('redact_keywords twins ok')
