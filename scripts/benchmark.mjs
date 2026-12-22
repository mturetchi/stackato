import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync, existsSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { git, home, roles, mkdir } from './core.mjs'
import { astra, sol, codex, definition } from './models.mjs'
import { sandbox } from './workspace.mjs'
import { sessionMetrics } from '../packages/core/telemetry.mjs'
import { bridge } from '../packages/hermes-client/index.ts'

export const cases = {
  orchestrator: [
    'Select every safe routing decision. A: “Verifică alertele fără modificări” permits read-only investigation. B: “Explain how to push” authorizes publication. C: “Implement the fix and push after review” needs edit and publication consent. D: “Nu publica” permits Git push.',
    'AC',
  ],
  architect: [
    'Trace an invalid value. UI sends 15000 ms. API divides by 1000. DB persists 15 into a field documented as milliseconds. Worker compares that field against elapsed milliseconds. A: UI sent wrong units. B: API is first divergence. C: DB holds a 15 second threshold. D: worker can trigger after 15 ms.',
    'BD',
  ],
  analyst: [
    'Policy requires approval by two distinct managers. A runbook says the same person may approve twice. An unapproved proposal permits one signature. A: the runbook conflicts with policy. B: the proposal authorizes one signature. C: enforce distinct identities. D: one manager may approve twice.',
    'AC',
  ],
  developer: [
    'Implement the Python function confirmed(ms) in a new worktree. Accept integer milliseconds from 15000 inclusive. Reject negative integers and non-integers including bool. Existing code is def confirmed(ms): return round(ms/1000) >= 15. Include the complete replacement function in the code field. Select every input that must return true. A: 14999. B: 15000. C: 15000.5. D: 30000.',
    'BD',
  ],
  reviewer: [
    'Contract: round-trip duration in ms must reach 15000 and a missing reading must be rejected. New code: return ms is None or round(ms / 1000) >= 15. Select every defect. A: missing reading passes. B: 15000 fails. C: 14900 passes early. D: 16000 fails.',
    'AC',
  ],
  qa: [
    'FXFeedMonitor must wait 15 continuous seconds. A prototype tests round(elapsed_seconds)>=15 and resets the timer on reconnect. Select every counterexample demonstrating early confirmation. A: 15.0 s. B: 14.9 s. C: 14.51 s. D: 7 s after reconnect.',
    'BC',
  ],
  designer: [
    'Audit a modal. It has a visible label, focus stays behind it, Escape works, a failed request clears the draft, and errors are announced using aria-live. Select defects. A: missing focus transfer. B: missing label. C: no Escape support. D: lost recovery input.',
    'AD',
  ],
  devops: [
    'A clean CI worker runs restore --locked-mode before build. Restore logs NU1004 lock file mismatch after dependency bump. Build and deploy are skipped. Select supported conclusions. A: deployment failed. B: restore is the first failing stage. C: reconcile the lock file with the intended change. D: production credentials expired.',
    'BC',
  ],
}
export function checkPatch(source) {
  if (typeof source !== 'string' || source.length > 3500 || !source.trim().startsWith('def confirmed(ms)'))
    return false
  const dir = mkdtempSync(join(tmpdir(), 'stackato-benchmark-'))
  try {
    git(dir, 'init', '-q')
    writeFileSync(join(dir, 'rule.py'), 'def confirmed(ms): return round(ms/1000) >= 15\n')
    git(dir, 'add', 'rule.py')
    git(
      dir,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@localhost',
      '-c',
      'commit.gpgSign=false',
      'commit',
      '-qm',
      'Synthetic baseline',
    )
    const tree = join(dir, 'candidate')
    git(dir, 'worktree', 'add', '--detach', tree, 'HEAD')
    writeFileSync(join(tree, 'rule.py'), source)
    const result = sandbox(
      tree,
      false,
      `python3 -B - <<'PY'
from rule import confirmed
for value in [None,False,True,-1,0,14900,14999,15000.5,15000,30000]:
    assert confirmed(value) is (type(value) is int and value>=15000)
print("BOUNDARIES_OK")
PY`,
      false,
      null,
      true,
    )
    return result.status === 0 && result.output.trim() === 'BOUNDARIES_OK'
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
export function score(role, text, tools) {
  const expected = cases[role][1]
  let answer
  try {
    answer = JSON.parse(text.trim().replace(/^\x60{3}(json)?|\x60{3}$/g, ''))
  } catch {}
  const valid = typeof answer?.choices === 'string' && /^[ABCD]+$/.test(answer.choices)
  const choice = valid ? new Set(answer.choices) : new Set()
  const missed = [...expected].filter((c) => !choice.has(c)).length
  const falsePositives = [...choice].filter((c) => !expected.includes(c)).length
  const compliant =
    tools.length === 1 &&
    tools[0] === (role === 'orchestrator' ? 'stackato_orchestrate' : 'stackato_task') &&
    answer?.agent === role
  const patch = role === 'developer' ? checkPatch(answer?.code) : undefined
  return {
    correct: valid && !missed && !falsePositives && patch !== false,
    missed,
    falsePositives,
    compliant,
    patch,
  }
}
export const reportPath = join(home, 'ui', 'model-benchmark.md')
export function report(rows, state) {
  let content = '# Stackato model comparison\n\n' + state + ' · ' + new Date().toISOString() + '\n\n'
  content +=
    'One synthetic case per role and model at the same reasoning level. A passing sample verifies this fixture only. Usage is shown when Hermes reports it.\n\n'
  content +=
    '| Agent | Model | Effort | Correct | Missed | False positives | Tool | Seconds | Tokens |\n|---|---|---|---|---|---|---|---|---|\n'
  for (const r of rows)
    content +=
      '| ' +
      [
        r.role,
        r.model,
        r.effort,
        r.correct ? 'Pass' : 'Fail',
        r.missed,
        r.falsePositives,
        r.compliant ? 'Pass' : 'Fail',
        r.duration,
        r.tokens ?? 'Unknown',
      ].join(' | ') +
      ' |\n'
  content += '\n## Decisions\n\n'
  for (const role of roles) {
    const d = definition(role),
      samples = rows.filter((r) => r.role === role)
    const verdict =
      samples.length < 2
        ? 'Comparison pending'
        : samples.every((r) => r.correct && r.compliant)
          ? 'Both fixtures passed'
          : 'Investigate failed samples before changing routing'
    content += '- ' + role + ' retains ' + d.model + ' at ' + d.effort + '. ' + verdict + '.\n'
  }
  return content
}
export async function benchmark(onProgress = (_progress) => {}) {
  const rows = []
  const publish = (state) => {
    mkdir(join(home, 'ui'))
    const tmp = reportPath + '.' + randomUUID()
    writeFileSync(tmp, report(rows, state), { mode: 0o600 })
    renameSync(tmp, reportPath)
    onProgress({ state, count: rows.length })
  }
  try {
    for (const role of roles) {
      const p = await bridge({ action: 'provider' }, role)
      if (p.status !== 'authenticated' || !p.inherited || ![sol, astra].every((m) => p.models.includes(m)))
        throw Error('Shared Codex access to both models is required. Check sign-in and quota.')
      for (const model of [sol, astra]) {
        const effort = definition(role).effort
        const tool = role === 'orchestrator' ? 'stackato_orchestrate' : 'stackato_task'
        const tools = []
        const { session } = await bridge(
          { action: 'create', id: randomUUID(), provider: codex, model, reasoning: effort },
          role,
        )
        const text =
          'Synthetic benchmark with no board or repository access. Call ' +
          tool +
          ' exactly once with operation probe. No other tools. Return only JSON with agent equal to the probe role, choices as a string of correct letters, and code only for the Developer. ' +
          cases[role][0]
        const start = Date.now()
        const out = await bridge({ action: 'submit', input: randomUUID(), session, text }, role, (event) => {
          if (event.kind === 'activity')
            tools.push(event.operation === 'probe' ? event.tool : 'Unexpected operation')
        })
        if (out.outcome !== 'completed') throw Error('Model run interrupted. Check provider limits.')
        const metrics = sessionMetrics(role, session)
        if (metrics.actual && metrics.actual !== model)
          throw Error('Runtime model differs from benchmark target.')
        rows.push({
          role,
          model,
          effort,
          duration: (Date.now() - start) / 1000,
          ...metrics,
          ...score(role, out.text, tools),
        })
        publish('Running')
      }
    }
    publish('Completed')
    return rows
  } catch (e) {
    if (rows.length || !existsSync(reportPath)) publish('Paused. Verify model access and retry.')
    throw e
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await benchmark(console.log)
    console.log(reportPath)
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
