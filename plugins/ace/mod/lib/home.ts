// 8.4.38: home folders name the user. maskHome writes "<HOME>" for the home part of a path, in the forms the server masks from 5.15.237
// (ace_server/redaction.py _mask_home_paths, ported; it runs AFTER the secret rules: lib/redact.ts redact). Masked:
// - POSIX /Users/<name> and /home/<name>, also JSON-escaped (\/Users\/<name>); not inside another path (src/home/x), but after a mount root
//   (/mnt/c, /cygdrive/c, /Volumes/<X>, /var, /export, /nfs, /data, /System/Volumes/Data), a diff's a/ b/, a one-letter flag (-I/home/..), file://
//   and other non-web addresses;
// - Windows <drive>:\Users\<name> (also C:/Users, JSON-escaped C:\\Users), a name of several words only when a separator ends it;
// - Claude Code project folders -Users-<name>-.., -home-<name>-.., C--Users-<name>-..: up to three dashed segments when a usual home sub-folder
//   (or "--", a dot folder) follows, else the first segment only; -home- only behind a path separator or before such a sub-folder;
// - percent-encoded paths (%2FUsers%2F<name>, %5CUsers%5C<name>);
// - inside an http(s) address (any case, also JSON-escaped https:\/\/): the query and fragment like plain text; the route stays readable, also
//   right after the host and port (https://h.test:8080/Users/<name>/x), except Vite's /@fs/ path to a local file.
// System, service and CI accounts that name no person stay (compared lower-case), and a name of digits only (a route id or uid): the server's
// live code (5.15.237), which decides where its contract text differed. Limit: an encoded web address (https%3A%2F%2F..) is read as the server
// reads it today (still changing there). Named limits: a UNC path (\\server\Users\<name>), ~name, a dashed name before an
// unlisted folder (its later segments stay). A second masking changes nothing (a home right behind <HOME> and its path is no new home).
// Linear: each pattern is anchored on a literal (Users / home / %2F / %5C / http) and every look-behind window is bounded.
export const HOME_MARK = '<HOME>'
const SYSTEM = new Set(['shared', 'public', 'default', 'default user', 'all users', 'ubuntu', 'ec2-user', 'vagrant', 'linuxbrew', 'runner', 'runneradmin',
  'circleci', 'vscode', 'node', 'app', 'postgres', 'jovyan', 'user', 'git', 'admin', 'deploy', 'www-data', 'root'])
const kept = (n: string) => SYSTEM.has(n.toLowerCase()) || /^[0-9]+$/.test(n)
const NAME_CH = String.raw`[^/\\\s"'\x60<>:;,|?*()\[\]{}&#]`
const NAME = String.raw`(?![$%])${NAME_CH}{0,127}(?<!\.)`  // no $USER / %USERNAME%, no sentence period
const POSIX_SEP = String.raw`\\{0,3}/`  // also JSON-escaped "\/"
const WIN_SEP = String.raw`(?:\\{0,3}/|\\{1,4})`  // "\", JSON-escaped "\\", or "/"
const MORE = String.raw`(?: [A-Z][^=/\\\s"'\x60<>:;,|?*()\[\]{}&#]{0,63}){1,2}`  // more words, only when a separator ends them
const WIN_HOME = new RegExp(String.raw`(?:(?<![A-Za-z])|(?<=\\[nrt]))[A-Za-z]:${WIN_SEP}[Uu][Ss][Ee][Rr][Ss]${WIN_SEP}(?<n>${NAME}(?:${MORE}(?=[\\/]))?)`, 'g')
const POSIX_HOME = new RegExp(String.raw`${POSIX_SEP}(?:Users|home)${POSIX_SEP}(?<n>${NAME}(?:${MORE}(?=${POSIX_SEP}))?)`, 'g')
const SUB = String.raw`-(?:(?:repos|Documents|Desktop|Downloads|Projects|projects|code|Code|dev|src|git|work|workspace|Developer|Library|AppData|OneDrive|source)(?![\p{L}\p{N}_])|-)`
const AFTER_NAME = new RegExp(SUB, 'uy')
const W = String.raw`[\p{L}\p{N}_]`
// also behind a mount root folded into the name (-mnt-c-Users-.., -cygdrive-c-.., -Volumes-<X>-Users-.., -System-Volumes-Data-Users-..)
const DASH_HOME = new RegExp(String.raw`(?:(?<![\p{L}\p{N}_\-])|(?<=%2[Ff])|(?<=%5[Cc])|(?<=-(?:mnt|cygdrive)-[a-z])|(?<=-Volumes-[\p{L}\p{N}_.]{1,64})|(?<=-System-Volumes-Data))(?:[A-Za-z]-)?-(?<k>Users|home)-(?<n>(?:ec2-user|Default-User|All-Users|www-data)(?!${W})|${W}{1,64}(?:-${W}{1,64}){0,2}?(?=${SUB})|${W}{1,64})`, 'gu')
const PCT_HOME = new RegExp(String.raw`(?:%2[Ff](?:[Uu][Ss][Ee][Rr][Ss]|[Hh][Oo][Mm][Ee])%2[Ff]|%5[Cc][Uu][Ss][Ee][Rr][Ss]%5[Cc])(?<n>(?:(?!%(?:2[Ff]|5[Cc]|22|27|26|3[Ff]|23|3[Aa]|0[Aa]|0[Dd]))%[0-9A-Fa-f]{2}|[^%/\\\s"'\x60<>:;,|?*()\[\]{}&#=$]){1,128})`, 'g')
// an http(s) address: scheme, host and route up to the first ? or # (a bracket pair belongs to it; a run of , ; ) ] } ends it when a home follows)
const HTTP_URL = new RegExp(String.raw`[Hh][Tt][Tt][Pp][Ss]?:(?:\\{0,3}/){2}(?:[\[({]{1,2}[^\s"'\x60<>|?#\[\](){}\\]*[\])}]{1,2}|(?!\\[nrt])[^\s"'\x60<>|?#,;)\]}]|[,;)\]}]+(?![,;)\]}]|\\{0,3}/(?:Users|home)(?![\w-])|[A-Za-z]:[\\/]))*`, 'g')
const FS_HOME = new RegExp(String.raw`(@fs)${POSIX_SEP}(?:Users|home)${POSIX_SEP}(?<n>${NAME})`, 'g')
const PCT_START = new RegExp(String.raw`(?:^|[\s"'\x60=:,;(\[{|&?#/\\<+]|(?<!<HOME)>|\\[nrt]|(?<![A-Za-z])(?![Hh][Tt][Tt][Pp][Ss]?%3[Aa])[A-Za-z][\w+.\-]{0,31}%3[Aa]%2[Ff]%2[Ff][\w.\-]{0,255}|%(?:09|0[Aa]|0[Dd]|20|22|26|27|28|2[Cc]|3[Aa]|3[Bb]|3[Cc]|3[Dd]|3[Ee]|3[Ff]|5[Bb]|7[Bb]|7[Cc])|(?:(?<![A-Za-z])|(?<=%2[Ff]))[A-Za-z]%3[Aa])$`)
const WEB_TOKEN = /(?:^|[\s"'`<>])[Hh][Tt][Tt][Pp][Ss]?%3[Aa]%2[Ff]%2[Ff](?:(?!%(?:3[Ff]|23|3[Dd]|20|22|27|09|0[Aa]|0[Dd]|26|2[Cc]|3[Bb]|7[Cc]))[^\s"'`<>?#,;|&=])*$/
const ENC_DRIVE = /(?:^|[^A-Za-z0-9]|%[0-9A-Fa-f]{2})[A-Za-z]%3[Aa]$/
// a bracket group right before a path that makes it a folder ($(pwd)/home, app/(group)/home, [locale]/home); [INFO] /home is a label
const FOLDER_BRACKET = /(?:[$/][[({]{1,2}[^[\](){}]{0,64}|[[({]{1,2}(?:\$|\.\.\.|@)?[a-z_][\w.-]{0,64})[\])}]{1,2}$/
// also ? & + ^ (a query, a shell chain, a regex start), typographic quotes and the full-width colon
const PATH_BREAK = /[\s"'`=,;()[\]{}<>|?&+^\u201c\u201d\u2018\u2019\u201e\u00ab\u00bb\uff1a]/
const MOUNT_ROOT = /(?:\/(?:mnt|cygdrive)\/[a-z]|(?<![\w.-])\/[a-z]|\/(?:var|export|nfs|data)|\/System\/Volumes\/Data|\/Volumes\/[^/\n"']{1,64}|(?<![\w./-])[ab])$/
const TEXT_ESCAPE_END = /(?:\\[nrt]|\x1b\[[0-9;]{0,16}m|\\(?:u001[bB]|x1[bB]|e|033)\[[0-9;]{0,16}m)$/  // also a colour code written out (JSON \u001b[32m)
const BEHIND_MARK = /<HOME>(?:[^\s"'`=,;:|()[\]{}<>\\]|\\(?![nrt]))*$/

const before = (s: string, at: number, n: number) => s.slice(Math.max(0, at - n), at)
// a Windows name is masked whole unless the whole name is a kept account
const winRepl = (m0: string, n: string | undefined) => !n || kept(n) ? m0 : HOME_MARK
// POSIX (a command line): the further words of a name only after a capitalised first word that is no kept account ('Jane Doe'); else the first word
// alone is the name and the words after it stay ('cp -r /home/jdoe Backup/', 'GET /home/user HTTP/1.1')
function homeRepl(m0: string, n: string | undefined): string {
  if (!n) return m0
  const sp = n.indexOf(' ')
  if (sp < 0 || kept(n)) return kept(n) ? m0 : HOME_MARK
  const first = n.slice(0, sp)
  if (kept(first)) return m0
  return /^\p{Lu}/u.test(first) ? HOME_MARK : HOME_MARK + n.slice(sp)
}
function posixRepl(s: string, m0: string, n: string | undefined, at: number): string {
  const b = before(s, at, 128)
  if (BEHIND_MARK.test(b)) return m0
  const token = b.replace(/%(?:20|22|09)/gi, ' ').split(PATH_BREAK).pop()!.replace(/\\\//g, '/')
  if (token.includes('://')) return homeRepl(m0, n)  // file:, vscode: and the like hold a path (http(s) never gets here)
  if (!TEXT_ESCAPE_END.test(b) && !MOUNT_ROOT.test(b)) {
    // a sigil right before the slash is no folder ('@/Users/..', '**/home/..', '_/home/..'): stripped before the tail is judged
    const tail0 = token.slice(token.lastIndexOf(':') + 1).replace(/[@*_~!#+]+$/, '')
    // a word of a non-Latin script right before the slash is text, no folder, unless a slash stands earlier in the same word ('src/组件/home/..')
    const tail = /[^\x00-\u024f]$/u.test(tail0) && !tail0.includes('/') ? '' : tail0
    if (FOLDER_BRACKET.test(b) || (tail && !tail.startsWith('-'))) return m0  // a folder inside another path (src/home/..); -I/home/.. is a flag
  }
  return homeRepl(m0, n)
}
function dashRepl(s: string, m0: string, k: string, n: string, at: number): string {
  if (s.endsWith(HOME_MARK, at)) return m0
  if (k === 'home') {
    const b = before(s, at, 3).toLowerCase()
    AFTER_NAME.lastIndex = at + m0.length
    if (!(b.endsWith('/') || b.endsWith('\\') || b.endsWith('%2f') || b.endsWith('%5c') || AFTER_NAME.test(s))) return m0
  }
  return kept(n) || kept(n.replace(/-/g, ' ')) ? m0 : HOME_MARK
}
const unquote = (x: string) => { try { return decodeURIComponent(x) } catch { return x } }
function pctRepl(s: string, m0: string, n: string, at: number): string {
  const b = before(s, at, 300)
  if (!PCT_START.test(b)) return m0  // inside a longer encoded path (src%2Fhome%2F..), or right behind <HOME>
  if (b.slice(-3).toLowerCase() === '%3a' && WEB_TOKEN.test(b) && !ENC_DRIVE.test(b)) return m0  // a colon inside an encoded web route
  return kept(unquote(n)) ? m0 : HOME_MARK
}
function maskPaths(t: string): string {
  t = t.replace(WIN_HOME, (m0, ...a) => winRepl(m0, a[a.length - 1].n))
  t = t.replace(POSIX_HOME, (m0, ...a) => posixRepl(a[a.length - 2], m0, a[a.length - 1].n, a[a.length - 3]))
  t = t.replace(DASH_HOME, (m0, ...a) => { const g = a[a.length - 1]; return dashRepl(a[a.length - 2], m0, g.k, g.n, a[a.length - 3]) })
  return t.includes('%') ? t.replace(PCT_HOME, (m0, ...a) => pctRepl(a[a.length - 2], m0, a[a.length - 1].n, a[a.length - 3])) : t
}
// an http(s) address: /@fs/ (Vite's local file) is read as plain text; else the route stays, only an encoded drive path inside it is masked
function maskUrl(u: string): string {
  // also after a redaction mark: the user:password@host rule (8.4.8) reads 'host/@fs' as a user name and leaves '[redacted]@fs/..'
  if (/[/\]]@fs\//.test(u.replace(/\\\//g, '/'))) return maskPaths(u.replace(FS_HOME, (m0, fs, ...a) => fs + homeRepl(m0.slice(fs.length), a[a.length - 1].n)))
  return u.includes('%') ? u.replace(PCT_HOME, (m0, ...a) => ENC_DRIVE.test(before(a[a.length - 2], a[a.length - 3], 300)) ? pctRepl(a[a.length - 2], m0, a[a.length - 1].n, a[a.length - 3]) : m0) : u
}
export function maskHome(text: string): string {
  if (typeof text !== 'string' || !/users|home/i.test(text)) return text
  let out = '', last = 0
  HTTP_URL.lastIndex = 0
  for (let m; (m = HTTP_URL.exec(text)); ) {
    out += maskPaths(text.slice(last, m.index)) + maskUrl(m[0])
    last = m.index + m[0].length
    if (m[0].length === 0) HTTP_URL.lastIndex++
  }
  return out + maskPaths(text.slice(last))
}
// where a home is masked, as [start, end) of the text: each form read on the text as given (not chained); lib/redact.ts controlReadings refuses a
// text whose control character lies inside or right next to one of these in any of its readings
export function homeSpans(text: string): [number, number][] {
  if (typeof text !== 'string' || !/users|home/i.test(text)) return []
  const out: [number, number][] = []
  const scan = (seg: string, base: number) => {
    const at = (rx: RegExp, keep: (m0: string, g: any, i: number) => boolean) => {
      rx.lastIndex = 0
      for (let m; (m = rx.exec(seg)); ) { if (!keep(m[0], m.groups ?? {}, m.index)) out.push([base + m.index, base + m.index + m[0].length]); if (!m[0]) rx.lastIndex++ }
    }
    at(WIN_HOME, (m0, g) => winRepl(m0, g.n) === m0)
    at(POSIX_HOME, (m0, g, i) => posixRepl(seg, m0, g.n, i) === m0)
    at(DASH_HOME, (m0, g, i) => dashRepl(seg, m0, g.k, g.n, i) === m0)
    if (seg.includes('%')) at(PCT_HOME, (m0, g, i) => pctRepl(seg, m0, g.n, i) === m0)
  }
  let last = 0
  HTTP_URL.lastIndex = 0
  for (let m; (m = HTTP_URL.exec(text)); ) {
    scan(text.slice(last, m.index), last)
    if (maskUrl(m[0]) !== m[0]) out.push([m.index, m.index + m[0].length])  // a masked part inside an address: the whole address counts
    last = m.index + m[0].length
  }
  scan(text.slice(last), last)
  return out
}
