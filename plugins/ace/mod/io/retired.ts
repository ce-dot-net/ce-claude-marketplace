// 8.4.12: the historical backfill is deleted (server 5.15.161 drops /traces/backfill and the bootstrap_backfill capability). What an OLDER version left in
// this data root is tolerated and dropped once per session start: its run marker and resume time ($.state) and its stored capability file(s).
import { rm } from './fs'
import { dataRoot } from './state'

const RUN = { plugin: 'ace', key: 'backfill-run' } as const, RESUME = { plugin: 'ace', key: 'backfill-resume' } as const

export async function dropRetired($: any): Promise<void> {
  try { await $.state.set(RUN as any, null) } catch { /* a host without $.state, or no such key: nothing to drop */ }
  try { await $.state.set(RESUME as any, null) } catch { /* same */ }
  const root = await dataRoot($)
  const old = ((await $.fs.list(root).catch(() => [])) as any[]).map(f => String(f?.name ?? '')).filter(n => /^bootstrap-backfill(-[0-9a-f]+)?\.json$/.test(n))
  for (const n of old) await rm($, `${root}/${n}`)
}
