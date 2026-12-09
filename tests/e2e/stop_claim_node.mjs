// Mod side of tests/e2e/test_s3_stop_handover.py: the claim the mod's classic.Stop / classic.SubagentStop makes, with the
// SAME lib/state.ts the mod imports. stdin {"event": {...}, "raw": "<claim file text>"|null, "now": <epoch s>};
// stdout {"key", "own", "write"} (write = the text the mod writes to stop-claim-<key>.json, null = nothing).
import { readFileSync } from 'node:fs'
import { stopClaim, stopClaimKey } from '../../plugins/ace/mod/lib/state.ts'

const job = JSON.parse(readFileSync(0, 'utf8'))
process.stdout.write(JSON.stringify({ key: stopClaimKey(job.event), ...stopClaim(job.raw, job.event, job.now) }))
