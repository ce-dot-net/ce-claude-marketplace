// 8.4.41 release property: for every input, every character the released v8.4.39 hides stays hidden (redact, redactSafe, cleanText, cleanName).
// v8.4.39 is frozen in ./redact_8439 (git show v8.4.39:plugins/ace/mod/lib/...). Inputs: the shared key word cases, the probe lines of the 8.4.41
// tests with the frames below, and seeded random joins of them. Per character: the new output must be placeable in the input without showing any character the old output
// hides (labels mark their place). No classes, no exceptions. The larger run over the tables and the public corpus lives beside the research data.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import * as NEW_R from '../lib/redact.ts'
import * as NEW_C from '../lib/clean.ts'
import * as OLD_R from './redact_8439/redact.ts'
import * as OLD_C from './redact_8439/clean.ts'
import CASES from './fixtures/redact_keywords_cases.ts'

type F = (s: string) => string
const txt = (o: any) => typeof o === 'string' ? o : o === null ? '[redacted:control-text]' : String(o?.text ?? o)
const fns = (r: any, c: any): [string, F][] => [['redact', r.redact], ['redactSafe', r.redactSafe], ['cleanText', s => txt(c.cleanText(s))], ['cleanName', c.cleanName]]
const NEW = fns(NEW_R, NEW_C), OLD = fns(OLD_R, OLD_C)

const LABEL_FULL = /\[redacted(?::[A-Za-z0-9_.:-]*)?\]| \[redacted\] \||<HOME>/g, LABEL_PLAIN = /\[redacted(?::[A-Za-z0-9_.:-]*)?\]|<HOME>/g
const pieces = (o: string, rx: RegExp) => { const ps: string[] = []; let last = 0; rx.lastIndex = 0; for (let x; (x = rx.exec(o)); ) { ps.push(o.slice(last, x.index)); last = x.index + x[0].length } ps.push(o.slice(last)); return ps }
// the characters of t that o hides, by the placement of o's visible pieces (first at the start, last at the end, the others leftmost; 
// the echo rule's ' [redacted] |' label only when the plain reading fails)
function hidden(t: string, o: string): Uint8Array | null {
  const m = new Uint8Array(t.length)
  if (o === t) return m
  if (o === '[redacted:control-text]') return m.fill(1)
  for (const rx of [LABEL_PLAIN, LABEL_FULL]) {
    m.fill(1)
    const ps = pieces(o, rx)
    let op = 0, ok = true
    ps.forEach((p, i) => {  // the first piece starts the text, the last ends it (an output is a whole text); the others leftmost
      if (!ok || !p) return
      const k = i === 0 ? (t.startsWith(p) ? 0 : -1) : i === ps.length - 1 ? (t.endsWith(p) && t.length - p.length >= op ? t.length - p.length : -1) : t.indexOf(p, op)
      if (k < 0) { ok = false; return }
      m.fill(0, k, k + p.length); op = k + p.length
    })
    if (ok) return m
  }
  return null
}
// is there a placement of o's visible pieces in t (first piece at the start, last at the end) that shows no character hidden in a?
function placeable(t: string, o: string, a: Uint8Array, rx: RegExp): boolean {
  const ps = pieces(o, rx), fail = new Set<number>()
  const go = (i: number, pos: number): boolean => {
    if (i === ps.length) return true
    const p = ps[i]!, key = i * (t.length + 1) + pos
    if (fail.has(key)) return false
    if (!p) { if (go(i + 1, pos)) return true; fail.add(key); return false }
    for (let k = t.indexOf(p, pos); k >= 0; k = t.indexOf(p, k + 1)) {
      if (i === 0 && k !== 0) break
      if (i === ps.length - 1 && k + p.length !== t.length) continue
      let ok = true
      for (let j = k; j < k + p.length; j++) if (a[j]) { ok = false; break }
      if (ok && go(i + 1, k + p.length)) return true
    }
    fail.add(key); return false
  }
  return go(0, 0)
}
export function shownThatOldHides(t: string, oldOut: string, newOut: string): boolean {
  if (newOut === oldOut) return false
  const a = hidden(t, oldOut)
  if (!a) return false  // the old output itself cannot be placed: nothing it hides is known (counted apart)
  if (!a.some(x => x)) return false
  return !(placeable(t, newOut, a, LABEL_PLAIN) || placeable(t, newOut, a, LABEL_FULL))
}

const V = ['Wq2Zm8', 'Xt5Vb1'].join('')
export const PROBES = [
  `cfg["password"] = "${V}" /* note */`, `cfg["password"] = 837465;// old pin`, `cfg["pin"] = 837465#my comment`, `cfg["password"] = Hunter2xyzAB#prod db`,
  `Set-Item Env:API_TOKENS 837465#${V}`, `counts["tokens"] = 5 # ${V}`, `os.environ["API_KEY"] = "true"`, `<add key="ConnectionPassword" value={getPassword()} />`,
  `<add value={"${V}"} key="ConnectionPassword" />`, `<add key="PasswordMinLength" value="12" />`, `value="\${db.password:${V}}"`, 'qwzrtplk=key.txt',
  '/a?description=key', '/a?sort=key/src', 'GET /api/users?sort=key&order=asc', 'KEY_DIR=keys/', 'export KEY_DIR=keys/', `x=key/${V}`, 'sort:key/abc',
  `<password type="plain">${V}</password>`, `<password>${V}</password>`, `docker login -u ci -p ${V} r.test`, `e["hmac"] = sign(key, e)`, `params["token"] = token`,
  `process.env['Authorization'] = '${V}', /Users/xysop/x`, 'In una parola: funziona.', `parola: ${V}`, `Set-Item -Path Env:API_KEY -Value ${V} | x`,
  `headers["X-Api-Key"] = "${V}"`, `cfg['password'] = hunter2`, `cfg["token"] = f(f(f(x))) + y`, `<string name="api_key">${V}</string>`,
  `<a key="password" value="x\\"/>`, `os.environ["API_KEY"] = none`, `Set-Item Env:API_KEY "${V}"`,
]
// frames: a secret rule's line followed on the same line by a home path, a mail address or a tenant id (a rule that replaces text in the middle of
// a line changes how the home, mail and id rules read what follows)
export const FRAMES = [' /Users/annie Smith/', ' C:\\Users\\Jo Doe\\', ' a.b@example.org', ' 123e4567-e89b-12d3-a456-426614174000', ' /home/jo doe/x']
const JOIN = [' ', '\n', ', ', '; ', ' && ', '\t', ' | ', '/', '=']
function inputs(): string[] {
  const base = [...(JSON.parse(CASES) as { input: string }[]).map(c => c.input), ...PROBES]
  let seed = 84411
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const out = [...base, ...PROBES.flatMap(p => FRAMES.map(f => p + f))]
  for (let i = 0; i < 1500; i++) { let t = base[Math.floor(rnd() * base.length)]!; const k = 1 + Math.floor(rnd() * 3); for (let j = 0; j < k; j++) t += JOIN[Math.floor(rnd() * JOIN.length)]! + base[Math.floor(rnd() * base.length)]!; if (rnd() < 0.3) t += FRAMES[Math.floor(rnd() * FRAMES.length)]!; out.push(t) }
  return out
}

test('every character v8.4.39 hides stays hidden (key word cases, the 8.4.41 probes, random joins; four functions)', { timeoutMs: 600_000 }, () => {
  const bad: string[] = []
  for (const t of inputs()) for (let k = 0; k < NEW.length; k++) {
    const o = OLD[k]![1](t), n = NEW[k]![1](t)
    if (shownThatOldHides(t, o, n) && bad.length < 20) bad.push(`${NEW[k]![0]}: ${JSON.stringify(t).slice(0, 160)} | old ${JSON.stringify(o).slice(0, 160)} | new ${JSON.stringify(n).slice(0, 160)}`)
  }
  expect(bad).toEqual([])
})
