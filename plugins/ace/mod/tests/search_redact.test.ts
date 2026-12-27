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
import { subagentSearchText } from '../lib/search_text.ts'
// the sub-agent's search text as the plugin sends it (form dense; the helpers' spawn passes description 'x')
const dense = (prompt: string) => redact(subagentSearchText(prompt, 'x'))
import { CWD, HUMAN, PDIR, PRJ, PROOT, ROOT, SDIR, done, host, spawn, submit } from './helpers.ts'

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
const shiftQueries = (h: any): string[] => h.searches().filter((s: any) => !s.argv.includes('--pin-session')).map((s: any) => s.stdin)
test('domain shift: a file name holding a secret-looking token is not sent in the query', async ($, on) => {
  const h = host(on, { files: DOMAINS })
  await $.tool.call({ tool: 'Read', file_path: `/proj/ace-cli/notes ${TOKEN}.md` } as any)  // a word beside the token: still searched
  const q = shiftQueries(h)
  expect(q.length).toBe(1)
  expect([q[0]!.includes(TOKEN), q[0]!.includes('[redacted'), q[0]!.startsWith('notes')]).toEqual([false, true, true])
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
// the description is the dense text's head: the secret-bearing brief is passed as the description too, so the secret surely reaches the text built
// (a token-free brief contributes no sentence) and the marker proves it was redacted, not dropped
test('subagent spawn: the query sent (ace-cli stdin) holds no secret and no personal datum', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, SUB, { description: SUB })
  const q = h.searches()[0]!.stdin as string
  expect([clean(q), q.includes('[redacted')]).toEqual([true, true])
})
test('subagent spawn: the engine stdin query too', async ($, on) => {
  let got: any
  host(on, { files: { [`${PROOT}/engine/search.js`]: '' }, engine: (stdin) => { got = JSON.parse(stdin!); return { stdout: S8 } } })
  await spawn($, SUB)
  expect(clean(got.query)).toBe(true)
})
test('subagent spawn: a normal prompt is sent as its dense text, byte-identically (lib/search_text.ts)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, SUB_NORMAL)
  expect(h.searches()[0]!.stdin).toBe(subagentSearchText(SUB_NORMAL, 'x'))
})
test('subagent spawn: the reuse cache key is built from the redacted query (no raw text in the key input)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, SUB)
  const dir = `${ROOT}/cache/search/`
  expect(h.files.has(`${dir}${reuseKey('org_t', PRJ, 'subagent', dense(SUB))}.json`)).toBe(true)  // the key follows the redacted text sent
  expect(h.files.has(`${dir}${reuseKey('org_t', PRJ, 'subagent', subagentQuery(SUB))}.json`)).toBe(false)
})
for (const engine of [false, true])
  test(`late inject (resumed run, first tool call): the query sent ${engine ? '(engine stdin)' : '(ace-cli stdin)'} is redacted`, async ($, on) => {
    const got: any[] = []
    const h = host(on, engine ? { files: { [`${PROOT}/engine/search.js`]: '' }, engine: (stdin) => { got.push(JSON.parse(stdin!).query); return { stdout: S8 } } }
      : { search: () => ({ stdout: S8 }) })
    await spawn($, SUB, { resume: { agentId: 'agent-9' }, description: SUB })   // no state: anchored, the search waits for its first tool call; the description (dense head) carries the secret too
    expect(engine ? got.length : h.searches().length).toBe(0)
    await $.tool.call({ tool: 'Write', file_path: '/proj/z.py', content: 'z', agentId: 'agent-9' } as any)
    const q = engine ? got[0] : h.searches()[0]!.stdin
    expect([q === undefined, clean(q), String(q).includes('[redacted')]).toEqual([false, true, true])
  })
test('late inject: a normal prompt is sent as its dense text, byte-identically (lib/search_text.ts)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, SUB_NORMAL, { resume: { agentId: 'agent-9' } })
  await $.tool.call({ tool: 'Write', file_path: '/proj/z.py', content: 'z', agentId: 'agent-9' } as any)
  expect(h.searches()[0]!.stdin).toBe(subagentSearchText(SUB_NORMAL, 'x'))
})

// ---------- what is kept on disk: the relevance log rows and the task state ----------
test('relevance log: search_query is the redacted query sent and user_prompt is redacted (main and subagent)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, SECRET)
  await spawn($, SUB)
  const rows = h.rows().filter((x: any) => x.event === 'search')
  expect(rows.map((x: any) => x.hook)).toEqual(['UserPromptSubmit', 'SubagentStart'])
  const sent = h.searches().map((x: any) => x.stdin as string)
  expect(rows.map((x: any) => x.search_query)).toEqual(sent.map(q => q.slice(0, 100)))
  for (const x of rows) expect([clean(x.user_prompt), clean(x.search_query)]).toEqual([true, true])
})
test('relevance log: a normal prompt keeps user_prompt byte-identical', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, NORMAL)
  expect(h.rows().find((x: any) => x.event === 'search')!.user_prompt).toBe(NORMAL.slice(0, 200))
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
  return (await $.command.run({ command: 'ace-search', args: q, origin: { kind: "composer" } } as any)).text as string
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

// ---------- the log cuts first, then redacts (no 200k-char redaction to keep 200); a secret across the cut stays out ----------
test('relevance log: a token straddling the 200-char cut and a PEM block across it never reach user_prompt', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, 'x'.repeat(190) + ' ' + TOKEN + ' and more words after it')
  const pem = '-----BEGIN RSA PRIVATE KEY-----\n' + 'MIIEowIBAAKCAQEA7yQ2' + 'Zm9vYmFyYmF6cXV4'.repeat(60) + '\n-----END RSA PRIVATE KEY-----'
  await submit($, 'please check this key '.repeat(7) + pem + ' thanks')
  const rows = h.rows().filter((x: any) => x.event === 'search')
  expect(rows.length).toBe(2)
  expect(rows[0].user_prompt.includes('ghp_')).toBe(false)
  for (const x of rows) expect([x.user_prompt.includes('MIIEow'), x.user_prompt.includes('Zm9vYmFy'), x.search_query.includes('MIIEow')]).toEqual([false, false, false])
})

// ---------- the tool records on disk (mod-tools-*.json): hay and the file key are redacted ----------
test('tool records: no file under the session dir holds a raw token from a tool input or a path segment; ordinary hay unchanged', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Bash', command: `curl -H "Authorization: token ${TOKEN}" https://api.x.io` } as any)
  await $.tool.call({ tool: 'Edit', file_path: `/proj/keys/${TOKEN}/conf.py`, old_string: 'a', new_string: 'b' } as any)
  await $.tool.call({ tool: 'Bash', command: 'pytest -q tests/test_ledger.py' } as any)
  for (const [k, v] of h.files) if (k.startsWith(SDIR)) expect([k, v.includes(TOKEN) || v.includes(TOKEN.toLowerCase())]).toEqual([k, false])
  const recs = [...h.files].filter(([k]) => k.startsWith(`${SDIR}/mod-tools-main`)).flatMap(([, v]) => v.split('\n').filter(Boolean).map(l => JSON.parse(l)))
  expect(recs.some((r: any) => r.hay === 'pytest -q tests/test_ledger.py')).toBe(true)  // an ordinary command's hay is byte-identical (lowercased as before)
  expect(recs.some((r: any) => /^file:\/proj\/keys\/\[redacted[^\]]*\]\/conf\.py$/.test(r.key))).toBe(true)
  await done($, 'finished')
})

// ---------- a query that is only redaction markers is not searched and nothing is injected ----------
const skipped = (h: any, hook: string) => h.rows().filter((x: any) => x.event === 'search_skipped' && x.hook === hook).map((x: any) => x.reason)
test('a token-only prompt: no search, no injection, a search_skipped row (redacted_empty)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const r: any = await submit($, TOKEN)
  expect(h.searches().length).toBe(0)
  expect((r?.context ?? []).length).toBe(0)
  expect(skipped(h, 'UserPromptSubmit')).toEqual(['redacted_empty'])
})
test('a token plus real words still searches and the query keeps the words', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, `rotate ${TOKEN} in the deploy config`)
  const q = h.searches()[0]!.stdin as string
  expect([clean(q), q.includes('rotate'), q.includes('deploy config')]).toEqual([true, true, true])
})
test('a hashed file name (chunk-<hash>.js): the shift query is only a marker, no search, no block', async ($, on) => {
  const h = host(on, { files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'chunk-loading': 2 }) } })
  const r: any = await $.tool.call({ tool: 'Read', file_path: '/proj/dist/chunk-5F3K9QZPLM2WXRTV8YBN.js' } as any)
  expect(h.searches().filter((x: any) => !x.argv.includes('--pin-session')).length).toBe(0)
  expect((r?.context ?? []).some((c: string) => c.includes('<ace-patterns-domain-shift'))).toBe(false)
})
test('a token-only subagent prompt: no search, nothing appended, search_skipped (redacted_empty)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const r: any = await spawn($, TOKEN)
  expect([h.searches().length, r.seenPrompt]).toEqual([0, TOKEN])
  expect(skipped(h, 'SubagentStart')).toEqual(['redacted_empty'])
})
test('a token-only resumed run: no late search at its first tool call', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, TOKEN, { resume: { agentId: 'agent-9' } })
  const r: any = await $.tool.call({ tool: 'Write', file_path: '/proj/z.py', content: 'z', agentId: 'agent-9' } as any)
  expect(h.searches().length).toBe(0)
  expect((r?.context ?? []).length).toBe(0)
})

// ---------- the skip checks read the RAW text ----------
test('workflow placeholder check compares the RAW prompt: a secret-bearing prompt run as sent is no placeholder', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const p = `review the ${TOKEN} handling in the auth module please`
  await spawn($, p, { workflow: { runId: 'wf_r', agentIndex: 1 } })
  await $.turn.start({ text: p, turnId: 'w1', agentId: 'agent-1' } as any)
  expect(h.rows().some((x: any) => x.event === 'workflow_placeholder')).toBe(false)
  expect(h.state('agent-1')!.pattern_ids.length > 0).toBe(true)  // the spawn's credit is kept
})

// ---------- review 3: the marker-only skip applies only when a redaction happened ----------
test('an emoji-only prompt (no redaction) is still searched as before', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const emoji = '🚀✨🎉🔥👍💯🙏🚀✨🎉🔥👍🚀'
  await submit($, emoji)
  expect(h.searches().length).toBe(1)
  expect(h.searches()[0]!.stdin).toBe(expandAbbreviations(emoji))
})
test('a file name that is only a token: no shift search is sent', async ($, on) => {
  const h = host(on, { files: DOMAINS })
  await $.tool.call({ tool: 'Read', file_path: `/proj/ace-cli/${TOKEN}.md` } as any)
  expect(shiftQueries(h)).toEqual([])
})

// ---------- review 2: the haystack is cut (4000) before it is redacted; a PEM block across that cut stays out ----------
test('tool records: a PEM block straddling the 4000-char haystack cut never reaches the stored hay', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  const pem = '-----BEGIN RSA PRIVATE KEY-----\n' + 'MIIEowIBAAKCAQEA7yQ2' + 'Zm9vYmFyYmF6cXV4'.repeat(80) + '\n-----END RSA PRIVATE KEY-----'
  await $.tool.call({ tool: 'Bash', command: 'echo ' + 'y'.repeat(3950) + ' ' + pem } as any)  // BEGIN at ~3956, END past 4000
  const recs = [...h.files].filter(([k]) => k.startsWith(`${SDIR}/mod-tools-main`)).flatMap(([, v]) => v.split('\n').filter(Boolean).map(l => JSON.parse(l)))
  const bash = recs.find((r: any) => r.tool === 'Bash')!
  expect(typeof bash.hay).toBe('string')
  expect([bash.hay.includes('miieow'), bash.hay.includes('zm9vymfy')]).toEqual([false, false])
})
