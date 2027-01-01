// GROWTH FITS, in PROCESSOR time, run by plain `bun test` (never by the mod kit): `bun test ./tests-bun/growth.bun.ts` from plugins/ace/mod
// (runner: run_bun_growth.sh). The mod kit's sandbox has no processor clock (no `process`, `performance.now` only), and a test must not measure wall
// time; bun has process.cpuUsage(). So every growth fit of the kit files lives here, one describe per kit file it came from, with its inputs and sizes.
// The kit runs `*.test.ts` / `*.test.tsx` under the plugin folder: this file's name ends in `.bun.ts`, so the kit does not pick it up.
//
// THE MEASURE: user + system processor time of this process (process.cpuUsage) around runs of the pure function, at 4 input sizes (1/8, 1/4, 1/2, 1 of the
// top size). Each size is run in a block until the block holds BLOCK_MS of processor time (per-run cost = block / runs); the blocks of the 4 sizes are taken
// round-robin REPEATS times, the per-size MEDIAN is kept (not the minimum, not one block; no early exit, no retry), and the EXPONENT is fitted: the least-squares slope of log(cost) over log(size). Linear (also n log n, also a capped / flat cost) stays <= LIMIT;
// quadratic reads 2. No wall clock anywhere, no bound in seconds. Other processes' load does not enter processor time, so there is no contention calibration.
// THE FLOOR: measured, not chosen in ms: EMPTY_NS = the processor cost of one run of an empty function inside the same block loop (min of 7 blocks,
// printed by the first self-test). A fit's SMALLEST-size run (1/8) must cost at least MIN_CALLS (200) x EMPTY_NS, so all four points lie well above timer and loop noise on any machine: a
// cheaper one is given a larger input automatically (doubling, up to MAX_SCALE = 1024 x); still cheaper: the fit THROWS "not measurable"; nothing is waved through. expectFlat bounds a cost by FLOOR_CALLS x EMPTY_NS.
import { describe, expect, test } from 'bun:test'
import { deepRedact, redact, dropMarks, redactedEmpty, cutTrailingAssign, redactSafe } from '../lib/redact.ts'
import { declaredIds, parseDeclaration } from '../lib/declare.ts'
import { lastParagraphs } from '../io/usermsg.ts'
import { dropLastWord, extractHuman, humanPart } from '../lib/humanpart.ts'
import { normalizeQuery } from '../lib/state.ts'
import { parseUsedIds, parseAceReview } from '../lib/evidence.ts'
import { normalizeRemote, originUrl, gitdirOf } from '../context/resolve.ts'
import { pasteOpens, shapeTask } from '../lib/paste.ts'
import { stripMachineWrapper } from '../lib/text.ts'
import { stripFakeReply } from '../lib/rejection.ts'
import { parseDiffStat, bashStep, summarizeAction, caveatLine, clean, isTrivialTask } from '../lib/trace.ts'
import { cliChecksTopology } from '../context/index.ts'
import { stripApproved } from '../lib/approved.ts'
import { acctHome } from '../lib/sh.ts'
import { learnLine } from '../ui/status.ts'
import { dropLastToken, lessonNames } from '../lib/stale.ts'
import { compactLesson } from '../lib/render.ts'
import { agentFrom, jobText, notificationIds } from '../io/continuation.ts'
import { build, hostileCases } from '../tests/hostile_gen.ts'
import { maskHome } from '../lib/home.ts'
import { cleanName } from '../lib/clean.ts'

const FRACS = [1 / 8, 1 / 4, 1 / 2, 1]
const LIMIT = 1.25, BLOCK_MS = 10, REPEATS = 7, FLOOR_CALLS = 20, MIN_CALLS = 200, MAX_SCALE = 1024
const median = (xs: number[]) => { const a = [...xs].sort((p, q) => p - q); return a[a.length >> 1]! }
const cpuMs = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000 }
const noop = (_: unknown) => {}
const fitSlope = (xs: number[], ts: number[]) => {
  const lx = xs.map(Math.log), ly = ts.map(t => Math.log(Math.max(t, 1e-9)))
  const mx = lx.reduce((a, b) => a + b) / lx.length, my = ly.reduce((a, b) => a + b) / ly.length
  return lx.reduce((s, x, i) => s + (x - mx) * (ly[i]! - my), 0) / lx.reduce((s, x) => s + (x - mx) ** 2, 0)
}
// per-run processor ms of run(x): runs until the block holds BLOCK_MS
const block = <T,>(run: (x: T) => unknown, x: T) => { let n = 0, t = 0; const t0 = cpuMs(); do { run(x); n++; t = cpuMs() - t0 } while (t < BLOCK_MS); return t / n }
// the floor's baseline: processor ns per run of an EMPTY function inside this very block loop (loop and clock-read overhead included; min of 7 blocks)
export const EMPTY_NS = (() => { let b = Infinity; for (let k = 0; k < 7; k++) b = Math.min(b, block(noop, 0)); return Math.max(b * 1e6, 0.001) })()  // ms per run x 1e6 = ns per run
/** the fitted exponent of run's processor cost over make(1/8 .. 1 of `top`); the input is enlarged (x2 steps, up to MAX_SCALE) until the SMALLEST-size run
 *  (1/8) costs MIN_CALLS empty runs; throws, naming both numbers, when it never does. Per size the MEDIAN of REPEATS blocks (round-robin over the sizes). */
export function slopeOf<T>(make: (frac: number) => T, run: (x: T) => unknown, label = '', top = 1): { slope: number; ms: number[]; top: number; k: number } {
  const need = MIN_CALLS * EMPTY_NS
  let k = 1, lo = 0
  for (;;) {
    const x = make(top * k * FRACS[0]!); run(x)
    lo = block(run, x) * 1e6
    if (lo >= 2 * need || (k >= MAX_SCALE && lo >= need)) break  // twice the floor: the medians of the final blocks may read a little lower than this probe
    if (k >= MAX_SCALE) throw new Error(`not measurable${label ? ` (${label})` : ''}: the smallest-size run costs ${lo.toFixed(0)} ns, below ${MIN_CALLS} empty runs (${need.toFixed(0)} ns of ${EMPTY_NS.toFixed(0)} ns each) even at ${MAX_SCALE}x the input`)
    k *= 2
  }
  top *= k
  const inputs = FRACS.map(f => make(f * top))
  run(inputs[1]!); run(inputs[3]!)  // warm-up (JIT / regex compile)
  const blocks = FRACS.map(() => [] as number[])
  for (let r = 0; r < REPEATS; r++) inputs.forEach((x, i) => blocks[i]!.push(block(run, x)))
  const med = blocks.map(median)
  if (med[0]! * 1e6 < 0.9 * need) throw new Error(`not measurable${label ? ` (${label})` : ''}: the smallest-size run costs ${(med[0]! * 1e6).toFixed(0)} ns, below 0.9 x ${MIN_CALLS} empty runs (${need.toFixed(0)} ns of ${EMPTY_NS.toFixed(0)} ns each)`)
  return { slope: fitSlope(FRACS, med), ms: med, top, k }
}
export function expectLinear<T>(make: (frac: number) => T, run: (x: T) => unknown, label = '', _o: unknown = undefined, top = 1) {
  const { slope, ms, top: used, k } = slopeOf(make, run, label, top)
  SLOPES.push([label, slope, ms[3]! / ms[0]!, ms[0]! * 1e6 / EMPTY_NS, ms, k])
  if (slope > LIMIT) throw new Error(`not linear${label ? ` (${label})` : ''}: slope ${slope.toFixed(2)} (limit ${LIMIT}; linear ~1, quadratic 2), processor ms per run at 1/8..1${used === 1 ? '' : ` of ${used} of full`}: ${ms.map(t => t.toFixed(3)).join(' / ')}`)
}
/** the kit's expectGrowth judged a 1 MB / 2 MB input family on SHORT runs; here: the same fit on the largest of full/1, /2 ... /512 whose single run costs <= SHORT_MS of processor time */
const SHORT_MS = 20
export function expectGrowth<T>(make: (frac: number) => T, run: (x: T) => unknown, label = '', _o: unknown = undefined) {
  let top = 1 / 16
  const one = (f: number) => { const x = make(f); run(x); let b = Infinity; for (let i = 0; i < 2; i++) { const t0 = cpuMs(); run(x); b = Math.min(b, cpuMs() - t0) } return b }
  let t = one(top)
  while (t > SHORT_MS && top > 1 / 512) { top /= 2; t = one(top) }
  while (t < SHORT_MS / 8 && top < 1) { top = Math.min(1, top * 2); t = one(top) }
  expectLinear(make, run, label, undefined, top)
}
/** a function that must NOT read its input at all (it looks at the end only): its run at the top size costs under the floor, FLOOR_CALLS empty runs of the
 *  loop, while any scan of that input would cost orders of magnitude more; fails above it (a scan came back) and fails on a top size too small to tell */
export function expectFlat<T>(make: (frac: number) => T, run: (x: T) => unknown, label = '') {
  const x = make(1); run(x); run(x)
  const b = median(Array.from({ length: REPEATS }, () => block(run, x)))
  FLATS.push([label, b * 1e6, FLOOR_CALLS * EMPTY_NS])
  if (b * 1e6 > FLOOR_CALLS * EMPTY_NS) throw new Error(`not flat${label ? ` (${label})` : ''}: the run costs ${(b * 1e6).toFixed(0)} ns of processor time, above ${FLOOR_CALLS} empty runs (${(FLOOR_CALLS * EMPTY_NS).toFixed(0)} ns): the input is read`)
}
export const prefix = (s: string) => (frac: number) => s.slice(0, Math.floor(s.length * frac))
/** processor ms of the MEDIAN of `reps` runs */
export const medianCpu = (run: () => unknown, reps = 5) => median(Array.from({ length: reps }, () => { const t0 = cpuMs(); run(); return cpuMs() - t0 }))
const SLOPES: [string, number, number, number, number[], number][] = []  // label, slope, top/eighth ratio, smallest-size cost in empty runs, the 4 medians (ms), enlargement factor
const RATIOS: [string, number, number][] = []  // label, measured ratio, bound
const FLATS: [string, number, number][] = []  // label, cost ns, bound ns
const T = (name: string, fn: () => void) => test(name, fn, 600_000)

describe('the helper itself (processor time)', () => {
  const burn = (n: number) => { let x = 0; for (let i = 0; i < n; i++) x = (x + i * 31) | 0; return x }
  test('the floor: the measured cost of an empty call', () => {
    console.log(`growth: EMPTY_NS = ${EMPTY_NS.toFixed(0)} ns per empty run of the loop; flat bound = ${FLOOR_CALLS} runs = ${(FLOOR_CALLS * EMPTY_NS).toFixed(0)} ns; a fit's smallest-size run must cost >= ${MIN_CALLS} runs = ${(MIN_CALLS * EMPTY_NS).toFixed(0)} ns`)
    expect(EMPTY_NS > 0).toBe(true)
  })
  test('a linear stand-in passes', () => {
    const { slope } = slopeOf(f => Math.round(4_000_000 * f), burn, 'linear')
    expect([slope > 0.8, slope <= LIMIT]).toEqual([true, true])
    expect(() => expectLinear(f => Math.round(4_000_000 * f), burn, 'linear')).not.toThrow()
  })
  test('a quadratic stand-in fails with a slope near 2', () => {
    const quad = (n: number) => { let x = 0; for (let i = 0; i < n; i++) x += burn(n); return x }
    const { slope } = slopeOf(f => Math.round(3000 * f), quad, 'quadratic')
    expect([slope > 1.8, slope < 2.2]).toEqual([true, true])
    expect(() => expectLinear(f => Math.round(3000 * f), quad, 'quadratic')).toThrow(/not linear \(quadratic\): slope (1\.[89]|2\.[01])/)
    expect(() => expectGrowth(f => Math.round(40_000 * f), quad, 'quadratic growth')).toThrow(/not linear/)
  })
  test('expectFlat: a function that ignores its input passes, one that scans it fails', () => {
    expect(() => expectFlat(f => 'x'.repeat(Math.round(200_000 * f)), (s: string) => s.length, 'length')).not.toThrow()
    expect(() => expectFlat(f => 'x'.repeat(Math.round(200_000 * f)), (s: string) => burn(s.length), 'scan')).toThrow(/not flat/)
  })
  test('a function too cheap to tell from the loop is NOT waved through', () => {
    expect(() => expectLinear(f => f, noop, 'empty')).toThrow(/not measurable/)
  })
  test('expectGrowth: the real redact on a 1 MB run of "-" passes', () => {
    expect(() => expectGrowth(f => '-'.repeat(Math.round(1_000_000 * f)), redact, 'redact')).not.toThrow()
  })
})

describe('linear_answer_end.test.ts', () => {
  T('answer end: lastParagraphs is linear on one long whitespace run then a letter', () => {
    expectLinear(f => ' '.repeat(Math.floor(200_000 * f)) + 'a', lastParagraphs, 'spaces then a letter')
    expectLinear(f => ' \t\n'.repeat(Math.floor(70_000 * f)) + 'a', lastParagraphs, 'mixed whitespace then a letter')
  })
})

describe('linear_query_ids.test.ts', () => {
  const IDS = ['ctx-alpha', 'web-1', 'cpy-2', 'u-3']
  T('normalizeQuery and parseUsedIds: linear on their worst inputs', () => {
    expectLinear(f => '<task-id>'.repeat(Math.floor(22_000 * f)), normalizeQuery, 'task-id opener repeated')
    expectLinear(f => 'ACE_USED: ' + ')'.repeat(Math.floor(200_000 * f)) + 'a', t => parseUsedIds(t, IDS), 'closing brackets then a letter')
  })
})

describe('linear_git_config.test.ts', () => {
  T('originUrl and normalizeRemote: linear on their worst config line and path (64 KiB, the reader cap)', () => {
    expectLinear(f => '[remote "origin"]\nurl =' + ' '.repeat(Math.floor(65_000 * f)) + 'x\u2028\n', originUrl, 'url line')
    expectLinear(f => 'https://h/x' + '/'.repeat(Math.floor(65_000 * f)) + 'x', normalizeRemote, 'slash run')
  })
})

describe('linear_marks.test.ts', () => {
  T('dropMarks / redactedEmpty: linear on the mark opening repeated', () => {
    expectLinear(f => '[redacted:'.repeat(Math.floor(20_000 * f)), s => redactedEmpty(null, s), 'redactedEmpty')
    expectLinear(f => '[redacted:'.repeat(Math.floor(20_000 * f)), s => dropMarks(s, true), 'dropMarks pasted')
  })
})

describe('linear_gitdir.test.ts', () => {
  T('gitdirOf: linear on `gitdir: a`, a long run of spaces, `b` (64 KiB, the cut of a repository file)', () => {
    expectLinear(f => 'gitdir: a' + ' '.repeat(Math.floor(65536 * 16 * f)) + 'b', gitdirOf, 'gitdirOf')  // x16 the 64 KiB cut: at 64 KiB one run is under the floor
  })
})

describe('linear_paste_open.test.ts', () => {
  const PROSE = 'I think we should wait with the release until the server team has confirmed the new field today.'
  T('OPEN: linear on an unclosed tag followed by spaces, alone and through shapeTask', () => {
    expectLinear(f => '<pasted_content' + ' '.repeat(Math.floor(100_000 * f)), s => pasteOpens(s).length, 'OPEN')
    expectLinear(f => `${PROSE} <pasted_content x> <pasted_content` + ' '.repeat(Math.floor(100_000 * f)), s => shapeTask(s, 8000), 'shapeTask')
  })
})

describe('linear_machine_wrapper.test.ts', () => {
  T('stripMachineWrapper: linear on an opener repeated without its >', () => {
    expectLinear(f => '<agent-message'.repeat(Math.floor(15_000 * 16 * f)), stripMachineWrapper, 'opener without >')
  })
})

describe('linear_round3.test.ts', () => {
  T('round 3: each rewrite is linear on its old worst input', () => {
    expectLinear(f => 'ACE_REVIEW: 50 ' + '1'.repeat(Math.floor(200_000 * f)) + 'x', parseAceReview, 'parseAceReview: digit run')
    expectLinear(f => '{' + 'label '.repeat(Math.floor(30_000 * f)), stripFakeReply, 'stripFakeReply: { and label repeated')
    expectLinear(f => { const k = Math.floor(15_000 * f); return '{label'.repeat(k) + '}'.repeat(k) }, stripFakeReply, 'stripFakeReply: one level cut per old round')
    expectLinear(f => '1'.repeat(Math.floor(200_000 * f)) + 'x', parseDiffStat, 'parseDiffStat: digit run')
    expectLinear(f => '1'.repeat(Math.floor(200_000 * f)) + 'x', cliChecksTopology, 'version: digit run')
    // blind to a revert in bun: its non-global replace of a trailing-whitespace pattern has a fast path (the quadratic shows through exec/test and in
    // node). The guard against a revert is the source test's literal list (tests/test_slow_patterns_source.py, lib/approved.ts).
    expectLinear(f => ' '.repeat(Math.floor(200_000 * f)) + 'a --approved', stripApproved, 'stripApproved')
    expectFlat(f => 'A' + ' '.repeat(Math.floor(200_000 * f)) + 'x', cutTrailingAssign, 'cutTrailingAssign')  // reads the end only: ~350 ns at any size
    expectLinear(f => 'u:x:1:1::/' + '/'.repeat(Math.floor(200_000 * f)) + 'a:/bin/sh', acctHome, 'acctHome', undefined, 4)  // sizes 100k..800k: same step between 50k and 100k
  })
})

describe('linear_round4.test.ts', () => {
  T('round 4: linear on the old worst inputs, alone and through their callers', () => {
    expectLinear(f => '1'.repeat(Math.floor(200_000 * f)) + 'x', t => learnLine({ quality_pct: 80, time_saved: t }), 'learnLine: digit run')
    expectLinear(f => 'a' + '/'.repeat(Math.floor(200_000 * f)) + 'x', p => summarizeAction('Edit', { file_path: p }), 'summarizeAction: Edit path', undefined, 4)  // sizes 100k..800k: same step between 50k and 100k
    expectLinear(f => 'git a' + '/'.repeat(Math.floor(100_000 * f)) + 'x', bashStep, 'bashStep: subcommand token')
    expectLinear(f => 'a' + '.'.repeat(Math.floor(200_000 * f)) + 'x', lessonNames, 'lessonNames: dots inside a chunk')
    expectFlat(f => 'x'.repeat(Math.floor(200_000 * f)) + ' ', dropLastToken, 'dropLastToken: token then one space')  // reads the end only
  })
})

describe('linear_trace_words.test.ts', () => {
  T('caveatLine / isTrivialTask and clean / bashStep: linear on their worst words', () => {
    expectLinear(f => 'caveat:'.repeat(Math.floor(28_000 * f)), caveatLine, 'caveat: repeated')
    expectLinear(f => 'caveat:'.repeat(Math.floor(28_000 * f)), t => isTrivialTask(t), 'isTrivialTask')
    // sizes 100k..800k (top = 4): the cost of this input has a real step of ~2.5x between 50k and 100k characters (seen calm and loaded, in the medians)
    expectLinear(f => ')'.repeat(Math.floor(200_000 * f)), clean, 'closing brackets', undefined, 4)
    expectLinear(f => 'echo ' + ')'.repeat(Math.floor(50_000 * f)), bashStep, 'bashStep')
  })
})

describe('lang_declare.test.ts', () => {
  const A = 'ctx-alpha', B = 'ctx-beta', U = '991ab739-8c9e-59fb-898d-c8da48c89c90', SHOWN = [A, B, U]
  const fw = (s: string) => s.replace(/[!-~]/g, c => String.fromCharCode(c.charCodeAt(0) + 0xfee0))  // full-width ASCII
  T('linear: a long full-width / mark-heavy message', () => {
    expectLinear((f: number) => (`${fw(A)}、\u200f${'（'.repeat(40)} 规则 ${B}， `).repeat(Math.round(1000 * f)) + `\nPatterns used：\n` + (`－ ${fw(A)}：${'＊'.repeat(500)}\u200b${'（'.repeat(500)}\n`).repeat(60),
      (msg: string) => parseDeclaration(msg, SHOWN), 'parseDeclaration wide')
  })
})

describe('redact_german_8422.test.ts', () => {
  T('inflected key lines stay linear (fitted exponent, same units as the 1 MB check before)', () => {
    const bad: string[] = []  // every unit runs; a failure names its unit (the old loop stopped at the first one)
    for (const unit of ['Passwörter', 'Passwörter: a ', 'Kennwörter:\n', 'PINs: 1 ', 'passwörter_'])
      try { expectLinear(f => { const n = Math.floor(128 * 1024 * f); return unit.repeat(Math.ceil(n / unit.length)).slice(0, n) }, redact, JSON.stringify(unit)) } catch (e) { bad.push(`unit ${JSON.stringify(unit)}: ${(e as Error).message}`) }
    expect(bad).toEqual([])
  })
})

describe('lesson_fields_8418.test.ts', () => {
  T('6: the cost of rendering a lesson line grows at most linearly with the length of `when` (up to 4x the read cap)', () => {
    expectLinear((f: number) => ({ id: 'ctx-1000000000-aaaa', section: 's', content: 'c', when: 'lorem ipsum '.repeat(Math.round(80_000 / 12 * f)) }), compactLesson, 'compactLesson when')
  })
})

describe('applied_evidence.test.ts', () => {
  const ID = (k: number) => `ctx-${2000000000 + k}-q${String(k).padStart(3, '0')}`.slice(0, 20), SHOWN = [ID(0), ID(1), ID(2)]
  const mkJunk = (n: number) => Array.from({ length: n }, () => '-' + ' '.repeat(1900) + 'patterns used').join('\n')
  T('declaredIds: a long run of spaces, and junk lines without a colon', () => {
    expectLinear((f: number) => { const n = Math.round(200_000 * f); return ' '.repeat(n) + ' patterns used\n' + ' '.repeat(n) + `\nPatterns used: ${ID(1)}` }, (m: string) => declaredIds(m, SHOWN), 'declaredIds spaces')
    expectLinear((f: number) => mkJunk(Math.round(5000 * f)) + `\nPatterns used: ${ID(2)}`, (m: string) => declaredIds(m, SHOWN), 'declaredIds junk lines')
  })
})

describe('declare.test.ts', () => {
  const A = 'ctx-alpha', B = 'ctx-beta', C = 'ctx-gamma', SHOWN = [A, B, C]
  T('parseDeclaration: a long final message, and a long closing-punctuation run', () => {
    expectLinear((f: number) => (`${A}: ${'(-'.repeat(40)} words ${B}, `).repeat(Math.round(1000 * f)) + `\nPatterns used:\n` + (`- ${A}: ${'*'.repeat(500)} ${'('.repeat(500)}\n`).repeat(60),
      (msg: string) => parseDeclaration(msg, SHOWN), 'parseDeclaration')
    // a long run of an id's closing-punctuation class followed by another character (a backtracking trailing strip is quadratic on it)
    expectLinear((f: number) => { const run = 'x' + ')'.repeat(Math.round(1900 * f)) + 'y'; return `Patterns used: ${run} ${A}\n` + `- ${run}: w\n`.repeat(60) },
      (msg: string) => parseDeclaration(msg, SHOWN), 'cleanId trailing run')
  })
})

describe('linear_last_word.test.ts', () => {
  T('dropLastWord / extractHuman: one very long token', () => {
    expectLinear(f => 'x'.repeat(Math.floor(200_000 * f)), dropLastWord, 'one long token')
    expectFlat(f => 'x'.repeat(Math.floor(200_000 * f)) + ' ', dropLastWord, 'a long token, then one space (the old worst)')
    expectLinear(f => 'x'.repeat(Math.floor(199_000 * f)) + ' ' + 'y'.repeat(200_001), extractHuman, 'extractHuman: long token, space, a token cut at the cap')
  })
})

describe('main_stretch.test.ts', () => {
  T('notification parser', () => {
    // the parsers read the first PARSE_MAX = 65,536 characters only (io/continuation.ts): their cost is linear up to that cap and flat beyond it, and one call costs ~100 us at
    // most, under the floor of a slow machine. So the sizes span the cap (about 20k .. 134k characters) and one run is 100 calls, which lifts every size well above the floor.
    expectLinear((f: number) => ('<summary><status><task-id><tool-use-id ' + 'y'.repeat(40)).repeat(Math.round(1700 * f)), (t: string) => { for (let i = 0; i < 100; i++) { notificationIds(t); jobText(t); agentFrom(t) } }, 'notification parser')
  })
})

describe('humanpart.test.ts', () => {
  T('humanPart: linear on 25k-char lines (stack-frame-like, long URL, low-entropy tokens, prefixes)', () => {
    const shapes: ((n: number) => string)[] = [n => 'at ' + 'x'.repeat(n), n => 'at ' + 'x '.repeat(n / 2), n => 'at https://example.com/' + 'a/'.repeat(n / 2),
      n => 'at x' + ':'.repeat(n), n => 'at ' + 'a('.repeat(n / 2), n => 'File "' + 'x'.repeat(n), n => 'Error' + 'Error'.repeat(n / 5), n => '[' + ' '.repeat(n) + 'x',
      n => '"' + 'a'.repeat(n) + ' :', n => 'ab '.repeat(n / 3), n => 'a'.repeat(n), n => ('aaaa ' + 'a'.repeat(39) + ' ').repeat(n / 50),
      n => '12:30:00 ' + 'INFO '.repeat(n / 5), n => '$ ' + 'a '.repeat(n / 2)]
    shapes.forEach((shape, i) => expectLinear(f => shape(Math.max(50, Math.round(25_000 * f / 50) * 50)), c => { humanPart(c); humanPart(c + '\n' + c) }, `shape ${i}`))
  })
  // the cap makes a 10 MB paste cost about what a 2.5 MB one costs: 4x the input must not cost 3x the processor time (an uncapped one costs 4x); a ratio, no time bound
  T('humanPart: a 10 MB paste costs less than 3x a 2.5 MB one (capped before redaction)', () => {
    const big = 'bitte schau ' + 'wort '.repeat(2_000_000), mid = 'bitte schau ' + 'wort '.repeat(500_000)
    const [tMid, tBig] = [medianCpu(() => humanPart(mid), 7), medianCpu(() => humanPart(big), 7)]
    RATIOS.push(['humanPart 10 MB / 2.5 MB', tBig / tMid, 3])
    expect([tBig <= 3 * tMid, tMid, tBig]).toEqual([true, tMid, tBig])
  })
})

describe('redact.test.ts', () => {
  const slim = (s: string, q = 4) => s.slice(0, Math.ceil(s.length / q))
  T('the new rules stay linear on hostile 2 MB inputs (scaling at equal work, see timing.ts)', () => {  // fitted on the first quarter (500 KB)
    for (const big of ['A1b2'.repeat(500_000), 'user:'.repeat(400_000), 'X_AUTH='.repeat(300_000), '-----BEGIN PRIVATE KEY-----'.repeat(70_000), ('a'.repeat(19) + ' ').repeat(100_000)])
      expectLinear(prefix(slim(big)), redact, big.slice(0, 12))
  })
  T('F4: the new format rules stay linear on hostile 2 MB inputs (scaling at equal work, see timing.ts)', () => {
    for (const big of ['machine x login y '.repeat(120_000), 'a:1:b:c:'.repeat(250_000), '"auth": "'.repeat(200_000), 'd\tTRUE\t/\tTRUE\t1\tn\t'.repeat(100_000), "define('A_KEY', '".repeat(120_000)])
      expectLinear(prefix(slim(big)), redact, big.slice(0, 12))
  })
  T('redaction of --password-stdin / --with-token stdin bodies stays linear on hostile 50 KB inputs (scaling at equal work, see timing.ts)', () => {
    // built at n (full: 50 KB, was 200 KB) so the trigger flag stays at the tail of every size
    const texts: ((n: number) => string)[] = [n => '<<< a '.repeat(n / 6) + '\n--password-stdin', n => '<<< a '.repeat(n / 6), n => '<'.repeat(n) + '\n--with-token', n => 'x --with-token <<'.repeat(n / 17),
      n => '--password-stdin <<E\n' + 'a\n'.repeat(n / 2), n => '--with-token ' + '<<< "'.repeat(n / 5),
      n => 'a \\\n'.repeat(n / 4) + '--with-token', n => '<<< $(\n'.repeat(n / 7) + '--with-token']
    texts.forEach((t, i) => expectLinear(f => t(Math.floor(50_000 * f)), redact, `stdin ${i}`))  // linear is ~4 ms; a quadratic regression takes seconds
  })
  T('Round 15: deepRedact on large arrays under PII keys stays linear', () => {
    expectLinear(f => ({ phone: Array(Math.floor(25_000 * f)).fill('030 1234567'), x: Array(Math.floor(12_500 * f)).fill({ tel: '0301234567' }) }), deepRedact)
  })
  // Round 18b / B2: key values that made the IBAN-shaped value alternative backtrack (Opus hostile18 seeds, 1 MB each)
  const R18_KEY_SEEDS: Record<string, string> = { run40: 'iban: DE12' + 'A'.repeat(40) + ' ', run33: 'iban: DE12' + 'A'.repeat(33) + ' ', run33_x: 'iban=DE12' + 'AB1'.repeat(11) + 'Z\n',
    mixed: 'iban: DE12' + 'A1B2'.repeat(10) + '/x ', short: 'iban: DE12ABCDABCDABCD-x ', sp: 'iban: DE12 ABCD ABCD ABCD ABCD ABCD ABCD ABCD ABCDX ', mail: 'mail=AB12' + 'C'.repeat(40) + ' ',
    tel: 'tel: AB12' + 'C1'.repeat(20) + ';x ' }
  const R13_HOSTILE: Record<string, string> = { ...Object.fromEntries(Object.entries(R18_KEY_SEEDS).map(([k, s]) => ['key_' + k, s.repeat(Math.ceil(1_000_000 / s.length)).slice(0, 1_000_000)])),
    dot_chain: 'a@' + 'a.'.repeat(100_000) + '1', long_local: 'a@' + 'a'.repeat(1_000_000), many_at: 'a@b.'.repeat(1_000_000),
    many_plus: '+1 '.repeat(1_300_000), digit_run: '+' + '1'.repeat(4_000_000), upper_run: 'AB12' + 'C'.repeat(4_000_000), kw_spam: 'tel '.repeat(1_000_000),
    key_spam: 'phone: '.repeat(570_000), real_emails: 'x@acme-corp.io '.repeat(280_000), iban_spam: 'DE89 3704 0044 0532 0130 00 '.repeat(140_000) }
  for (const [k, v] of Object.entries(R13_HOSTILE))
    T(`Round 13: the PII layer stays linear on hostile input: ${k}`, () => {
      expectLinear(prefix(slim(v)), redact)
    })
  const R14_HOSTILE: Record<string, string> = { suffix_spam: 'Telefonnummer '.repeat(300_000), spaced_key: 'iban: de89 '.repeat(360_000),
    spaced_key2: 'phone_number: 1 2 3 4 5 6 7 8 9 '.repeat(125_000), file_at: 'logo@2x.png '.repeat(330_000), date_plus: '+2026-11-24 10:00:00 '.repeat(190_000) }
  for (const [k, v] of Object.entries(R14_HOSTILE))
    T(`Round 14: linear on hostile input: ${k}`, () => {
      expectLinear(prefix(slim(v)), redact)
    })
  const R15_HOSTILE: Record<string, string> = { prefix_spam: 'Mobiltelefonnummer '.repeat(220_000), prefix_nostem: 'Firmenhandyxyzabcde '.repeat(200_000),
    iban_lower: 'gb82 west '.repeat(400_000), iban_key_words: 'iban: gb00 west 1234 and more '.repeat(130_000), dates_plus: '+24.11.2026 10:00:00 '.repeat(190_000) }
  for (const [k, v] of Object.entries(R15_HOSTILE))
    T(`Round 15: linear on hostile input: ${k}`, () => {
      expectLinear(prefix(slim(v)), redact)
    })
  T('redaction with many secrets (fitted at 5k key lines)', () => {
    const mk = (frac: number) => 'token: abc\n\nplain line here\n'.repeat(Math.floor(20_000 * frac))
    expectLinear(f => mk(f / 4), redact)
  })
  const nvPair = (v: string) => '{"name": "API_KEY", "value": "' + v + '"}'
  T('Round 12 / I3.1: one-line JSON with name/value pairs (fitted at 1 MB)', () => {
    expectLinear(f => '[' + Array.from({ length: Math.floor(40 * f) }, () => nvPair('a'.repeat(25_000))).join(', ') + ']', redact)
  })
})

describe('redact_hostile.test.ts', () => {
  const FULL = 64 * 1024
  const byRule = new Map<string, string[]>()
  for (const [id, u] of hostileCases()) byRule.set(id, [...(byRule.get(id) ?? []), u])
  for (const [id, units] of byRule)
    T(`hostile input for ${id}: redact() scales linearly (${units.length} inputs)`, () => {
      for (const u of units) expectLinear(f => build(u, Math.floor(FULL * f)), redact, `${id} ${JSON.stringify(u.slice(0, 20))}`)
    })
})

describe('redact_starts.test.ts', () => {
  // = ADVERSARIAL in tests/test_redact_starts.py
  const ADVERSARIAL = ['"', "'", 'a', 'echo ', 'echo -n ', 'printf ', '<<< ', '\\n', 'name: x\n', '- name: DB_PASSWORD\n', 'name: A_SALT\\n',
    'echo DATABASE_DSN=', '"A_SALT": ', '"A_SALT"', "'x=", 'export ', 'export A', 'a:1:b:c:', ':1:', 'x://', 'x://a', "x://a'b",
    'x://a@', "a://b'c@", 'x://"', ' \t', '-', '- ', '+', '12\t', '"echo ', '\\"', '$A', '${A}', '<a>', 'A_SALT=$', 'A_'.repeat(3) + '=',
    'A_SALT: |\n', '  A_SALT: |\n  ${X}\n', '- name: A_SALT\n  value: >-\n', 'A_SALT=os.getenv("', 'A_SALT=$(', 'x://a\\"b@',
    "\\tTRUE\\t\\tTRUE\\t1\\t\\tv", "define(\\\"A_KEY\\\",\\\"v", "define(\"A_KEY\",\"v\\\" "]
  T('linear time: adversarial runs up to 64k chars', () => {
    for (const unit of ADVERSARIAL) expectLinear(f => unit.repeat(Math.floor(64_000 * f / unit.length)), redact, unit)
  })
})

describe('redact_timing_1m.test.ts', () => {
  const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length))
  T('timing-1m: 1M-char adversarial inputs for the flag / auth / .key rules grow linearly', () => {
    for (const unit of ['--db-pass ', '--a-pass=', '--authorization ', 'auth ===', 'auth=', 'x.key(', '.key = (', 'auth'])
      expectGrowth(f => fill(unit, 1_000_000 * f), redact, unit)
  })
  // Linear flag / key rules: 1M chars each well under 1 s (= LINEAR_1M in tests/test_redact_timing_1m.py)
  const LINEAR_1M = ['-', '-a-a-a', '--password', '--pass------', '--a-', 'password', '_key', 'x.key-password', 'auth=(', "auth=('", 'auth ===',
    "auth=(f'", 'auth: {\n', '--token-limit ', '--password="}', '--password --x ', '{"c": "--password=\\"}', '.key = (', 'auth: a b c ',
    '--tokens 1 ', '--token-file ./a ', '\ue000--tokens 1 ', '--token-file ',
    'auth: x password=\n', 'tls.key:\n-----BEGIN PRIVATE KEY-----\n', 'f("--password=", ', 'x --db_password=a\n', '--api_key ',
    'echo x|a --password-stdin auth: q\n', 'auth: z\necho hi|docker login -u me --password-stdin\nok\n', 'printf x|a --with-token my-key: q\n',
    'ECHO x|a --password-stdin auth: q\n', 'auth: a\n',
    'sk-ant-api03-', 'sk-ant-', 'pat-eu1-', 'eyJ', 'eyJa.eyJ', '.eyJaaaaa', 'AKIA', 'AQ.', 'ghp_', 'sk-proj-', 'xoxb-', 'pylf_v1_eu_', 'passwort:', 'pin=', 'passwort ist ', 'PIN: a ',
    'pin:', 'pin: (', '"passwort":"', 'passwort: \\', 'kennwort: x, ', 'passwort ist **', 'pin ist a\'',
    'passwort lautet:\n\n', 'password:\n\n\n', 'Kennwort ist\n \n', 'token =\r\n\r\n']  // 8.4.22: key word, value on a later line
  const build = (unit: string, n: number) => unit === '--a-' ? '--' + 'a-'.repeat(n / 2) : fill(unit, n)
  for (const unit of LINEAR_1M)
    T(`timing-1m: linear 1M chars of ${JSON.stringify(unit)}`, () => { expectGrowth(f => build(unit, 1_000_000 * f), redact, unit) })

  T('timing-1m: lines of --tokens 1 (up to 90,910)', () => {
    const t = '--tokens 1\n'.repeat(90_910)
    expectGrowth(prefix(t), redact, '--tokens lines')
  })
  // The union step once went quadratic when the echo rule fired on many lines (its ' [redacted] |' holds a space the original does not have).
  // Kept FOR GOOD: each shape at 1M and 2M chars (= tests/test_redact_timing_1m.py).
  const ECHO_SHAPES: [string, string][] = [['auth: z\n', 'echo hi|docker login -u me --password-stdin\nok\n'], ['', 'echo x|a --password-stdin auth: q\n'],
    ['', 'printf x|a --with-token my-key: q\n'], ['', 'ECHO x|a --password-stdin auth: q\n'], ['auth: z\n', 'printf hi|gh auth login --with-token\nok\n'],
    ['', 'echo|a --password-stdin x\n'], ['auth: z\n', 'echo|docker login --password-stdin\nok\n'], ['', 'printf|a --with-token auth: q\n']]
  for (const [head, unit] of ECHO_SHAPES)
    T(`timing-1m: echo shape linear up to 2M: ${JSON.stringify(unit)}`, () => {
      // 6 s sampling budget (limit unchanged): a busy Linux host once read ratio 6.27 vs 6.0; only the minimum counts, a pass still stops at the first good round
      expectGrowth(f => head + unit.repeat(Math.floor(2_000_000 * f / unit.length)), redact, unit, { budgetMs: 6000 })
    })
  // Value spans of the key additions (quote / bracket / clear-rest scans): backslash runs after an opening quote once went quadratic (a
  // quote-token regex retried from every position of the run; in mod also past the line end). Kept FOR GOOD (= VALUE_SHAPES in
  // tests/test_redact_timing_1m.py).
  const VALUE_SHAPES: [string, string, string][] = [
    ["password: \"", "\\", ""],
    ["auth: \"", "\\", ""],
    ["auth=('", "\\", ""],
    ["{\"auth\": \"", "\\", ""],
    ["auth: (", "\\", ""],
    ["auth: [\"", "\\", ""],
    ["auth: ", "\"", ""],
    ["auth: ", "'", ""],
    ["auth: \"x\"", " ", "Z"],
    ["auth: \"x\"", " ", "#"],
    ["auth: \"x\"", ",", "Z"],
    ["auth: \"x\"", "}", "Z"],
    ["auth: \"x\"", ")", "Z"],
    ["auth: \"x\", ", "A", ""],
    ["auth: x,", " ", "Z"],
    ["auth: ", "1", "Z"],
    ["auth: \"x\n", "\\", ""],
    ["", "auth: x, ", ""],
    ["", "auth: \"x\" ", ""],
    ["", "auth: \"x\"\r\n", ""],
    ["auth: \"", "\\\"", ""],
    ["{", "\"auth\": \"\\\\\", ", "}"]]
  for (const [head, unit, tail] of VALUE_SHAPES)
    T(`timing-1m: value span linear: ${JSON.stringify(head)} + ${JSON.stringify(unit)}...`, () => {
      const text = (n: number) => head + unit.repeat(Math.max(1, Math.floor((n - head.length - tail.length) / unit.length))) + tail
      expectGrowth(f => text(1_000_000 * f), redact, head + unit)
    })

})

describe('redact_keywords_timing.test.ts', () => {
  const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
  const UNITS = ['senha: a ', 'senha:', 'x_senha_', 'senha', 'senha=\n', 'mot de passe de ', 'mot ', 'mot_de_', '密码', '密码：', 'x密码', '--senha ', '--senha-',
    'ｓｅｎｈａ：', 'ｐａｓｓｗｏｒｄ：a ', '​', 'a​:', ' ', 'a\\u00e9', '\\u5bc6\\u7801: ', 'ſ', 'ı:', 'токен = (', 'токен: (', 'токен=', 'токен: a b ',
    'كلمة ', 'كلمة المرور:\n\n', 'aB', 'a1', 'contraseña', 'senha:\n\n\n', 'x.токен = {', 'senha\\": \\"', '- name: senha\n  value: ',
    '--a=1,--b=2,', '--senha=1,--x=2,', 'кот пёс: ', 'кот пёс ', 'кот пёс:\n', '密码 密码：', 'mot de passe de passe ']
  for (const unit of UNITS)
    T(`key words: 1 MB of ${JSON.stringify(unit)} grows linearly`, () => { expectGrowth(f => fill(unit, 1_000_000 * f), redact, unit) })
  const RUNS: [string, string][] = [['token', ': x'], ['token', 'é: x'], ['passwort', 'ж: x'], ['x-key', 'é: x'], ['pin_', 'é: x'], ['senhatoken', 'é: x']]
  for (const [unit, end] of RUNS)
    T(`key words: 1 MB run of ${JSON.stringify(unit + end)} before a separator grows linearly`, () => {
      expectGrowth(f => fill(unit, 1_000_000 * f) + end, redact, unit + ' run')
    })
})

describe('redact_lang_unsafe_timing.test.ts', () => {
  const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
  const UNITS = ['телефон ', 'телефон: 1 2 3 ', 'тел ', '電話', '電話：', 'telefone a ', 'هاتف ', 'โทรศัพท์', 'x密码：', 'x密码：a', '用户密码：aaaa',
    '用户令牌: a b ', 'ฉันลืมรหัสผ่าน: ', 'x密码："a ', 'x密码：「a」', 'x密码：「a ', 'x密码：((((', 'x密码：(a) ', 'x密码：\\\\\\', 'x密码：\\"a\\" ',
    'x密码：' + 'a'.repeat(5000) + ' ', '用户令牌: “a” b ',
    'ああああ@', 'й@й.', 'a@例.', 'josé@a.xn--', '张伟@example.com谢', '@',
    'móvil ', 'portable: 1 2 3 ', 'điện thoại ', 'נייד ', 'мобильный 1 ',
    'senhas: a\nsenha: b\n', 'senha: 😀', 'senha:senha=', 'https://h.x/?senha=a&senhas=b',
    'password a1-B2c3d4 ', 'a1-B2c3d4 ', 'senha Zq9xK7wP ', 'パスワードは Zq9xK7wP ', 'x9!' + 'a'.repeat(300) + ' ', 'password. a1-B2c3d4 ', 'senha senha senha a1!b ', 'aB3dE6gHあ', 'パスワードaB3dE6gH', 'senha aB3/dE6/gH ']
  for (const unit of UNITS)
    T(`unsafe step: 1 MB of ${JSON.stringify(unit)} grows linearly`, () => { expectGrowth(f => fill(unit, 1_000_000 * f), redact, unit) })
})

// C744: the value-first reading of pass 2 (lib/redact.ts startSpans valueFirst): repeated 'value: |' headers, nested and side by side, and a
// header inside an already scanned block, never rescan the same block (processor time; the fit, never a wall-clock bound)
describe('C744 value-first block scalars', () => {
  const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
  for (const unit of ['value: |\n  value: |\n    value: |\n      x\n', '- value: |\n    Qz7fAkEp9Lm\n  name: port\n', '  - value: |\n      a\n      value: |\n        b\n'])
    test(`repeated ${JSON.stringify(unit)} grows linearly`, () => { expectGrowth(f => fill(unit, 1_000_000 * f), redact, unit) })
})
// C744 review of 0cbd6cb3: the path label rule (pathLabelSpans; it replaced the key-word folder rule whose regex backtracked exponentially) on a
// label folder followed by a long lower-case stem, and the value-first reading on ONE long line of repeated quoted 'value: x' (each start
// re-scanned the line to its end)
describe('C744 path and value-first linear scans', () => {
  const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
  test('key-word folder + a 240-letter lower-case stem ending in "1-" grows linearly', () => {
    expectGrowth(f => fill('token/' + 'a'.repeat(240) + '1- ', 1_000_000 * f), redact, 'token/<240 a>1-')
  })
  test('a part of repeated ":1" ending in "x" (the line-number suffix scan) grows linearly', () => {
    expectGrowth(f => 'token/' + ':1'.repeat(500_000 * f) + 'x', redact, 'token/<:1 ...>x')
  })
  test('a token of repeated "." ending in "x" (the trailing punctuation scan) grows linearly', () => {
    expectGrowth(f => '.'.repeat(1_000_000 * f) + 'x', redact, '<. ...>x')
  })
  test('a long run with no "://" before a "/" (the URL scheme search) grows linearly', () => {
    expectGrowth(f => 'a'.repeat(1_000_000 * f) + '/x', redact, '<a...>/x')
  })
  test('one path token of 1 MB under a label (no blank: one token, many parts) grows linearly', () => {
    expectGrowth(f => 'token/' + fill('aB3/', 1_000_000 * f), redact, 'token/<aB3/ ...>')
  })
  test('1 MB of "value: x" lines (no escaped line break anywhere) grows linearly', () => {
    expectGrowth(f => fill('value: x\n', 1_000_000 * f), redact, '"value: x" lines')
  })
  test('one long line of repeated quoted "value: x" grows linearly', () => {
    expectGrowth(f => fill('"value: x" ', 1_000_000 * f), redact, 'one line of "value: x"')
  })
})

// 8.4.38: the <HOME> masking (lib/home.ts) on its anchors repeated (each match reads a bounded window before it), and the path rule's new reads
// (a token without '://' read whole when it holds ? # &; the text before '://' read as one piece)
describe('8.4.38 home masking', () => {
  const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
  for (const unit of ['/Users/jdoe/x ', '/home/', '/home/a', 'C:\\Users\\Jane Doe\\', '-Users-a-', '-home-jdoe-repos', '%2FUsers%2Fa', 'x=%2Fhome%2Fjdoe%2F', '<HOME>/home/a', 'a/home/b/', '\\/Users\\/a'])
    test(`maskHome: 1 MB of ${JSON.stringify(unit)} grows linearly`, () => { expectGrowth(f => fill(unit, 1_000_000 * f), maskHome, unit) })
  test('maskHome: one http address with a long run of "," before a home grows linearly', () => {
    expectGrowth(f => 'http://h' + ','.repeat(1_000_000 * f) + '/Users/jdoe/x', maskHome, 'http://h<,...>/Users')
  })
  test('maskHome: one long http route grows linearly', () => { expectGrowth(f => 'https://h/' + 'a/'.repeat(500_000 * f) + 'home/x', maskHome, 'https://h/<a/...>') })
  test('cleanName: "a,key/" + repeated "x/" grows linearly', () => { expectGrowth(f => 'a,key/' + 'x/'.repeat(500_000 * f), cleanName, 'a,key/<x/ ...>') })
  test('redact: 1 MB of command lines with a home path grows linearly', () => { expectGrowth(f => fill('cat /Users/jdoe/src/a.ts\n', 1_000_000 * f), redact, 'cat <home path> lines') })
  test('redactSafe: many colour codes and many homes apart (the control-touch check) grows linearly', () => { expectGrowth(f => fill('\x1b[0m a /Users/jdoe/x ', 1_000_000 * f), redactSafe, 'colour + home') })
  test('redactSafe: many erase-line codes and homes apart (not colour: the control-touch check) grows linearly', () => { expectGrowth(f => fill('\x1b[2K a /Users/jdoe/x ', 1_000_000 * f), redactSafe, 'erase-line + home') })
  test('redactSafe: many colour codes inside homes (each refuses the text) grows linearly', () => { expectGrowth(f => fill('/Users/jd\x1b[1;32moe/x ', 1_000_000 * f), redactSafe, 'colour inside home') })
})

// 8.4.39: the labelled value in the query of a path without a host (lib/redact.ts queryLabelSpans): one long value, many '&k=v' pieces, many
// pieces without '=' before a far '=' (the next '=' is searched once), and many short query paths apart
describe('8.4.39 host-less query', () => {
  const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
  test('redact: "/a?key=" + one long value grows linearly', () => { expectGrowth(f => '/a?key=' + fill('Wq2Zm8', 1_000_000 * f), redact, '/a?key=<long>') })
  test('redact: "/a?" + many "&k=v" pieces grows linearly', () => { expectGrowth(f => '/a?' + fill('k=v&', 1_000_000 * f), redact, '/a?<k=v& ...>') })
  test('redact: "/a?" + many "&key=v" pieces grows linearly', () => { expectGrowth(f => '/a?' + fill('key=v&', 1_000_000 * f), redact, '/a?<key=v& ...>') })
  test('redact: "/a?" + many "&x" pieces before one "=" grows linearly', () => { expectGrowth(f => '/a?' + fill('x&', 1_000_000 * f) + 'key=v', redact, '/a?<x& ...>key=v') })
  test('redactSafe: many "/a?key=v" paths apart grows linearly', () => { expectGrowth(f => fill('/a?key=v ', 1_000_000 * f), redactSafe, '</a?key=v ...>') })
  test('cleanName: a path with a long query of "&key=v" grows linearly', () => { expectGrowth(f => 'src/a.html?' + fill('key=v&', 500_000 * f), cleanName, 'cleanName ?<key=v& ...>') })
})

// 8.4.39: a value glued to a label in the name before '=' or ':' (lib/redact.ts gluedNameSpans): one long name of glued values, one long name of plain
// pieces before the label, many glued pairs (the secret-name test cached), many pairs with distinct names (the test not cached), a long run with no separator
describe('8.4.39 glued name', () => {
  const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
  const distinct = (n: number) => { let s = ''; for (let i = 0; s.length < n; i++) s += `token_${i.toString(36)}.Wq2Zm8Xt5Vb1=x `; return s.slice(0, n) }
  test('redact: "password." + one long name of glued values grows linearly', () => { expectGrowth(f => 'password.' + fill('Wq2Zm8Xt5Vb1.', 1_000_000 * f) + 'x=y', redact, 'password.<Wq2Zm8Xt5Vb1. ...>=y') })
  test('redact: a long name of plain pieces before "password.<v>=" grows linearly', () => { expectGrowth(f => fill('ab.', 1_000_000 * f) + 'password.Wq2Zm8Xt5Vb1=x', redact, '<ab. ...>password.<v>=x') })
  test('redact: many "password.<v>=x" pairs grows linearly', () => { expectGrowth(f => fill('password.Wq2Zm8Xt5Vb1=x ', 1_000_000 * f), redact, '<password.<v>=x ...>') })
  test('redact: many glued pairs with distinct names grows linearly', () => { expectGrowth(f => distinct(1_000_000 * f), redact, '<token_<i>.<v>=x ...>') })
  test('redact: one long run of glued-value shape with no separator grows linearly', () => { expectGrowth(f => fill('Wq2Zm8Xt5Vb1_', 1_000_000 * f), redact, '<Wq2Zm8Xt5Vb1_ ...>') })
  test('redactSafe: many "Hunter2xyz.password=" pairs grows linearly', () => { expectGrowth(f => fill('Hunter2xyz.password="keys/token" ', 1_000_000 * f), redactSafe, '<Hunter2xyz.password= ...>') })
  test('cleanName: a path of many glued names grows linearly', () => { expectGrowth(f => 'src/' + fill('token_Wq2Zm8Xt5Vb1:x/', 500_000 * f), cleanName, 'cleanName <token_<v>:x/ ...>') })
})

// 8.4.39: the home masking aligned with the server (lib/home.ts nameRepl / inQuote, the "://" token): each home reads at most 512 characters of its
// line for an open quote and 128 for an address scheme; many homes on one long line, a long run of quotes, a long scheme token
describe('8.4.39 home alignment', () => {
  const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
  for (const unit of ['"/Users/jane Doe/" ', '/Users/jane Doe/ ', '"a" /home/jdoe Backup/ ', "'/home/x Doe/' it's ", 'vscode-remote://wsl+ubuntu/home/a/x ', 'GET /home/user HTTP/1.1\n', '\\"/Users/jane Doe/\\" '])
    test(`maskHome: 1 MB of ${JSON.stringify(unit)} grows linearly`, () => { expectGrowth(f => fill(unit, 1_000_000 * f), maskHome, unit) })
  test('maskHome: a long run of quotes before one home grows linearly', () => { expectGrowth(f => '"'.repeat(1_000_000 * f) + '/Users/jane Doe/', maskHome, '<"...>/Users/jane Doe/') })
  test('maskHome: one long scheme token before a home grows linearly', () => { expectGrowth(f => 'x://' + fill('a+', 1_000_000 * f) + '/home/jdoe/x', maskHome, 'x://<a+...>/home') })
  test('redact: 1 MB of quoted two-word homes grows linearly', () => { expectGrowth(f => fill('cd "/mnt/c/Users/jane Doe/" && ', 1_000_000 * f), redact, 'cd "<two-word home>" lines') })
  test('cleanName: a long line of scheme homes grows linearly', () => { expectGrowth(f => fill('file:///My%20Files/home/a/', 500_000 * f), cleanName, 'cleanName <file:///My%20Files/home/a/ ...>') })
  // fix-up: the open-quote check reads only its bounded line slice (it scanned on to the next quote of the whole text, and a backslash run after the home)
  test('maskHome: 1 MB of newline-separated unquoted "/home/jdoe Backup/" lines grows linearly', () => { expectGrowth(f => fill('/home/jdoe Backup/\n', 1_000_000 * f), maskHome, '/home/jdoe Backup/\\n lines') })
  test('maskHome: a long backslash run after a home grows linearly', () => { expectGrowth(f => '/home/jdoe Backup/ ' + '\\'.repeat(1_000_000 * f), maskHome, '/home/jdoe Backup/ <\\...>') })
  // the import slot reads at most 513 characters back for its line (it searched the whole text back for a newline per match). Fixed top size, not
  // expectGrowth: that one shrinks the input until a run is short, where a backward newline search at memory speed does not show
  T('maskHome: one long line of repeated "from \'@/home/x\' " grows linearly (125 KB .. 1 MB)', () => { expectLinear(f => fill("from '@/home/x' ", Math.floor(1_000_000 * f)), maskHome, "<from '@/home/x' ...> one line") })
})

test('report: every fit with its margin', () => {
  const fit = [...SLOPES].sort((p, q) => q[1] - p[1])
    .map(([l, sl, r, c, m, k]) => `FIT slope ${sl.toFixed(2)} limit ${LIMIT} margin ${(LIMIT - sl).toFixed(2)} top/eighth ${r.toFixed(1)} enlarged x${k} smallest-cost ${c.toFixed(0)} empty runs  medians ms ${m.map(t => t.toFixed(3)).join(' / ')} steps ${m.slice(1).map((t, i) => (t / m[i]!).toFixed(1)).join(' / ')}  ${l.replace(/\n/g, '\\n')}`)
  const flat = FLATS.map(([l, c, bd]) => `FLAT cost ${c.toFixed(0)} ns bound ${bd.toFixed(0)} ns cost/bound ${(c / bd).toFixed(3)}  ${l}`)
  const ratio = RATIOS.map(([l, r, bd]) => `RATIO ${r.toFixed(2)} bound ${bd} margin ${(bd - r).toFixed(2)}  ${l}`)
  console.log(`growth report (EMPTY_NS ${EMPTY_NS.toFixed(0)}; smallest margin first)\n` + [...fit, ...flat, ...ratio].join('\n'))
  expect(SLOPES.length).toBeGreaterThan(100)
})

describe('redact_growth_8440.test.ts: time grows with the text (8.4.41)', () => {
  T('form 1', () => { expectGrowth(f => '('.repeat(Math.max(8, Math.round(200_000 * f))) + 'ls', bashStep, 'form 1') })
  T('form 2', () => { expectGrowth(f => 'name: a\n' + ' '.repeat(Math.round(1_000_000 * f)) + 'b', redactSafe, 'form 2') })
  T('form 3', () => { expectGrowth(f => '-' + ' '.repeat(Math.round(1_000_000 * f)) + '!', redactSafe, 'form 3') })
  T('form 4', () => { expectGrowth(f => "define('" + 'KEY'.repeat(Math.round(300_000 * f)), redactSafe, 'form 4') })
  T('form 5, against a control of the same size', () => {
    const mk = (line: string) => line.repeat(Math.ceil(40_000 / line.length)).slice(0, 40_000)
    const form = mk('auth: a()' + ' '.repeat(185) + 'x\n'), control = mk('auth: a' + ' '.repeat(185) + 'x\n')
    for (let i = 0; i < 3; i++) { redactSafe(form); redactSafe(control) }  // warm both before measuring
    const r = medianCpu(() => redactSafe(form), 7) / Math.max(medianCpu(() => redactSafe(control), 7), 0.5)
    console.log(`form 5: ratio to the control ${r.toFixed(2)}`)
    expect(r <= 5).toBe(true)
  })
})
