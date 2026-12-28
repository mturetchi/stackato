import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, chmodSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { defaults } from '../projects/defaults.mjs'

export const projectHome = join(homedir(), '.local/share/stackato')
export const projectDatabase = join(projectHome, 'projects.db')
const legacy = join(projectHome, 'projects.json')
export const defaultBrief =
  'Inspect repository instructions and documented build/test commands before acting.'

export function validateProjectId(id) {
  if (!/^[a-z][a-z0-9-]{0,38}$/.test(id) || ['xyz', 'unknown', 'constructor'].includes(id))
    throw Error('Choose an unambiguous lowercase project ID.')
}

// A path can move. Keep the origin private, including any embedded credentials.
function identity(repo) {
  try {
    const query = (...args) =>
      execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
        cwd: repo,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 3000,
      }).trim()
    if (query('rev-parse', '--show-toplevel') !== realpathSync(repo)) return null
    const key = query('remote').split('\n').includes('origin')
      ? 'origin:' + query('remote', 'get-url', 'origin')
      : 'local:' + realpathSync(query('rev-parse', '--path-format=absolute', '--git-common-dir'))
    return createHash('sha256').update(key).digest('hex')
  } catch {
    return null
  }
}

function insert(db, id, { name, repo, brief }, fingerprint) {
  db.prepare('INSERT INTO projects(id,name,repo,brief,identity) VALUES(?,?,?,?,?)').run(
    id,
    name || defaults[id]?.name || id,
    repo,
    brief ?? defaultBrief,
    fingerprint,
  )
}

function initialize(db) {
  db.exec(`CREATE TABLE projects(
    id TEXT PRIMARY KEY, name TEXT NOT NULL, repo TEXT NOT NULL, brief TEXT NOT NULL,
    identity TEXT, revision INTEGER NOT NULL DEFAULT 1, removed_at INTEGER
  )`)
  if (existsSync(legacy)) {
    const data = JSON.parse(readFileSync(legacy, 'utf8'))
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid legacy registry.')
    for (const [id, p] of Object.entries(data)) {
      validateProjectId(id)
      if (!isAbsolute(p.repo)) throw Error('Invalid repository path for ' + id)
      insert(db, id, p, identity(p.repo))
    }
  }
  db.exec('PRAGMA user_version=1')
}

function store(action, write = false) {
  mkdirSync(projectHome, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(projectDatabase)
  try {
    db.exec('PRAGMA busy_timeout=5000')
    const version = () => db.prepare('PRAGMA user_version').get().user_version
    if (!version()) {
      chmodSync(projectDatabase, 0o600)
      db.exec('BEGIN IMMEDIATE')
      if (!version()) initialize(db)
      db.exec('COMMIT')
    }
    if (version() !== 1) throw Error('Unsupported Stackato project database version.')
    if (write) db.exec('BEGIN IMMEDIATE')
    const value = action(db)
    if (write) db.exec('COMMIT')
    return value
  } finally {
    db.close()
  }
}

export function readRegistry() {
  return store((db) =>
    Object.fromEntries(
      db
        .prepare('SELECT id,name,repo,brief,revision FROM projects WHERE removed_at IS NULL ORDER BY rowid')
        .all()
        .map(({ id, ...p }) => [id, p]),
    ),
  )
}

export function removedProjects() {
  return store((db) =>
    db
      .prepare(
        'SELECT id,name,repo,revision,removed_at AS removedAt FROM projects WHERE removed_at IS NOT NULL ORDER BY removed_at DESC',
      )
      .all(),
  )
}

const stale = 'This project has changed. Refresh Projects and try again.'
export function saveProject(action, data, ensureBoard) {
  const { id, repo, name, brief, revision } = data
  validateProjectId(id)
  return store((db) => {
    const prior = db.prepare('SELECT * FROM projects WHERE id=?').get(id)
    if (action === 'create' || action === 'register') {
      if (prior?.removed_at) throw Error('This ID belongs to a deleted project. Restore it in Projects.')
      if (prior && action === 'create') throw Error('This project ID is already registered.')
      if (prior && prior.repo !== repo) throw Error('Project ID already bound to another repository.')
    } else if (!prior || prior.revision !== revision || !!prior.removed_at !== (action === 'restore'))
      throw Error(stale)
    if (action === 'remove' || action === 'restore') {
      if (action === 'restore') ensureBoard(id, true)
      db.prepare('UPDATE projects SET removed_at=?,revision=revision+1 WHERE id=?').run(
        action === 'remove' ? Date.now() : null,
        id,
      )
      return { id }
    }
    if (
      action !== 'register' &&
      prior?.repo !== repo &&
      db.prepare('SELECT 1 FROM projects WHERE repo=? AND id<>?').get(repo, id)
    )
      throw Error('This repository already belongs to another project. Check deleted projects too.')
    const fingerprint = identity(repo)
    if (!fingerprint) throw Error('Choose the root folder of an existing local Git repository.')
    if (prior?.identity && prior.identity !== fingerprint)
      throw Error('The Git origin differs from the registered repository. Create a separate project instead.')
    if (prior && !prior.identity && prior.repo !== repo)
      throw Error('Cannot verify the original repository. Restore its folder first.')
    if (action !== 'edit') ensureBoard(id, !!prior)
    if (!prior) insert(db, id, data, fingerprint)
    else if (action === 'edit' || brief !== undefined || !prior.identity)
      db.prepare('UPDATE projects SET name=?,repo=?,brief=?,identity=?,revision=revision+1 WHERE id=?').run(
        name ?? prior.name,
        repo,
        brief ?? prior.brief,
        fingerprint,
        id,
      )
    return { id }
  }, true)
}
