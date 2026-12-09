// Mod side of tests/e2e/test_s3_stop_handover.py / test_s3_claim_race.py: the claim the mod's classic.Stop /
// classic.SubagentStop takes, with the SAME lib/state.ts acquireStop the mod calls, on node:fs instead of $.fs + ln/mv/rm.
// stdin {"dir": "<session dir>", "event": {...}, "now": <epoch s>, "start": <epoch s to wait for>|null, "id_only": bool}
// or {"rounds": [{"dir", "event", "start"}, ...]} -> {"owns": [...]};
// stdout {"key", "id", "own"} (id_only: {"key", "id", "prefix"}).
import { readFileSync, readdirSync, writeFileSync, linkSync, unlinkSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { acquireStop, stopClaimPrefix, stopClaimId, stopClaimKey } from '../../plugins/ace/mod/lib/state.ts'

const job = JSON.parse(readFileSync(0, 'utf8'))
const key = stopClaimKey(job.event), id = stopClaimId(job.event)
if (job.id_only) { process.stdout.write(JSON.stringify({ key, id, prefix: stopClaimPrefix(job.event) })); process.exit(0) }
const fsFor = (dir) => ({
  read: async p => { try { return readFileSync(p, 'utf8') } catch { return undefined } },
  list: async d => { try { return readdirSync(d) } catch { return [] } },
  link: async (text, p) => {
    const tmp = `${p}.tmp-${randomUUID()}`
    try { mkdirSync(dir, { recursive: true }); writeFileSync(tmp, text) } catch { return 'error' }
    try { linkSync(tmp, p); return 'ok' } catch (e) { return e.code === 'EEXIST' ? 'exists' : 'error' } finally { try { unlinkSync(tmp) } catch {} }
  },
  write: async (text, p) => { writeFileSync(p, text) },
  remove: async p => { try { unlinkSync(p) } catch {} },
})
const claim = (j) => acquireStop(fsFor(j.dir), j.dir, j.event, j.now ?? Date.now() / 1000, 'mod')
if (job.rounds) {  // many rounds in one process: each waits for its own start time (the other claimant's schedule is the same)
  const owns = []
  for (const r of job.rounds) { while (Date.now() / 1000 < r.start) {} owns.push(await claim(r)) }
  process.stdout.write(JSON.stringify({ owns })); process.exit(0)
}
if (job.start) while (Date.now() / 1000 < job.start) {}  // the race barrier: both claimants start together
const own = await claim(job)
process.stdout.write(JSON.stringify({ key, id, own }))
