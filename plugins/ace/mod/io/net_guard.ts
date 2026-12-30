// The network guard's mod side: the env that preloads engine/net_guard.cjs into an ace-cli run, and the refusal count it leaves.
// The allowed servers are the ones in effect for the call, resolved like @ace-sdk/core does (config/loader.js, config/auth.js):
// requests go to ACE_SERVER_URL, else the global config's serverUrl, else the default server; a token refresh goes to auth.server_url,
// else serverUrl, else the default. A self-hosted server or a proxy counts; only origins (scheme, host, port) reach the guard.
import { cfgPath } from './auth'

export const DEFAULT_SERVER = 'https://ace-api.code-engine.app'
const str = (v: unknown): string | undefined => typeof v === 'string' && v.trim() ? v.trim() : undefined
const origin = (u: string): string | undefined => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) && x.host ? x.origin : undefined } catch { return undefined } }

// pure: the config object (or anything) and ACE_SERVER_URL -> the origins the program may reach (duplicates and non-URLs dropped)
export function serverOrigins(cfg: any, envUrl?: string): string[] {
  const c = cfg && typeof cfg === 'object' ? cfg : {}
  const want = [str(envUrl) ?? str(c.serverUrl) ?? DEFAULT_SERVER]
  if (c.auth && typeof c.auth === 'object') want.push(str(c.auth.server_url) ?? str(c.serverUrl) ?? DEFAULT_SERVER)
  return [...new Set(want.map(origin).filter((o): o is string => !!o))]
}
// NODE_OPTIONS takes a double-quoted path (a plugin folder may hold a space)
export const nodeRequire = (file: string) => `--require "${file.replace(/(["\\])/g, '\\$1')}"`

// the env of one guarded run (pure): this plugin's guard file, the servers from the global config text and ACE_SERVER_URL, `out` = the count
// file the guard writes (a fresh path in a private folder); an unreadable config = the default server only
export function guardEnvOf(pluginRoot: string, cfgText: string | undefined, envUrl: string | undefined, out: string): Record<string, string> {
  let cfg: any = {}
  try { cfg = JSON.parse(String(cfgText)) } catch { /* no config */ }
  return { NODE_OPTIONS: nodeRequire(`${pluginRoot}/engine/net_guard.cjs`), ACE_NET_ALLOW: serverOrigins(cfg, envUrl).join(','), ACE_NET_GUARD_OUT: out }
}
export async function guardEnv($: any, out: string): Promise<Record<string, string>> {
  const cfg = await $.fs.read(await cfgPath($)).then(String, () => undefined)
  return guardEnvOf($.plugin.root, cfg, await $.env.get('ACE_SERVER_URL'), out)
}
// the host names the guard lets through (for the answer)
export const hostsOf = (allow: string) => allow.split(',').map(o => { try { return new URL(o).host } catch { return '' } }).filter(Boolean)
export async function allowedHosts($: any): Promise<string[]> { return hostsOf((await guardEnv($, '')).ACE_NET_ALLOW ?? '') }
export type GuardCount = { refused: number, hosts: string[] }
// the count after the run (pure): the guard writes the file at load, so no file (undefined) or a malformed one = null (unknown, said as such)
export function parseGuardCount(raw: string | undefined): GuardCount | null {
  if (raw === undefined) return null
  try {
    const d = JSON.parse(raw)
    if (d?.loaded !== true || !Number.isInteger(d?.refused) || d.refused < 0 || !Array.isArray(d.hosts)) return null
    return { refused: d.refused, hosts: d.hosts.filter((h: unknown) => typeof h === 'string' && /^[A-Za-z0-9.:\-[\]_?]{1,260}$/.test(h)).slice(0, 10) }
  } catch { return null }
}
export async function readGuardCount($: any, out: string): Promise<GuardCount | null> {
  try { return parseGuardCount(await $.fs.exists(out) ? String(await $.fs.read(out)) : undefined) } catch { return null }
}
export const guardLine = (g: GuardCount | null, allowed: string[] = []) => (allowed.length ? `Network guard: only ${allowed.join(', ')} allowed; ` : 'Network guard: ')
  + (g === null ? 'count unknown.' : g.refused === 0 ? 'no other host was contacted.' : `${g.refused} connection(s) to other hosts refused (${g.hosts.join(', ')}).`)
