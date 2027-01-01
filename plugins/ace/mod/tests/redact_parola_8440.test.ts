// 8.4.40: parola (Italian for password) is a secret word of the shared key word list (lib/redact_key_words.ts), like its siblings segreto, senha
// and parolă: its value goes in every key form, and a value glued to it in the name before '=' or ':' goes too (the 8.4.39 label rule). Ordinary
// words (parolaccia, parole), its other names and prose without a separator stay readable. Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactSafe } from '../lib/redact.ts'
import { cleanName, cleanText } from '../lib/clean.ts'

type F = (s: string) => string
const TEXT: [string, F][] = [['redact', redact], ['redactSafe', redactSafe], ['cleanText', s => cleanText(s)?.text ?? String(cleanText(s))]]
const ALL: [string, F][] = [...TEXT, ['cleanName', cleanName]]
const out = (f: F, s: string) => { const o = f(s) as any; return typeof o === 'string' ? o : JSON.stringify(o) }

const V = 'Zq9xK7wP', H = 'Hunter2xyz'
// [text, the value, what stays readable (not checked for cleanName, which may take a labelled path part whole), the functions]
const HIDE: [string, string, string[], [string, F][]][] = [
  [`parola=${V}`, V, ['parola='], ALL],
  [`PAROLA: ${V}`, V, ['PAROLA:'], ALL],
  [`db_parola=${V}`, V, ['db_parola='], ALL],
  [`parola: ${V}`, V, ['parola:'], ALL],
  [`{"parola": "${V}"}`, V, ['"parola"'], ALL],
  [`--parola ${V}`, V, [], ALL],
  [`Paròla: ${V}`, V, ['Paròla:'], ALL],  // an ASCII entry matches its accented spellings
  [`parola: casa`, 'casa', ['parola:'], ALL],  // after a secret word any value goes, as after password
  [`${H}.parola="keys/token"`, H, ['.parola='], ALL],  // the glued value before the label word (as '<v>.password=')
  [`la parola è ${V}`, V, ['la parola è '], TEXT],  // a value of the secret shape told in the same sentence (as 'mi contraseña es <v>')
]
test('parola hides its value in every key form (redact, redactSafe, cleanText, cleanName)', () => {
  const bad: string[] = []
  for (const [t, v, keep, fs] of HIDE) for (const [n, f] of fs) {
    const o = out(f, t)
    if (o.includes(v) || o.includes(v.slice(0, 4)) || o.includes(v.slice(-4))) bad.push(`${n} shows the value: ${JSON.stringify(t)} => ${JSON.stringify(o)}`)
    if (n !== 'cleanName') for (const k of keep) if (!o.includes(k)) bad.push(`${n} lost ${JSON.stringify(k)}: ${JSON.stringify(t)} => ${JSON.stringify(o)}`)
  }
  expect(bad).toEqual([])
})

// the same forms give the same output as for the siblings senha and segreto (the word swapped): parola is no special case
const FORMS: ((w: string) => string)[] = [w => `${w}=${V}`, w => `${w.toUpperCase()}: ${V}`, w => `db_${w}=${V}`, w => `{"${w}": "${V}"}`, w => `--${w} ${V}`,
  w => `${H}.${w}="keys/token"`, w => `${w}_count: 5`, w => `la ${w} è ${V}`, w => `${w}: casa`, w => `${w}_${V}=x`]
test('parola behaves as its siblings senha and segreto', () => {
  const bad: string[] = []
  for (const sib of ['senha', 'segreto']) for (const form of FORMS) for (const [n, f] of ALL) {
    const want = out(f, form(sib)).split(sib).join('parola').split(sib.toUpperCase()).join('PAROLA'), got = out(f, form('parola'))
    if (got !== want) bad.push(`${n} ${JSON.stringify(form('parola'))} => ${JSON.stringify(got)}, ${sib} gives ${JSON.stringify(want)}`)
  }
  expect(bad).toEqual([])
})

// ordinary words and prose without a separator: unchanged
const PROSE = new Set(['la parola chiave è importante', 'Parola chiave: redazione', 'la parola grazie'])
const KEEP = [`parolaccia: ${V}`, `parole: ${V}`, 'la parola chiave è importante', 'Parola chiave: redazione', 'la parola grazie', 'una parolaccia', `parolacce: ${V}`]
test('parolaccia, parole and prose without a separator stay readable', () => {
  const bad: string[] = []
  // prose (a blank inside) is checked in the text functions only: cleanName is for names, and on a whole sentence it treats the words around
  // parola as parts of a labelled name, exactly as around senha ('la senha grazie' -> '[redacted] senha [redacted]')
  for (const t of KEEP) for (const [n, f] of PROSE.has(t) ? TEXT : ALL) { const o = out(f, t); if (o !== t) bad.push(`${n} ${JSON.stringify(t)} => ${JSON.stringify(o)}`) }
  expect(bad).toEqual([])
})
// a name that holds parola keeps its name, as token_count does (what follows the separator is the secret word's: as after senha_count)
test('parola_count keeps its name', () => {
  for (const [n, f] of TEXT) expect([n, out(f, 'parola_count: 5').startsWith('parola_count: ')]).toEqual([n, true])
})
