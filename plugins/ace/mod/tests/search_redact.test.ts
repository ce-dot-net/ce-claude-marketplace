// ACE mod suite: the search queries are redacted. The main prompt's query: a secret or a personal datum never leaves in it; a
// prompt without either is sent byte-identically to before (expandAbbreviations(body)). The domain-shift query (the file's
// basename): a secret-looking token in the name is not sent; a normal name is sent as before. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { basenameQuery, expandAbbreviations } from '../lib/text.ts'
import { PDIR, PROOT, host, submit } from './helpers.ts'

const TOKEN = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'
const MAIL = 'jane.doe@acme-corp.de'
const SECRET = `fix the API login, the token ${TOKEN} fails and mail ${MAIL} about it`
const NORMAL = 'refactor the DB layer and the auth config of the repo please'

// ---------- the main prompt ----------
test('the main search query carries no secret and no personal datum (ace-cli stdin)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, SECRET)
  const q = h.searches()[0]!.stdin as string
  expect([q.includes(TOKEN), q.includes(MAIL), q.includes('[redacted')]).toEqual([false, false, true])
  expect(q.startsWith('fix the REST API login')).toBe(true)  // the abbreviations are still expanded
})
test('the engine path gets the same redacted query', async ($, on) => {
  let got: any
  host(on, { files: { [`${PROOT}/engine/search.js`]: '' }, engine: (stdin) => { got = JSON.parse(stdin!); return { stdout: S8 } } })
  await submit($, SECRET)
  expect([String(got.query).includes(TOKEN), String(got.query).includes(MAIL)]).toEqual([false, false])
})
test('a prompt without secrets is sent byte-identically to before', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, NORMAL)
  expect(h.searches()[0]!.stdin).toBe(expandAbbreviations(NORMAL))
})
test('machine-wrapper path: the wrapper is stripped and the inner text redacted', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, `<cross-session-message from="bridge:x" from-name="Peer">${SECRET}</cross-session-message>`, 'peer')
  const q = h.searches()[0]!.stdin as string
  expect([q.includes(TOKEN), q.includes(MAIL), /cross-session-message|from-name/.test(q)]).toEqual([false, false, false])
})

// ---------- the domain shift ----------
const DOMAINS = { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }
const shiftQueries = (h: any): string[] => h.searches().filter((s: any) => s.argv.includes('--top-k')).map((s: any) => s.stdin)
test('domain shift: a file name holding a secret-looking token is not sent in the query', async ($, on) => {
  const h = host(on, { files: DOMAINS })
  await $.tool.call({ tool: 'Read', file_path: `/proj/ace-cli/${TOKEN}.md` } as any)
  const q = shiftQueries(h)
  expect(q.length).toBe(1)
  expect([q[0]!.includes(TOKEN), q[0]!.includes('[redacted')]).toEqual([false, true])
})
test('domain shift: a normal file name is sent byte-identically (the basename query)', async ($, on) => {
  const h = host(on, { files: DOMAINS })
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  expect(shiftQueries(h)).toEqual([basenameQuery('/proj/ace-cli/notes.md')])
})
