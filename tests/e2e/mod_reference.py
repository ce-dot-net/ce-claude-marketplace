"""Helpers for the mod e2e tests: synthetic search responses (no real server data in the repo), the cohort bucket reference and
the fixture paths. S2: the Python renderers are gone, so the committed goldens under tests/e2e/fixtures/mod and
plugins/ace/mod/tests/fixtures are frozen mod expectations (no generator, no Python parity)."""
import hashlib
import html
import json
import random
import sys
import tempfile
import uuid
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
PLUGIN = REPO / "plugins" / "ace"
MOD = PLUGIN / "mod"
FIX_JSON = Path(__file__).resolve().parent / "fixtures" / "mod"
FIX_TS = MOD / "tests" / "fixtures"
for _p in (PLUGIN / "shared-hooks" / "utils", PLUGIN / "utils"):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

HUMAN_PROMPT = "please fix the domain shift hook so it injects patterns when reading plugin files"
TSID_PLACEHOLDER = "__TSID__"
FULL_CAP = 95000          # §13.1 100K guard: drop tail patterns until <= 95,000 chars
STATE_RENDER_CAP = 10000  # C1 rendered_context cap (patterns_used_state.RENDERED_CONTEXT_MAX)
DOMAIN_CAP = 10000        # the mod domain-shift cap

DOMAINS = ["ace-cli", "claude-plugins", "ace-plugin-release-management", "system-validation-and-testing"]
SECTIONS = ["strategies_and_hard_rules", "troubleshooting_and_pitfalls", "apis_to_use", "useful_code_snippets"]
FILLER = ("Use `ace-cli search --stdin` and keep the \"quoted\" path C:\\tmp\\x; "
          "naïve café ☃ — résumé → ok.\nSecond line\twith tab. ")


def _uuid(rng):
    return str(uuid.UUID(int=rng.getrandbits(128), version=4))


def make_search_response(n, seed, content_len=300):
    """Deterministic synthetic `ace-cli search --json` response with the edge cases the
    renderer must survive: shuffled/None bandit_rank, float reprs, bool/float log ids,
    invalid + ctx- ids, unicode, a lone surrogate escape (seed-dependent position)."""
    rng = random.Random(seed)
    ranks = list(range(1, n + 1))
    rng.shuffle(ranks)
    floats = [0.30000000000000004, 1e-05, 1e16, 2.5e-07, 1.5e300, -0.0, 1.0, 0.7, 2.4000000000000004, 123456789012345.67]
    pats = []
    for i in range(n):
        content = (FILLER * (content_len // len(FILLER) + 1))[:content_len] + " #%d" % i
        mf = {"bandit_rank": ranks[i] if i % 11 != 5 else None,
              "semantic_score": round(rng.random(), 4) if i % 7 != 3 else None,
              "retrieval_log_id": 1000 + i}
        if i % 13 == 4:
            mf["retrieval_log_id"] = True     # bool is never a log id
        if i % 17 == 8:
            mf["retrieval_log_id"] = 5.0      # float is never a log id
        p = {
            "id": _uuid(rng) if i % 9 else "ctx-%d-%s" % (3000000000 + i, "ab%02d" % i),
            "name": "", "domain": DOMAINS[i % len(DOMAINS)], "content": content,
            "confidence": floats[i % len(floats)], "observations": i, "helpful": round(rng.random() * 10, 1),
            "harmful": floats[(i + 3) % len(floats)], "section": SECTIONS[i % len(SECTIONS)],
            "created_at": "2026-11-02T06:18:25.904544Z",
            "evidence": ["evidence %d ü" % k for k in range(i % 4)] if i % 5 else "string evidence",
            "root_cause": "" if i % 3 else "root cause %d" % i, "error_context": "ec" if i % 6 == 1 else "",
            "cumulative_v15_reward": [0.7, 1.1, -0.7, 0, 5.4][i % 5], "isAtRisk": [False, True, None][i % 3],
            "n_hot_pos": i % 3, "n_hot_neg": (i + 1) % 2, "match_factors": mf,
            "extra_internal": {"x": i},
        }
        if i == n - 2 and n > 3:
            p["id"] = "BAD id"
        if i == n - 1 and n > 3:
            del p["id"]
        pats.append(p)
    dsum = {}
    for p in pats:
        dsum[p["domain"]] = dsum.get(p["domain"], 0) + 1
    resp = {"similar_patterns": pats, "count": n, "threshold": 0.5, "domains_summary": dsum,
            "retrieval_id": _uuid(rng), "expanded": [], "zz_extra": 0.1}
    text = json.dumps(resp)
    if n > 3:  # a lone surrogate escape the way a buggy server could send one
        text = text.replace(" #2\"", " #2 \\ud800 end\"", 1)
    return text


def sanitize(obj):
    """ace_before_task.sanitize_response (copied: importing the hook pulls the whole module)."""
    if isinstance(obj, str):
        return obj.encode("utf-8", errors="surrogatepass").decode("utf-8", errors="replace")
    if isinstance(obj, dict):
        return {k: sanitize(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [sanitize(x) for x in obj]
    return obj


def load_response(text):
    return sanitize(json.loads(text))


def _body(d, patterns):
    base = [(k, v) for k, v in d.items() if k not in ("similar_patterns", "count")]
    parts = ["%s: %s" % (json.dumps(k), json.dumps(v)) for k, v in base]
    parts.append('"similar_patterns": [' + ", ".join(json.dumps(p, sort_keys=True) for p in patterns) + "]")
    parts.append('"count": %d' % len(patterns))
    return "{" + ", ".join(parts) + "}"










def render_bucket(session_id):
    """render_cohort's salted bucket (ace_pattern_render.render_cohort)."""
    return int(hashlib.sha256(("render:" + session_id).encode()).hexdigest()[:8], 16) % 100


def mod_render_cohort(session_id, env):
    """The mod's cohort (§13.1): render_cohort's salted bucket and ACE_AB_* knobs (same validation as
    ace_pattern_render._read_ab_pcts) plus ACE_RENDER_FULL_PCT (default 50, invalid -> 0), clamped
    to what control+compact leave. Arms in bucket order: control, compact, full, budget.
    §31: default 50 (8.0.0 user ruling), invalid -> 0; no anchor -> 'budget'."""
    try:
        ctrl, comp = int(env.get("ACE_AB_CONTROL_PCT", "0")), int(env.get("ACE_AB_COMPACT_PCT", "0"))
        if ctrl < 0 or comp < 0 or min(ctrl, 100) + min(comp, 100) > 100:
            raise ValueError
        ctrl, comp = min(ctrl, 100), min(comp, 100)
    except (TypeError, ValueError):
        ctrl, comp = 0, 0
    try:
        full = int(env.get("ACE_RENDER_FULL_PCT", "50"))
        if full < 0:
            raise ValueError
    except (TypeError, ValueError):
        full = 0
    full = min(full, 100 - ctrl - comp)
    if not session_id:
        return "budget"
    b = render_bucket(session_id)
    return ("control" if b < ctrl else "compact" if b < ctrl + comp
            else "full" if b < ctrl + comp + full else "budget")
