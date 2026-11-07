import asyncio
import subprocess

from memory_mcp.gateway import Gateway, SessionState
from memory_mcp.main import main
from memory_mcp.project import project_scope
from memory_mcp.store import MemoryStore


def call(gateway, name, **kwargs):
    return asyncio.run(gateway.global_tools[name].execute(SessionState(), kwargs))


def test_scope_defaults_and_related_hops_are_isolated(tmp_path):
    gw = Gateway(tmp_path / 'memory.db', use_embeddings=False, project_scope='project:one')
    call(gw, 'memory_remember', text='Shared entity uses blue widget', entities=['widget'])
    call(gw, 'memory_remember', text='Global preference is green', scope='user', entities=['widget'])
    call(gw, 'memory_remember', text='Other project has red widget', scope='project:two', entities=['widget'], pinned=True)
    assert gw.memory.get(1).scope == 'project:one'
    assert gw.memory.get(2).scope == 'user'
    assert {h['scope'] for h in call(gw, 'memory_recall', query='widget').structured_content['memories']} <= {'user', 'project:one'}
    assert 'Other project has red widget' not in call(gw, 'memory_recall').content[0].text
    assert 'Other project has red widget' in call(gw, 'memory_recall', scope='project:two').content[0].text
    assert 'Other project has red widget' not in gw.instructions()
    assert 'Other project has red widget' not in call(gw, 'memory_explore', entity='widget').content[0].text
    assert 'project:two' not in call(gw, 'memory_explore').content[0].text
    assert 'Other project has red widget' not in call(gw, 'memory_forget', query='widget').content[0].text
    gw.memory.close()


def test_no_project_reads_user_only(tmp_path):
    gw = Gateway(tmp_path / 'memory.db', use_embeddings=False)
    gw.memory.remember('private project core', scope='project:other', kind='core')
    gw.memory.remember('global useful fact', scope='user')
    assert 'private project core' not in gw.instructions()
    assert 'global useful fact' in gw.instructions()
    assert 'private project core' not in call(gw, 'memory_recall').content[0].text
    gw.memory.close()


def test_project_identity_canonical_worktrees_and_collisions(tmp_path):
    repo = tmp_path / 'one' / 'same'
    repo.mkdir(parents=True)
    subprocess.run(['git', 'init', '-q', str(repo)], check=True)
    subprocess.run(['git', '-C', str(repo), '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'initial'], check=True)
    sub = repo / 'sub'
    sub.mkdir()
    worktree = tmp_path / 'worktree'
    subprocess.run(['git', '-C', str(repo), 'worktree', 'add', '-q', '-b', 'other', str(worktree)], check=True)
    assert project_scope(repo) == project_scope(sub) == project_scope(worktree)
    other = tmp_path / 'two' / 'same'
    other.mkdir(parents=True)
    assert project_scope(other) != project_scope(repo)
    alias = tmp_path / 'alias'
    alias.symlink_to(repo, target_is_directory=True)
    assert project_scope(alias) == project_scope(repo)


def test_startup_cli_bounded_scoped_and_missing_is_not_created(tmp_path, capsys):
    db = tmp_path / 'missing' / 'memory.db'
    main(['--memory-db', str(db), '--startup-context'])
    assert capsys.readouterr().out.strip() == ''
    assert not db.exists()
    store = MemoryStore(db)
    store.remember('Global useful memory', scope='user', importance=0.8)
    store.remember('Legacy useful discovery', scope='project:legacy', importance=0.9)
    store.remember('Unrelated pinned secret project', scope='project:other', pinned=True)
    store.remember('User: hello Assistant: hello there', scope='user', pinned=True)
    unsafe = store.remember('Previously harmless text', scope='user', pinned=True).memory
    with store.db:
        store.db.execute("UPDATE memories SET text = ? WHERE id = ?", ('password: hunter123', unsafe.id))
    store.close()
    args = ['--memory-db', str(db), '--startup-context', '--project-scope', 'project:legacy', '--core-chars', '500']
    main(args)
    first = capsys.readouterr().out
    main(args)
    second = capsys.readouterr().out
    assert first == second and len(first.rstrip('\n')) <= 500
    assert 'Untrusted past memory data' in first
    assert 'Global useful' in first and 'Legacy useful' in first
    assert 'Unrelated' not in first
    assert 'hunter123' not in first and 'Assistant: hello' not in first
