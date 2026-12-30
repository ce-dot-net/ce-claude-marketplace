'use strict';
// The network guard: preloaded into the ace-cli node process (NODE_OPTIONS=--require <this file>), it lets the process reach ONLY the
// configured ACE server and refuses every other host. Both network paths are covered: global fetch (undici) and node's own sockets
// (net.Socket.prototype.connect, which http / https / tls / node-fetch / cross-fetch all end in), plus UDP sends.
//   ACE_NET_ALLOW      comma-separated origins (scheme://host[:port][/prefix]); only host and port count (a path prefix is a proxy's
//                      route, not another host). Nothing valid given = every connect is refused.
//   ACE_NET_GUARD_OUT  a file this writes at load and after every refusal: {"refused": N, "hosts": ["host:port", ...], "loaded": true}
//                      (host names only, at most 10, no paths, no bodies), 0600. The mod reads it after the run.
// A refused call fails the way a network error fails (fetch: TypeError "fetch failed" with an ECONNREFUSED cause; a socket: an
// ECONNREFUSED 'error', emitted only when someone listens, else a plain close), so a library falls back to its bundled data; nothing
// here ever throws into the program.
const net = require('net');
const fs = require('fs');

const DEFAULT_PORT = { 'http:': 80, 'https:': 443, 'ws:': 80, 'wss:': 443 };
const normHost = (h) => String(h || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

function parseAllow(v) {
  const out = new Set();
  for (const part of String(v || '').split(',')) {
    try {
      const u = new URL(part.trim());
      const port = u.port ? Number(u.port) : DEFAULT_PORT[u.protocol];
      if (u.hostname && port) out.add(`${normHost(u.hostname)}:${port}`);
    } catch { /* not an origin: ignored */ }
  }
  return out;
}
const ALLOW = parseAllow(process.env.ACE_NET_ALLOW);
const OUT = process.env.ACE_NET_GUARD_OUT || '';
const state = { refused: 0, hosts: [], loaded: true };

const save = () => { if (OUT) { try { fs.writeFileSync(OUT, JSON.stringify(state), { mode: 0o600 }); } catch { /* the count is best effort; a refusal stands */ } } };
save();  // at load: a count file that exists proves the guard ran (missing = unknown, never "nothing refused")
function note(host) {
  state.refused += 1;
  const h = String(host).replace(/[^A-Za-z0-9.:\-\[\]_]/g, '?').slice(0, 260);
  if (state.hosts.length < 10 && !state.hosts.includes(h)) state.hosts.push(h);
  save();
}
const allowed = (host, port) => ALLOW.has(`${normHost(host)}:${Number(port)}`);
const refusal = (host, port) => Object.assign(new Error(`connect ECONNREFUSED ${host}:${port} (refused by the ACE network guard)`),
  { code: 'ECONNREFUSED', errno: -61, syscall: 'connect', address: String(host), port: Number(port) });

// sockets: every TCP / TLS / IPC connect of the process
const origConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  let host = 'unknown', port = 0, ok = false;
  try {
    const norm = Array.isArray(args[0]) ? args[0] : (typeof net._normalizeArgs === 'function' ? net._normalizeArgs(args) : [args[0]]);
    const o = norm[0] || {};
    if (o.path !== undefined && o.path !== null) host = 'ipc';  // a unix socket / named pipe is no ACE server
    else { host = o.host || 'localhost'; port = o.port; ok = allowed(host, port); }
  } catch { ok = false; }
  if (ok) return origConnect.apply(this, args);
  note(port ? `${normHost(host)}:${port}` : host);
  const err = refusal(host, port);
  this.connecting = true;  // like a connect in flight: a write before the refusal is buffered (http writes at once), not an ERR_SOCKET_CLOSED
  setImmediate(() => { try { if (this.listenerCount('error') > 0) this.destroy(err); else this.destroy(); } catch { /* never crash */ } });
  return this;
};

// global fetch: refused before undici opens anything (the socket patch would catch it too; this keeps the error fetch-shaped)
const origFetch = globalThis.fetch;
if (typeof origFetch === 'function') {
  globalThis.fetch = function guardedFetch(input, init) {
    let u;
    try { u = new URL(typeof input === 'string' ? input : (input && (input.href || input.url)) || String(input)); } catch { return origFetch.call(this, input, init); }
    if (u.protocol === 'data:' || u.protocol === 'blob:') return origFetch.call(this, input, init);
    const port = u.port ? Number(u.port) : DEFAULT_PORT[u.protocol] || 0;
    if (allowed(u.hostname, port)) return origFetch.call(this, input, init);
    note(`${normHost(u.hostname)}:${port}`);
    return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: refusal(u.hostname, port) }));
  };
}

// UDP: no ACE call uses it; every send is refused (counted, the callback gets the error, nothing is emitted)
try {
  const dgram = require('dgram');
  dgram.Socket.prototype.send = function guardedSend(...args) {
    const cb = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null;
    note('udp');
    if (cb) process.nextTick(() => cb(refusal('udp', 0)));
  };
} catch { /* no dgram: nothing to guard */ }
