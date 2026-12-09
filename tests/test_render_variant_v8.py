#!/usr/bin/env python3
"""DESIGN §28/§29, as amended by §31 (final contract: default budget, unknown label omitted), Python chain.

- render_arm(): arms in bucket order control, compact, full, rest budget; ACE_RENDER_FULL_PCT default 100;
  bucket = sha256("render:" + CC session_id)[:8] % 100. render_cohort() is what the PYTHON chain renders:
  it has no full renderer, so the full arm renders (and is labelled) budget.
- The bucket input is the stable CC session_id (subagents of that conversation share it), never the
  per-task pin; the pin / trace session_id semantics stay per task (§12).
- The rendered variant is stored in task state at render time and read back at learn; every trace carries it
  (subagents, PermissionDenied, traces without a pin). Under `full`: applied_log_ids = [] and no
  --applied-log-ids flag; retrieval_id + playbook_used unchanged.
"""
import hashlib
import json
import time
import uuid

import pytest

from test_stop_v8 import Box, ORG_ID, PROJECT_ID, WORK, box  # noqa: F401  (also puts shared-hooks on sys.path)
from ace_pattern_render import render_arm, render_cohort  # noqa: E402
from wpd_harness import HookEnv, flag_value
from test_permission_denied_v8 import _mod as _pd_mod

_ENV = ("ACE_AB_CONTROL_PCT", "ACE_AB_COMPACT_PCT", "ACE_RENDER_FULL_PCT")


def _bucket(sid):
    return int(hashlib.sha256(("render:" + sid).encode()).hexdigest()[:8], 16) % 100


def _sid_with(pred):
    for i in range(10000):
        sid = "cc-%d" % i
        if pred(_bucket(sid)):
            return sid
    raise AssertionError("no sid")


@pytest.fixture
def clean_env(monkeypatch):
    for k in _ENV:
        monkeypatch.delenv(k, raising=False)
    return monkeypatch


# ── arms ────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("ctrl,comp,full", [(10, 10, 30), (0, 0, 50), (25, 0, 100), (5, 20, 0)])
def test_arm_order_control_compact_full_budget(clean_env, ctrl, comp, full):
    clean_env.setenv("ACE_AB_CONTROL_PCT", str(ctrl))
    clean_env.setenv("ACE_AB_COMPACT_PCT", str(comp))
    clean_env.setenv("ACE_RENDER_FULL_PCT", str(full))
    eff_full = min(full, 100 - ctrl - comp)
    for i in range(500):
        sid = "s-%d" % i
        b = _bucket(sid)
        want = ("control" if b < ctrl else "compact" if b < ctrl + comp
                else "full" if b < ctrl + comp + eff_full else "budget")
        assert render_arm(sid) == want, (sid, b)
        assert render_cohort(sid) == ("budget" if want == "full" else want)


# ── bucket input = CC session_id; state carries the rendered variant ────────────────────

RESPONSE = {"count": 1, "retrieval_id": "ret-rv", "similar_patterns": [{
    "id": "ctx-1234567890-abcd", "content": "a pattern", "section": "strategies", "confidence": 0.9,
    "helpful": 2, "harmful": 0, "cumulative_v15_reward": 1.0, "isAtRisk": False,
    "match_factors": {"bandit_rank": 1, "retrieval_log_id": 11}}]}


@pytest.fixture
def henv(tmp_path):
    e = HookEnv(tmp_path, project_id="prj_rv_%s" % uuid.uuid4().hex[:6])
    e.set_search_response(RESPONSE)
    return e


def _ups(env, sid, prompt_id, **extra_env):
    ev = {"session_id": sid, "cwd": str(env.proj), "hook_event_name": "UserPromptSubmit", "prompt_id": prompt_id,
          "transcript_path": str(env.tmp / "t.jsonl"),
          "prompt": "refactor the authentication middleware to use JSON web tokens"}
    p = env.run("ace_before_task_wrapper.sh", ev, extra_env=extra_env)
    assert p.returncode == 0, p.stderr
    return p






# ── learn: §29 + render_variant on every trace ──────────────────────────────────────────

def _main_learn(box, sid="s-rv", **state):
    box.write_state(sid, "main", user_prompt="refactor the parser module", **state)
    box.seed_tools(sid, WORK)
    p = box.run_after_task(box.stop_event(sid), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID)
    assert p.returncode == 0, p.stderr
    (learn,) = box.cli_calls("learn")
    return learn


IDS = ["ctx-1111111111-aaaa", "ctx-2222222222-bbbb"]


def test_full_sends_no_applied_log_ids(box):
    learn = _main_learn(box, pattern_ids=IDS, retrieval_id="ret-full",
                        retrieval_log_ids={IDS[0]: 7, IDS[1]: 8}, render_variant="full")
    t = learn["trace"]
    assert "--applied-log-ids" not in learn["argv"]
    assert not t.get("applied_log_ids")
    assert flag_value(learn["argv"], "--retrieval-id") == "ret-full" and t["retrieval_id"] == "ret-full"
    assert t["playbook_used"] == IDS
    assert t["render_variant"] == "full"


def test_control_variant_is_sent_with_the_share(box):
    """control is a server label now (render_control_pct): the stored label and the applied share travel on the trace."""
    (box.pd / "render-control-pct.json").write_text(json.dumps({"pct": 35, "at": int(time.time())}))
    learn = _main_learn(box, retrieval_id="ret-c", render_variant="control")
    assert (learn["trace"]["render_variant"], learn["trace"]["render_control_pct"]) == ("control", 35)


def test_control_trace_has_no_patterns_applied_or_used(box):
    t = _main_learn(box, retrieval_id="ret-c", render_variant="control")
    learn_t = t["trace"]
    assert learn_t["render_variant"] == "control"
    assert not learn_t.get("applied_log_ids") and not learn_t.get("playbook_used")
    assert "--applied-log-ids" not in t["argv"]
    assert not learn_t["used_ids_model_list"] and not learn_t["used_ids_tokens_list"]
    assert learn_t["used_ids_model"] == 0 and learn_t["used_ids_tokens"] == 0


def test_trace_render_control_pct_is_0_when_off(box):
    t = _main_learn(box, retrieval_id="ret-b", render_variant="budget")["trace"]
    assert (t["render_variant"], t["render_control_pct"]) == ("budget", 0)


def test_trace_render_control_pct_env_beats_server_and_label_falls_back_to_the_arm(box):
    (box.pd / "render-control-pct.json").write_text(json.dumps({"pct": 5, "at": int(time.time())}))
    box.write_state("s-rv-env", "main", user_prompt="refactor the parser module")  # no stored label: the conversation arm
    box.seed_tools("s-rv-env", WORK)
    p = box.run_after_task(box.stop_event("s-rv-env"), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID, ACE_AB_CONTROL_PCT="100")
    assert p.returncode == 0, p.stderr
    (learn,) = box.cli_calls("learn")
    assert (learn["trace"]["render_variant"], learn["trace"]["render_control_pct"]) == ("control", 100)




def test_trace_without_pin_or_label_omits_both(box):
    learn = _main_learn(box, task_session_id=None)
    t = learn["trace"]
    assert "session_id" not in t
    assert t["render_variant"] == "budget", "no stored label -> the conversation arm (Python chain: budget)"
    assert t["conversation_id"] == "s-rv"


def test_subagent_trace_carries_stored_variant(box):
    sid = "s-rv-sub"
    box.write_state(sid, "a-rv", task_session_id="own", user_prompt="refactor the parser module",
                    pattern_ids=IDS, retrieval_log_ids={IDS[0]: 7}, render_variant="full")
    box.seed_tools(sid, WORK, agent_id="a-rv")
    p = box.run_after_task(box.subagent_event(sid, "a-rv"), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID)
    assert p.returncode == 0, p.stderr
    (learn,) = box.cli_calls("learn")
    assert learn["trace"]["render_variant"] == "full"
    assert "--applied-log-ids" not in learn["argv"]


def test_permission_denied_trace_carries_render_variant(clean_env, tmp_path):
    from test_permission_denied_v8 import _stored
    m = _stored(tmp_path, clean_env, "full")
    t = m._build_trace({"session_id": "pd-rv", "tool_name": "Bash", "tool_input": {"command": "ls"}})
    assert t["render_variant"] == "full"


# ── 8.2.1: render_path = which chain rendered, only next to a render_variant ─────────────

def test_render_path_mod_without_a_mod_marker_the_python_chain_renders_nothing(box):
    """S3: since S1b only the mod renders; a stored variant is the mod's even when its marker went stale (crashed mod)."""
    t = _main_learn(box, pattern_ids=IDS, retrieval_log_ids={IDS[0]: 7}, render_variant="budget")["trace"]
    assert (t["render_variant"], t["render_path"]) == ("budget", "mod")


def test_render_path_mod_when_the_mod_rendered_and_python_learns(box):
    """Guarded seat: the mod rendered (mod-active, no mod-classic), the Python Stop learns."""
    box.session_dir("s-rv").mkdir(parents=True, exist_ok=True)
    (box.session_dir("s-rv") / "mod-active").write_text("")
    t = _main_learn(box, pattern_ids=IDS, retrieval_log_ids={IDS[0]: 7}, render_variant="full")["trace"]
    assert (t["render_variant"], t["render_path"]) == ("full", "mod")


def test_render_path_travels_with_the_control_label(box):
    sid = "s-rv-ctl"  # ACE_AB_CONTROL_PCT=100: control IS a label now -> render_variant, render_path and render_control_pct
    box.write_state(sid, "main", user_prompt="refactor the parser module", render_variant="control")
    box.seed_tools(sid, WORK)
    p = box.run_after_task(box.stop_event(sid), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID, ACE_AB_CONTROL_PCT="100")
    assert p.returncode == 0, p.stderr
    (learn,) = box.cli_calls("learn")
    t = learn["trace"]
    assert (t["render_variant"], t["render_path"], t["render_control_pct"]) == ("control", "mod", 100)


# ── 8.2.2: interactive / prompt_origin / human_prompt_count are MOD-chain only ─────────────

ORIGIN_FIELDS = ("interactive", "prompt_origin", "human_prompt_count")


def test_python_learn_trace_never_sets_origin_fields(box):
    t = _main_learn(box, pattern_ids=IDS, retrieval_log_ids={IDS[0]: 7}, render_variant="budget")["trace"]
    assert not any(k in t for k in ORIGIN_FIELDS)


def test_permission_denied_trace_never_sets_origin_fields(clean_env, tmp_path):
    from test_permission_denied_v8 import _stored
    m = _stored(tmp_path, clean_env, "budget")
    t = m._build_trace({"session_id": "pd-rv", "tool_name": "Bash", "tool_input": {"command": "ls"}})
    assert not any(k in t for k in ORIGIN_FIELDS)


def test_permission_denied_render_path(clean_env, tmp_path):
    from test_permission_denied_v8 import _stored
    m = _stored(tmp_path, clean_env, "budget")
    t = m._build_trace({"session_id": "pd-rv", "tool_name": "Bash", "tool_input": {"command": "ls"}})
    assert (t["render_variant"], t["render_path"]) == ("budget", "mod")
    clean_env.setenv("ACE_AB_CONTROL_PCT", "100")
    m = _stored(tmp_path / "b", clean_env, False)
    t = m._build_trace({"session_id": "pd-rv", "tool_name": "Bash", "tool_input": {}})
    assert (t["render_variant"], t["render_path"], t["render_control_pct"]) == ("control", "mod", 100)


# ── Codex P2: the fallback label is the conversation's FROZEN arm (<sdir>/render-arm.json), as the mod reads it ─────

def _no_label_learn(box, sid, **env):
    box.write_state(sid, "main", user_prompt="refactor the parser module")  # no render_variant: a fork / failed search
    box.seed_tools(sid, WORK)
    p = box.run_after_task(box.stop_event(sid), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID, **env)
    assert p.returncode == 0, p.stderr
    (learn,) = box.cli_calls("learn")
    return learn["trace"]


def test_fallback_label_is_the_frozen_arm_not_the_current_share(box):
    sid = "s-frozen"
    box.session_dir(sid).mkdir(parents=True, exist_ok=True)
    (box.session_dir(sid) / "render-arm.json").write_text('{"arm":"control","control_pct":30}')
    t = _no_label_learn(box, sid, ACE_AB_CONTROL_PCT="0")  # the control share changed after the arm was frozen
    assert (t["render_variant"], t["render_path"], t["render_control_pct"]) == ("control", "mod", 30)


def test_fallback_label_ignores_the_retired_compact_share(box):
    t = _no_label_learn(box, "s-compact", ACE_AB_COMPACT_PCT="100", ACE_AB_CONTROL_PCT="0")
    assert (t["render_variant"], t["render_control_pct"]) == ("budget", 0)  # compact is gone (8.4.5): no arm, no label change


def test_fallback_draw_is_frozen_for_the_next_trace(box):
    sid = "s-draw"
    _no_label_learn(box, sid, ACE_AB_CONTROL_PCT="100")  # no arm file: drawn once (control at 100 %) and kept, as the mod does
    assert json.loads((box.session_dir(sid) / "render-arm.json").read_text()) == {"arm": "control", "control_pct": 100}


# ── Codex review 4, R3: Python never replaces an existing render-arm.json; it creates one only exclusively ──────────

def test_malformed_arm_file_gives_no_label_and_is_never_replaced(box):
    sid = "s-bad-arm"
    box.session_dir(sid).mkdir(parents=True, exist_ok=True)
    f = box.session_dir(sid) / "render-arm.json"
    f.write_text("{not json")
    t = _no_label_learn(box, sid, ACE_AB_CONTROL_PCT="100")
    assert "render_variant" not in t  # the mod fails closed on a broken arm: no label
    assert f.read_text() == "{not json"


def test_an_arm_the_mod_froze_meanwhile_is_never_overwritten(tmp_path, monkeypatch):
    """The arm file appears between Python's read and its write (the mod froze it): Python's exclusive create loses and
    the mod's arm stands, Python's trace reads it."""
    import ace_pattern_render as R
    import patterns_used_state as pus
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-pd"))
    monkeypatch.setenv("ACE_AB_CONTROL_PCT", "0")
    sdir = tmp_path / "ace-pd" / "projects" / "prj_arm" / "sessions" / "s-arm"
    real = pus.load_state

    def mod_freezes_now(*a, **k):
        sdir.mkdir(parents=True, exist_ok=True)
        (sdir / "render-arm.json").write_text('{"arm":"control","control_pct":40}')
        return real(*a, **k)
    monkeypatch.setattr(pus, "load_state", mod_freezes_now)
    assert R.frozen_arm(["prj_arm"], "s-arm") == ("control", 40)
    assert (sdir / "render-arm.json").read_text() == '{"arm":"control","control_pct":40}'
