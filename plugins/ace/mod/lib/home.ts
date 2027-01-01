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
// 8.4.39, as the server's _posix_home_repl / _posix_name_repl: "://" is asked on the whole token (any address scheme, also behind + ? & ^ %20), a name
// of several words is masked whole inside a quote or when its path goes on (under /home only after a capitalised first word, as 8.4.38).
// 8.4.39 home rule (one rule, the plugin's; the server takes it over). When unsure, hide. A /home/<name> or /Users/<name> is masked, except:
// A. a web route (/home only, never /Users, never a name of several words), ONLY as the whole quoted argument of: .push( / .replace( on router, history, navigation, location, $router or useRouter(); redirect( or
//    navigate( (any receiver); .get( .post( .put( .delete( .use( on app, router, server, api, fastify or mux; an @-alias after from or require(
//    (import x from '@/home/Nav'); an @-alias as the whole quoted FIRST argument of jest.mock / unmock / requireActual / doMock, vi.mock /
//    importActual / doMock, require.resolve, import( (a /* comment */ may stand before it), or of a bare import '...' (nothing but ; behind it).
//    Whole argument: behind the closing quote only blanks and then ) or , (a call, require(), ; or the line end (from '...', only in a real
//    import or export statement); a concatenation ("/home/x/" + p) is none.
//    Nothing else keeps a route: no href= (withdrawn: an href= inside another attribute's text showed the name), no bare # or ?, no src= action= to=, no path: or matcher: key, no fetch(, no location or rewrite directive.
// B. a folder inside another path is no home (src/home/x, docs/c++/home/x, ./home/x, ~/home/x, src/组件/home/x, café/home/x): see innerFolder.
//    A sign right before the slash starts a home, also behind an earlier folder: @ ! ^ * # _ and the arrow or ellipsis (see @/home/<name>,
//    src/@/home/<name>, **/home/components/*.tsx, #/home/x, a/12→/home/<name>); so does a word start, a quote, = : & ?, a + outside c++ and g++,
//    a command, file://, a drive, a mount root or a flag word (-I/opt/c++/home/<name> is masked).
// Linear: each pattern is anchored on a literal (Users / home / %2F / %5C / http) and every look-behind window is bounded.
export const HOME_MARK = '<HOME>'
const SYSTEM = new Set(['shared', 'public', 'default', 'default user', 'all users', 'ubuntu', 'ec2-user', 'vagrant', 'linuxbrew', 'runner', 'runneradmin',
  'circleci', 'vscode', 'node', 'app', 'postgres', 'jovyan', 'user', 'git', 'admin', 'deploy', 'www-data', 'root'])
const kept = (n: string) => SYSTEM.has(n.toLowerCase()) || /^[0-9]+$/.test(n)
const NAME_CH = String.raw`[^/\\\s"'\x60<>:;,|?*()\[\]{}&#]`
// 8.4.39, as the server's r243 _HOME_NAME / _MORE_WORDS: an apostrophe between two letters is part of the name (C:/Users/o'neil/x), not before a drive
const APOS = String.raw`(?<=\p{L})'(?=\p{L})(?![A-Za-z]:)`
const NAME = String.raw`(?![$%])(?:${NAME_CH}|${APOS}){0,127}(?<!\.)`  // no $USER / %USERNAME%, no sentence period
const POSIX_SEP = String.raw`\\{0,3}/`  // also JSON-escaped "\/"
const WIN_SEP = String.raw`(?:\\{0,3}/|\\{1,4})`  // "\", JSON-escaped "\\", or "/"
const WORD_CH = String.raw`[^=/\\\s"'\x60<>:;,|?*()\[\]{}&#]`
const MORE = String.raw`(?: [A-Z]${WORD_CH}{0,63}(?:${APOS}${WORD_CH}{0,63}){0,4}){1,2}`  // more words, only when a separator ends them
const WIN_HOME = new RegExp(String.raw`(?:(?<![A-Za-z])|(?<=\\[nrt]))[A-Za-z]:${WIN_SEP}[Uu][Ss][Ee][Rr][Ss]${WIN_SEP}(?<n>${NAME}(?:${MORE}(?=[\\/]))?)`, 'gu')
// under /home a name of several words only after a capitalised first word, as 8.4.38 (/home/Jane Doe/x is masked whole); a lower-case first word is
// the name alone, also in a quote (cp -r /home/jdoe Backup/ keeps Backup/, GET /home/news HTTP/1.1 keeps HTTP, as 8.4.38); /Users as the 8.4.39 rules
const POSIX_HOME = new RegExp(String.raw`${POSIX_SEP}(?:Users${POSIX_SEP}(?<n>${NAME}(?:${MORE}(?=${POSIX_SEP}))?)|home${POSIX_SEP}(?<h>(?=\p{Lu})${NAME}${MORE}(?=${POSIX_SEP})|${NAME}))`, 'gu')
const SUB = String.raw`-(?:(?:repos|Documents|Desktop|Downloads|Projects|projects|code|Code|dev|src|git|work|workspace|Developer|Library|AppData|OneDrive|source)(?![\p{L}\p{N}_])|-)`
const AFTER_NAME = new RegExp(SUB, 'uy')
const W = String.raw`[\p{L}\p{N}_]`
// also behind a mount root folded into the name (-mnt-c-Users-.., -cygdrive-c-.., -Volumes-<X>-Users-.., -System-Volumes-Data-Users-..)
const DASH_HOME = new RegExp(String.raw`(?:(?<![\p{L}\p{N}_\-])|(?<=%2[Ff])|(?<=%5[Cc])|(?<=-(?:mnt|cygdrive)-[a-z])|(?<=-Volumes-[\p{L}\p{N}_.]{1,64})|(?<=-System-Volumes-Data))(?:[A-Za-z]-)?-(?<k>Users|home)-(?<n>(?:ec2-user|Default-User|All-Users|www-data)(?!${W})|${W}{1,64}(?:-${W}{1,64}){0,2}?(?=${SUB})|${W}{1,64})`, 'gu')
const PCT_HOME = new RegExp(String.raw`(?:%2[Ff](?:[Uu][Ss][Ee][Rr][Ss]|[Hh][Oo][Mm][Ee])%2[Ff]|%5[Cc][Uu][Ss][Ee][Rr][Ss]%5[Cc])(?<n>(?:(?!%(?:2[Ff]|5[Cc]|22|27|26|3[Ff]|23|3[Aa]|0[Aa]|0[Dd]))%[0-9A-Fa-f]{2}|[^%/\\\s"'\x60<>:;,|?*()\[\]{}&#=$]){1,128})`, 'g')
// an http(s) address: scheme, host and route up to the first ? or # (a bracket pair belongs to it; a run of , ; ) ] } ends it when a home follows)
const HTTP_URL = new RegExp(String.raw`[Hh][Tt][Tt][Pp][Ss]?:(?:\\{0,3}/){2}(?:[\[({]{1,2}[^\s"'\x60<>|?#\[\](){}\\]*[\])}]{1,2}|(?!\\[nrt])[^\s"'\x60<>|?#,;)\]}]|[,;)\]}]+(?![,;)\]}]|\\{0,3}/(?:Users|home)(?![\w-])|[A-Za-z]:[\\/]))*`, 'g')
const FS_HOME = new RegExp(String.raw`(@fs)${POSIX_SEP}(?:Users|home)${POSIX_SEP}(?<n>${NAME})`, 'gu')
const PCT_START = new RegExp(String.raw`(?:^|[\s"'\x60=:,;(\[{|&?#/\\<+]|(?<!<HOME)>|\\[nrt]|(?<![A-Za-z])(?![Hh][Tt][Tt][Pp][Ss]?%3[Aa])[A-Za-z][\w+.\-]{0,31}%3[Aa]%2[Ff]%2[Ff][\w.\-]{0,255}|%(?:09|0[Aa]|0[Dd]|20|22|26|27|28|2[Cc]|3[Aa]|3[Bb]|3[Cc]|3[Dd]|3[Ee]|3[Ff]|5[Bb]|7[Bb]|7[Cc])|(?:(?<![A-Za-z])|(?<=%2[Ff]))[A-Za-z]%3[Aa])$`)
const WEB_TOKEN = /(?:^|[\s"'`<>])[Hh][Tt][Tt][Pp][Ss]?%3[Aa]%2[Ff]%2[Ff](?:(?!%(?:3[Ff]|23|3[Dd]|20|22|27|09|0[Aa]|0[Dd]|26|2[Cc]|3[Bb]|7[Cc]))[^\s"'`<>?#,;|&=])*$/
const ENC_DRIVE = /(?:^|[^A-Za-z0-9]|%[0-9A-Fa-f]{2})[A-Za-z]%3[Aa]$/
// a bracket group right before a path that makes it a folder ($(pwd)/home, app/(group)/home, [locale]/home); [INFO] /home is a label
const FOLDER_BRACKET = /(?:[$/][[({]{1,2}[^[\](){}]{0,64}|[[({]{1,2}(?:\$|\.\.\.|@)?[a-z_][\w.-]{0,64})[\])}]{1,2}$/
// also ? & + ^ (a query, a shell chain, a regex start), typographic quotes and the full-width colon
const OLD_BREAK = /[\s"'`=,;()[\]{}<>|]/  // what ends the token that is asked for "://"
const PATH_BREAK = /[\s"'`=,;()[\]{}<>|?&^\u201c\u201d\u2018\u2019\u201e\u00ab\u00bb\uff1a]/  // a + is cut in innerFolder (only c++ and g++ stay whole)
const MOUNT_ROOT = /(?:\/(?:mnt|cygdrive)\/[a-z]|(?<![\w.-])\/[a-z]|\/(?:var|export|nfs|data)|\/System\/Volumes\/Data|\/Volumes\/[^/\n"']{1,64}|(?<![\w./-])[ab])$/
const TEXT_ESCAPE_END = /(?:\\[nrt]|\x1b\[[0-9;]{0,16}m|\\(?:u001[bB]|x1[bB]|e|033)\[[0-9;]{0,16}m)$/  // also a colour code written out (JSON \u001b[32m)
const BEHIND_MARK = /<HOME>(?:[^\s"'`=,;:|()[\]{}<>\\]|\\(?![nrt]))*$/
// rule A: the slot before the opening quote (b ends there) and the whole quoted argument behind the path
const CALL_SLOT = new RegExp(String.raw`(?:(?:(?<![\p{L}\p{N}_$])(?:router|history|navigation|location)|(?<![\p{L}\p{N}_$])\$router|(?<![\p{L}\p{N}_$])useRouter\(\))\.(?:push|replace)`
  + String.raw`|(?<![\p{L}\p{N}_$])(?:redirect|navigate)|(?<![\p{L}\p{N}_$])(?:app|router|server|api|fastify|mux)\.(?:get|post|put|delete|use))\(\s{0,8}\\{0,3}(["'\x60])$`, 'u')
const IMPORT_SLOT = /(?<![\p{L}\p{N}_$.])(?:from[ \t]{1,8}|require\(\s{0,8})\\{0,3}(["'\x60])@{1,2}$/u
const WHOLE_ARG = /(?:[^\s"'\x60<>\\]|\\\/){0,512}\\{0,3}(["'\x60])/y
// a module call or a bare import whose whole quoted FIRST argument is an @/home/ alias (jest.mock('@/home/Nav'), import('@/home/a'), import '@/home/a')
const ALIAS_CALL = /(?<![\p{L}\p{N}_$.])(?:(?:jest\.(?:mock|unmock|requireActual|doMock)|vi\.(?:mock|importActual|doMock)|require\.resolve|import)\(\s{0,8}(?:\/\*[^*]{0,200}\*\/\s{0,8})?|(?:^|\n)[ \t]*import[ \t]{1,8})\\{0,3}(["'\x60])@$/u
function aliasCall(s: string, end: number, b: string, at: number): boolean {
  const call = ALIAS_CALL.exec(b)
  if (!call) return false
  if (!call[0].includes('(') && call.index === 0 && !call[0].startsWith('\n') && at > b.length) return false  // a bare import: b must reach the line start
  WHOLE_ARG.lastIndex = end
  if (WHOLE_ARG.exec(s)?.[1] !== call[1]) return false
  const after = s.slice(WHOLE_ARG.lastIndex, WHOLE_ARG.lastIndex + 16)
  return call[0].includes('(') ? /^\s*[,)]/.test(after) : sticky(STATEMENT_END, s, WHOLE_ARG.lastIndex)
}
// a real import or export statement up to its from '@: the line begins (after blanks) with import or export and the clause follows the grammar:
// import [type] (default | * as name | { ... } | default, * as name | default, { ... }); export [type] (* | * as name | { ... }). Prose is none
// (export data from "@/home/x", I took it from '@/home/x', a JSON string holding an import)
const ID = String.raw`[\p{L}_$][\p{L}\p{N}_$]{0,63}`
const LIST = String.raw`\{[^{};]{0,400}\}`, STAR_AS = String.raw`\*\s{1,8}as\s{1,8}${ID}`
const FROM_OPEN = String.raw`\s{0,8}from[ \t]{1,8}\\{0,3}["'\x60]@{1,2}$`
const REAL_IMPORT = new RegExp(String.raw`^[ \t]*(?:import\s{1,8}(?:type\s{1,8})?(?:${ID}(?:\s{0,8},\s{0,8}(?:${STAR_AS}|${LIST}))?|${STAR_AS}|${LIST})|export\s{1,8}(?:type\s{1,8})?(?:\*(?:\s{1,8}as\s{1,8}${ID})?|${LIST}))${FROM_OPEN}`, 'u')
// behind a from '...' or a bare import '...': blanks, then ; or a line break or the real end of the text (not the end of a short look-ahead)
const STATEMENT_END = /[ \t]{0,16}(?:;|\r?\n|$)/y
function keptRoute(s: string, m0: string, at: number, b: string): boolean {
  if (!m0.replace(/^[\\/]+/, '').startsWith('home') || /[\s"'\x60]/.test(m0)) return false  // a name of several words is no route
  if (aliasCall(s, at + m0.length, b, at)) return true
  const imp = IMPORT_SLOT.exec(b), slot = imp ?? CALL_SLOT.exec(b)
  if (!slot) return false
  WHOLE_ARG.lastIndex = at + m0.length
  if (WHOLE_ARG.exec(s)?.[1] !== slot[1]) return false
  // the argument must end at the closing quote: only blanks and then ) or , (a call, require()), ; or the line end (from '...')
  const after = s.slice(WHOLE_ARG.lastIndex, WHOLE_ARG.lastIndex + 16)
  if (imp && slot[0].startsWith('from')) {
    const w = before(s, at, 513), nl = w.lastIndexOf('\n')  // the line, read at most 512 characters back
    if (nl < 0 && at > 512) return false
    return REAL_IMPORT.test(w.slice(nl + 1)) && sticky(STATEMENT_END, s, WHOLE_ARG.lastIndex)
  }
  return /^\s*[,)]/.test(after)
}
// rule B: the text right before the slash names a folder of a longer path: it ends in an ASCII or Latin letter, a digit, . ~ or -, or is the
// c++ / g++ folder; a run of non-Latin letters counts only as the whole last segment of a relative path that already holds a slash
// (src/组件/home/x; not 文件在/Users/x, /opt/组件/home/x or a复制到/home/x). Any other sign before the slash starts a home, also behind an earlier
// folder (src/@/home/x, a/**/home/x, a/12→/home/x); any other + ends the text (q=open++/home/x)
const FOLDER_END = /[A-Za-z0-9À-ɏ.~\-]$/
const CPP = /(?:^|\/)[cg]\+\+$/i
const NON_LATIN_SEGMENT = /\/(?:(?![A-Za-zÀ-ɏ])[\p{L}\p{M}])+$/u
function innerFolder(b: string): boolean {
  const token = b.replace(/%(?:20|22|09)/gi, ' ').split(PATH_BREAK).pop()!.replace(/\\\//g, '/')
  let tail = token.slice(token.lastIndexOf(':') + 1)
  if (CPP.test(tail)) return true
  tail = tail.slice(tail.lastIndexOf('+') + 1)
  if (!tail || tail.startsWith('-')) return false
  return FOLDER_END.test(tail) || (!tail.startsWith('/') && NON_LATIN_SEGMENT.test(tail))
}

const before = (s: string, at: number, n: number) => s.slice(Math.max(0, at - n), at)
// a Windows name is masked whole unless the whole name is a kept account
const winRepl = (m0: string, n: string | undefined) => !n || kept(n) ? m0 : HOME_MARK
// 8.4.39, as the server (_kept, _posix_name_repl, _in_quote): a lower-case machine account followed by a second word stays (/home/runner Backup/)
const MACHINE_FIRST = new Set(['root', 'ubuntu', 'ec2-user', 'vagrant', 'linuxbrew', 'runner', 'runneradmin', 'circleci', 'vscode', 'postgres', 'jovyan', 'www-data'])
const keptWords = (n: string) => kept(n) || (n.includes(' ') && MACHINE_FIRST.has(n.slice(0, n.indexOf(' '))))
const wholeRepl = (m0: string, n: string | undefined) => !n || keptWords(n) ? m0 : HOME_MARK
const ARGUMENT_END = /\\{0,3}\/(?=[\s"'\x60;,)\]}|&<>]|$)/y
const REQUEST_END = /\\{0,3}\/\d/y
const REQUEST_START = /(?<![A-Za-z])(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS) $/
const QUOTE = /(\\*)(["'\x60])/g
const sticky = (rx: RegExp, s: string, at: number) => { rx.lastIndex = at; return rx.test(s) }
// the server's _in_quote (r241): whether a quote or JSON string is open at end, judged on its line (512 characters back at most; a longer line
// counts as quoted, which masks more); an apostrophe between letters is no quote, an escaped quote inside a string does not close it; one behind an
// s may be a plural's apostrophe (users') or close a quote: both readings are followed, either open one counts. The text judged is pre + s: pre is
// what stands before the segment s in the whole text (the up to 513 characters before an http(s) address split), so an address keeps the quote state.
// Only the window and one character on each side are read (linear).
function inQuote(s: string, end: number, pre = ''): boolean {
  const P = pre.length, E = P + end, start = Math.max(0, E - 512), lo = Math.max(0, start - 1)
  const w = (lo < P ? pre.slice(lo) : '') + s.slice(Math.max(0, lo - P), end + 1)  // pre + s, from lo to E + 1
  const nl = w.lastIndexOf('\n', E - lo - 1), found = nl >= start - lo
  if (!found && start) return true
  let opened: string | null = null, plural: string | null = null
  QUOTE.lastIndex = found ? nl + 1 : start - lo
  for (let q; (q = QUOTE.exec(w)) && q.index + q[0].length <= E - lo; ) {
    const i = q.index + q[1]!.length, b = w[i - 1] ?? '', a = w[i + 1] ?? ''
    if (q[2] === "'" && /\p{L}/u.test(b) && /\p{L}/u.test(a)) continue
    const mark = q[2]! + (q[1]!.length % 2)
    opened = opened === null ? mark : opened === mark ? null : opened
    if (!(q[2] === "'" && (b === 's' || b === 'S') && !/[\p{L}\p{N}]/u.test(a))) plural = plural === null ? mark : plural === mark ? null : plural
  }
  return opened !== null || plural !== null
}
// the further words of a POSIX name stay only on an unquoted command line whose argument ends at the slash behind them, after a lower-case first word
// that is no kept account ('cp -r /home/jdoe Backup/'), and on an HTTP request line ('GET /home/user HTTP/1.1'); else the name is masked whole
function nameRepl(s: string, m0: string, n: string | undefined, at: number, pre: string): string {
  if (!n) return m0
  const sp = n.indexOf(' '), end = at + m0.length
  if (n === 'user HTTP' && sticky(REQUEST_END, s, end) && REQUEST_START.test(before(s, at, 9))) return m0
  if (sp > 0 && !keptWords(n) && /^\p{Ll}/u.test(n) && !SYSTEM.has(n.slice(0, sp)) && sticky(ARGUMENT_END, s, end) && !inQuote(s, at, pre)) return HOME_MARK + n.slice(sp)
  return wholeRepl(m0, n)
}
function posixRepl(s: string, m0: string, n: string | undefined, at: number, pre: string): string {
  const b = before(s, at, 128)
  // behind <HOME> in one path token (a second masking): kept right after the mark or where the text before the slash is a folder (rule B); a sign
  // there starts a home, as it does after a POSIX home masked in the same pass (C:\Users\<name>\Desktop%20!/home/<name>)
  if (BEHIND_MARK.test(b) && (b.endsWith(HOME_MARK) || innerFolder(b))) return m0
  // any address scheme holds a path (http(s) never gets here): asked on the whole token first, before + ? & ^ or an encoded blank break it (8.4.39)
  if (b.split(OLD_BREAK).pop()!.replace(/\\\//g, '/').includes('://')) return wholeRepl(m0, n)
  if (keptRoute(s, m0, at, b)) return m0
  if (!TEXT_ESCAPE_END.test(b) && !MOUNT_ROOT.test(b)) {
    const word = b.split(OLD_BREAK).pop()!, flag = word.slice(word.lastIndexOf(':') + 1).startsWith('-')  // -I/opt/c++/home/<name>: a flag word
    if (!flag && (FOLDER_BRACKET.test(b) || innerFolder(b))) return m0  // a folder inside another path (src/home/..), not a home
  }
  return nameRepl(s, m0, n, at, pre)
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
// pre: what stands before t in the whole text (for the quote state, inQuote)
function maskPaths(t: string, pre: string): string {
  t = t.replace(WIN_HOME, (m0, ...a) => winRepl(m0, a[a.length - 1].n))
  t = t.replace(POSIX_HOME, (m0, ...a) => posixRepl(a[a.length - 2], m0, a[a.length - 1].n ?? a[a.length - 1].h, a[a.length - 3], pre))
  t = t.replace(DASH_HOME, (m0, ...a) => { const g = a[a.length - 1]; return dashRepl(a[a.length - 2], m0, g.k, g.n, a[a.length - 3]) })
  return t.includes('%') ? t.replace(PCT_HOME, (m0, ...a) => pctRepl(a[a.length - 2], m0, a[a.length - 1].n, a[a.length - 3])) : t
}
// an http(s) address: /@fs/ (Vite's local file) is read as plain text; else the route stays, only an encoded drive path inside it is masked
function maskUrl(u: string, pre: string): string {
  // also after a redaction mark: the user:password@host rule (8.4.8) reads 'host/@fs' as a user name and leaves '[redacted]@fs/..'
  if (/[/\]]@fs\//.test(u.replace(/\\\//g, '/'))) return maskPaths(u.replace(FS_HOME, (m0, fs, ...a) => fs + wholeRepl(m0.slice(fs.length), a[a.length - 1].n)), pre)
  return u.includes('%') ? u.replace(PCT_HOME, (m0, ...a) => ENC_DRIVE.test(before(a[a.length - 2], a[a.length - 3], 300)) ? pctRepl(a[a.length - 2], m0, a[a.length - 1].n, a[a.length - 3]) : m0) : u
}
// the quote state at a segment start is judged on the whole text: inQuote reads at most 512 characters back, so 513 are enough
const lineBefore = (text: string, at: number) => text.slice(Math.max(0, at - 513), at)
export function maskHome(text: string): string {
  if (typeof text !== 'string' || !/users|home/i.test(text)) return text
  let out = '', last = 0
  HTTP_URL.lastIndex = 0
  for (let m; (m = HTTP_URL.exec(text)); ) {
    out += maskPaths(text.slice(last, m.index), lineBefore(text, last)) + maskUrl(m[0], lineBefore(text, m.index))
    last = m.index + m[0].length
    if (m[0].length === 0) HTTP_URL.lastIndex++
  }
  return out + maskPaths(text.slice(last), lineBefore(text, last))
}
// where a home is masked, as [start, end) of the text: each form read on the text as given (not chained); lib/redact.ts controlReadings refuses a
// text whose control character lies inside or right next to one of these in any of its readings
export function homeSpans(text: string): [number, number][] {
  if (typeof text !== 'string' || !/users|home/i.test(text)) return []
  const out: [number, number][] = []
  const scan = (seg: string, base: number) => {
    const pre = lineBefore(text, base)
    const at = (rx: RegExp, keep: (m0: string, g: any, i: number) => boolean) => {
      rx.lastIndex = 0
      for (let m; (m = rx.exec(seg)); ) { if (!keep(m[0], m.groups ?? {}, m.index)) out.push([base + m.index, base + m.index + m[0].length]); if (!m[0]) rx.lastIndex++ }
    }
    at(WIN_HOME, (m0, g) => winRepl(m0, g.n) === m0)
    at(POSIX_HOME, (m0, g, i) => posixRepl(seg, m0, g.n ?? g.h, i, pre) === m0)
    at(DASH_HOME, (m0, g, i) => dashRepl(seg, m0, g.k, g.n, i) === m0)
    if (seg.includes('%')) at(PCT_HOME, (m0, g, i) => pctRepl(seg, m0, g.n, i) === m0)
  }
  let last = 0
  HTTP_URL.lastIndex = 0
  for (let m; (m = HTTP_URL.exec(text)); ) {
    scan(text.slice(last, m.index), last)
    if (maskUrl(m[0], lineBefore(text, m.index)) !== m[0]) out.push([m.index, m.index + m[0].length])  // a masked part inside an address: the whole address counts
    last = m.index + m[0].length
  }
  scan(text.slice(last), last)
  return out
}
