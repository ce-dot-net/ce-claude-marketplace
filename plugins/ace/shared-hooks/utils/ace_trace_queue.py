#!/usr/bin/env python3
"""8.1.4 trace delivery (ARCHITECTURE "Trace delivery"): the durable retry queue for learn traces, ONE module for both
chains. The mod's detached learn child imports this file too,
so a failed send is handled the same way whichever chain built the trace. Stdlib only.

<data root>/queue.key                per-install random HMAC key (0600, created once, atomically; never in a trace/log)
<data root>/trace-queue/<id>.json    {"v", "created_at", "next_at", "attempts", "last_error", "key_gen", "answered",
                                      "sent_at", "meta", "trace", "hmac"}
<data root>/trace-queue/inflight/    an entry being replayed (claimed by an atomic rename), or held during its first send
                                     (hold(): written before the send, resolved by settle(); a dead sender's claim is sent again)
<data root>/trace-queue/dead/        given up, expired, rejected, or a broken/unsigned file; kept 7 days (at most MAX_FILES /
                                     MAX_TOTAL), then a learn_removed row; only a rejected-token entry is ever revived

sent_at: the first send of the current key that may have reached the server, null = provably none. null counts only with
its proof "unsent" = [attempts, next_at] as this code wrote them: an older replayer copies the fields through but rewrites
one of the two. Anything else (absent, written by <= 8.4.9, or a stale proof) = created_at: possibly delivered.
Set: no send after sent_at + 23 h. null: cannot be doubled, kept 7 days, no attempts cap.
Only the engine sends the queue's Idempotency-Key; ace-cli draws a random one. So ace-cli gets only a trace that
provably never arrived, and after it only a proof of "not stored" allows another send by any route ("unkeyed" marks a
replay's ace-cli send while it runs). Without an engine a possibly delivered trace waits (engine_missing).
Other fields: forbidden_n = 403 answers so far; regen = new keys beyond key_gen 3 (<= 8.4.9 rejects a larger key_gen).

The queue id is ONLY the file name (`<id>.json`, 32 hex or a 36-char uuid); content never decides a path or the key.
Every entry carries HMAC-SHA256(key, {id, created_at, meta, trace}); replay sends only entries that verify and pass
the schema. The Idempotency-Key sent is the id (key_gen 0) or `<id>-r<key_gen>` after a `stored:false` answer.
Rows (the caller adds timestamp/source) never carry trace content.

`python3 ace_trace_queue.py --replay [--cwd DIR]`: one bounded replay run (async SessionStart, after a good learn).
`python3 -I ace_trace_queue.py --enqueue FILE JOB`: the mod launcher's parent queues a trace no child got.
`python3 -I ace_trace_queue.py --auth-held [--data-root DIR]`: prints the one "not logged in, traces NOT sent" line when
dead/ holds a rejected-token (last_error "auth") entry from the last 30 min, else nothing (the mod's once-per-session notice).
"""
import glob
import hashlib
import hmac as _hmac
import itertools
import json
import math
import os
import re
import stat
import sys
import time
import uuid

MAX_FILES = 200
MAX_FILE = 5 * 1024 * 1024
MAX_TOTAL = 50 * 1024 * 1024
# The server de-duplicates an Idempotency-Key per (org, project, key) for 24 h from its FIRST attempt (not extended,
# cleaned hourly): a replay after that could store a duplicate. ONE constant: the replay limit, from the first send.
REPLAY_WINDOW = 23 * 3600
UNSENT_KEEP = 7 * 86400    # a trace the server provably never got
DEAD_KEEP = 7 * 86400
BACKOFF = (60, 300, 1800, 7200, 43200)  # after failed attempt 1..5
MAX_ATTEMPTS = 6
FORBIDDEN_MAX_ATTEMPTS = 3  # 403 / no_access: retried with BACKOFF, after this many failed attempts dead/ with last_error "no_access"
MAX_KEY_GEN = 3            # the largest key_gen in a file (<= 8.4.9 rejects more): further new keys are counted in "regen"
IN_PROGRESS_WAIT = 75 * 60  # "duplicate in progress": the first request is still writing
QUOTA_WAIT = 12 * 3600      # 429 without Retry-After
PER_RUN = 5
# C744: an entry this version writes holds a trace the mod built and cleaned; it carries clean = CLEAN with its OWN signature (clean_sig, over
# the id, the mark and the entry's hmac), outside the signed part an older version checks, so an older session still verifies it unchanged.
# An entry without a valid mark (written by an older version, a swept leftover job file, a revived dead entry of an older version) is never
# resent: it is dropped once with a learn_lost row (reason old_version_dropped), votes in it too.
CLEAN = 744
LOG_TAIL = 4 * 1024 * 1024  # the sweep's look into the project log: its last bytes, rows longer than LOG_LINE skipped
LOG_LINE = 64 * 1024
CLAIM_STALE = 900   # a replayer sends at most 5 x 60 s; an older claim is a crashed one
HANDOVER_STALE = 1800  # a learn child runs at most 2 x 310 s; older job/trace files belong to a killed child
REPLAY_TIMEOUT = 60
AUTH_HELD_WINDOW_S = 30 * 60   # a dead/auth entry this young = the token is being rejected right now
AUTH_COUNT_WINDOW_S = 24 * 3600  # the number in the notice: dead/auth entries of the last hours
AUTH_HELD_MAX_FILES = 500      # entries parsed per check (newest first)
AUTH_HELD_LINE = "ACE: not logged in, traces are NOT sent (%d traces waiting / set aside). Please run `ace-cli login`."

_ID = re.compile(r"^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$")
_META = {"org": 128, "project": 128, "retrieval_id": 128, "hook": 64, "agent_type": 128, "session_id": 512}
_PRECONNECT = re.compile(r"\b(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH)\b")
_RETRY = re.compile(r'\[ace\] trace retry attempt=\d+/\d+ reason=(.*?) idempotency_key=[^\s"\\]+')  # core >= 3.7.0
_RETRY_MARK = "[ace] trace retry attempt="
_NOT_STORED_STATUS = {"401", "403", "422", "429"}
_AUTH_CODES = {"not_logged_in", "token_expired"}  # no_access (403) is NOT here: the server answers it for a transient project-check timeout
_REJECT_CODES = {"unbound", "project_not_found", "device_limit_exceeded"}
RESPONSE_TAG = "ace_trace_response "  # engine/learn.js: the last POST /traces answer, one stderr line


def enabled():
    return os.environ.get("ACE_TRACE_QUEUE", "1") != "0"


def valid_id(s):
    return isinstance(s, str) and bool(_ID.match(s))


def send_key(entry_id, key_gen):
    return entry_id if not key_gen else "%s-r%d" % (entry_id, key_gen)


# ---------- classification ----------

def _lines(text):
    """(engine response dict, dead letter dict, ace-cli error dict) found in the output; each the last one, or None."""
    resp = dl = err = None
    for line in text.splitlines():
        if line.startswith(RESPONSE_TAG):
            try:
                o = json.loads(line[len(RESPONSE_TAG):])
                resp = o if isinstance(o, dict) else resp
            except (ValueError, RecursionError):  # 3.10 (the floor) raises RecursionError on deeply nested JSON
                pass
            continue
        i = line.find("{")
        if i < 0:
            continue
        try:
            o = json.loads(line[i:])
        except (ValueError, RecursionError):
            continue
        if not isinstance(o, dict):
            continue
        if o.get("event") == "ace_trace_dead_letter":
            dl = o
        elif isinstance(o.get("error"), dict) and isinstance(o["error"].get("code"), str):
            err = o["error"]
    return resp, dl, err


def _cli_not_stored(text):
    """ace-cli >= 4.4.4 `learn --no-stream --json` result {"success": false, "stored": false, ...} (pretty-printed,
    so decoded from a line that starts with "{"), or None. A look-alike inside a JSON string never starts a line."""
    dec = json.JSONDecoder()
    for m in itertools.islice(re.finditer(r"(?m)^\{", text), 20):  # bounded: a failed raw_decode costs O(position)
        try:
            o = dec.raw_decode(text, m.start())[0]
        except (ValueError, RecursionError):
            continue
        if isinstance(o, dict) and o.get("success") is False and o.get("stored") is False:
            return o
    return None


def _int(v):
    return v if isinstance(v, int) and not isinstance(v, bool) else None


def response_of(output):
    """The engine's last POST /traces answer in the output, or None."""
    return _lines(str(output or ""))[0]


def is_feedback_only(trace):
    """The vote trace (mod io/vote.ts): a feedback object, no tool steps, an empty task."""
    return (isinstance(trace, dict) and isinstance(trace.get("feedback"), dict) and not trace.get("trajectory")
            and str(trace.get("task") or "").removeprefix("User request: ").strip() == "")


def classify(code, output, keyed=True, answered=False, feedback_only=False):
    """(action, error_class); action is ok | requeue | dead | lost. keyed = the send carried the queue's stable
    Idempotency-Key (the engine); answered = an earlier attempt with this key got a real 200/202.
    feedback_only = the trace is a vote: the server books it and answers stored:false by design ("feedback-only early
    exit"), so that answer is ("ok", "vote_delivered"), never not_stored."""
    text = str(output or "")
    resp, dl, err = _lines(text)
    if resp is not None:  # the engine saw the answer itself: decide on status and `stored`/`duplicate`, never `message`
        st = _int(resp.get("status"))
        if st is None:
            return "requeue", "network"
        if st in (200, 202):
            if feedback_only and (resp.get("stored") is False or resp.get("feedback_only") is True):
                return "ok", "vote_delivered"
            if resp.get("stored") is False:
                return "requeue", "not_stored"
            if "stored" in resp and resp["stored"] is not True:  # null (server fix: the first send still runs) or junk
                return "requeue", "in_progress"
            if resp.get("duplicate") is True:
                msg = str(resp.get("message") or "").lower()
                if "in progress" in msg or not answered:
                    return "requeue", "in_progress"
            return "ok", None
        if st == 429:
            return "requeue", "quota"
        if st == 401:
            return "dead", "auth"
        if st == 403:
            return "requeue", "forbidden"
        if st == 422:
            return "dead", "invalid"
        if 400 <= st < 500:
            return "dead", "4xx"
        if st == 503 and resp.get("error_code") == "PG_STATEMENT_TIMEOUT":
            return "requeue", "pg_timeout"
        if st in (502, 503):
            return "requeue", "gateway_5xx"
        return ("requeue", "server_5xx") if keyed else ("lost", "server_5xx")
    if "ace_trace_quota_exceeded" in text:
        return "requeue", "quota"
    if code == 0:
        return "ok", None
    cli = _cli_not_stored(text)  # ace-cli >= 4.4.4: exit 1, the server answered but did not store (or quota)
    if cli is not None:
        if cli.get("quota_exceeded") is True:
            return "requeue", "quota"
        return ("ok", "vote_delivered") if feedback_only else ("requeue", "not_stored")
    ecode = err.get("code") if err else None
    if ecode == "no_access":
        return "requeue", "forbidden"
    if ecode in _AUTH_CODES or (ecode is None and not keyed and code in (3, 4)):  # ace-cli: exit 3/4 = auth
        return "dead", "auth"
    if ecode in _REJECT_CODES:
        return "dead", "4xx"
    st = _int(dl.get("status")) if dl else None
    if st is None and err:
        st = _int(err.get("status"))
    if st is None:
        m = re.search(r"Server error \((\d{3})\)", text)
        st = int(m.group(1)) if m else None
    if st is not None:
        if st == 401:
            return "dead", "auth"
        if st == 403:
            return "requeue", "forbidden"
        if st == 422:
            return "dead", "invalid"
        if st == 429:
            return "requeue", "quota"
        if 400 <= st < 500:
            return "dead", "4xx"
        if st in (502, 503) and keyed:
            return "requeue", "gateway_5xx"
        return ("requeue", "server_5xx") if keyed else ("lost", "server_5xx")
    low = text.lower()
    if low.startswith("nothing sent: engine missing"):  # a replay that may only go out under its own key: it waits
        return "requeue", "engine_missing"
    if "failed to read transcript" in low or low.strip() == "cli_not_found" or low.startswith("nothing sent"):
        return "requeue", "not_sent"
    if dl is not None or _PRECONNECT.search(text):  # the core's attempts all failed without any answer
        return "requeue", "network"
    if code is None and ("timeout" in low or "timed out" in low):
        return ("requeue", "timeout") if keyed else ("lost", "timeout")
    if "timed out" in low:
        return ("requeue", "timeout") if keyed else ("lost", "timeout")
    return "lost", "unknown"


def _never_stored(cls, output):
    """Proof that this send, every retry inside it included, stored nothing; anything unproven is False."""
    if cls == "not_stored":
        return True
    text = str(output or "")
    reasons = _RETRY.findall(text)
    attempts = _int((_lines(text)[1] or {}).get("attempts")) or 1
    if text.count(_RETRY_MARK) != len(reasons) or len(reasons) < attempts - 1 or not all(r in _NOT_STORED_STATUS or _PRECONNECT.search(r) for r in reasons):
        return False
    if cls == "network":  # the LAST error must be a pre-connect one too, not only a retry's
        return bool(_PRECONNECT.search(_RETRY.sub("", text)))
    return cls in ("not_sent", "engine_missing", "quota", "forbidden", "auth", "invalid")


def _deadline(e):
    """No send after this: 23 h from the first send the server may have got, else 7 days from creation."""
    return e["created_at"] + UNSENT_KEEP if e["sent_at"] is None else e["sent_at"] + REPLAY_WINDOW


def _expired(e, reason):
    if e["sent_at"] is not None:
        reason = "engine_missing" if e.get("last_error") == "engine_missing" else "maybe_delivered_expired"
    return _row("learn_expired", e["id"], e["meta"], e["attempts"], e.get("last_error"), reason, e.get("trace"))


def _retry_after(output):
    resp = response_of(output) or {}
    ra = resp.get("retry_after")
    try:
        ra = float(ra)
    except (TypeError, ValueError):
        return None
    return ra if math.isfinite(ra) and 0 <= ra <= 7 * 86400 else None


def _next_at(cls, attempts, now, output):
    """When to try again after failed attempt `attempts` (1-based)."""
    base = BACKOFF[min(max(attempts, 1), len(BACKOFF)) - 1]
    ra = _retry_after(output)
    if cls in ("in_progress", "engine_missing"):
        return now + IN_PROGRESS_WAIT
    if cls == "quota":
        return now + (ra if ra is not None else QUOTA_WAIT)
    if ra is not None:
        return now + max(base, ra)
    return now + base


# ---------- weak rejection ----------
# feedback.detect_source "model_weak" is booked by the server only while it announces "weak_rejection"; an unknown detect_source is booked at full
# strength. The mod checks the switch when it takes the vote (io/state.ts takeVote), but a queued trace is replayed up to REPLAY_WINDOW later:
# replay() is the ONE place every queued trace passes before it is handed to a sender, so it checks again. The switch is the mod's
# weak-rejection-<hash>.json of the entry's org/project binding ({on: true, org, project, at}), fresh = younger than 6 h (the vote age
# limit; mod lib/cohort.ts storedWeakRejection). Anything unreadable counts as off (fail closed).
WEAK_MAX_AGE = 6 * 3600
WEAK_SKEW = 300


def weak_rejection_file(org, project):
    """The mod's switch file of a binding (mod lib/cohort.ts switchFileFor: sha256 of org NUL project, 16 hex); no org = ''."""
    h = hashlib.sha256(("%s\0%s" % (org or "", project)).encode("utf-8")).hexdigest()[:16]
    return "weak-rejection-%s.json" % h


def weak_rejection_on(root, meta, now):
    try:
        org, project = meta.get("org"), meta.get("project")
        with open(os.path.join(str(root), weak_rejection_file(org, project)), "r", encoding="utf-8") as f:
            d = json.load(f)
        at = d.get("at")
        return (d.get("on") is True and (d.get("org") or None) == (org or None) and d.get("project") == project
                and _num(at) and -WEAK_SKEW < now - at < WEAK_MAX_AGE)
    except Exception:
        return False


def is_weak(trace):
    fb = trace.get("feedback") if isinstance(trace, dict) else None
    return isinstance(fb, dict) and fb.get("detect_source") == "model_weak"


# ---------- rows ----------

def _row(event, entry_id, meta, attempts, cls=None, reason=None, trace=None):
    meta = meta if isinstance(meta, dict) else {}
    r = {"event": event}
    if reason:
        r["reason"] = reason
    if cls:
        r["error_class"] = cls
    r.update(attempts=attempts, trace_id=entry_id, agent_type=meta.get("agent_type") or "main",
             hook=meta.get("hook"), project_id=meta.get("project"))
    if meta.get("hook") == "VoteCast" and is_feedback_only(trace):  # a vote (mod io/vote.ts queueVote): its rows are its terminal rows, joinable by kind and count
        fb = trace["feedback"]
        r.update(kind=fb.get("kind"), ids=len(fb.get("applied_log_ids") or []))
    return r


# ---------- files ----------

def _safe_dir(path):
    """mkdir 0700 and refuse a symlink anywhere we write; True when usable."""
    try:
        st = os.lstat(path)
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
            return False
    except FileNotFoundError:
        try:
            os.makedirs(path, mode=0o700, exist_ok=True)
        except OSError:
            return False
        if os.path.islink(path):
            return False
    except OSError:
        return False
    try:
        os.chmod(path, 0o700)
    except OSError:
        return False
    return True


def _write(path, text):
    """Atomic private write: O_EXCL|O_NOFOLLOW temp file (0600) + rename. Raises on failure."""
    d = os.path.dirname(path)
    tmp = os.path.join(d, ".w-%s.tmp" % uuid.uuid4().hex)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        with os.fdopen(fd, "w") as f:
            f.write(text)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _read_raw(path, limit=MAX_FILE + 4096):
    """Parsed JSON of a regular file, never through a symlink, bounded; None when unusable."""
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError:
        return None
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return None
        with os.fdopen(fd, "rb") as f:
            fd = None
            data = f.read(limit + 1)
        return None if len(data) > limit else json.loads(data.decode("utf-8"))
    except (OSError, ValueError, UnicodeDecodeError):
        return None
    finally:
        if fd is not None:
            os.close(fd)


def _key_path(qdir):
    return os.path.join(os.path.dirname(str(qdir).rstrip(os.sep)), "queue.key")


def load_key(qdir):
    """The per-install HMAC key (32 bytes), created once (0600, atomic link of a temp file); None when unusable.
    A broken or symlinked key is refused, never replaced: entries signed with it would stop verifying."""
    p = _key_path(qdir)
    if not _safe_dir(os.path.dirname(p)):
        return None
    for _ in range(2):
        raw = None
        try:
            fd = os.open(p, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
            try:
                if not stat.S_ISREG(os.fstat(fd).st_mode) or stat.S_IMODE(os.fstat(fd).st_mode) & 0o077:
                    return None
                raw = os.read(fd, 200).decode("ascii", "replace").strip()
            finally:
                os.close(fd)
        except FileNotFoundError:
            import secrets
            tmp = "%s.%s.tmp" % (p, uuid.uuid4().hex)
            try:
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
                with os.fdopen(fd, "w") as f:
                    f.write(secrets.token_hex(32) + "\n")
                try:
                    os.link(tmp, p)  # create-if-absent: two writers never both win
                except FileExistsError:
                    pass
            except OSError:
                return None
            finally:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
            continue
        except OSError:
            return None
        return bytes.fromhex(raw) if raw and re.fullmatch(r"[0-9a-f]{64}", raw) else None
    return None


def _canon(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True, default=str).encode("utf-8")


def sign(key, obj):
    """HMAC-SHA256 hex of a JSON object (sorted, compact); "" without a key."""
    return _hmac.new(key, _canon(obj), hashlib.sha256).hexdigest() if key else ""


def _signed_part(entry_id, e):
    return {"id": entry_id, "created_at": e.get("created_at"), "meta": e.get("meta"), "trace": e.get("trace")}


def _clean_part(entry_id, e):
    """C744: what the mark's own signature covers (never part of _signed_part: an older version verifies the entry without it)"""
    return {"id": entry_id, "clean": e.get("clean"), "hmac": e.get("hmac")}


def marked(entry_id, e, key):
    """C744: the entry carries this version's mark with a valid signature of its own"""
    return (e.get("clean") == CLEAN and isinstance(e.get("clean_sig"), str) and e["clean_sig"].isascii() and key is not None
            and _hmac.compare_digest(e["clean_sig"], sign(key, _clean_part(entry_id, e))))


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _integral(x):
    """an integral number is an int id (JSON 102.0 too: JS cannot tell it from 102, so every path counts it); 102.5 is none"""
    return (isinstance(x, int) and not isinstance(x, bool)) or (isinstance(x, float) and math.isfinite(x) and x == int(x))


def _covers(ids, trace):
    """8.4.12, the sender's rule (mod/lib/evidence.ts coveredBy, engine/learn.js; cases in tests-fixtures/applied-cap): a list longer than the cap is only ever sent
    when the trace's shown_by_retrieval entries (shown_log_ids) together hold EVERY id."""
    sbr = trace.get("shown_by_retrieval") if isinstance(trace, dict) else None
    # an entry counts only with a non-empty string retrieval_id AND shown_log_ids a non-empty list of integers (the mod's shownByRetrieval)
    ok = [e for e in (sbr if isinstance(sbr, list) else []) if isinstance(e, dict) and isinstance(e.get("retrieval_id"), str) and e["retrieval_id"]
          and isinstance(e.get("shown_log_ids"), list) and e["shown_log_ids"] and all(_integral(x) for x in e["shown_log_ids"])]
    shown = {x for e in ok for x in e["shown_log_ids"]}
    return bool(shown) and all(x in shown for x in ids)


def _valid_meta(m, trace=None):
    if not isinstance(m, dict) or set(m) - set(_META) - {"applied_log_ids"}:
        return False
    for k, n in _META.items():
        v = m.get(k)
        if v is not None and not (isinstance(v, str) and len(v) <= n):
            return False
    ids = m.get("applied_log_ids", [])
    return isinstance(ids, list) and all(_int(x) is not None for x in ids) and (len(ids) <= 100 or _covers(ids, trace))


def _valid_entry(e):
    return (isinstance(e, dict) and e.get("v") == 1 and _num(e.get("created_at")) and _num(e.get("next_at"))
            and _int(e.get("attempts")) is not None and 1 <= e["attempts"] <= MAX_ATTEMPTS
            and _int(e.get("key_gen", 0)) is not None and 0 <= e.get("key_gen", 0) <= MAX_KEY_GEN
            and isinstance(e.get("answered", False), bool)
            and (e.get("sent_at") is None or _num(e.get("sent_at")))
            and _int(e.get("regen", 0)) is not None and 0 <= e.get("regen", 0) <= 1000
            and _int(e.get("forbidden_n", 0)) is not None and e.get("forbidden_n", 0) >= 0
            and (e.get("last_error") is None or isinstance(e.get("last_error"), str))
            and _valid_meta(e.get("meta"), e.get("trace")) and isinstance(e.get("trace"), dict)
            and _int(e.get("clean", 0)) is not None and (e.get("clean_sig") is None or isinstance(e.get("clean_sig"), str))
            and isinstance(e.get("hmac"), str) and len(e["hmac"]) == 64)


def _sent_at(e):
    """The entry's sent_at; null only while its proof matches, else created_at (possibly delivered)."""
    s = e.get("sent_at", e.get("created_at"))
    if s is None and e.get("unsent") != [e.get("attempts"), e.get("next_at")]:
        return e.get("created_at")
    return s


def _load(path, name, key):
    """(entry with "id" from the NAME, None) or (None, "invalid" | "unsigned")."""
    stem = name[:-5] if name.endswith(".json") else ""
    if not valid_id(stem):
        return None, "invalid"
    e = _read_raw(path)
    if not _valid_entry(e):
        return None, "invalid"
    # C744: a non-ASCII signature makes compare_digest raise (it stopped every replay): it is one unsigned entry, the rest go on
    if not key or not e["hmac"].isascii() or not _hmac.compare_digest(e["hmac"], sign(key, _signed_part(stem, e))):
        return None, "unsigned"
    e = dict(e)
    e["id"] = stem
    e["key_gen"] = e.get("key_gen", 0) + e.pop("regen", 0)
    e.setdefault("answered", False)
    e["sent_at"] = _sent_at(e)
    e["key"] = send_key(stem, e["key_gen"])
    return e, None


def _dump(e):
    d = {k: v for k, v in e.items() if k not in ("id", "key", "unsent", "regen")}
    if d.get("key_gen", 0) > MAX_KEY_GEN:
        d["key_gen"], d["regen"] = MAX_KEY_GEN, d["key_gen"] - MAX_KEY_GEN
    if "sent_at" in d and d["sent_at"] is None:
        d["unsent"] = [d.get("attempts"), d.get("next_at")]
    return json.dumps(d, default=str)


def _names(d):
    try:
        return [n for n in os.listdir(d) if n.endswith(".json")]
    except OSError:
        return []


def _queued(qdir):
    out = []
    for sub in ("", "inflight"):
        d = os.path.join(str(qdir), sub)
        for n in _names(d):
            p = os.path.join(d, n)
            if not os.path.islink(p) and os.path.isfile(p):
                out.append(p)
    return out


def _dead_name(stem):
    return (stem if valid_id(stem) else "invalid-" + uuid.uuid4().hex) + ".json"


def _to_dead(qdir, src_path, stem, now, entry=None):
    """Move a file into dead/ under a safe base name (then rewrite it as `entry`); mtime = now (the 7-day clock).
    False when the file was gone: another process has it, nothing was written."""
    d = os.path.join(str(qdir), "dead")
    if not (_safe_dir(str(qdir)) and _safe_dir(d)):
        if src_path:
            try:
                os.unlink(src_path)
            except OSError:
                pass
        return True
    dst = os.path.join(d, _dead_name(stem))
    try:
        if src_path:
            os.rename(src_path, dst)  # first: only the process that moves it writes a copy and a row
        if entry is not None:
            _write(dst, _dump(entry))
        os.utime(dst, (now, now))
    except FileNotFoundError:
        return False
    except OSError:
        if src_path:
            try:
                os.unlink(src_path)
            except OSError:
                pass
    return True


def _trim_dead(qdir, now):
    """dead/ entries leave by age (DEAD_KEEP) and, oldest first, beyond MAX_FILES / MAX_TOTAL; a learn_removed row each."""
    d = os.path.join(str(qdir), "dead")
    if os.path.islink(d):
        return []
    found = []
    for n in _names(d):
        p = os.path.join(d, n)
        try:
            st = os.lstat(p)
        except OSError:
            continue
        found.append((st.st_mtime, n, p, st.st_size))
    rows, kept, total = [], 0, 0
    for mtime, n, p, size in sorted(found, reverse=True):
        if now - mtime > DEAD_KEEP:
            why = "dead_age"
        elif kept >= MAX_FILES or total + size > MAX_TOTAL:
            why = "dead_full"
        else:
            kept, total = kept + 1, total + size
            continue
        e = _read_raw(p)
        e = e if _valid_entry(e) else {}
        try:
            if os.lstat(p).st_mtime != mtime:  # rewritten since the listing (revived and dead again): a new entry
                continue
            os.unlink(p)
        except OSError:
            continue
        rows.append(_row("learn_removed", n[:-5] if valid_id(n[:-5]) else None, e.get("meta"), e.get("attempts", 0),
                         e.get("last_error"), why, e.get("trace")))
    return rows


def _put(qdir, entry_id, entry, name=None):
    """Write an entry (queued, or `name` under the queue dir) under the caps; the reason it was not written, or None."""
    if not _safe_dir(str(qdir)):
        return "unsafe_dir"
    text = _dump(entry)
    size = len(text.encode("utf-8"))
    if size > MAX_FILE:
        return "too_large"
    have = [p for p in _queued(qdir) if not os.path.basename(p).startswith(entry_id + ".")]  # not this entry's own files
    if len(have) >= MAX_FILES:
        return "queue_full"
    total = 0
    for p in have:
        try:
            total += os.path.getsize(p)
        except OSError:
            pass
    if total + size > MAX_TOTAL:
        return "queue_full"
    try:
        _write(os.path.join(str(qdir), name or entry_id + ".json"), text)
    except OSError:
        return "write_failed"
    return None


# ---------- the original send ----------

def _entry(key, entry_id, trace, meta, now, cls, clean=False):
    """A new signed entry after (or, for hold(), during) the first send: possibly delivered until proven otherwise. C744: clean=True only
    for a trace this version's mod built and cleaned (the mod's launcher and hand-over); any other trace (a swept legacy learn-job file)
    gets no mark, so the replay drops it unsent."""
    e = {"v": 1, "created_at": now, "next_at": now, "attempts": 1, "last_error": cls, "key_gen": 0, "answered": False,
         "sent_at": now, "meta": meta, "trace": json.loads(json.dumps(trace, default=str))}
    e["hmac"] = sign(key, _signed_part(entry_id, e))
    if clean:
        e["clean"] = CLEAN
        e["clean_sig"] = sign(key, _clean_part(entry_id, e))
    return e


def _after_send(e, cls, output, now):
    """What the first send's answer decides about its entry."""
    e.update(last_error=cls, next_at=_next_at(cls, 1, now, output), key_gen=1 if cls == "not_stored" else 0,
             answered=cls != "not_stored" and _int((response_of(output) or {}).get("status")) in (200, 202))
    if _never_stored(cls, output):
        e["sent_at"] = None
    if cls == "forbidden":
        e["forbidden_n"] = 1


def hold(qdir, entry_id, trace, meta, now=None, on=None, clean=False):
    """Write-ahead for a KEYED first send: the entry sits claimed in inflight/ until settle() / release(). A sender that
    dies leaves a claim that replay() takes back after CLAIM_STALE (longer than any send) and sends with the same key.
    Returns the claim path, or None (queue off or unusable: the send goes on unprotected)."""
    if not (enabled() if on is None else on) or not valid_id(entry_id) or not _valid_meta(meta, trace) or not isinstance(trace, dict):
        return None
    now = time.time() if now is None else now
    key = load_key(qdir)
    if key is None or not _safe_dir(str(qdir)) or not _safe_dir(os.path.join(str(qdir), "inflight")):
        return None
    name = os.path.join("inflight", "%s.%d.json" % (entry_id, int(now)))
    if _put(qdir, entry_id, _entry(key, entry_id, trace, meta, now, "child_killed", clean), name):
        return None
    return os.path.join(str(qdir), name)


def drop(path):
    """True when this call removed it. False for a claim: it was taken back (the queue owns the trace now) or stays."""
    try:
        os.unlink(path)
    except OSError:
        return False
    return True


def release(qdir, entry_id, held):
    """The held send is done: nothing of it stays. A claim already taken back (a sender slower than CLAIM_STALE) sits in
    the queue under its id."""
    if held:
        drop(held if os.path.lexists(held) else os.path.join(str(qdir), entry_id + ".json"))


def settle(qdir, entry_id, trace, meta, code, output, now=None, on=None, keyed=True, held=None, clean=False):
    """After the ORIGINAL send of a built trace: rows to log (the trace is queued, sent to dead/, or lost). `held` = hold()'s
    claim: it is resolved here."""
    def keep(cls, reason):  # the claim becomes the queued entry; if even that fails it stays for replay() to take back
        try:
            os.rename(held, os.path.join(str(qdir), entry_id + ".json"))
        except OSError:
            return []
        return [_row("learn_requeued", entry_id, meta, 1, cls, reason, trace)]

    if held:
        if code is not None and code < 0:  # the sender was killed by a signal: the claim is the entry, send it again
            return keep("child_killed", "child_killed")
        if not os.path.lexists(held):  # taken back already: the replay owns it
            if classify(code, output, keyed=keyed, feedback_only=is_feedback_only(trace))[0] == "ok":
                release(qdir, entry_id, held)
            return []
    now = time.time() if now is None else now
    rows = _settle(qdir, entry_id, trace, meta, code, output, now, on, keyed, clean)
    if held:
        if (rows and rows[0].get("reason") in ("write_failed", "unsafe_dir", "no_key")
                and classify(code, output, keyed=keyed)[0] == "requeue"):  # a local failure, and a resend is safe
            e = _read_raw(held)
            if isinstance(e, dict):  # its backoff and 403 count must survive, or it is sent again at once
                _after_send(e, rows[0]["error_class"], output, now)
                try:
                    _write(held, _dump(e))
                except OSError:
                    return []  # stays claimed: replay() takes it back after CLAIM_STALE
            return keep(rows[0]["error_class"], "send_failed")
        drop(held)  # last: a crash before this leaves the claim, never nothing
    return rows


def _settle(qdir, entry_id, trace, meta, code, output, now, on, keyed, clean=False):
    action, cls = classify(code, output, keyed=keyed, feedback_only=is_feedback_only(trace))
    if action == "ok":
        return [_row(cls, entry_id, meta, 1, trace=trace)] if cls else []
    if not valid_id(entry_id):
        return [_row("learn_lost", None, meta, 1, cls, "bad_id", trace=trace)]
    if not (enabled() if on is None else on):
        return [_row("learn_lost", entry_id, meta, 1, cls, "queue_disabled", trace=trace)]
    if action == "lost":
        return [_row("learn_lost", entry_id, meta, 1, cls, "maybe_sent", trace=trace)]
    if not _valid_meta(meta, trace) or not isinstance(trace, dict):
        return [_row("learn_lost", entry_id, meta, 1, cls, "invalid_meta", trace=trace)]
    key = load_key(qdir)
    if key is None:
        return [_row("learn_lost", entry_id, meta, 1, cls, "no_key" if _safe_dir(str(qdir)) else "unsafe_dir")]
    e = _entry(key, entry_id, trace, meta, now, cls, clean)
    _after_send(e, cls, output, now)
    maybe = action == "requeue" and not keyed and e["sent_at"] is not None  # ace-cli: never a second random key
    if action == "dead" or maybe:
        _to_dead(qdir, None, entry_id, now, entry=e)
        return [_row("learn_lost", entry_id, meta, 1, cls, "maybe_sent" if maybe else "rejected", trace=trace)] + _trim_dead(qdir, now)
    if e["next_at"] > _deadline(e):
        _to_dead(qdir, None, entry_id, now, entry=e)
        return [_expired(dict(e, id=entry_id), "window")] + _trim_dead(qdir, now)
    why = _put(qdir, entry_id, e)
    if why:
        return [_row("learn_lost", entry_id, meta, 1, cls, why, trace=trace)]
    return [_row("learn_requeued", entry_id, meta, 1, cls, "send_failed", trace=trace)]


# ---------- replay ----------

def _prune(qdir, now, key):
    rows = []
    infl = os.path.join(qdir, "inflight")
    for n in _names(infl):  # <id>.<claim epoch>.json: the claim time travels with the rename (an mtime would not)
        p = os.path.join(infl, n)
        stem, _, at = n[:-5].rpartition(".")
        try:
            if os.path.islink(p) or not valid_id(stem) or not at.isdigit():
                if _to_dead(qdir, p, stem, now):
                    rows.append(_row("learn_lost", stem if valid_id(stem) else None, None, 0, "invalid", "invalid"))
            elif now - int(at) > CLAIM_STALE:
                os.rename(p, os.path.join(qdir, stem + ".json"))  # a dead sender's claim (attempt already counted)
                for f in glob.glob(os.path.join(os.path.dirname(qdir), "tmp", "ace-trace-%s.*" % stem)):
                    drop(f)  # its trace files: the entry carries the trace, the orphan sweep must not call it lost
        except OSError:
            pass
    for n in _names(qdir):
        p = os.path.join(qdir, n)
        if os.path.islink(p):
            continue
        e, why = _load(p, n, key)
        if e is None:
            if _to_dead(qdir, p, n[:-5], now):
                rows.append(_row("learn_lost", n[:-5] if valid_id(n[:-5]) else None, None, 0, why, why))
        elif now > _deadline(e) and _to_dead(qdir, p, e["id"], now, entry=e):
            rows.append(_expired(e, "max_age"))
    return rows + _trim_dead(qdir, now)


def token_mtime():
    """mtime of the global token file (the file ace_cli._auth_fp hashes), None without one."""
    try:
        p = (os.environ.get("ACE_CONFIG_PATH")
             or os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config"), "ace", "config.json"))
        return os.stat(p).st_mtime
    except OSError:
        return None


def revive_dead_auth(qdir, key, now, tok_mtime, limit=PER_RUN):
    """8.4.7: dead/ entries with last_error "auth" (a 401'd trace) go back into the queue once the token file was written AFTER
    the entry died (its dead/ mtime = the death): the same signal that ends the auth hold. Bounded by the entry's deadline
    (_deadline less 5 minutes), PER_RUN per run, oldest first. The promotion is ONE atomic rename of dead/<id>.json into the
    queue (no copy, no claim file, no rewrite: overlapping runs cannot both win the rename, a crash leaves the entry in dead/ or
    in the queue, never in both; it keeps its attempts and next_at, so the replay handles it as any due entry). A second 401 on the replay makes it dead again with a
    newer mtime, so it is not revived again until the token changes once more (no loop). Returns the rows."""
    rows = []
    d = os.path.join(qdir, "dead")
    if tok_mtime is None or not key or not os.path.isdir(d) or os.path.islink(d) or not _safe_dir(str(qdir)):
        return rows
    cand = []
    for n in _names(d):
        p = os.path.join(d, n)
        try:
            if os.path.islink(p) or not os.path.isfile(p) or os.lstat(p).st_mtime >= tok_mtime:
                continue
            with open(p, "rb") as f:
                head = f.read(300)  # last_error sits before meta and trace: skip the others without reading them whole
        except OSError:
            continue
        if b'"last_error": ' in head and b'"last_error": "auth"' not in head:
            continue
        e, _ = _load(p, n, key)
        if e and e.get("last_error") == "auth" and now <= _deadline(e) - 300:
            cand.append(e)
    have = len(_queued(qdir))
    infl = {n.split(".")[0] for n in _names(os.path.join(qdir, "inflight"))}  # claims are named <id>.<epoch>.json
    for e in sorted(cand, key=lambda x: x["created_at"])[:limit]:
        dst = os.path.join(qdir, e["id"] + ".json")
        src = os.path.join(d, e["id"] + ".json")
        if have >= MAX_FILES or os.path.lexists(dst) or e["id"] in infl:
            continue
        try:
            os.rename(src, dst)  # the one atomic step: whoever renames it owns it
            if os.lstat(dst).st_mtime >= tok_mtime:  # replaced since the scan (died again): not ours to revive, put it back
                os.rename(dst, src)
                continue
        except OSError:
            continue
        have += 1  # no rewrite: a rewrite could recreate the file a concurrent replayer has just claimed; the entry keeps its attempts
        rows.append(_row("learn_requeued", e["id"], e["meta"], 1, "requeued_auth", "token_changed", e["trace"]))
    return rows


def _settle_replay(qdir, name, claimed, e, res, now, sent_before):
    """The decision after one replay send; returns the row. The claim is resolved by the caller's finally."""
    code, out = res[0], res[1]
    keyed = res[2] if len(res) > 2 else True
    att = e["attempts"]
    action, cls = classify(code, out, keyed=keyed, answered=e["answered"], feedback_only=is_feedback_only(e["trace"]))
    e["last_error"] = cls
    if _never_stored(cls, out):  # not_stored: the next key was never seen; else this send changed nothing
        e["sent_at"] = None if cls == "not_stored" else sent_before
        if action == "requeue" and e["sent_at"] is None:  # no attempts cap, the backoff stays at its 12 h end
            e["attempts"] = att = min(att, MAX_ATTEMPTS - 1)
    elif action == "requeue" and sent_before is None:
        e["attempts"] = att = 1  # the first send the server may have got: the attempts cap starts here
    if _never_stored(cls, out):
        e.pop("unkeyed", None)  # proof: whatever comes next, a dead/ copy that may be revived included, is not marked
    elif action == "requeue" and not keyed:
        action = "lost"  # ace-cli's random key: nothing may send this trace again
    resp = response_of(out) or {}
    if _int(resp.get("status")) in (200, 202):
        e["answered"] = True
    if action == "ok":
        os.unlink(claimed)
        return _row(cls or "learn_replayed", e["id"], e["meta"], att, trace=e["trace"])
    if cls == "forbidden":
        e["forbidden_n"] = e.get("forbidden_n", 0) + 1
    if action == "requeue" and cls == "forbidden" and e["forbidden_n"] >= FORBIDDEN_MAX_ATTEMPTS:
        e["last_error"] = "no_access"
        _to_dead(qdir, claimed, e["id"], now, entry=e)
        return _row("learn_lost", e["id"], e["meta"], att, "no_access", "rejected", trace=e["trace"])
    if action == "requeue" and cls == "not_stored":  # nothing was stored: kept like a never-sent one, under a new key
        e["key_gen"] += 1
        e["answered"] = False  # a new key starts a new server-side record
    waiting = cls in ("in_progress", "engine_missing")
    if action == "requeue" and waiting:
        e["attempts"] = att = max(att - 1, 1)  # waiting (for the first send, or for the engine) is no failed attempt
    if action == "requeue" and (att < MAX_ATTEMPTS or waiting):
        e["next_at"] = _next_at(cls, att, now, out)
        if e["next_at"] > _deadline(e):
            _to_dead(qdir, claimed, e["id"], now, entry=e)
            return _expired(e, "window")
        _write(os.path.join(qdir, name), _dump(e))
        os.unlink(claimed)
        return _row("learn_requeued", e["id"], e["meta"], att, cls, "replay_failed", trace=e["trace"])
    if action == "lost":
        _to_dead(qdir, claimed, e["id"], now, entry=e)
        return _row("learn_lost", e["id"], e["meta"], att, cls, "maybe_sent", trace=e["trace"])
    _to_dead(qdir, claimed, e["id"], now, entry=e)
    return _row("learn_lost", e["id"], e["meta"], att, cls, "rejected" if action == "dead" else "gave_up", trace=e["trace"])


def replay(qdir, send, now=None, limit=PER_RUN, token_mtime=token_mtime, log=None):
    """Send due entries oldest first, at most `limit`; send(entry) -> (exit_code_or_None, output[, keyed]). The entry carries
    never_sent and going_unkeyed(), which a sender calls before it uses a key of its own.
    A broken or unsigned file goes to dead/ and never blocks the others. attempts rises BEFORE the send, so a replayer
    that dies mid-send cannot loop: its claim comes back after CLAIM_STALE and ends in dead/ after MAX_ATTEMPTS."""
    if not enabled():
        return []
    qdir = str(qdir).rstrip(os.sep)
    if not os.path.isdir(qdir) or os.path.islink(qdir):
        return []
    now = time.time() if now is None else now
    key = load_key(qdir)
    rows = _prune(qdir, now, key)
    rows += revive_dead_auth(qdir, key, now, token_mtime() if callable(token_mtime) else token_mtime)
    due = []
    for n in _names(qdir):
        e, _ = _load(os.path.join(qdir, n), n, key)
        if e and e["next_at"] <= now:
            due.append((e["created_at"], n))
    if not due or not _safe_dir(os.path.join(qdir, "inflight")):
        return rows
    sent = 0
    for _, name in sorted(due):
        if sent >= limit:
            break
        claimed = os.path.join(qdir, "inflight", "%s.%d.json" % (name[:-5], int(now)))
        try:
            os.rename(os.path.join(qdir, name), claimed)  # the claim: whoever renames it owns it, with its time
        except OSError:
            continue
        e = None
        try:
            e, why = _load(claimed, name, key)
            if e is None:
                _to_dead(qdir, claimed, name[:-5], now)
                rows.append(_row("learn_lost", name[:-5], None, 0, why, why))
                continue
            if e.get("unkeyed"):  # a replayer died during an ace-cli send: random key, never again
                _to_dead(qdir, claimed, e["id"], now, entry=e)
                rows.append(_row("learn_lost", e["id"], e["meta"], e["attempts"], e.get("last_error"), "maybe_sent", e["trace"]))
                continue
            if e["attempts"] >= MAX_ATTEMPTS:
                _to_dead(qdir, claimed, e["id"], now, entry=e)
                rows.append(_row("learn_lost", e["id"], e["meta"], e["attempts"], e.get("last_error"), "gave_up", e["trace"]))
                continue
            if not marked(e["id"], e, key):  # C744: an older version's entry (its cleaning was weaker): dropped once, never sent
                r = _row("learn_lost", e["id"], e["meta"], e["attempts"], "old_version", "old_version_dropped", e["trace"])
                if log:  # written at the drop, before the file goes: a kill after it leaves no uncounted drop
                    log(dict(r))
                else:
                    rows.append(r)
                drop(claimed)
                continue
            strip = False
            if is_weak(e["trace"]) and not weak_rejection_on(os.path.dirname(qdir), e["meta"], now):
                fb = e["trace"]["feedback"]
                only = is_feedback_only(e["trace"])
                r = _row("vote_dropped", e["id"], e["meta"], e["attempts"], reason="weak_rejection_off", trace=e["trace"])
                r.update(kind=fb.get("kind") or "downvote", ids=len(fb.get("applied_log_ids") or []), feedback_only=only)
                rows.append(r)
                if only:  # the vote is all there is: dropped unsent
                    drop(claimed)
                    continue
                strip = True  # the rest is sent without the feedback; the entry itself stays as it is
            # a vote's hand-over (--due-now: last_error "handed_over", never sent) is no attempt: its first real send is attempt 1 and
            # waits the FIRST backoff step when it fails; once the send may have happened (sent_at set) every send counts again
            if not (e["attempts"] == 1 and e["sent_at"] is None and e.get("last_error") == "handed_over"):
                e["attempts"] += 1
            sent_before = e["sent_at"]
            e["sent_at"] = now if sent_before is None else sent_before  # a replayer killed mid-send leaves "possibly"
            _write(claimed, _dump(e))  # counted before the send
            sent += 1

            def going_unkeyed(e=e, claimed=claimed):  # written before ace-cli runs, gone once its answer proves "not stored"
                e["unkeyed"] = True
                try:
                    _write(claimed, _dump(e))
                except OSError:  # no mark, no send: the entry stays never sent
                    del e["unkeyed"]
                    return "nothing sent: the claim is not writable"

            try:
                res = send(dict(e, **({"trace": {k: v for k, v in e["trace"].items() if k != "feedback"}} if strip else {}), never_sent=sent_before is None, going_unkeyed=going_unkeyed))
            except Exception as ex:  # a broken sender is a failed attempt, never a lost entry
                res = (1, "cli_not_found" if isinstance(ex, FileNotFoundError) else "unknown")
            rows.append(_settle_replay(qdir, name, claimed, e, tuple(res), now, sent_before))
        except Exception:
            if os.path.lexists(claimed):
                _to_dead(qdir, claimed, name[:-5], now, entry=e if e else None)
            rows.append(_row("learn_lost", name[:-5], e["meta"] if e else None, e["attempts"] if e else 0,
                             "replay_error", "replay_error", e["trace"] if e else None))
    return rows


# ---------- orphans of a killed learn child ----------

def _delivered(logs_dir):
    """The trace ids with a delivery row in the project log (+ .1): an older replayer leaves a dead sender's files.
    The path is repo-controlled (§24): no symlink, only a regular file, never blocking, only its last LOG_TAIL bytes."""
    from plugin_data_dir import project_log_unsafe
    ids = set()
    for name in ("ace-relevance.1.jsonl", "ace-relevance.jsonl"):
        p = os.path.join(str(logs_dir), name)
        base = os.path.dirname(os.path.dirname(os.path.dirname(str(logs_dir))))  # <root>/.claude/data/logs
        try:
            if project_log_unsafe(p, base):
                continue
            fd = os.open(p, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
            with os.fdopen(fd, "rb") as f:
                st = os.fstat(fd)
                if not stat.S_ISREG(st.st_mode):
                    continue
                f.seek(max(0, st.st_size - LOG_TAIL))
                data = f.read(LOG_TAIL)
        except (OSError, ValueError):
            continue
        for line in data.split(b"\n"):
            if len(line) <= LOG_LINE and (b"learn_replayed" in line or b"vote_delivered" in line):
                try:
                    ids.add(str(json.loads(line.decode("utf-8", "replace")).get("trace_id")))
                except (ValueError, AttributeError, RecursionError):
                    pass
    return ids


def sweep_orphans(data_root, now=None, stale=HANDOVER_STALE, logs=None):
    """Async SessionStart: leftovers of a learn child that was killed. A signed Python job file (the child never
    started: nothing was sent) is queued; mod trace files (`.owned`: the child may have sent) and anything unsigned are
    a learn_lost row (reason child_killed). Files younger than `stale` belong to a live child and stay."""
    if (os.environ.get("ACE_TRACE_SINK") or "").strip():  # round 6: with a sink nothing is queued (and so never sent)
        return []
    now = time.time() if now is None else now
    root = str(data_root)
    qdir = os.path.join(root, "trace-queue")
    rows = []
    tmp = os.path.join(root, "tmp")
    seen = {n.split(".")[0] for sub in ("", "inflight", "dead") for n in _names(os.path.join(qdir, sub))}  # accounted for
    orphans = []
    try:
        names = os.listdir(tmp)
    except OSError:
        names = []
    for n in names:
        if not n.startswith("ace-trace-"):
            continue
        p = os.path.join(tmp, n)
        try:
            if now - os.lstat(p).st_mtime <= stale:
                continue
            os.unlink(p)
        except OSError:
            continue
        base = n.split(".")[0][len("ace-trace-"):]
        if base not in seen and not n.endswith(".result"):
            seen.add(base)
            orphans.append(base)
    delivered = _delivered(logs) if orphans and logs else set()  # the log is read only when there is a loss to judge
    rows += [_row("learn_lost", base if valid_id(base) else None, None, 1, "child_killed", "child_killed")
             for base in orphans if base not in delivered]
    key = None
    for p in glob.glob(os.path.join(root, "projects", "*", "sessions", "*", "learn-job-*.json"))[:200]:
        try:
            if os.path.islink(p) or now - os.lstat(p).st_mtime <= stale:
                continue
        except OSError:
            continue
        job = _read_raw(p)
        try:
            os.unlink(p)
        except OSError:
            continue
        key = key or load_key(qdir)
        ok = (isinstance(job, dict) and isinstance(job.get("sig"), str) and job["sig"].isascii() and key is not None and _hmac.compare_digest(
            job["sig"], sign(key, {k: v for k, v in job.items() if k != "sig"})) and isinstance(job.get("trace"), dict))
        meta = {"org": job.get("org"), "project": job.get("project"), "retrieval_id": job.get("retrieval_id"),
                "applied_log_ids": job.get("applied_log_ids") or [], "hook": job.get("hook_event_name"),
                "agent_type": (job.get("metrics") or {}).get("agent_type") or "main"} if isinstance(job, dict) else {}
        if ok and _valid_meta(meta, job["trace"]):
            for r in settle(qdir, uuid.uuid4().hex, job["trace"], meta, None, "nothing sent: learn child never started", now=now):
                r["reason"] = "child_killed"
                rows.append(r)
        else:
            rows.append(_row("learn_lost", None, meta, 1, "child_killed", "child_killed"))
    return rows




def auth_held_count(qdir, now=None):
    """0, or how many dead/ entries with last_error "auth" are younger than AUTH_COUNT_WINDOW_S when at least one is
    younger than AUTH_HELD_WINDOW_S. The cheap part is a listdir + lstat (mtime >= created_at for every dead entry, so
    nothing younger than the held window can hide); entries are parsed only when something recent died."""
    now = time.time() if now is None else now
    d = os.path.join(str(qdir), "dead")
    recent = []
    for n in _names(d):
        p = os.path.join(d, n)
        try:
            st = os.lstat(p)
        except OSError:
            continue
        if stat.S_ISREG(st.st_mode) and now - st.st_mtime <= AUTH_COUNT_WINDOW_S:
            recent.append((st.st_mtime, p))
    if not any(now - m <= AUTH_HELD_WINDOW_S for m, _ in recent):
        return 0
    ages = []
    for _, p in sorted(recent, reverse=True)[:AUTH_HELD_MAX_FILES]:
        e = _read_raw(p)
        if isinstance(e, dict) and e.get("last_error") == "auth" and _num(e.get("created_at")):
            ages.append(now - e["created_at"])
    return len(ages) if any(a <= AUTH_HELD_WINDOW_S for a in ages) else 0


def auth_held_line(qdir, now=None):
    """The notice line (the same text in both chains: the mod prints what this prints), or None."""
    n = auth_held_count(qdir, now)
    return AUTH_HELD_LINE % n if n else None


def has_entries(qdir):
    return bool(_names(str(qdir)) or _names(os.path.join(str(qdir), "inflight")))  # a lone claim = a dead sender


def has_dead(qdir):
    """A dead/ entry may be revived by a replay run (8.4.7), so a queue with only dead/ files still spawns one."""
    return bool(_names(os.path.join(str(qdir), "dead")))


def spawn_replay(cwd=None, data_root=None):
    """Start one detached replay run (never waits). No-op when the queue is empty or disabled."""
    try:
        if not enabled():
            return
        if data_root is None:
            import plugin_data_dir
            data_root = str(plugin_data_dir.data_root())
        q = os.path.join(str(data_root), "trace-queue")
        if not (has_entries(q) or has_dead(q)):
            return
        import subprocess
        env = dict(os.environ, CLAUDE_PLUGIN_DATA=str(data_root))
        argv = [sys.executable, os.path.abspath(__file__), "--replay"] + (["--cwd", str(cwd)] if cwd else [])
        subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True, env=env, close_fds=True)
    except Exception:
        pass


def held_votes(qdir):
    """How many queued entries are votes (meta hook VoteCast, feedback-only); 0 when unreadable."""
    n = 0
    for name in _names(str(qdir)):
        e = _read_raw(os.path.join(str(qdir), name))
        if isinstance(e, dict) and isinstance(e.get("meta"), dict) and e["meta"].get("hook") == "VoteCast" and is_feedback_only(e.get("trace")):
            n += 1
    return n


def _enqueue(path, job_text, due_now=False):
    """The mod launcher's parent took the trace back (no child got it, nothing was sent): queue it, log the rows (and print them).
    due_now (--due-now, the mod's vote hand-over): nothing was tried, so the entry is due at once (no backoff) and its row says handed_over;
    a refused one is printed, not logged. The rewrite cannot race a replay: until it the entry is not due (next_at = now + 60 s)."""
    job = json.loads(job_text)
    body = _read_raw(path)
    rows = settle(os.path.join(job["root"], "trace-queue"), job["id"], body, job["meta"], None,
                  "nothing sent: launcher failed", on=job.get("on", True), clean=True)  # the mod built and cleaned it
    if due_now:
        p = os.path.join(job["root"], "trace-queue", job["id"] + ".json")
        e = _read_raw(p)
        if isinstance(e, dict) and _num(e.get("created_at")):
            e["next_at"] = e["created_at"]  # not signed; _dump writes the matching "unsent" proof
            e["last_error"] = "handed_over"  # not signed, a plain string for older versions: replay() does not count this hand-over as an attempt
            try:
                _write(p, _dump(e))
            except OSError:
                pass
        for r in rows:
            if r.get("event") == "learn_requeued" and r.get("reason") == "send_failed":
                r["reason"] = "handed_over"
    at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    text = "".join(json.dumps(dict(timestamp=at, **r, session_id=job["meta"].get("session_id"), source="mod")) + "\n"
                   for r in rows)
    sys.stdout.write(text)  # the mod reads its proof (learn_requeued handed_over) or the queue's own reason (learn_lost) from here
    if due_now and not any(r.get("event") == "learn_requeued" for r in rows):
        return  # a vote the queue refused: the mod writes its ONE terminal row (vote_dropped with this trace_id), so it is printed only
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import plugin_data_dir
    f = plugin_data_dir.open_project_log(job["log"], append=True, base=job.get("cwd") or None)
    if f is not None:
        with f:
            f.write(text)


_OFF_WORD = {"Grep": "Searched", "Glob": "Listed files", "Agent": "Spawned task", "Task": "Spawned task", "TodoWrite": "Updated todo list",
             "MultiEdit": "MultiEdit", "NotebookEdit": "NotebookEdit"}
_OFF_EXIT = re.compile(r"^(?:(?:Error: )?Exit code |exit )(\d{1,3})(?!\d)")
_OFF_LINES = re.compile(r"^(?:Read )?(\d+) lines$")
_OFF_FILES = re.compile(r"^(?:Found )?(\d+) files$")


_OFF_PROGRAMS = ["awk", "aws", "az", "bash", "bun", "cargo", "cat", "cd", "chmod", "claude", "cmp", "cp", "curl", "cut", "date", "deno", "df", "diff", "docker", "du", "echo", "egrep", "export", "fgrep", "file", "find", "gcloud", "gh", "git", "go", "grep", "head", "jq", "kubectl", "ls", "make", "mkdir", "mv", "node", "npm", "npx", "perl", "pgrep", "pidof", "pip", "pip3", "pnpm", "popd", "printenv", "printf", "ps", "psql", "pushd", "pwd", "pytest", "python", "python3", "read", "rg", "rm", "rstest", "ruby", "scp", "sed", "set", "sh", "sleep", "sort", "sqlite3", "ssh", "stat", "tail", "tar", "terraform", "test", "tr", "tree", "true", "type", "uniq", "uv", "wc", "wget", "which", "yarn"]
_OFF_SUBCOMMANDS = {"git": ["status", "add", "commit", "push", "pull", "fetch", "checkout", "switch", "merge", "rebase", "log", "diff", "show", "branch", "tag", "stash", "reset", "restore", "clone", "grep", "worktree", "cherry-pick", "revert", "remote"], "npm": ["install", "run", "test", "build", "ci", "publish", "add", "remove", "exec"], "pnpm": ["install", "run", "test", "build", "ci", "publish", "add", "remove", "exec"], "yarn": ["install", "run", "test", "build", "ci", "publish", "add", "remove", "exec"], "bun": ["install", "run", "test", "build", "ci", "publish", "add", "remove", "exec"], "cargo": ["build", "test", "run", "check", "clippy", "fmt"], "go": ["build", "test", "run", "mod", "vet"], "docker": ["build", "run", "compose", "push", "pull", "exec", "ps", "logs"], "kubectl": ["get", "apply", "delete", "describe", "logs", "exec"], "gh": ["pr", "issue", "repo", "run", "api", "release"], "claude": ["plugin"]}


def _off_command(cmd):
    """The closed operation word of a Bash command (mod lib/trace.ts offCommand, same tables): a known program's base name and a subcommand from
    its table right after it, else 'a command'."""
    w = str(cmd or "").split()
    prog = w[0].split("/")[-1] if w else ""
    if prog not in _OFF_PROGRAMS:
        return "a command"
    sub = w[1] if len(w) > 1 else ""
    return "%s %s" % (prog, sub) if sub and not sub.startswith("-") and sub in _OFF_SUBCOMMANDS.get(prog, ()) else prog


def _off_step(tool, status, action, result):
    """Full steps OFF: the closed form of one stored step from its tool, status and labels only; the twin of mod lib/trace.ts offStep
    (shared cases plugins/ace/mod/tests/fixtures/off_form_cases.ts). No command argument, pattern, brief or output text: a Bash step is
    'Ran <program [subcommand]>' from the closed tables (_off_command) or 'Ran a command'."""
    t = tool if isinstance(tool, str) and tool else "unknown"
    a = action if isinstance(action, str) else ""
    r = result if isinstance(result, str) else ""
    st = status if status in ("ok", "failed", "denied", "interrupted") else "unknown"
    if st == "denied" or a == "Denied %s" % t:
        act = "Denied %s" % t
    elif t == "Bash":
        act = "Ran %s" % _off_command(a.split(" :: ", 1)[1] if " :: " in a else a[4:] if a.startswith("Ran ") else "")
    elif t in ("Read", "Edit", "Write"):
        act = a if re.match(r"^(Read|Edited|Wrote) ", a) else t
    else:
        act = _OFF_WORD.get(t, "Called %s" % t)
    if st not in ("ok", "failed"):
        return act, st
    m = (_OFF_EXIT.match(r) if t == "Bash" else _OFF_LINES.match(r) if st == "ok" and t == "Read"
         else _OFF_FILES.match(r) if st == "ok" and t in ("Grep", "Glob") else None)
    if not m:
        return act, st
    return act, "exit %s" % m.group(1) if t == "Bash" else "%s lines" % m.group(1) if t == "Read" else "%s files" % m.group(1)


_OFF_USER_MESSAGE_MAX = 2000  # mod io/usermsg.ts textMax with full steps off


def _off_message(m):
    if not isinstance(m, dict) or not isinstance(m.get("text"), str) or len(m["text"]) <= _OFF_USER_MESSAGE_MAX:
        return m
    cut = len(m["text"]) - _OFF_USER_MESSAGE_MAX
    return dict(m, text=m["text"][:_OFF_USER_MESSAGE_MAX], truncated=True, truncated_chars=(m.get("truncated_chars") or 0) + cut)


def strip_full_steps(trace):
    """Round 8 W1 / round 9 N1: a queued trace replayed while full steps are OFF goes out in the live off form: no tool_input /
    tool_response, every step's action / result in the closed off form (_off_step), typed messages cut to 2,000 code points, task
    'User request: ' + 2000, result.summary 2000, then the 8.3.0 truncation (trace_truncate.legacy_truncate_trace = mod legacyTruncate).
    task_answer_end has no off cap of its own (live: 1,000 either way). Byte-identical to the live trace for a main task whose text has no paste tag; a task with
    pasted blocks is cut here at 2000 plain code points, while the live off form cuts it paste-aware (lib/paste.ts), so the two can differ there. Deliberate deviation: a SubagentHandback report is cut
    to 2000 here (live 4000): the queue entry carries no extra meta field, because an older plugin sharing the data dir (8.3.0
    _valid_meta) would move any entry with an unknown meta key to dead/."""
    if not isinstance(trace, dict):
        return trace
    t = dict(trace)
    if isinstance(t.get("trajectory"), list):
        t["trajectory"] = [_off_dict(st) if isinstance(st, dict) else st for st in t["trajectory"]]
    if isinstance(t.get("user_messages"), list):
        t["user_messages"] = [_off_message(m) for m in t["user_messages"]]
    pre = "User request: "
    if isinstance(t.get("task"), str) and t["task"].startswith(pre):
        t["task"] = pre + t["task"][len(pre):][:2000]
    if isinstance(t.get("result"), dict) and isinstance(t["result"].get("summary"), str):
        t["result"] = dict(t["result"], summary=t["result"]["summary"][:2000])
    try:
        from trace_truncate import legacy_truncate_trace
        t = legacy_truncate_trace(t)
    except Exception:
        pass
    return t


def _off_dict(st):
    d = {k: v for k, v in st.items() if k not in ("tool_input", "tool_response")}
    if not d.get("_truncation_marker"):
        d["action"], d["result"] = _off_step(d.get("tool"), d.get("status"), d.get("action"), d.get("result"))
    return d


def _main(argv):
    if argv[:1] == ["--enqueue"] and len(argv) == 3:
        _enqueue(argv[1], argv[2])
        return
    if argv[:2] == ["--enqueue", "--due-now"] and len(argv) == 4:
        _enqueue(argv[2], argv[3], due_now=True)
        return
    if argv[:1] == ["--auth-held"]:
        root = argv[argv.index("--data-root") + 1] if "--data-root" in argv[1:] and argv.index("--data-root") + 1 < len(argv) else None
        if root is None:
            sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            import plugin_data_dir
            root = str(plugin_data_dir.data_root())
        line = auth_held_line(os.path.join(root, "trace-queue"))
        if line:
            print(line)
        return
    if argv[:1] == ["--session-start"]:  # 8.4.12: the mod's session.start (was ace_install_cli --update-check / --replay): [--sweep] then one detached replay
        if "--cwd" in argv:
            try:
                os.chdir(argv[argv.index("--cwd") + 1])
            except (OSError, IndexError):
                pass
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        if "--sweep" in argv:  # leftovers of a killed learn child (startup only)
            import plugin_data_dir
            from ace_relevance_logger import log_event
            from ace_project_context import logs_dir
            for r in sweep_orphans(plugin_data_dir.data_root(), logs=logs_dir()):
                log_event(r.pop("event"), **r)
        spawn_replay(cwd=os.getcwd())
        return
    if "--replay" not in argv:
        sys.exit("usage: ace_trace_queue.py --replay [--cwd DIR] | --session-start [--sweep] [--cwd DIR] | --enqueue [--due-now] FILE JOB | --auth-held [--data-root DIR]")
    if "--cwd" in argv:
        try:
            os.chdir(argv[argv.index("--cwd") + 1])
        except (OSError, IndexError):
            pass
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import plugin_data_dir
    from ace_relevance_logger import log_event
    # a run that holds the whole queue sends nothing and leaves the queue untouched: round 5 C5 (a sink), ACE_TRACE_QUEUE=0, 8.4.1 (a held
    # token). The votes it held get ONE vote_held row per run with their count (a marker inside each entry would need a rewrite of an
    # unclaimed file, which can race a replayer's claim rename and bring a claimed entry back: a double send)
    hold = "sink" if (os.environ.get("ACE_TRACE_SINK") or "").strip() else "queue_off" if not enabled() else None
    if hold is None:
        import ace_cli
        if ace_cli._auth_held():
            hold = "login_held"
    if hold:
        n = held_votes(plugin_data_dir.data_root() / "trace-queue")
        if n:
            log_event("vote_held", reason=hold, count=n)
        return
    import ace_cli

    def send(e):
        m = e["meta"]
        # round 6: a queued trace obeys today's opt-out and the kill switch the mod stored for ITS org / project
        full = plugin_data_dir.full_steps_enabled(m.get("org"), m.get("project"))
        trace = e["trace"] if full else strip_full_steps(e["trace"])

        def unkeyed():  # the engine is missing: ace-cli (random key) only for a trace that provably never arrived
            if not e.get("never_sent"):
                return "nothing sent: engine missing"
            return e["going_unkeyed"]()

        return ace_cli.learn_once(trace, retrieval_id=m.get("retrieval_id"), applied_log_ids=m.get("applied_log_ids"),
                                  org=m.get("org"), project=m.get("project"), timeout=REPLAY_TIMEOUT,
                                  hook_event_name="replay", idempotency_key=e["key"], on_unkeyed=unkeyed)

    def emit(r):
        ev = r.pop("event")
        log_event(ev, **r)

    for r in replay(plugin_data_dir.data_root() / "trace-queue", send, log=emit):
        ev = r.pop("event")
        log_event(ev, **r)


if __name__ == "__main__":
    try:
        _main(sys.argv[1:])
    except SystemExit:
        raise
    except Exception:
        sys.exit(1)  # the mod parent logs learn_lost (enqueue_failed)
    sys.exit(0)
