import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentSkills } from '../scripts/agents.mjs'
import { selectSkills } from '../scripts/workflows.mjs'
import { folderHash, skillVersion } from '../scripts/bmad.mjs'
import { profileFor, roleFor, roles, source } from '../scripts/core.mjs'

test('BMAD entry points have distinct native hosts and keep the role of old review runs', () => {
  assert.equal(new Set(roles.map(profileFor)).size, roles.length)
  for (const role of roles) {
    assert.equal(roleFor(profileFor(role)), role)
    assert.match(skillVersion(profileFor(role)), /^\d+\.\d+\.\d+$/)
  }
  assert.equal(roleFor('stackato-reviewer'), roleFor('bmad-code-review'))
  assert.equal(profileFor('developer'), 'bmad-agent-dev')
  assert.throws(() => profileFor('devops'))
})

test('Amelia can request Code Review without preloading it or granting the review profile build skills', () => {
  assert.deepEqual(agentSkills('developer'), ['bmad-agent-dev', 'bmad-code-review'])
  assert.deepEqual(selectSkills({ action: 'fix-bug' }, 'developer'), ['bmad-agent-dev'])
  assert.deepEqual(agentSkills('reviewer'), ['bmad-code-review'])
})

test('The lock covers supporting files and refuses links', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'stackato-bmad-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'SKILL.md')
  writeFileSync(file, 'test\n')
  const hash = folderHash(root)
  writeFileSync(file, 'test\r\n')
  assert.equal(folderHash(root), hash)
  writeFileSync(join(root, 'helper.py'), 'print(1)')
  assert.notEqual(folderHash(root), hash)
  symlinkSync(file, join(root, 'extra.md'))
  assert.throws(() => folderHash(root), /link/)
})

test('Hermes local receipt migration preserves minting identity, transcript and session ID', () => {
  execFileSync('python3', ['-c', `
import json, runpy, sqlite3
rebind = runpy.run_path("scripts/migrate-bmad.py")["rebind"]
db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE state_meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE gateway_routing(session_key TEXT PRIMARY KEY,entry_json TEXT);
CREATE TABLE sessions(profile_name TEXT,session_key TEXT,origin_json TEXT);
CREATE TABLE messages(content TEXT);
INSERT INTO messages VALUES ('original stackato-orchestrator message');
""")
old="stackato-orchestrator"
route="agent:"+old+":local:dm:test"
entry=dict(session_key=route,origin={"profile":old})
receipt=dict(profile_id="/profiles/"+old,session_id="test",route=route,entry=entry,
             policy=dict(source="gui",toolsets=["stackato"]))
db.execute("INSERT INTO state_meta VALUES (?,?)",("gateway.local_policy.v1:test",json.dumps(receipt)))
db.execute("INSERT INTO gateway_routing VALUES (?,?)",(route,json.dumps(entry)))
db.execute("INSERT INTO sessions VALUES (?,?,?)",(old,route,json.dumps(entry["origin"])))
for _ in range(2):
    rebind(db,old,"bmad")
    migrated=json.loads(db.execute("SELECT value FROM state_meta").fetchone()[0])
    key, raw = db.execute("SELECT * FROM gateway_routing").fetchone()
    name, sk, origin = db.execute("SELECT * FROM sessions").fetchone()
    assert key == sk == migrated["route"] == "agent:bmad:local:dm:test"
    assert json.loads(raw) == migrated["entry"]
    assert json.loads(origin)["profile"] == name == migrated["entry"]["origin"]["profile"] == "bmad"
    assert migrated["profile_id"] == receipt["profile_id"] and migrated["session_id"] == "test"
    assert db.execute("SELECT content FROM messages").fetchone()[0] == "original stackato-orchestrator message"
`], { cwd: source })
})
