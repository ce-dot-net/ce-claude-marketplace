// The shell programs behind the mod's private (0600, atomic) writes and symlink-safe relevance-log appends.
// Pure strings: io/fs.ts and io/log.ts run them; the learn child (lib/trace.ts) appends through APPEND_SH too.

// O_APPEND through the shell: safe beside the Python hooks writing the same jsonl; size rotation as ace_relevance_logger.
// §24: <cwd>/.claude/data/logs is repo-controlled: a symlinked component or target is refused (row dropped).
// $1 = log file, $2 = cwd, stdin = rows.
export const APPEND_SH = 'umask 077; for p in "$2/.claude" "$2/.claude/data" "$(dirname "$1")" "$1"; do [ -L "$p" ] && exit 0; done; '
  + 'mkdir -p "$(dirname "$1")" || exit 0; [ -L "$1" ] && exit 0; '
  + 'if [ "$(wc -c <"$1" 2>/dev/null || echo 0)" -gt 52428800 ]; then b="${1%.jsonl}"; '
  // same chain as ace_relevance_logger (.1-.3): a repo-planted symlink or directory in the chain drops the row, nothing is moved
  + 'for i in 1 2 3; do if [ -L "$b.$i.jsonl" ] || [ -d "$b.$i.jsonl" ]; then exit 0; fi; done; '
  + 'mv -f "$b.2.jsonl" "$b.3.jsonl" 2>/dev/null; mv -f "$b.1.jsonl" "$b.2.jsonl" 2>/dev/null; mv -f "$1" "$b.1.jsonl"; fi; cat >> "$1"'

// §24: files holding prompts, tool records or traces: umask 077 (file 0600), the dir chmod 700, atomic create+rename.
// $1 = target path, stdin = content.
export const PRIVATE_WRITE_SH = 'umask 077; d=$(dirname "$1"); mkdir -p "$d" && chmod 700 "$d" && t="$d/.w$$.tmp" && cat > "$t" && mv -f "$t" "$1"'

// A tracked repo file (.ace/config.json, .gitignore) written without ever leaving the main checkout (security review
// 8.1.0, same rules as ace_project_context.safe_repo_write): no symlinked component or target, realpath(dir) under
// realpath(main), mktemp (O_EXCL, random name) + mv. $1 = main root, $2 = relative path, stdin = content.
// Exit 0 written, 3 a symlink, 4 outside the checkout, 5 io.
export const REPO_WRITE_SH = 'umask 022; m="$1"; r="$2"; case "/$r/" in */../*|*/./*) exit 4;; esac; c="$m"; '
  + 'for p in $(printf %s "$r" | tr "/" " "); do c="$c/$p"; [ -L "$c" ] && exit 3; done; '
  + 'd=$(dirname "$m/$r"); mkdir -p "$d" || exit 5; [ -L "$d" ] && exit 3; '
  + 'rd=$(cd "$d" && pwd -P) && rm_=$(cd "$m" && pwd -P) || exit 5; case "$rd/" in "$rm_"/*) ;; *) exit 4;; esac; '
  + 't=$(mktemp "$d/.ace-w-XXXXXXXX") || exit 5; cat > "$t" || { rm -f "$t"; exit 5; }; chmod 644 "$t"; '
  + '[ -L "$m/$r" ] && { rm -f "$t"; exit 3; }; mv -f "$t" "$m/$r" || { rm -f "$t"; exit 5; }'
export const REPO_WRITE_WHY: Record<number, string> = { 3: 'symlink', 4: 'outside the main checkout', 5: 'io error' }

// The band's [Remove] (cli 4.4.1 warning worktree_file_shadows_main): delete ONE worktree-local .ace/config.json,
// nothing else (same rules as ace_project_context.remove_shadow): the path ends in .ace/config.json, neither the file
// nor .ace is a symlink, it is a regular file, realpath(.ace) is under realpath(worktree root); rm goes through the
// resolved dir. $1 = file, $2 = worktree root. Exit 0 removed, 3 a symlink, 4 not ours / outside, 5 missing or io.
export const REMOVE_SHADOW_SH = 'f="$1"; r="$2"; case "$f" in */.ace/config.json) ;; *) exit 4;; esac; d=$(dirname "$f"); '
  + '[ -L "$d" ] && exit 3; [ -L "$f" ] && exit 3; [ -f "$f" ] || exit 5; '
  + 'rd=$(cd "$d" && pwd -P) && rr=$(cd "$r" && pwd -P) || exit 5; case "$rd/" in "$rr"/*) ;; *) exit 4;; esac; '
  + 'rm -f "$rd/config.json" || exit 5'
// realpath of a dir, or of a file's dir plus its name (a symlinked file followed first, at most 40 hops); empty when its
// dir does not exist. $1 = an absolute path.
export const REALPATH_SH = 'p="$1"; n=0; while [ -L "$p" ] && [ $n -lt 40 ]; do l=$(readlink "$p"); case "$l" in /*) p="$l";; *) p="${p%/*}/$l";; esac; n=$((n+1)); done; '
  + 'if [ -d "$p" ]; then cd "$p" && pwd -P; else cd "$(dirname "$p")" 2>/dev/null && printf "%s/%s" "$(pwd -P)" "$(basename "$p")"; fi'

// Round 5 F9: the ACE_TRACE_SINK write. Like PRIVATE_WRITE_SH (file 0600, atomic create+rename) but the dir is created 0700 only when
// it is missing: an existing (user-chosen) sink dir keeps its mode. $1 = target path, stdin = content.
// round 6: mktemp (O_EXCL, random name) for the temp file, never a predictable .w$$.tmp in a dir the user may share
export const SINK_WRITE_SH = 'umask 077; d=$(dirname "$1"); { [ -d "$d" ] || mkdir -p "$d"; } && t=$(mktemp "$d/.ace-w-XXXXXXXX") && { cat > "$t" && mv -f "$t" "$1" || { rm -f "$t"; exit 1; }; }'

// The tool-record append (hot path, one line per tool call): same 0600/0700 guarantees as PRIVATE_WRITE_SH, O_APPEND instead of a
// full rewrite (no rename: the file grows by one line; a symlinked target is refused). $1 = target path, stdin = the line(s).
export const PRIVATE_APPEND_SH = 'umask 077; d=$(dirname "$1"); mkdir -p "$d" && chmod 700 "$d" && [ ! -L "$1" ] && cat >> "$1"'

// Round 4 update lock: an atomic mkdir (exit 0 = this session holds it, else another one does). $1 = the lock path.
export const UPDATE_LOCK_SH = 'umask 077; mkdir "$1" 2>/dev/null'

// 8.4.14: the permission-denied debounce claim. An exclusive mkdir of $1 (its parent made first): exit 0 = this racer won, else another did.
// Claude Code 2.1.332 ignores { ifVersion } on $.fs.write, so the shell is the one atomic step on every build.
export const CLAIM_SH = 'umask 077; mkdir -p "${1%/*}" 2>/dev/null; mkdir "$1" 2>/dev/null'

// Round 4b: is $1 an executable regular file (symlinks followed)? exit 0 = yes. $.fs.stat has no mode bits.
export const IS_EXEC_SH = '[ -f "$1" ] && [ -x "$1" ]'

// 8.4.21: the OS account's home directory (NOT $HOME / XDG_*, which a project can set through its settings env): the passwd line of the current uid.
// glibc: name:pw:uid:gid:gecos:HOME:shell (7 fields); BSD / macOS `id -P`: name:pw:uid:gid:class:change:expire:gecos:HOME:shell (10 fields).
// A fixed PATH and absolute commands only: a project can put its own PATH into the env of a process we start (CWE-426). No `head`: acctHome() takes the first line.
export const ACCT_HOME_SH = 'PATH=/usr/bin:/bin; export PATH; { /usr/bin/getent passwd "$(/usr/bin/id -u)" 2>/dev/null || /usr/bin/id -P; }'
export function acctHome(line: string): string | null {
  const f = String(line ?? '').split('\n')[0]!.trim().split(':')
  const h = f.length >= 10 ? f[8] : f.length >= 7 ? f[5] : undefined
  if (!h || !h.startsWith('/') || h.split('/').includes('..')) return null
  let e = h.length
  while (e > 0 && h[e - 1] === '/') e--  // the trailing slashes by index (a pattern retried from every '/' of a run that a character ends)
  return h.slice(0, e) || null
}
