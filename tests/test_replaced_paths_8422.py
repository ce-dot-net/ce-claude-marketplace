"""8.4.22: what the mod replaced is deleted (one path). Each case names the removed Python path and the mod code that does it now;
the mod behaviour itself is pinned by plugins/ace/mod/tests/removed_python_8422.test.ts and the named mod tests."""
import ast
from pathlib import Path

PLUGIN = Path(__file__).resolve().parents[1] / 'plugins/ace'
UTILS = PLUGIN / 'shared-hooks/utils'


def defined(module):
    """Every top-level name of a shared-hooks/utils module (if/try blocks included)."""
    out, todo = set(), list(ast.parse((UTILS / f'{module}.py').read_text()).body)
    while todo:
        st = todo.pop()
        if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            out.add(st.name)
        elif isinstance(st, ast.Assign):
            out.update(t.id for t in st.targets if isinstance(t, ast.Name))
        elif isinstance(st, (ast.If, ast.Try)):
            todo += st.body + st.orelse + getattr(st, 'finalbody', []) + [s for h in getattr(st, 'handlers', []) for s in h.body]
    return out


def mod_has(rel, *needles):
    text = (PLUGIN / 'mod' / rel).read_text()
    return [n for n in needles if n not in text] == []


def test_python_trace_cap_is_gone_the_mod_caps():
    assert not defined('trace_truncate') & {'cap_trace', 'truncate_trace', 'hard_cap_bytes', 'text_cap_chars', '_cap_text'}
    assert 'legacy_truncate_trace' in defined('trace_truncate')  # the queue replay with full steps off still uses it
    assert mod_has('lib/trace.ts', 'export function capTrace', 'export function capText')


def test_python_learn_chain_is_gone_the_mod_learns():
    """run_learn (send + queue hold/settle) and its sink had no caller: the mod's launcher sends, the replay uses learn_once."""
    assert not defined('ace_cli') & {'run_learn', '_sink', 'APPLIED_CAP', 'CLI_CMD', 'cli_source'}
    assert {'learn_once', '_learn'} <= defined('ace_cli')
    assert mod_has('lib/trace.ts', 'export function learnArgv', 'export function detachedLearnArgv', 'held=Q.hold', 'Q.settle(')
    assert mod_has('handlers/turn.ts', 'detachedLearnArgv', 'ACE_TRACE_SINK')
    assert mod_has('handlers/permission.ts', 'detachedLearnArgv')


def test_python_search_argv_is_gone_the_mod_searches():
    assert 'search_command' not in defined('ace_engine')
    assert {'preflight', 'select', 'learn_command'} <= defined('ace_engine')  # the replay sender
    assert mod_has('io/spawn.ts', 'export async function engineSearch', "engineScript($, 'search.js')")


def test_python_binding_resolver_and_writers_are_gone_the_mod_binds():
    gone = {'resolve', '_resolve', 'context', 'get_context', 'verify', 'classify', 'local_state', 'remember', 'adopt', 'bind',
            'cli_init', 'fallback_init', 'init_target', 'write_binding', 'safe_repo_write', 'fix_gitignore', 'remove_shadow', 'LINES'}
    assert not defined('ace_project_context') & gone
    assert {'log_root', 'logs_dir', 'repo_roots'} <= defined('ace_project_context')  # statusline, queue, analyzer
    assert mod_has('context/resolve.ts', 'export async function resolve')
    assert mod_has('context/index.ts', 'export async function resolveContext', 'export async function bindInit',
                   'export async function adopt', 'export async function writeBinding', 'export async function verify')


def test_insights_html_report_is_gone_the_text_report_is_the_one():
    """`--mode html` only printed a refusal; /ace-insights (mod/commands/insights.ts) runs `--mode text`."""
    gone = {'generate_evaluated_html', 'format_insights_html', '_format_insights_html_v2', 'format_insights_report',
            'analyze_sessions', 'extract_task_data_for_evaluation', 'split_into_tasks', 'compute_ace_engagement'}
    assert not defined('ace_insights_analyzer') & gone
    assert {'generate_text_report', 'analyze_relevance', 'relevance_report'} <= defined('ace_insights_analyzer')
    assert mod_has('commands/insights.ts', "'--mode', 'text'")


def test_python_row_builders_are_gone_the_mod_writes_the_rows():
    src = (UTILS / 'ace_relevance_logger.py').read_text()
    gone = ['log_search', 'log_search_metrics', 'log_search_skipped', 'log_domain_shift', 'log_compact_event',
            'log_stop_telemetry', 'log_execution_metrics', 'log_hook_error', 'log_error', 'archive_relevance_log']
    assert [n for n in gone if f'def {n}(' in src] == []
    assert {'log_event', 'get_relevance_logger', 'ACERelevanceLogger'} <= defined('ace_relevance_logger')  # queue and sender rows
    assert mod_has('io/log.ts', 'export function searchRow', 'export function relLog', 'export async function skipLog')


def test_python_state_and_event_helpers_are_gone_the_mod_holds_the_state():
    gone = {'project_dir', 'session_dir', 'is_disabled', 'disabled_flag', 'learn_lock', 'store_server_switches',
            'client_policy_state', 'valid_client_policy', 'stored_feedback_downvote', 'stored_render_full_pct'}
    assert not defined('plugin_data_dir') & gone
    assert not defined('ace_env') & {'read_event', 'resolve_ids'}
    assert {'data_root', 'private_write', 'cli_install_lock', 'full_steps_enabled'} <= defined('plugin_data_dir')
    assert {'client_id', 'plugin_version'} <= defined('ace_env')
    assert mod_has('io/state.ts', 'export async function dataRoot')
    assert mod_has('lib/cohort.ts', 'export const CLIENT_POLICY_KEYS')


def test_the_bash_cli_wrapper_is_gone_the_mod_picks_the_cli():
    """scripts/ace-cli had no caller (only two allowed-tools lines): mod/io/spawn.ts uses the same order."""
    assert not (PLUGIN / 'scripts/ace-cli').exists()
    for p in (PLUGIN / 'commands').glob('*.md'):
        assert 'scripts/ace-cli' not in p.read_text(), p.name
    assert mod_has('io/spawn.ts', "['node', js] : ['ace-cli']")


def test_python_doctor_line_is_gone_the_mod_doctor_has_it():
    assert not defined('ace_trace_queue') & {'doctor_line', 'stats', '_age', '_REASON', 'NEAR_WINDOW', 'SINK_LINE'}
    assert {'_enqueue', 'replay', 'settle', 'sweep_orphans', 'auth_held_line'} <= defined('ace_trace_queue')  # parker / sweeper
    assert mod_has('commands/doctor.ts', 'export async function deliveryLine')
    assert mod_has('handlers/prompt.ts', 'export const SINK_LINE')
