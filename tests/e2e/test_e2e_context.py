"""Hermetic e2e for the mod's binding core against real tools: the verify states of a real ace-cli against
tests/engine_fake_server.py, classified by mod/context/index.ts, on a real git repo.

Gated: ACE_E2E=1. Runs when a real ace-cli is found (ACE_E2E_CLI=<cli.js>, the plugin-local pin, or the active plugin
cache); the SDK-prerelease parity part only with ACE_PRERELEASE_PREFIX=<npm prefix>.
"""
import glob
import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
PLUGIN = REPO / 'plugins/ace'
import engine_harness as E  # noqa: E402
from _proc import run_bounded  # noqa: E402

pytestmark = pytest.mark.skipif(os.environ.get('ACE_E2E') != '1', reason='e2e: set ACE_E2E=1')
ORG, PRJ = 'org_e2e', 'prj_e2e'


GIT_TIMEOUT = 60  # 8.4.20: own bound; output to files + group kill (a git child that keeps a pipe open can no longer block)


def git(cwd, *a, timeout=None):
    return run_bounded(['git', '-C', str(cwd), *a], timeout=GIT_TIMEOUT if timeout is None else timeout, text=True, check=True).stdout


def mkrepo(p, remote='git@github.com:acme/e2e.git'):
    p.mkdir(parents=True)
    git(p, 'init', '-q')
    git(p, 'config', 'user.email', 't@example.invalid')
    git(p, 'config', 'user.name', 't')
    git(p, 'remote', 'add', 'origin', remote)
    (p / 'README').write_text('x')
    git(p, 'add', 'README')
    git(p, 'commit', '-qm', 'init')
    return p


def legacy(p):
    (p / '.claude').mkdir(exist_ok=True)
    (p / '.claude/settings.json').write_text(json.dumps({'env': {'ACE_ORG_ID': ORG, 'ACE_PROJECT_ID': PRJ}}))


@pytest.fixture
def box(tmp_path, monkeypatch):
    monkeypatch.setenv('CLAUDE_PLUGIN_DATA', str(tmp_path / 'ace-data'))
    monkeypatch.setenv('ACE_CONFIG_PATH', str(tmp_path / 'no-global.json'))
    for k in ('ACE_ORG_ID', 'ACE_PROJECT_ID', 'ACE_CONTEXT'):
        monkeypatch.delenv(k, raising=False)
    return tmp_path


def real_cli():
    c = os.environ.get('ACE_E2E_CLI') or str(PLUGIN / 'node_modules/@ace-sdk/cli/dist/cli.js')
    if Path(c).exists():
        return c
    import pwd
    home = pwd.getpwuid(os.getuid()).pw_dir  # conftest sandboxes HOME
    for p in sorted(glob.glob(home + '/.claude/plugins/cache/*/ace/*/node_modules/@ace-sdk/cli/dist/cli.js'), reverse=True):
        return p
    return None


def stop_server(proc):
    E.kill_group(proc)  # 8.4.20: the whole process group (zombie-safe), then reap


def fake_server(tmp, mode):
    port = tmp / ('port-' + mode)
    env = dict(os.environ, FAKE_STATUS=mode)
    with open(tmp / 'srv.err', 'wb') as err:  # a crashing server's traceback must not vanish
        proc = subprocess.Popen([sys.executable, str(REPO / 'tests/engine_fake_server.py'), '0', str(tmp / 'srv.log'), str(port)], env=env,
                                start_new_session=True, stdout=subprocess.DEVNULL, stderr=err)  # 8.4.20: never hold the step's stdout
    for _ in range(600):  # 30 s: a loaded 3-core CI runner starts python slowly
        if port.exists():
            return proc, 'http://127.0.0.1:%s' % port.read_text().strip()
        time.sleep(0.05)
    stop_server(proc)
    raise RuntimeError('fake server did not start')


def auth_config(path, url, expired=False, token=True):
    when = '2020-01-01T00:00:00Z' if expired else '2099-01-01T00:00:00Z'
    d = {'serverUrl': url, 'defaultOrgId': ORG, 'auth': {'token': 'ace_user_FAKE_TOKEN_0000000000', 'refresh_token': 'rfk_FAKE',
         'user_id': 'u', 'email': 't@example.invalid', 'organizations': [{'org_id': ORG, 'name': 'E2E', 'role': 'owner'}],
         'authenticated_at': '2026-11-01T00:00:00Z', 'expires_at': when, 'refresh_expires_at': when, 'absolute_expires_at': when}}
    if not token:
        d.pop('auth')
    path.write_text(json.dumps(d))


def mod_answer(js, *argv, env=None):
    """Run a snippet that imports the mod's TypeScript (node strips the types) and return the JSON it prints."""
    p = subprocess.run(['node', '--experimental-transform-types', '--no-warnings', '--import', str(REPO / 'tests/e2e/ts_resolve.mjs'),
                        '--input-type=module', '-e', js, *argv], capture_output=True, text=True, timeout=60, env=env)
    assert p.returncode == 0, p.stderr[-2000:]
    return json.loads(p.stdout)


MOD_CLASSIFY = """
import { classify } from '%s/mod/context/index.ts'
process.stdout.write(JSON.stringify(classify(Number(process.argv[1]), process.argv[2])))
""" % PLUGIN

MOD_RESOLVE = """
import { readFileSync, statSync, realpathSync } from 'node:fs'
import { resolve } from '%s/mod/context/resolve.ts'
const read = (p) => { let st; try { st = statSync(p) } catch { return null }
  if (st.isDirectory()) throw new Error('EISDIR ' + p); return readFileSync(p, 'utf8') }
const rp = async (p) => { try { return realpathSync(p) } catch { return p } }
process.stdout.write(JSON.stringify(await resolve(process.argv[1], process.env, { read, realpath: rp })))
""" % PLUGIN


@pytest.mark.skipif(real_cli() is None, reason='no real ace-cli (ACE_E2E_CLI / plugin pin / plugin cache)')
@pytest.mark.parametrize('mode,state,cfg', [('ok', 'ok', {}), ('401', 'expired', {}), ('403', 'no_access', {}), ('404', 'project_not_found', {}),
                                            ('500', 'server_error', {}), ('ok', 'not_logged_in', {'token': False}), ('dead', 'server_error', {})])
def test_real_cli_verify_states_against_the_fake_server(box, monkeypatch, mode, state, cfg):
    main = mkrepo(box / 'r')
    (main / '.ace').mkdir()
    (main / '.ace/config.json').write_text(json.dumps({'orgId': ORG, 'projectId': PRJ}))
    if mode == 'dead':
        s = socket.socket()
        s.bind(('127.0.0.1', 0))
        url, proc = 'http://127.0.0.1:%d' % s.getsockname()[1], None
        s.close()
    else:
        proc, url = fake_server(box, mode)
    try:
        conf = box / 'ace-config.json'
        auth_config(conf, url, **cfg)
        monkeypatch.setenv('ACE_CONFIG_PATH', str(conf))
        monkeypatch.setenv('ACE_SERVER_URL', url)
        monkeypatch.setenv('HOME', str(box / 'home'))
        p = subprocess.run(['node', real_cli(), 'status', '--json', '--org', ORG, '--project', PRJ], cwd=str(main),
                           capture_output=True, text=True, timeout=60)  # an old CLI refreshes and retries first
        assert mod_answer(MOD_CLASSIFY, str(p.returncode), p.stderr) == state
    finally:
        if proc:
            stop_server(proc)


# ---- SDK prerelease (`ace-cli context --json`): the same answer as our resolver ----

PRE = os.environ.get('ACE_PRERELEASE_PREFIX')


@pytest.mark.skipif(not PRE, reason='set ACE_PRERELEASE_PREFIX=<npm --prefix dir of the SDK prerelease tarballs>')
@pytest.mark.parametrize('case', ['repo_file', 'settings_worktree', 'subfolder', 'unbound', 'refused', 'invalid', 'env'])
def test_prerelease_context_matches_our_resolver(box, case):
    main = mkrepo(box / 'm')
    cwd, env = main, {}
    if case == 'repo_file':
        (main / '.ace').mkdir()
        (main / '.ace/config.json').write_text(json.dumps({'orgId': ORG, 'projectId': PRJ}))
    elif case in ('settings_worktree', 'subfolder'):
        legacy(main)
        if case == 'settings_worktree':
            cwd = box / 'wt'
            git(main, 'worktree', 'add', '-q', str(cwd))
        else:
            cwd = main / 'a/b'
            cwd.mkdir(parents=True)
    elif case == 'refused':
        (main / '.ace').mkdir()
        (main / '.ace/config.json').write_text(json.dumps({'orgId': ORG, 'projectId': PRJ, 'apiToken': 'ace_user_x'}))
    elif case == 'invalid':
        (main / '.ace').mkdir()
        (main / '.ace/config.json').write_text('{nope')
    elif case == 'env':
        env = {'ACE_ORG_ID': ORG, 'ACE_PROJECT_ID': PRJ}
    full = dict(os.environ, HOME=str(box / 'home'), ACE_CONFIG_PATH=str(box / 'no-global.json'), **env)
    for k in ('ACE_ORG_ID', 'ACE_PROJECT_ID'):
        if k not in env:
            full.pop(k, None)
    cli = subprocess.run([str(Path(PRE) / 'node_modules/.bin/ace-cli'), 'context', '--json'], cwd=str(cwd), capture_output=True,
                         text=True, env=full, timeout=30)
    theirs = json.loads(cli.stdout)
    ours = mod_answer(MOD_RESOLVE, str(cwd), env=full)
    keys = ('bound', 'reason', 'orgId', 'projectId', 'source', 'warnings')
    assert {k: theirs.get(k) for k in keys} == {k: ours.get(k) for k in keys}, (theirs, ours)
    assert theirs.get('path') == ours.get('path')  # byte-exact: the CLI runs with the cwd our resolver used
    assert cli.returncode == (0 if ours['bound'] else 5)
