// ACE mod suite: every text sent as a search query is redacted, at all five search sites (main prompt, domain shift, subagent
// spawn, late inject of a resumed / placeholder run, the typed /ace-search query), and so is what the relevance log and the
// task state keep of the prompt (and the domain_shift row's file path).
// A text without a secret or a personal datum is sent byte-identically to before. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { basenameQuery, expandAbbreviations, subagentQuery } from '../lib/text.ts'
import { redact } from '../lib/redact.ts'
import { reuseKey } from '../lib/state.ts'
import { CWD, PDIR, PRJ, PROOT, ROOT, host, spawn, submit } from './helpers.ts'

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
  expect([q.includes(TOKEN), q.includes(MAIL), q.includes('[redacted')]).toEqual([false, false, true])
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

// ---------- the subagent spawn and the late inject ----------
const SUB = `review the login flow: token ${TOKEN} fails, ask ${MAIL}`
const SUB_NORMAL = 'review the domain shift python port for parity bugs'
const clean = (q: unknown) => !String(q).includes(TOKEN) && !String(q).includes(MAIL)
test('subagent spawn: the query sent (ace-cli stdin) holds no secret and no personal datum', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, SUB)
  const q = h.searches()[0]!.stdin as string
  expect([clean(q), q.includes('[redacted')]).toEqual([true, true])
})
test('subagent spawn: the engine stdin query too', async ($, on) => {
  let got: any
  host(on, { files: { [`${PROOT}/engine/search.js`]: '' }, engine: (stdin) => { got = JSON.parse(stdin!); return { stdout: S8 } } })
  await spawn($, SUB)
  expect(clean(got.query)).toBe(true)
})
test('subagent spawn: a normal prompt is sent byte-identically (subagentQuery)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, SUB_NORMAL)
  expect(h.searches()[0]!.stdin).toBe(subagentQuery(SUB_NORMAL))
})
test('subagent spawn: the reuse cache key is built from the redacted query (no raw text in the key input)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, SUB)
  const dir = `${ROOT}/cache/search/`
  expect(h.files.has(`${dir}${reuseKey(PRJ, 'subagent', redact(subagentQuery(SUB)))}.json`)).toBe(true)
  expect(h.files.has(`${dir}${reuseKey(PRJ, 'subagent', subagentQuery(SUB))}.json`)).toBe(false)
})
for (const engine of [false, true])
  test(`late inject (resumed run, first tool call): the query sent ${engine ? '(engine stdin)' : '(ace-cli stdin)'} is redacted`, async ($, on) => {
    const got: any[] = []
    const h = host(on, engine ? { files: { [`${PROOT}/engine/search.js`]: '' }, engine: (stdin) => { got.push(JSON.parse(stdin!).query); return { stdout: S8 } } }
      : { search: () => ({ stdout: S8 }) })
    await spawn($, SUB, { resume: { agentId: 'agent-9' } })   // no state: anchored, the search waits for its first tool call
    expect(engine ? got.length : h.searches().length).toBe(0)
    await $.tool.call({ tool: 'Write', file_path: '/proj/z.py', content: 'z', agentId: 'agent-9' } as any)
    const q = engine ? got[0] : h.searches()[0]!.stdin
    expect([q === undefined, clean(q), String(q).includes('[redacted')]).toEqual([false, true, true])
  })
test('late inject: a normal prompt is sent byte-identically (subagentQuery)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, SUB_NORMAL, { resume: { agentId: 'agent-9' } })
  await $.tool.call({ tool: 'Write', file_path: '/proj/z.py', content: 'z', agentId: 'agent-9' } as any)
  expect(h.searches()[0]!.stdin).toBe(subagentQuery(SUB_NORMAL))
})

// ---------- what is kept on disk: the relevance log rows and the task state ----------
test('relevance log: search_query is the redacted query sent and user_prompt is redacted (main and subagent); the state too', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, SECRET)
  await spawn($, SUB)
  const rows = h.rows().filter((x: any) => x.event === 'search')
  expect(rows.map((x: any) => x.hook)).toEqual(['UserPromptSubmit', 'SubagentStart'])
  const sent = h.searches().map((x: any) => x.stdin as string)
  expect(rows.map((x: any) => x.search_query)).toEqual(sent.map(q => q.slice(0, 100)))
  for (const x of rows) expect([clean(x.user_prompt), clean(x.search_query)]).toEqual([true, true])
  expect([clean(h.state()!.user_prompt), clean(h.state('agent-1')!.user_prompt)]).toEqual([true, true])
})
test('relevance log: a normal prompt keeps user_prompt byte-identical', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, NORMAL)
  expect(h.rows().find((x: any) => x.event === 'search')!.user_prompt).toBe(NORMAL.slice(0, 200))
})
test('relevance log: the domain_shift row carries no query text (only the domain and the file path)', async ($, on) => {
  const h = host(on, { files: DOMAINS })
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  const row = h.rows().find((x: any) => x.event === 'domain_shift')!
  expect(['search_query' in row, 'user_prompt' in row]).toEqual([false, false])
})

test('relevance log: the domain_shift row redacts a secret-looking path segment; a normal path is byte-identical', async ($, on) => {
  const h = host(on, { files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3, 'system-validation-and-testing': 2 }) } })
  await $.tool.call({ tool: 'Read', file_path: `/proj/ace-cli/${TOKEN}/notes.md` } as any)
  await $.tool.call({ tool: 'Read', file_path: '/proj/system-validation/b.md' } as any)
  const rows = h.rows().filter((x: any) => x.event === 'domain_shift')
  expect([rows[0].file_path.includes(TOKEN), rows[0].file_path.includes('[redacted')]).toEqual([false, true])
  expect(rows.length).toBe(2)
  expect(rows[1].file_path).toBe('/proj/system-validation/b.md')
})

// ---------- the typed /ace-search query ----------
const cmdSearch = async ($: any, q: string) => {
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  return (await $.command.run({ command: 'ace:ace-search', args: q })).text as string
}
test('/ace-search: a token and an e-mail in the typed query are not in the string sent', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await cmdSearch($, `why does ${TOKEN} fail for ${MAIL}`)
  const q = h.searches().at(-1).stdin as string
  expect([clean(q), q.includes('[redacted')]).toEqual([true, true])
})
test('/ace-search: a normal query is sent byte-identically', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await cmdSearch($, 'jq quoting in the statusline script')
  expect(h.searches().at(-1).stdin).toBe('jq quoting in the statusline script')
})
