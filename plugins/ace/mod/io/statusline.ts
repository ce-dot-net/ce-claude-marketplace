// The installed statusline copy (~/.claude/ace_statusline.sh, put there by /ace:ace-statusline-setup) is a user copy of scripts/ace_statusline.sh. At session
// start it is brought current after a plugin update, but ONLY when it is a copy the plugin itself shipped earlier (its sha256 is in
// lib/statusline_hashes.ts): a copy the user edited is left alone (one `statusline_user_modified` log row), a missing one is never created (installing is
// the setup command's job), an identical one only gets its mode repaired. The replacement is a temp file in the same dir, chmod 755, then an atomic rename.
// The port of what the deleted ace_install_cli.py did (8.4.12: it had no mod twin and went missing; it replaced any differing copy). Never throws.
import { run } from './fs'
import { nowIso, relLog } from './log'
import { SHIPPED_STATUSLINE_SHA256 } from '../lib/statusline_hashes'
import { sha256Hex } from '../lib/cohort'
import type { Sess } from './state'

export async function syncStatusline($: any, s: Sess) {
  try {
    const home = await $.env.get('HOME')
    if (!home) return
    const dst = `${home}/.claude/ace_statusline.sh`
    const have = await $.fs.read(dst).catch(() => undefined)
    if (have === undefined) return  // not installed: never created here
    const src = await $.fs.read(`${$.plugin.root}/scripts/ace_statusline.sh`).catch(() => undefined)
    if (src === undefined) return
    if (have === src) { await run($, ['chmod', '755', dst]); return }  // identical: only the mode is repaired
    if (!SHIPPED_STATUSLINE_SHA256.includes(sha256Hex(have))) {
      await relLog($, s, { timestamp: await nowIso($), event: 'statusline_user_modified', session_id: s.sessionId, source: 'mod' }).catch(() => undefined)
      return
    }
    const tmp = `${dst}.ace-tmp`
    await $.fs.write(tmp, src)
    const ch = await run($, ['chmod', '755', tmp])
    if (ch?.exitCode === 0) await run($, ['mv', '-f', tmp, dst])
    else await run($, ['rm', '-f', tmp])
  } catch { /* the statusline keeps its old copy */ }
}
