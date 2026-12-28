// Only for disposable HOME directories created before importing Stackato.
import { DatabaseSync } from 'node:sqlite'
import { projectDatabase, readRegistry } from '../scripts/project-store.mjs'

export function setFixtureRepo(id, repo) {
  readRegistry()
  const db = new DatabaseSync(projectDatabase)
  try {
    db.prepare(
      `INSERT INTO projects(id,name,repo,brief) VALUES(?,?,?,'Test fixture')
      ON CONFLICT(id) DO UPDATE SET repo=excluded.repo`,
    ).run(id, id, repo)
  } finally {
    db.close()
  }
}
