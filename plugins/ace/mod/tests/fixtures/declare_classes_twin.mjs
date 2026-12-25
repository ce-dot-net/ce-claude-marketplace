// node plugins/ace/mod/tests/fixtures/declare_classes_twin.mjs: exit 1 when declare_classes.json and its .ts twin drift.
// The mod test runner loads code files only and cannot read the .json, so this check runs outside it.
import { readFileSync } from 'node:fs'
const dir = new URL('.', import.meta.url)
const json = readFileSync(new URL('declare_classes.json', dir), 'utf8')
const ts = readFileSync(new URL('declare_classes.ts', dir), 'utf8')
const twin = JSON.parse(ts.slice(ts.indexOf('export default ') + 'export default '.length).trim())
if (twin !== json) { console.error('declare_classes.json and declare_classes.ts differ: regenerate both'); process.exit(1) }
console.log('declare_classes twin ok')
