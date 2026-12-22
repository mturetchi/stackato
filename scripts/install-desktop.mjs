import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { source, mkdir } from './core.mjs'
const desktop = execFileSync('xdg-user-dir', ['DESKTOP'], { encoding: 'utf8' }).trim()
const apps = join(homedir(), '.local/share/applications')
mkdir(apps)
for (const root of new Set([apps, ...(existsSync(desktop) && desktop !== homedir() ? [desktop] : [])])) {
  const path = join(root, 'stackato.desktop')
  if (existsSync(path) && !readFileSync(path, 'utf8').includes('X-Stackato=1'))
    throw Error('Unrelated launcher at ' + path)
  writeFileSync(
    path,
    `[Desktop Entry]
Type=Application
Name=Stackato
Comment=Chat with your engineering agents
Exec="${process.execPath}" "${join(source, 'scripts/ui.mjs')}"
Icon=${join(source, 'apps/web/public/stackato.svg')}
Terminal=false
Categories=Development;
X-Stackato=1
`,
  )
  chmodSync(path, 0o755)
  console.log('Installed ' + path)
}
