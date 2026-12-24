"""Retire the managed v3 hosts after a fresh BMAD install. No dispatch or credential changes."""
from contextlib import ExitStack, closing
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sqlite3
import sys

import yaml

source = Path(__file__).resolve().parents[1]
hosts = json.loads((source / 'bmad/hosts.json').read_text())
hermes = Path.home() / '.hermes'
profiles = hermes / 'profiles'
data = Path.home() / '.local/share/stackato'
legacy = {'stackato-' + r: n for r, n in hosts.items() if r != 'pm'}
legacy['stackato-devops'] = None  # Retained in the archive. John is a new specialist.


def rebind(db, old, new):
    # Hermes derives a session id from the original profile_id. Preserve that
    # identity and the transcript. Only the serving route and origin move.
    prefix = f'agent:{old}:'
    def route(value):
        if not value.startswith(prefix):
            raise RuntimeError('Unexpected session route')
        return f'agent:{new}:' + value[len(prefix):]

    def entry(value):
        value['session_key'] = route(value['session_key'])
        if value['origin'].get('profile',old) != old:
            raise RuntimeError('Unexpected session origin')
        value['origin']['profile'] = new
        return value

    for key, value in db.execute("select key,value from state_meta where key like 'gateway.local_policy.v1:%'").fetchall():
        receipt = json.loads(value)
        if not receipt['route'].startswith(prefix):
            continue
        receipt['route'] = route(receipt['route'])
        entry(receipt['entry'])
        if receipt['policy'].get('source') == 'gui' and receipt['policy'].get('toolsets') == ['stackato']:
            receipt['policy']['toolsets'] = ['stackato','skills']
        db.execute('update state_meta set value=? where key=?', (json.dumps(receipt),key))
    for key, value in db.execute("select session_key,entry_json from gateway_routing where session_key like ?",(prefix+'%',)).fetchall():
        db.execute("update gateway_routing set session_key=?,entry_json=? where session_key=?",
                   (route(key),json.dumps(entry(json.loads(value))),key))
    db.execute("""update sessions set profile_name=?,session_key=? || substr(session_key,?),
               origin_json=json_set(origin_json,'$.profile',?) where session_key like ? and profile_name in (?,?)""",
               (new,f'agent:{new}:',len(prefix)+1,new,prefix+'%',old,new))


def migrate(apply):
    os.umask(0o077)
    archive = data / 'backups' / datetime.now(timezone.utc).strftime('v3-%Y%m%d-%H%M%S')
    if not any((profiles / old).exists() for old in legacy):
        print('No v3 hosts to retire.')
        return
    if (hermes / 'gateway.pid').exists():
        raise RuntimeError('Close the Hermes gateway before switching profile homes.')
    for name in [*legacy, *hosts.values()]:
        dist = data / 'distributions' / name
        folder = profiles / name
        manifest = yaml.safe_load((folder / 'distribution.yaml').read_text())
        if folder.is_symlink() or dist.is_symlink() or manifest['name'] != name or manifest['source'] != str(dist):
            raise RuntimeError(f'Unmanaged profile {name}')
        if (folder / 'gateway.pid').exists():
            raise RuntimeError(f'Stop the profile gateway before migration: {name}')
        if name not in legacy and (folder / 'state.db').exists():
            with closing(sqlite3.connect((folder / 'state.db').as_uri()+'?mode=ro',uri=True)) as db:
                if db.execute('select count(*) from sessions').fetchone()[0]:
                    raise RuntimeError(f'Cannot overwrite existing sessions in {name}')
    ui = data / 'ui/workspace.db'
    if ui.exists():
        with closing(sqlite3.connect(ui.as_uri()+'?mode=ro',uri=True)) as db:
            if db.execute('select count(*) from requests where active=1').fetchone()[0]:
                raise RuntimeError('Chat active. Retry when idle.')
    moved = []
    with ExitStack() as stack:
        boards = []
        for path in sorted((hermes / 'kanban/boards').glob('stackato-*/kanban.db')):
            db = stack.enter_context(closing(sqlite3.connect(path)))
            db.execute('begin immediate')
            boards.append(db)
            for card, owner, status, lock, run, creator in db.execute(
                    "select id,assignee,status,claim_lock,current_run_id,created_by from tasks where status not in ('done','archived','cancelled')"):
                if owner not in legacy:
                    continue
                if creator != 'stackato' or status not in ('blocked','todo','triage') or run or lock or not legacy[owner]:
                    raise RuntimeError(f'Cannot move {card} in {status}')
                if db.execute("select 1 from task_events where task_id=? and kind='review_requested'",(card,)).fetchone():
                    raise RuntimeError(f'Pending handoff requires a separate migration: {card}')
                db.execute("update tasks set assignee=?,skills='[]' where id=?", (legacy[owner],card))
                print(card, status, owner, '->', legacy[owner])
        if not apply:
            print('Dry run. No changes saved.')
            return
        archive.mkdir(parents=True)
        print('Archive', archive)
        try:
            for old, new in legacy.items():
                origin = profiles / old / 'state.db'
                if new and origin.exists():
                    dest = profiles / new / 'state.db'
                    with closing(sqlite3.connect(origin.as_uri()+'?mode=ro',uri=True)) as src, closing(sqlite3.connect(dest)) as dst:
                        src.backup(dst)
                        with dst:
                            rebind(dst,old,new)
                        if dst.execute('pragma quick_check').fetchone()[0] != 'ok':
                            raise RuntimeError('Invalid history backup')
                        print(new, dst.execute('select count(*) from sessions').fetchone()[0], 'sessions')
                for folder in [profiles, data / 'distributions']:
                    target = archive / folder.name / old
                    target.parent.mkdir(exist_ok=True)
                    (folder / old).rename(target)
                    moved.append((target,folder / old))
            for db in boards:
                db.commit()
        except Exception:
            for origin,dest in reversed(moved):
                origin.rename(dest)
            raise


if __name__ == '__main__':
    migrate(sys.argv[1:] == ['--apply'])
