import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync } from 'node:fs'

export const source = fileURLToPath(new URL('.', import.meta.url))
export const root = join(homedir(), '.local/share/stackato-lab')
export function directory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  return path
}
