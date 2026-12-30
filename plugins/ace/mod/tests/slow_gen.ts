// Seeded inputs for the old-against-new tests of the linear rewrites (linear_*.test.ts): mulberry32, so a failure names its seed and index.
export function rng(seed: number) { return () => { seed |= 0; seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
// whitespace of every kind (\s in JS, line terminators among them) and look-alikes that are NOT \s (NEL, U+180E, zero-width space)
export const SPACES = [' ', '  ', '\t', '\n', '\r', '\r\n', '\v', '\f', '\u00a0', '\u2028', '\u2029', '\u3000', '\ufeff', '\u2003', '\u0085', '\u180e', '\u200b']
export const MISC = ['', 'a', 'Z', '0', '9', '\u00e9', '\u0130', '\u212a', '\u017f', '\u00df', '\ud83d\ude00', '\ud800', '<', '>', '/', '[', ']', '(', ')', '`', "'", '"', '.', ':', ',', ';', '-', '_', '\\']
// '' and every piece alone, then n random concatenations of up to maxParts pieces
export function strings(seed: number, n: number, pieces: string[], maxParts = 14): string[] {
  const r = rng(seed), out = ['', ...pieces]
  for (let i = 0; i < n; i++) {
    let s = ''
    const k = 1 + Math.floor(r() * maxParts)
    for (let j = 0; j < k; j++) s += pieces[Math.floor(r() * pieces.length)]
    out.push(s)
  }
  return out
}
// the inputs on which old(x) !== new(x) (JSON of both outputs), at most 5
export function differ<T>(inputs: string[], old: (s: string) => T, now: (s: string) => T): string[] {
  const bad: string[] = []
  for (const s of inputs) {
    const a = JSON.stringify(old(s)), b = JSON.stringify(now(s))
    if (a !== b && bad.length < 5) bad.push(`${JSON.stringify(s)}: old ${a} new ${b}`)
  }
  return bad
}
// EVERY concatenation of 0..maxLen pieces (pieces^0 + ... + pieces^maxLen strings): the small exhaustive half of an old-against-new test
export function allStrings(pieces: string[], maxLen: number): string[] {
  let level = [''], out = ['']
  for (let n = 1; n <= maxLen; n++) {
    const next: string[] = []
    for (const s of level) for (const p of pieces) next.push(s + p)
    out = out.concat(next); level = next
  }
  return out
}
