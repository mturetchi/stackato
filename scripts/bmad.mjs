// Prepare an isolated, reproducible BMAD runtime. Never execute a PR's setup scripts.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { source, home, json, read, mkdir, profileFor, roles } from './core.mjs'

const bundle = join(source, 'bmad')
const lock = json(join(bundle, 'skills-lock.json'))
export const skillVersion = (name) => lock.skills[name].ref.slice(1)
export const lockId = createHash('sha256').update(JSON.stringify(lock)).digest('hex')
export const skillRoot = join(bundle, '.hermes/skills')

// Same byte framing as skills CLI v1.9.1 lockfile v2. Reject links, extra
// executable files and modified helpers before passing anything to uv.
export function folderHash(root) {
  const hash = createHash('sha256')
  const paths = readdirSync(root, { recursive: true })
    .map(String)
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
  for (const file of paths) {
    const path = join(root, file)
    const stat = lstatSync(path)
    if (stat.isDirectory()) continue
    if (!stat.isFile()) throw Error('Unexpected link in BMAD skill: ' + file)
    let bytes = readFileSync(path)
    if (!bytes.includes(0) && bytes.includes('\r\n'))
      bytes = Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1')
    hash.update(file + '\0' + bytes.length + '\0').update(bytes)
  }
  return hash.digest('hex')
}

export function restore() {
  if (!existsSync(skillRoot)) {
    const tmp = mkdtempSync(join(bundle, '.restore-'))
    try {
      // Install whole modules, once each. Pin the module refs as well as the
      // npm installer and compare every upstream commit and content hash.
      const modules = ['core-tools', 'method', 'tea'].map((code) => {
        const ref = lock.skills['bmod-' + code].ref
        if (!/^v\d+\.\d+\.\d+$/.test(ref)) throw Error('Expected a stable BMAD release')
        return code + '#' + ref
      })
      execFileSync(
        join(source, 'node_modules/.bin/bmad-method'),
        ['install', '-d', tmp, '-m', modules.join(','), '-t', 'hermes-agent', '-y', '--no-telemetry'],
        { cwd: tmp, timeout: 240000, stdio: 'inherit' },
      )
      if (!isDeepStrictEqual(json(join(tmp, 'skills-lock.json')), lock))
        throw Error('Unexpected upstream BMAD revisions')
      mkdir(join(bundle, '.hermes'))
      renameSync(join(tmp, '.hermes/skills'), skillRoot)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
  if (lock.version !== 2 || readdirSync(skillRoot).length !== Object.keys(lock.skills).length)
    throw Error('BMAD module set differs from skills-lock.json.')
  for (const [name, entry] of Object.entries(lock.skills)) {
    const dir = join(skillRoot, name)
    if (
      !/^b(mad|mod)(-[a-z0-9-]+)?$/.test(name) ||
      !lstatSync(dir).isDirectory() ||
      folderHash(dir) !== entry.computedHash
    )
      throw Error('BMAD integrity check failed: ' + name)
  }
}

const settings = {
  developer: [
    'workflow.interactive=false',
    'workflow.orchestrator=false',
    'workflow.review=none',
    'workflow.commit=local',
  ],
  reviewer: ['workflow.interactive=false', 'workflow.review=low', 'workflow.fixes=handoff'],
}
export function prepare(destination = home, selectedRoles = roles) {
  restore()
  mkdir(destination)
  const root = mkdtempSync(join(destination, 'bmad-setup-'))
  const scripts = join(root, '_bmad/scripts')
  const skill = join(skillRoot, 'bmad')
  const run = (file, ...args) =>
    execFileSync('uv', ['run', '--no-cache', file, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, UV_QUIET: '1', PYTHONDONTWRITEBYTECODE: '1' },
      timeout: 90000,
    })
  try {
    run(
      join(skill, 'scripts/setup.py'),
      '--project-root',
      root,
      '--skill',
      skill,
      '--root',
      skillRoot,
      '--module-answers',
      join(bundle, 'answers.toml'),
    )
    for (const role of selectedRoles) {
      const name = profileFor(role)
      const input = join(skillRoot, name)
      const output = join(root, 'hosts', name)
      mkdir(output)
      const md = read(join(input, 'SKILL.md'))
      const header = md.match(/^---\r?\n[\s\S]*?\n---\r?\n/)?.[0]
      if (!header?.includes('name: ' + name + '\n')) throw Error('Invalid BMAD entry point: ' + name)
      if (settings[role]) {
        const workflow = run(
          join(scripts, 'render_skill.py'),
          '--project-root',
          root,
          '--skill',
          input,
          '--require-version',
          '2',
          ...settings[role].flatMap((s) => ['--set', s]),
        )
        const ref = workflow
          .split('`')
          .find((s) => s.startsWith(join(root, '_bmad/render', name) + '/') && s.includes('/references/'))
          ?.split('/references/')[0]
        if (!ref?.startsWith(join(root, '_bmad/render', name) + '/') || workflow.startsWith('HALT:'))
          throw Error('Unsupported BMAD render: ' + name)
        const scoped = (text) =>
          text
            .replaceAll(ref + '/', '')
            .replaceAll(input + '/', '')
            .replaceAll(root + '/_bmad-output', 'the card checkpoint store')
            .replaceAll(root, '{project-root}')
        cpSync(join(ref, 'references'), join(output, 'references'), { recursive: true })
        for (const path of readdirSync(join(output, 'references'), { recursive: true })) {
          if (path.endsWith('.md')) {
            const target = join(output, 'references', path)
            writeFileSync(target, scoped(read(target)))
          }
        }
        writeFileSync(join(output, 'SKILL.md'), header + '\n' + scoped(workflow))
        cpSync(join(input, 'bmod.toml'), join(output, 'bmod.toml'))
      } else {
        cpSync(input, output, { recursive: true })
        if (role === 'orchestrator') {
          const digest = run(join(skill, 'scripts/knowledge.py'), '--root', skillRoot, '--digest')
          writeFileSync(
            join(output, 'digest.md'),
            digest.replaceAll(root, '{project-root}').replaceAll(skillRoot, '{skills}'),
          )
        } else {
          const resolved = run(
            join(scripts, 'resolve_customization.py'),
            '--project-root',
            root,
            '--skill',
            input,
            '--key',
            'agent',
            '--key',
            'workflow',
          )
          writeFileSync(join(output, 'activation.json'), resolved)
        }
        if (role === 'qa')
          cpSync(join(skillRoot, 'bmod-tea/knowledge'), join(output, 'knowledge'), { recursive: true })
      }
    }
    return root
  } catch (e) {
    rmSync(root, { recursive: true, force: true })
    throw e
  }
}
