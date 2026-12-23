import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { history, sessionMetrics } from '../packages/core/telemetry.mjs'
import { reviewHandoff } from '../packages/core/reports.mjs'

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'stackato-activity-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('Usage follows verified compression boundaries, without counting a summary twice or reading another workspace', (t) => {
  const dir = temporary(t)
  const role = 'reviewer',
    profile = 'stackato-reviewer'
  mkdirSync(join(dir, profile))
  const db = new DatabaseSync(join(dir, profile, 'state.db'))
  db.exec(`CREATE TABLE sessions(id,model,started_at,ended_at,end_reason,input_tokens,output_tokens,
 cache_read_tokens,cache_write_tokens,reasoning_tokens,tool_call_count,api_call_count,source,cwd,profile_name,parent_session_id);
 CREATE TABLE messages(id,session_id,timestamp,_compressed_summary);
 INSERT INTO sessions VALUES ('first','model',1,9,'compression',80,20,200,0,5,2,1,'kanban','/task','stackato-reviewer',null),
 ('second','model',10,null,null,90,10,300,0,3,4,2,'kanban','/task','stackato-reviewer','first'),
 ('other','private',11,null,null,999,1,1,1,1,1,1,'kanban','/other','stackato-reviewer','first'),
 ('fork','private',8,null,null,999,1,1,1,1,1,1,'kanban','/task','stackato-reviewer','first');
 INSERT INTO messages VALUES(1,'first',7,1),(2,'second',10,1),(3,'second',12,0);`)
  db.close()
  const data = sessionMetrics(role, 'first', '/task', dir)
  assert.equal(data.tokens, 200)
  assert.equal(data.tools, 6)
  assert.equal(data.calls, 3)
  assert.equal(data.cacheRead, 500)
  assert.equal(data.reasoningTokens, 8)
  assert.deepEqual(data.compactionTimes, [7000, 9000])
  assert.equal(data.compactions, 2)
  assert.deepEqual(sessionMetrics(role, 'other', '/task', dir), {})
  assert.deepEqual(sessionMetrics(role, 'missing', '/task', dir), {})
  assert.equal(sessionMetrics(role, 'first', undefined, dir).tokens, 100)
})

test('A heartbeat is distinct from work. Timeline filters by run and omits payloads, commands and sensitive notes', (t) => {
  const dir = temporary(t)
  const file = join(dir, 'board.db')
  const info = { workspace: join(dir, 'repo'), cards: { a: 'reviewer' } }
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE tasks(id,workspace_path,created_by);
 CREATE TABLE task_runs(id,task_id,profile,started_at,ended_at,error,status,last_heartbeat_at,outcome,summary);
 CREATE TABLE task_events(id,task_id,run_id,kind,payload,created_at);
 INSERT INTO task_runs(id,task_id,profile,started_at,ended_at,error,status,last_heartbeat_at) VALUES(1,'a','stackato-reviewer',100,130,null,'done',129),(2,'a','stackato-reviewer',135,null,null,'running',180);
 INSERT INTO task_events VALUES (1,'a',1,'heartbeat','{"note":"Investigating a regression"}',101),
 (2,'a',2,'heartbeat',null,180),(3,'b',1,'heartbeat','{"note":"unrelated"}',103),
 (4,'a',1,'heartbeat','{"note":"token=private"}',108);`)
  db.prepare("INSERT INTO tasks VALUES ('a',?,'stackato')").run(info.workspace)
  db.close()
  const base = {
    card: 'a',
    run: 1,
    role: 'reviewer',
    type: 'tool.beforeCall',
    name: 'workspace',
    command: 'private',
  }
  const at = (s) => new Date(s * 1000).toISOString()
  writeFileSync(
    join(dir, 'events.jsonl'),
    [
      { ...base, at: at(103) },
      { ...base, at: at(104) },
      { ...base, role: 'developer', name: 'propose', at: at(105) },
      { ...base, type: 'tests.afterRun', name: 'unit', selected: 10, outcome: 'passed', at: at(112) },
    ]
      .map((e) => JSON.stringify(e))
      .join('\n') + '\n{',
  )
  const [first, second] = history(file, info, [{ ...base, at: at(120), note: 'Verified' }], dir)
  assert.equal(first.duration, 30)
  assert.equal(first.events[1].count, 2)
  assert.deepEqual(
    first.events.map((e) => e.kind),
    ['progress', 'tool', 'progress', 'check', 'checkpoint'],
  )
  assert.doesNotMatch(JSON.stringify(first), /private|unrelated|propose/i)
  assert.equal(second.heartbeat, 180000)
  assert.deepEqual(second.events, [])
  assert.equal(second.tokens, undefined)
  assert.equal(second.compactions, undefined)
})

test('Only current independent review evidence goes to the report card', () => {
  const input = {
    current: true,
    findings: [
      {
        title: 'Regression',
        location: 'test.cs:12',
        problem: 'Missing guard',
        body: 'comment draft',
        eligible: true,
      },
    ],
    verdict: 'changes-required',
  }
  assert.equal(reviewHandoff({ ...input, current: false }), undefined)
  const output = reviewHandoff(input)
  assert.equal(output.findings[0].location, 'test.cs:12')
  assert.equal(output.findings[0].problem, 'Missing guard')
  assert.equal(output.findings[0].body, undefined)
})

test('Each correction gets the reason and reviewer comments from that run only', (t) => {
  const dir = temporary(t)
  const file = join(dir, 'board.db')
  const info = { workspace: join(dir, 'repo'), cards: { one: 'developer' } }
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE tasks(id,workspace_path,created_by);
  CREATE TABLE task_runs(id,task_id,profile,started_at,ended_at,error,status,last_heartbeat_at,outcome,summary);
  CREATE TABLE task_events(id,task_id,run_id,kind,payload,created_at);
  CREATE TABLE task_comments(id,task_id,author,created_at,body);
  INSERT INTO task_runs VALUES
    (1,'one','stackato-developer',100,110,NULL,'review',109,'review_requested','Implemented the fix.'),
    (2,'one','stackato-reviewer',115,120,NULL,'ready',119,'changes_requested','F1: Reproduce with two sessions.'),
    (3,'one','stackato-developer',121,130,NULL,'review',129,'review_requested','Added tests.'),
    (4,'one','stackato-reviewer',135,140,NULL,'ready',139,'changes_requested','F2: Preserve the original time.');
  INSERT INTO task_comments VALUES
    (1,'one','stackato-reviewer',118,'First reproduction'),
    (2,'one','stackato-reviewer',137,'Second reproduction'),
    (3,'one','stackato-reviewer',138,'token=private'),
    (4,'one','stackato-developer',118,'wrong author'),
    (5,'two','stackato-reviewer',118,'wrong task'),
    (6,'one','stackato-reviewer',145,'outside run');`)
  db.prepare("INSERT INTO tasks VALUES('one',?,'stackato')").run(info.workspace)
  db.close()
  const runs = history(file, info, [], dir)
  assert.deepEqual(
    runs.map((r) => r.role),
    ['developer', 'reviewer', 'developer', 'reviewer'],
  )
  assert.equal(runs[0].outcome, 'review_requested')
  assert.equal(runs[1].summary, 'F1: Reproduce with two sessions.')
  assert.deepEqual(runs[1].reviewNotes, [{ id: 1, at: 118000, text: 'First reproduction' }])
  assert.equal(runs[3].reviewNotes[0].text, 'Second reproduction')
  assert.doesNotMatch(JSON.stringify(runs), /private|wrong|outside run/)
})
