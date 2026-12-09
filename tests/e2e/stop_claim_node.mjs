// Mod side of tests/e2e/test_s3_stop_handover.py / test_s3_claim_race.py: the claim the mod's classic.Stop /
// classic.SubagentStop takes, with the SAME lib/state.ts acquireStop the mod calls, on node:fs instead of $.fs + ln/mv/rm.
// stdin {"dir": "<session dir>", "event": {...}, "now": <epoch s>, "start": <epoch s to wait for>|null, "id_only": bool};
// stdout {"key", "id", "file", "own"}.
import { readFileSync, writeFileSync, linkSync, unlinkSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { acquireStop, stopClaimFile, stopClaimId, stopClaimKey } from '../../plugins/ace/mod/lib/state.ts'

const job = JSON.parse(readFileSync(0, 'utf8'))
const key = stopClaimKey(job.event), id = stopClaimId(job.event)
if (job.id_only) { process.stdout.write(JSON.stringify({ key, id, file: stopClaimFile(job.event) })); process.exit(0) }
const fs = {
  read: async p => { try { return readFileSync(p, 'utf8') } catch { return undefined } },
  link: async (text, p) => {
    const tmp = `${p}.tmp-${randomUUID()}`
    try { mkdirSync(job.dir, { recursive: true }); writeFileSync(tmp, text) } catch { return 'error' }
    try { linkSync(tmp, p); return 'ok' } catch (e) { return e.code === 'EEXIST' ? 'exists' : 'error' } finally { try { unlinkSync(tmp) } catch {} }
  },
  write: async (text, p) => { writeFileSync(p, text) },
  remove: async p => { try { unlinkSync(p) } catch {} },
}
if (job.start) while (Date.now() / 1000 < job.start) {}  // the race barrier: both claimants start together
const own = await acquireStop(fs, `${job.dir}/${stopClaimFile(job.event)}`, job.event, job.now ?? Date.now() / 1000, 'mod')
process.stdout.write(JSON.stringify({ key, id, own }))
