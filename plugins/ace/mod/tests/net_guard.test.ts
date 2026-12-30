// The network guard's mod side (io/net_guard.ts): the servers in effect for a call, the env that preloads engine/net_guard.cjs, and the
// refusal count read back. The guard itself is proven against real listeners in tests/test_net_guard.py.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { DEFAULT_SERVER, guardEnvOf, guardLine, nodeRequire, parseGuardCount, serverOrigins } from '../io/net_guard.ts'
import { PROOT } from './helpers.ts'

test('serverOrigins: ACE_SERVER_URL wins for requests, else serverUrl, else the default; the refresh server joins when a login is stored', () => {
  expect(serverOrigins({})).toEqual([DEFAULT_SERVER])
  expect(serverOrigins(null)).toEqual([DEFAULT_SERVER])
  expect(serverOrigins({ serverUrl: 'https://ace.self.example:8443/base/' })).toEqual(['https://ace.self.example:8443'])
  expect(serverOrigins({ serverUrl: 'https://a.example' }, 'http://127.0.0.1:5000/proxy')).toEqual(['http://127.0.0.1:5000'])
  expect(serverOrigins({ serverUrl: 'https://a.example', auth: { token: 't' } }, 'http://localhost:7')).toEqual(['http://localhost:7', 'https://a.example'])
  expect(serverOrigins({ serverUrl: 'https://a.example', auth: { server_url: 'https://login.example' } })).toEqual(['https://a.example', 'https://login.example'])
  expect(serverOrigins({ auth: {} })).toEqual([DEFAULT_SERVER])
  expect(serverOrigins({ serverUrl: 'not a url' })).toEqual([])  // nothing valid: the guard then refuses every host
  expect(serverOrigins({ serverUrl: 'file:///etc/passwd' })).toEqual([])
})

test('nodeRequire quotes the path for NODE_OPTIONS', () => {
  expect(nodeRequire('/a b/x.cjs')).toBe('--require "/a b/x.cjs"')
  expect(nodeRequire('/a"b\\c')).toBe('--require "/a\\"b\\\\c"')
})

test('guardEnvOf: the guard file of this plugin, the servers from the global config and ACE_SERVER_URL, the count file; no other key', () => {
  const env = guardEnvOf(PROOT, JSON.stringify({ serverUrl: 'https://ace.self.example', auth: { token: 'x' } }), 'http://127.0.0.1:4321', '/tmp/x/guard.json')
  expect(env).toEqual({ NODE_OPTIONS: `--require "${PROOT}/engine/net_guard.cjs"`, ACE_NET_ALLOW: 'http://127.0.0.1:4321,https://ace.self.example', ACE_NET_GUARD_OUT: '/tmp/x/guard.json' })
})

test('guardEnvOf without a config file (or an unreadable one): the default server only', () => {
  expect(guardEnvOf(PROOT, undefined, undefined, '/o').ACE_NET_ALLOW).toBe(DEFAULT_SERVER)
  expect(guardEnvOf(PROOT, '{nope', undefined, '/o').ACE_NET_ALLOW).toBe(DEFAULT_SERVER)
})

test('parseGuardCount: no file = unknown (the guard writes it at load); without loaded = unknown; a count is read with host names only; garbage = unknown', () => {
  expect(parseGuardCount(undefined)).toBe(null)
  expect(parseGuardCount('{"refused":0,"hosts":[]}')).toBe(null)
  expect(parseGuardCount('{"refused":0,"hosts":[],"loaded":true}')).toEqual({ refused: 0, hosts: [] })
  expect(parseGuardCount(JSON.stringify({ refused: 5, hosts: ['raw.githubusercontent.com:443', 'bad host/with path'], loaded: true }))).toEqual({ refused: 5, hosts: ['raw.githubusercontent.com:443'] })
  expect(parseGuardCount('{"refused":"x"}')).toBe(null)
  expect(parseGuardCount('nope')).toBe(null)
  expect(guardLine({ refused: 5, hosts: ['raw.githubusercontent.com:443'] })).toBe('Network guard: 5 connection(s) to other hosts refused (raw.githubusercontent.com:443).')
  expect(guardLine({ refused: 0, hosts: [] })).toBe('Network guard: no other host was contacted.')
  expect(guardLine(null)).toBe('Network guard: count unknown.')
  expect(guardLine({ refused: 0, hosts: [] }, ['ace.self.example:8443'])).toBe('Network guard: only ace.self.example:8443 allowed; no other host was contacted.')
})
