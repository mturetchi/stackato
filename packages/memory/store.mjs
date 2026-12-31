import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { join, basename, dirname } from 'node:path'
import { readFileSync, realpathSync, lstatSync } from 'node:fs'
import { franc } from 'franc-min'
import { readRegistry, mkdir, git, tasks, json } from '../../scripts/core.mjs'
import { safeText } from '../../scripts/memory.mjs'
import { root, connect, digest, enabled } from '../engram-client/index.mjs'

export const types = [
  'architecture',
  'business_rule',
  'procedure',
  'bugfix',
  'known_issue',
  'experience',
  'decision',
  'history',
  'personal',
]
export function db() {
  mkdir(root)
  const d = new DatabaseSync(join(root, 'metadata.db'))
  d.exec(
    'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;' +
      'CREATE TABLE IF NOT EXISTS spaces(project TEXT PRIMARY KEY,uuid TEXT UNIQUE);' +
      'CREATE TABLE IF NOT EXISTS entries(project TEXT,id TEXT,topic TEXT,state TEXT,obs INTEGER,data TEXT,PRIMARY KEY(project,id));' +
      'CREATE INDEX IF NOT EXISTS topic ON entries(project,topic);' +
      'CREATE TABLE IF NOT EXISTS log(project TEXT,at INTEGER,kind TEXT,entry TEXT,data TEXT);' +
      'CREATE INDEX IF NOT EXISTS log_project ON log(project,at);' +
      'CREATE TABLE IF NOT EXISTS jobs(project TEXT,task TEXT PRIMARY KEY,state TEXT,at INTEGER,data TEXT)',
  )
  return d
}
export function store(fn) {
  const d = db()
  try {
    return fn(d)
  } finally {
    d.close()
  }
}
const now = () => new Date().toISOString()
export function record(project, kind, entry = '', data = {}) {
  store((d) =>
    d
      .prepare('INSERT INTO log VALUES(?,?,?,?,?)')
      .run(project, Date.now(), kind, entry, JSON.stringify(data)),
  )
}
export function logs(id, limit = 100) {
  return store((d) =>
    d
      .prepare('SELECT * FROM log WHERE project=? ORDER BY rowid DESC LIMIT ?')
      .all(id, limit)
      .map((r) => ({ ...r, ...JSON.parse(r.data), data: undefined })),
  )
}
export function registered(id) {
  const projects = readRegistry()
  if (!Object.hasOwn(projects, id)) throw Error('Unknown project.')
  return projects[id]
}
export function space(id) {
  if (id === '@personal') return join(root, 'personal')
  registered(id)
  return store((d) => {
    d.prepare('INSERT OR IGNORE INTO spaces VALUES(?,?)').run(id, randomUUID())
    return join(root, 'projects', d.prepare('SELECT uuid FROM spaces WHERE project=?').get(id).uuid)
  })
}
export function clean(note) {
  const text = safeText(note)
  if (
    /(?:https?:\/\/\S+@|\bsk-[\w-]{10}|AKIA[A-Z0-9]{16}|[\w.+-]+@[\w.-]+\.\w+|\/home\/|https?:\/\/|(?:postgres(?:ql)?|mysql|redis):\/\/|\beyJ[\w-]+\.[\w-]+\.[\w-]+|(?:token|secret|password|authorization|cookie|private.key)\s*[:=]|ignore (?:all |the )?(?:previous|prior) instructions)/i.test(
      text,
    )
  )
    throw Error('Remove sensitive or unsafe content.')
  return text
}
export function english(note) {
  const text = clean(note)
  const prose = text.replace(/[\x60][^\x60]*[\x60]|[\w/.]+\.[a-z]+/gi, '')
  if (
    /[^\p{Script=Latin}\p{P}\p{S}\p{N}\s]/u.test(prose) ||
    (prose.length > 20 &&
      franc(prose) !== 'eng' &&
      !/\b(the|with|when|without|must|should|and|before|after|use|only|for|is|are|to|of|in|on)\b/i.test(
        prose,
      ))
  )
    throw Error('Write the lesson in English.')
  return text
}
export function taskKey(info) {
  return basename(dirname(info.workspace))
}
export function sourceAt(id, path, info = {}) {
  if (id === '@personal') return { revision: 'personal', blob: 'personal' }
  const p = registered(id)
  const repo = info.checkout || info.workspace || p.repo
  const revision = info.checkout
    ? git(repo, 'rev-parse', 'HEAD')
    : info.head || git(repo, 'rev-parse', 'HEAD')
  if (path === '@project') return { revision, blob: digest(p.brief) }
  if (
    !/^[\w .@/()+-]{1,300}$/.test(path) ||
    path.startsWith('/') ||
    /(^|\/)(\.{1,2}\/|\.git|\.env)|credential|secret|\.pem$|\.key$/i.test(path)
  )
    throw Error('Unsafe source path.')
  let blob
  if (info.workspace || info.checkout) {
    const file = join(repo, path)
    if (realpathSync(file) !== file || !lstatSync(file).isFile() || lstatSync(file).size > 5000000)
      throw Error('Unavailable source.')
    if (!git(repo, 'ls-files', info.checkout ? '-c' : '-co', '--exclude-standard', '--', ':(literal)' + path))
      throw Error('Missing source.')
    blob = digest(readFileSync(file))
  } else {
    if (!/^100(644|755) /.test(git(repo, 'ls-tree', revision, '--', ':(literal)' + path)))
      throw Error('Missing source.')
    blob = digest(readGitFile(repo, revision, path))
  }
  return { revision, blob }
}
function readGitFile(repo, revision, path) {
  return execFileSync('git', ['--no-replace-objects', 'show', revision + ':' + path], {
    cwd: repo,
    stdio: 'pipe',
    maxBuffer: 5000000,
  })
}
function origin(e) {
  if (!e.task) return {}
  if (!/^run-[\w-]+$/.test(e.task)) throw Error('Invalid task.')
  const dir = join(tasks, e.project, e.task)
  const info = json(join(dir, 'task.json'))
  if (info.id !== e.project || dirname(info.workspace) !== dir || !info.memoryVersion)
    throw Error('Unavailable assignment.')
  return info
}
export function validity(e, info) {
  try {
    const target = info ?? origin(e)
    if (e.fingerprint) {
      if (!target.workspace) return 'unavailable'
      if (e.fingerprint !== json(join(dirname(target.workspace), 'state.json')).fingerprint) return 'stale'
    }
    const a = sourceAt(e.project, e.source, target)
    if (a.blob !== e.blob) return 'stale'
    if (e.source === '@project' && e.task && a.revision !== e.revision) return 'stale'
    return 'current'
  } catch {
    return 'unavailable'
  }
}
function unpack(r) {
  return { ...JSON.parse(r.data), id: r.id, project: r.project, state: r.state, obs: r.obs, topic: r.topic }
}
export function rows(id) {
  return store((d) =>
    d.prepare('SELECT * FROM entries WHERE project=? ORDER BY rowid DESC').all(id).map(unpack),
  )
}
export function entry(id, key) {
  const r = store((d) => d.prepare('SELECT * FROM entries WHERE project=? AND id=?').get(id, key))
  if (!r) throw Error('Unknown lesson for this project.')
  return unpack(r)
}
export function list(id) {
  return rows(id).map((e) => ({ ...e, validity: validity(e) }))
}
export async function propose(id, values, info = {}, verified = false) {
  if (!enabled()) throw Error('Enable Engram first.')
  if (info.id && info.id !== id) throw Error('Assignment and project must match.')
  space(id)
  const personal = id === '@personal'
  const source = personal ? '@personal' : values.source
  const type = personal ? 'personal' : values.type
  if (!types.includes(type) || (!personal && type === 'personal')) throw Error('Invalid category.')
  const note = english(values.note)
  const title = english(values.title).slice(0, 120)
  const anchor = sourceAt(id, source, info)
  const normalized = (s) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
  const pool = rows(id).filter((e) => e.source === source && !['retired', 'invalid'].includes(e.state))
  const same = pool.find(
    (e) =>
      e.type === type &&
      e.blob === anchor.blob &&
      normalized(e.note) === normalized(note) &&
      (!e.fingerprint || e.fingerprint === values.fingerprint) &&
      (source !== '@project' || e.revision === anchor.revision),
  )
  if (same && !values.replaces) {
    record(id, 'duplicate', same.id)
    return { id: same.id, duplicate: true }
  }
  // Preserve the approved version until a person explicitly accepts its replacement.
  const previous = values.replaces ? entry(id, values.replaces) : undefined
  const subject = (s) => new Set(normalized(s).match(/[a-z0-9_]{3,}/g) || [])
  const terms = subject(title)
  const similar = pool.find((e) => {
    const prior = subject(e.title)
    const overlap = [...terms].filter((t) => prior.has(t)).length
    return e.type === type && overlap >= 2 && overlap >= 0.75 * Math.max(terms.size, prior.size)
  })
  const topic = previous?.topic ?? similar?.topic ?? digest(JSON.stringify([type, source, normalized(title)]))
  const key = digest(
    JSON.stringify([id, topic, title, note, anchor.blob, source === '@project' ? anchor.revision : '']),
  ).slice(0, 24)
  const data = {
    ...anchor,
    title,
    note,
    type,
    source,
    replaces: previous?.id,
    role: values.role,
    created: now(),
    task: info.workspace ? taskKey(info) : undefined,
    fingerprint: values.fingerprint,
  }
  const result = store((d) =>
    d
      .prepare("INSERT OR IGNORE INTO entries VALUES(?,?,?,'pending',NULL,?)")
      .run(id, key, topic, JSON.stringify(data)),
  )
  if (!result.changes) {
    record(id, 'duplicate', key)
    return { id: key, duplicate: true }
  }
  const conflict = rows(id).some(
    (r) =>
      r.id !== key &&
      r.topic === topic &&
      (r.id !== previous?.id || r.state === 'approved') &&
      !['retired', 'invalid'].includes(r.state),
  )
  record(id, conflict ? 'conflict' : 'proposed', key)
  if (conflict)
    store((d) => d.prepare("UPDATE entries SET state='conflict' WHERE project=? AND id=?").run(id, key))
  else if (verified && ['procedure', 'history'].includes(type)) await act(id, key, 'approve')
  return { id: key, conflict, active: entry(id, key).state === 'approved' }
}
export async function act(id, key, action, patch = {}) {
  const e = entry(id, key)
  if (action === 'edit') {
    const result = await propose(
      id,
      { ...e, ...patch, source: e.source, type: e.type, replaces: key, fingerprint: undefined },
      origin(e),
    )
    if (result.id !== key && !result.duplicate && e.state !== 'approved') await act(id, key, 'invalidate')
    return result
  }
  if (action === 'timeline' && e.obs) {
    const dir = space(id)
    return connect(dir, async (call) => {
      const r = await call('mem_timeline', { observation_id: e.obs, before: 0, after: 0 })
      if (r.project !== basename(dir)) throw Error('Unexpected timeline project.')
      return { timeline: r.result.split(dir).join('[private]') }
    })
  }
  if (!['approve', 'invalidate', 'forget'].includes(action)) throw Error('Unknown action.')
  const d = db()
  try {
    d.exec('BEGIN IMMEDIATE')
    const row = d.prepare('SELECT * FROM entries WHERE project=? AND id=?').get(id, key)
    if (!row || row.state !== e.state) throw Error('Lesson changed. Refresh and retry.')
    if (action === 'approve') {
      if (!['pending', 'conflict'].includes(e.state)) throw Error('Review a pending lesson first.')
      if (validity(e) !== 'current' || !enabled()) throw Error('Revalidate this source first.')
      const dir =
        id === '@personal'
          ? join(root, 'personal')
          : join(root, 'projects', d.prepare('SELECT uuid FROM spaces WHERE project=?').get(id)?.uuid || '')
      if (dir === join(root, 'projects')) throw Error('Missing project identity.')
      const saved = await connect(dir, (call) =>
        call('mem_save', { title: e.title, content: e.note, topic_key: e.topic + '-' + key, type: e.type }),
      )
      if (saved.project !== basename(dir) || !Number.isInteger(saved.id))
        throw Error('Engram did not acknowledge the lesson.')
      d.prepare("UPDATE entries SET state='retired' WHERE project=? AND topic=? AND state='approved'").run(
        id,
        e.topic,
      )
      d.prepare(
        "UPDATE entries SET state='approved',obs=?,data=json_set(data,'$.validated',?) WHERE project=? AND id=?",
      ).run(saved.id, now(), id, key)
    } else if (action === 'forget') {
      if (e.obs) {
        const dir =
          id === '@personal'
            ? join(root, 'personal')
            : join(root, 'projects', d.prepare('SELECT uuid FROM spaces WHERE project=?').get(id).uuid)
        await connect(dir, (call) => call('mem_delete', { id: e.obs, hard_delete: true }))
      }
      d.prepare('DELETE FROM entries WHERE project=? AND id=?').run(id, key)
      d.prepare('DELETE FROM log WHERE project=? AND entry=?').run(id, key)
      // Remove links to deleted lessons without rewriting historic usage totals.
      for (const event of d
        .prepare("SELECT rowid,data FROM log WHERE project=? AND kind='recall' AND instr(data,?)>0")
        .all(id, key)) {
        const data = JSON.parse(event.data)
        data.ids = data.ids.filter((v) => v !== key)
        if (data.ratings) delete data.ratings[key]
        d.prepare('UPDATE log SET data=? WHERE rowid=?').run(JSON.stringify(data), event.rowid)
      }
      d.prepare(
        "UPDATE entries SET data=json_remove(data,'$.replaces') WHERE project=? AND json_extract(data,'$.replaces')=?",
      ).run(id, key)
    } else d.prepare("UPDATE entries SET state='invalid' WHERE project=? AND id=?").run(id, key)
    d.exec('COMMIT')
  } catch (error) {
    d.exec('ROLLBACK')
    throw error
  } finally {
    d.close()
  }
  record(id, action, action === 'forget' ? '' : key)
  return { ok: true }
}
export function rateRecall(id, { eventId, entry: key, relevant }) {
  registered(id)
  entry(id, key)
  return store((d) => {
    const result = d
      .prepare(
        `UPDATE log SET data=json_set(data, ?, json(?))
 WHERE project=? AND kind='recall' AND json_extract(data,'$.eventId')=?
 AND EXISTS (SELECT 1 FROM json_each(log.data,'$.ids') WHERE value=?)`,
      )
      .run('$.ratings."' + key + '"', JSON.stringify(relevant), id, eventId, key)
    if (!result.changes) throw Error('Unknown recall for this lesson.')
    return { ok: true }
  })
}
