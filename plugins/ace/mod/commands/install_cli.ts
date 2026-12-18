import { type Cmd, type Kit, confirm } from './kit'
import { cliRun } from '../io/cli'
import { installer } from '../io/installer'
export const installCli: Cmd = { name: 'install-cli', md: 'ace-install-cli', description: 'The pinned ace-cli: show, or reinstall on a button press' }
export async function installCliCmd($: any, _k: Kit): Promise<string> {
    let pin = '?'
    try { pin = JSON.parse(await $.fs.read(`${$.plugin.root}/package.json`)).dependencies['@ace-sdk/cli'] } catch { /* below */ }
    const v = await cliRun($, null, ['--version'], { timeoutMs: 10_000 })
    const found = v.exitCode === 0 ? v.stdout.trim() : 'none'
    if (v.exitCode === 0 && found.includes(pin)) {
      const st = await installer($, ['--status'], 15_000)
      if (!st.sqlite || st.sqlite === 'active' || st.sqlite.startsWith('off (better-sqlite3 not installed')) return `ace-cli ${found} (pinned ${pin}) ✓`
      return confirm($, { label: 'SQLite-Cache reparieren', kind: 'install',
        preview: `ace-cli ${found} (pinned ${pin}) ✓, but the SQLite cache is ${st.sqlite}\nThe button only repairs the better-sqlite3 module in ${$.plugin.root} (fetches the prebuilt module for this Node, \`npm rebuild better-sqlite3\` as the fallback) and nothing else. SessionStart tries the same repair by itself only while automatic install is possible (it is off with ACE_AUTO_INSTALL=0 and where the installer reports it unavailable).` })
    }
    const st = await installer($, ['--status'], 15_000)  // 8.2.5: no node/npm -> say so before offering the button
    const tool = st.state === 'unavailable' && /Node >= \d+/.test(st.detail) ? `\n${st.detail}` : ''
    return confirm($, { label: 'ace-cli installieren', kind: 'install',
      preview: `pinned ${pin}, found: ${found}${tool}\nThe button runs the plugin's installer (npm ci --ignore-scripts && npm rebuild better-sqlite3) in ${$.plugin.root}. SessionStart tries it by itself only while automatic install is possible (off with ACE_AUTO_INSTALL=0 and where the installer reports it unavailable).` })
}
