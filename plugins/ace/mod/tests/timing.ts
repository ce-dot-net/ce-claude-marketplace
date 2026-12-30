// THE MEASURE (checked 2026-12-30 on Claude Code 2.1.358's test kit): this file reads the WALL clock (performance.now), because nothing else exists here:
//  - processor time: the kit's sandbox has no `process` and no `Bun` (both undefined), `performance` has `now` only, Temporal.Now is the wall clock, and a
//    test file may import only its own files and "claude-code" (`import 'node:process'` is refused: "a hooks module imports its own files by relative path");
//  - counted work: the functions judged here (redact, parseDeclaration, humanPart ...) are regex-driven; the units a regex visits cannot be counted from outside
//    and the product carries no counters (none are added for tests).
// So no absolute time is ever asserted: only the SHAPE of the cost over sizes (fitted exponent, 4x-size ratio), on per-size minima. A caller that CAN count its
// work passes a counter as the `now` option (the injected clock): the helpers then judge counted work and read no clock at all. timing.test.ts proves the
// helpers on such injected clocks (linear passes, quadratic fails near slope 2, a jumping wall clock over linear work passes).
// Load-proof complexity assertions. A wall-clock bound ("< 2 s") flakes on a loaded host and says nothing about complexity.
// The mod sandbox has only the wall clock (no process.cpuUsage), so the assertion is made independent of the load instead:
//  - the cost is measured at 4 input sizes (1/8, 1/4, 1/2, 1 of full) and the EXPONENT is fitted: the least-squares slope of
//    log(time) over log(size). Linear (also n log n) gives ~1.0-1.1, quadratic 2. A small quadratic share (n^2/8) shows as a
//    rising slope even while the absolute full/small ratio is still far below the quadratic one;
//  - each size is timed with at least equal total work (a size at 1/k is run k times, one measurement, per-run time = total / k) and
//    at least MIN_TOTAL ms in all: a measurement shorter than a scheduler quantum can slip through a loaded host untouched while a long
//    one cannot, which would fake a slope; equally long measurements are hit alike and cancel;
//  - the minimum per size over up to 6 attempts (noise only adds time), after a warm-up; it stops at the first pass;
//  - a constant-factor blow-up (bounded backtracking: n x 65k steps, linear but 100x slower per char) has a fine slope, so a string
//    input is also compared with BENIGN text of the same length: the cost per char may exceed the benign one by `maxFactor` at most.
//    The benign run is INTERLEAVED with the hostile one at every size step of every attempt (same time window, equally long
//    measurement), so a load that comes and goes hits both alike; it is not measured once up front;
//  - the noise floor is MEASURED, not a fixed number of ms: the smallest size is run 7 times and median - min is the jitter of this
//    host right now (scaled to full size). It floors the benign denominator (a benign run below the jitter is not a baseline) and
//    decides what is too cheap to matter;
//  - it fails only when the slope or the factor is bad AND the full-size run is slow in absolute terms (floorMs). On a host that is
//    oversubscribed 10-30x wall time is far above CPU time, so before failing the floor is judged in CPU-equivalent terms: the
//    contention is estimated with a fixed busy-loop kernel (slowest-now / fastest-ever in this process) and the run time divided by it.
const FRACS = [1 / 8, 1 / 4, 1 / 2, 1]
const realNow = () => performance.now()
const now = realNow
const MIN_TOTAL = 30  // ms per measurement (was 200: 4 sizes x 2 (hostile + benign) x 200 ms made every call cost >= 1.6 s whatever the input; the min over up to 8 attempts, not the length of one, absorbs the noise)
let calMin = Infinity
const spin = () => { let x = 123456789; for (let i = 0; i < 4_000_000; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5 } return x }
/** wall time of the fixed kernel (best of 5, ~40 ms each) relative to the fastest ever seen in this process: ~1 idle, 10+ when oversubscribed */
function contention(): number {
  let b = Infinity
  for (let i = 0; i < 5; i++) { const t0 = now(); spin(); b = Math.min(b, now() - t0) }
  calMin = Math.min(calMin, b)
  return b / calMin
}
const BENIGN = 'The quick brown fox jumps over the lazy dog and walks home. total = sum(items) // ok\n'

/** Per-run jitter in ms of `run(x)`: median - min of 7 repeats (preemption only adds time), at least 0.01. */
function jitter(run: () => unknown, now: () => number): number {
  const ts: number[] = []
  for (let i = 0; i < 7; i++) { const t0 = now(); run(); ts.push(now() - t0) }
  ts.sort((a, b) => a - b)
  return Math.max(ts[3] - ts[0], 0.01)
}

/** cost per size relative to the benign one; the denominator never drops below the measured jitter */
export const blowup = (hostile: number, benign: number, noise: number) => hostile / Math.max(benign, noise)

export function fitSlope(xs: number[], ts: number[]): number {
  const lx = xs.map(Math.log), ly = ts.map(t => Math.log(Math.max(t, 0.01)))
  const mx = lx.reduce((a, b) => a + b) / lx.length, my = ly.reduce((a, b) => a + b) / ly.length
  return lx.reduce((s, x, i) => s + (x - mx) * (ly[i] - my), 0) / lx.reduce((s, x) => s + (x - mx) ** 2, 0)
}

/** make(frac) builds the input at `frac` of full size. Fails when the fitted exponent exceeds `limit`. */
export function expectLinear<T>(make: (frac: number) => T, run: (x: T) => unknown, label = '', { limit = 1.25, attempts = 8, floorMs = 40, maxFactor = 100, budgetMs = 0, now: clock = now } = {}) {
  const now = clock, custom = clock !== realNow  // `now`: injectable clock (a test model: run() advances it by a size-dependent cost), default performance.now
  const inputs = FRACS.map(make)
  if (!custom && calMin === Infinity) contention()  // the first call sets the idle reference
  run(inputs[1])  // warm-up (JIT / regex compile)
  let t0w = now(); run(inputs[inputs.length - 1]); const tFull = now() - t0w
  const noiseFull = jitter(() => run(inputs[0]), now) / FRACS[0]  // measured jitter, scaled to the full size
  // a full-size run within a few jitters is below what can be measured, and (< floorMs / 4) no complexity problem: a regression costs seconds
  if (tFull < Math.min(4 * noiseFull, floorMs / 4)) return
  const best = FRACS.map(() => Infinity)
  const full = inputs[inputs.length - 1]
  const refs = typeof full === 'string' ? FRACS.map((_, i) => BENIGN.repeat(Math.ceil((inputs[i] as unknown as string).length / BENIGN.length)).slice(0, (inputs[i] as unknown as string).length) as unknown as T) : null
  const refBest = FRACS.map(() => Infinity)
  const reps = (t: number, f: number) => Math.min(5000, Math.max(Math.round(1 / f), Math.ceil(MIN_TOTAL / Math.max(t * f, 0.05))))
  const refReps = refs ? refs.map((r, i) => { const t0 = now(); run(r); return reps(now() - t0, 1) }) : []
  let slope = NaN, factor = 0
  // a loaded host (1-min load 20-40) only ever ADDS time to a measurement, so the per-size minimum keeps falling with more samples: besides
  // `attempts` rounds, keep sampling until budgetMs is spent (a pass returns at once; a quiet host never gets here)
  const deadline = now() + budgetMs
  for (let a = 0; a < attempts || now() < deadline; a++) {
    FRACS.forEach((f, i) => {
      const n = reps(tFull, f), t0 = now()
      for (let j = 0; j < n; j++) run(inputs[i])
      best[i] = Math.min(best[i], (now() - t0) / n)
      if (refs) {  // benign at the same size right after, same window
        const m = refReps[i], t1 = now()
        for (let j = 0; j < m; j++) run(refs[i])
        refBest[i] = Math.min(refBest[i], (now() - t1) / m)
      }
    })
    const last = FRACS.length - 1
    if (refs) factor = blowup(best[last], refBest[last], noiseFull)
    slope = fitSlope(FRACS, best)
    // pass: linear exponent and no constant-factor blow-up, or too cheap to matter (a regression on these inputs costs seconds)
    if ((slope <= limit && factor <= maxFactor) || best[last] < floorMs) return
  }
  if (!custom && best[best.length - 1] / contention() < floorMs) return  // slow only because the host is oversubscribed: cheap in CPU terms
  // last word: the same input family on SHORT runs (expectGrowth: runs <= 3 ms keep their CPU cost as the minimum even at load 70, where the long runs above
  // read slope 1.3 / x2 for a linear function); only a function that is also superlinear there fails (ratio > 8 for 4x the size; quadratic reads 16)
  let short = ''
  try { expectGrowth(make, run, label, { limit: 2, floorMs: 0.05, budgetMs: 1500, now }); return } catch (e) { short = String((e as Error).message) }
  throw new Error(`not linear${label ? ` (${label})` : ''}: slope ${slope.toFixed(2)} (limit ${limit}; linear ~1, quadratic 2), x${factor.toFixed(0)} the benign cost (limit ${maxFactor}), per-run ms at 1/8..1: ${best.map(t => t.toFixed(1)).join(' / ')}; short-run check: ${short}`)
}

/** Prefix of a hostile string at `frac` of its length. */
export const prefix = (s: string) => (frac: number) => s.slice(0, Math.floor(s.length * frac))

/** Wall time of the least-disturbed run: for a bound on ONE operation, take the min of `reps` runs (a preemption spike is not repeatable). */
export function bestMs(run: () => unknown, reps = 5): number {
  let best = Infinity
  for (let i = 0; i < reps; i++) { const t0 = now(); run(); best = Math.min(best, now() - t0) }
  return best
}

/** Growth RATIO time(4m)/time(m), judged on SHORT runs. The sandbox has only the wall clock (no process.cpuUsage), and on a host at load 40 any run longer
 *  than a scheduler slice is stretched 4-14x (min of a 12 ms run: 54 ms; ratio 7-10 where 4.0 is true), no matter how often it is repeated; a run of
 *  <= ~3 ms is not, and its MINIMUM over many repeats (load only adds time) equals the CPU cost. So the top size m is the largest of n/16, n/32 ... n/512
 *  whose single run takes <= SHORT_MS, and m/4 is the base: linear gives ~4, quadratic 16 (a quadratic regression is just as visible at 2k-60k chars: the
 *  quadratic share of redact once cost seconds at 64k). A mild n^2/64 scan costs 16 ms at 32k chars against 1 ms linear, also seen. Judged on the two
 *  minima, stops at the first round (>= 3) whose ratio is <= 4 x limit, else keeps sampling for budgetMs; a top run below `floorMs` cannot be judged and passes. */
const SHORT_MS = 3
export function expectGrowth<T>(make: (frac: number) => T, run: (x: T) => unknown, label = '', { limit = 1.5, floorMs = 0.3, budgetMs = 2000, now = realNow } = {}) {
  let F = 1 / 16, full = make(F)
  run(make(F / 4))  // warm-up (JIT / regex compile)
  run(full)
  let tFull = Infinity
  for (;;) {  // shrink until one run of the top size is short (min of 3: a preempted run only looks longer)
    tFull = Infinity
    for (let i = 0; i < 3; i++) { const t = now(); run(full); tFull = Math.min(tFull, now() - t) }
    if (tFull <= SHORT_MS || F <= 1 / 512) break
    F /= 2; full = make(F)
  }
  // too fast to judge at this size: scale UP (doubling) until the top run is measurable; if even the full size is below the floor the check cannot
  // judge anything and says so LOUDLY (it used to pass silently, which is how a quadratic stub slipped through on a fast host)
  while (tFull < floorMs && F < 1) {
    F = Math.min(1, F * 2); full = make(F); tFull = Infinity
    for (let i = 0; i < 3; i++) { const t = now(); run(full); tFull = Math.min(tFull, now() - t) }
  }
  if (tFull < floorMs) throw new Error(`not measurable${label ? ` (${label})` : ''}: the full-size run takes ${tFull.toFixed(4)} ms, below the ${floorMs} ms floor; enlarge the input`)
  const small = make(F / 4)
  // performance.now() may be coarse (a 20 us run reads 0 or 0.1 ms), so one measurement is a block of `reps` runs of about >= 1 ms in all, averaged
  const block = (x: T, reps: number) => { const t = now(); for (let i = 0; i < reps; i++) run(x); return (now() - t) / reps }
  const repsF = Math.max(1, Math.ceil(1 / Math.max(tFull, 0.01))), repsS = repsF * 4
  const deadline = now() + budgetMs
  let bs = Infinity, bf = Infinity, r = NaN
  for (let n = 1; ; n++) {
    for (let k = 0; k < 4; k++) bs = Math.min(bs, block(small, repsS))
    for (let k = 0; k < 2; k++) bf = Math.min(bf, block(full, repsF))
    r = bf / Math.max(bs, 1e-4)
    if (n >= 3 && (r <= 4 * limit || bf < floorMs)) return
    if (n >= 3 && now() > deadline) break
  }
  throw new Error(`not linear${label ? ` (${label})` : ''}: time(4m)/time(m) = ${r.toFixed(2)} (limit ${(4 * limit).toFixed(1)}; linear ~4, quadratic ~16), ms at m/4, m (m = ${F} of full): ${bs.toFixed(3)} / ${bf.toFixed(3)}`)
}
