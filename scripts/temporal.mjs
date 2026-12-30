import { lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { projectHome } from './project-store.mjs'

// The operator explicitly selects a pair in a private check policy. Never scan
// the host's temp directory or resolve executables from the candidate.
export function temporalFiles(config) {
  if (config === undefined) return []
  if (!/^\d+(?:\.\d+){3}$/.test(config?.version) || typeof config.version !== 'string')
    throw Error('Set the four-part Temporal .NET SDK version in the local check policy.')
  return ['temporal', 'temporal-test-server'].map((prefix, i) => {
    const digest = i ? config.testServer : config.cli
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))
      throw Error('Pin the SHA-256 of both Temporal executables in the local check policy.')
    const name = prefix + '-sdk-dotnet-' + config.version
    return { path: join(projectHome, 'temporal', name), target: '/tmp/' + name, digest }
  })
}

export function temporalMounts(config) {
  return temporalFiles(config).flatMap(({ path, target }) => {
    const st = lstatSync(path, { throwIfNoEntry: false })
    if (
      !st?.isFile() ||
      st.uid !== process.getuid() ||
      !(st.mode & 0o100) ||
      st.mode & 0o077 ||
      realpathSync(path) !== path
    )
      throw Error(
        'Missing or unsafe offline Temporal executable. Install both private cache files with mode 0700.',
      )
    return ['--ro-bind', path, target]
  })
}

// The digest check is part of the recorded command, so changing the cache
// configuration invalidates earlier verification evidence.
export function temporalSetup(config) {
  return temporalFiles(config)
    .map(
      ({ digest, target }) =>
        "printf '%s\\n' '" +
        digest +
        '  ' +
        target +
        "' | /usr/bin/sha256sum --check --status || { echo 'Temporal cache digest mismatch.' >&2; exit 1; }\n",
    )
    .join('')
}
