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
const now = () => performance.now()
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
function jitter(run: () => unknown): number {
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
export function expectLinear<T>(make: (frac: number) => T, run: (x: T) => unknown, label = '', { limit = 1.25, attempts = 8, floorMs = 40, maxFactor = 100 } = {}) {
  const inputs = FRACS.map(make)
  if (calMin === Infinity) contention()  // the first call sets the idle reference
  run(inputs[1])  // warm-up (JIT / regex compile)
  let t0w = now(); run(inputs[inputs.length - 1]); const tFull = now() - t0w
  const noiseFull = jitter(() => run(inputs[0])) / FRACS[0]  // measured jitter, scaled to the full size
  // a full-size run within a few jitters is below what can be measured, and (< floorMs / 4) no complexity problem: a regression costs seconds
  if (tFull < Math.min(4 * noiseFull, floorMs / 4)) return
  const best = FRACS.map(() => Infinity)
  const full = inputs[inputs.length - 1]
  const refs = typeof full === 'string' ? FRACS.map((_, i) => BENIGN.repeat(Math.ceil((inputs[i] as unknown as string).length / BENIGN.length)).slice(0, (inputs[i] as unknown as string).length) as unknown as T) : null
  const refBest = FRACS.map(() => Infinity)
  const reps = (t: number, f: number) => Math.min(5000, Math.max(Math.round(1 / f), Math.ceil(MIN_TOTAL / Math.max(t * f, 0.05))))
  const refReps = refs ? refs.map((r, i) => { const t0 = now(); run(r); return reps(now() - t0, 1) }) : []
  let slope = NaN, factor = 0
  for (let a = 0; a < attempts; a++) {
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
  if (best[best.length - 1] / contention() < floorMs) return  // slow only because the host is oversubscribed: cheap in CPU terms
  throw new Error(`not linear${label ? ` (${label})` : ''}: slope ${slope.toFixed(2)} (limit ${limit}; linear ~1, quadratic 2), x${factor.toFixed(0)} the benign cost (limit ${maxFactor}), per-run ms at 1/8..1: ${best.map(t => t.toFixed(1)).join(' / ')}`)
}

/** Prefix of a hostile string at `frac` of its length. */
export const prefix = (s: string) => (frac: number) => s.slice(0, Math.floor(s.length * frac))

/** Wall time of the least-disturbed run: for a bound on ONE operation, take the min of `reps` runs (a preemption spike is not repeatable). */
export function bestMs(run: () => unknown, reps = 5): number {
  let best = Infinity
  for (let i = 0; i < reps; i++) { const t0 = now(); run(); best = Math.min(best, now() - t0) }
  return best
}

/** Growth RATIO time(4n)/time(n): linear gives ~4, a quadratic share pushes it up (a mild n^2/64 scan reads ~7 at n = 1M). One run per size, the min
 *  of several (noise only adds time), instead of the equal-work fit of expectLinear: the full size n stays the big one (the quadratic share grows with
 *  n, so a mild scan is only visible at 1M), but a call costs ~a dozen runs of n. Only the two large sizes are judged (n/4 and n; the n/4 base is ~50 ms at
 *  1M, so one preemption cannot fake a ratio; an n/16 base of ~3 ms did, in a loaded full-suite run). Fails when the ratio exceeds `limit` x 4 in all
 *  `attempts` AND the full run is slow in CPU-equivalent terms (as in expectLinear). */
export function expectGrowth<T>(make: (frac: number) => T, run: (x: T) => unknown, label = '', { limit = 1.5, floorMs = 40 } = {}) {
  const small = make(1 / 4), full = make(1)
  if (calMin === Infinity) contention()
  run(small)  // warm-up
  const t0 = now(); run(full); const tFull = now() - t0
  if (tFull < floorMs / 4) return
  // alternating small / full runs (both see the same load window), the min of each only falls: stop at the first round whose ratio is good (>= 4 rounds),
  // else keep sampling until a time budget of 1.5 s + 10 full runs is spent
  const deadline = now() + 1500 + 10 * tFull
  let bs = Infinity, bf = Infinity, r = NaN
  for (let n = 1; ; n++) {
    let t = now(); run(small); bs = Math.min(bs, now() - t)
    t = now(); run(full); bf = Math.min(bf, now() - t)
    r = bf / bs
    if (n >= 4 && (r <= 4 * limit || bf < floorMs)) return
    if (now() > deadline) break
  }
  if (bf / contention() < floorMs) return
  throw new Error(`not linear${label ? ` (${label})` : ''}: time(4n)/time(n) = ${r.toFixed(2)} (limit ${(4 * limit).toFixed(1)}; linear ~4, quadratic ~16), ms at n/4, n: ${bs.toFixed(1)} / ${bf.toFixed(1)}`)
}
