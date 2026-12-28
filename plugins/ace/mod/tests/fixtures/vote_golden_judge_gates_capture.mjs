// node plugins/ace/mod/tests/fixtures/vote_golden_judge_gates_capture.mjs <log>: writes vote_golden_judge_gates.ts from the GOLDEN_JUDGE lines that
// vote_golden.test.ts prints for a scenario missing from that fixture (run the test with the fixture at `export default {}` and keep its output in <log>).
// Every state of one scenario must print the same capture (the 22 states are expected to be identical): any difference exits 1 and writes nothing.
// The mod test runner loads code files only, so this runs outside it. Run it once; read the capture before committing it.
import { readFileSync, writeFileSync } from 'node:fs'
const out = {}, seen = {}
for (const line of readFileSync(process.argv[2], 'utf8').split('\n')) {
  const i = line.indexOf('GOLDEN_JUDGE ')
  if (i < 0) continue
  for (const [k, v] of Object.entries(JSON.parse(line.slice(i + 'GOLDEN_JUDGE '.length)))) {
    const j = JSON.stringify(v)
    if (k in out && JSON.stringify(out[k]) !== j) { console.error(`${k}: two states captured differently; nothing written`); process.exit(1) }
    out[k] = v; seen[k] = (seen[k] ?? 0) + 1
  }
}
if (!Object.keys(out).length) { console.error('no GOLDEN_JUDGE line in the log; nothing written'); process.exit(1) }
const head = '// captured from the current code by vote_golden_judge_gates_capture.mjs (the judged gates of vote_scenarios.ts JUDGED_GATES); do not edit by hand\n'
writeFileSync(new URL('vote_golden_judge_gates.ts', import.meta.url), head + 'export default ' + JSON.stringify(out, null, 1) + '\n')
console.log(Object.entries(seen).map(([k, n]) => `${k}: ${n} states`).join('\n'))
