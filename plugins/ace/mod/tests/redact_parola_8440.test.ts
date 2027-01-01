// 8.4.40 repair: parola is NOT a key word. In Italian it means "word" first ('In una parola: ...', 'parola = parole[0]'), so Italian prose and code
// that use it stay as they are; parola chiave (keyword) and parola d'ordine are not listed either. Its siblings segreto and parolă stay key words.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactSafe } from '../lib/redact.ts'
import { cleanText } from '../lib/clean.ts'

const TEXT: [string, (s: string) => string][] = [['redact', redact], ['redactSafe', redactSafe], ['cleanText', s => { const o = cleanText(s) as any; return typeof o === 'string' ? o : String(o?.text ?? o) }]]
const KEEP = [
  'In una parola: funziona.',
  'In una parola: fantastico.\nIl resto del testo resta qui.\nE anche questo.',
  'Una sola parola: grazie!',
  'Ultima parola: il progetto parte lunedì.',
  'parola = parole[0]',
  'parola = input("x")',
  'def conta(parola: str) -> int:\n    return len(parola)',
  'parola == "casa"',
  'let parola = "casa"',
  'La parola del giorno: serendipità',
  'Parola chiave: redazione',
  'parola chiave = valore',
  "la parola d'ordine è semplice",
  'la parola chiave è importante',
  'parola: casa',
]
test('parola is an ordinary word: Italian prose and code stay', () => {
  const bad: string[] = []
  for (const t of KEEP) for (const [n, f] of TEXT) { const o = f(t); if (o !== t) bad.push(`${n}: ${JSON.stringify(t)} => ${JSON.stringify(o)}`) }
  expect(bad).toEqual([])
})
test('the siblings segreto and parolă still hide their value', () => {
  const V = ['Zq9x', 'K7wP'].join('')
  for (const t of [`segreto: ${V}`, `parolă: ${V}`]) for (const [n, f] of TEXT) expect([n, f(t).includes(V)]).toEqual([n, false])
})
