// One isolated process per workspace call. The host supplies the root and permissions.
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { temporalMounts } from './temporal.mjs'
import { git } from './core.mjs'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export function sandbox(root, writable, command, cache, rg, live, timeout = 120000, temporal = undefined, report = false) {
  const args = [
    '--unshare-all', '--die-with-parent', '--new-session', '--clearenv',
    '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin',
    '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
    '--dir', '/tmp/home', '--setenv', 'HOME', '/tmp/home', '--file','0','/etc/passwd',
    '--hostname','stackato','--ro-bind',fileURLToPath(new URL('./hosts',import.meta.url)),'/etc/hosts',
    '--setenv','VSTEST_CONNECTION_TIMEOUT','15',
    '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'GIT_OPTIONAL_LOCKS', '0',
    '--setenv', 'DOTNET_CLI_TELEMETRY_OPTOUT', '1', '--setenv', 'DOTNET_NOLOGO', '1',
    '--setenv', 'DOTNET_PROCESSOR_COUNT', '4', '--setenv', 'DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE', 'true',
    '--setenv', 'PATH', '/opt/tools:/opt/node/bin:/usr/bin:/bin',
    '--ro-bind', dirname(dirname(process.execPath)), '/opt/node',
    writable ? '--bind' : '--ro-bind', root, '/work',
    '--ro-bind', join(root, '.git'), '/work/.git', '--chdir', '/work'
  ]
  args.push(...temporalMounts(temporal))
  if(live){
    // Git worktrees have a .git file pointing to the shared repository metadata.
    const common=git(root,'rev-parse','--path-format=absolute','--git-common-dir')
    if(common!==join(root,'.git')) args.push('--ro-bind',common,common)
  }
  // Debian's /usr/bin/awk points outside /usr via /etc/alternatives.
  if (existsSync('/etc/alternatives/awk')) args.push('--ro-bind', '/etc/alternatives/awk', '/etc/alternatives/awk')
  if (rg && existsSync(rg)) args.push('--ro-bind',rg,'/opt/tools/rg')
  if (cache && existsSync(cache)) args.push('--ro-bind', cache, '/packages', '--setenv', 'NUGET_PACKAGES', '/packages')
  for (const name of ['ld.so.cache', 'localtime', 'ssl/certs']) {
    if (existsSync('/etc/' + name)) args.push('--ro-bind', '/etc/' + name, '/etc/' + name)
  }
  args.push('/bin/bash', '--noprofile', '--norc', '-c', 'exec </dev/null\n'+command)
  const out = spawnSync('/usr/bin/bwrap', args, { encoding: 'utf8', timeout, maxBuffer: report ? 8 * 2 ** 20 : 2 ** 20,
    input: 'worker:x:'+process.getuid()+':'+process.getgid()+':Worker:/tmp/home:/bin/bash\n',
    env: { PATH: '/usr/bin:/bin' }, killSignal: 'SIGKILL' })
  return { status: out.status, error: out.error?.message, output: report ? out.stdout || '' : (out.stdout + out.stderr).slice(-18000) }
}
