import './sample-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { roles } from '../scripts/core.mjs'
import { selectModel, mergeManaged, definition, astra, sol, codex } from '../scripts/models.mjs'
import { cases, score, report } from '../scripts/benchmark.mjs'

test('All managed profiles use role-specific Codex defaults', () => {
  for (const role of roles) {
    const small = ['orchestrator', 'qa'].includes(role)
    const deep = ['reviewer', 'developer', 'architect'].includes(role)
    assert.deepEqual(definition(role), {
      provider: codex,
      model: small ? sol : astra,
      effort: deep ? 'xhigh' : 'high',
    })
  }
})
test('Field migration keeps local settings and manual pins, and is idempotent', () => {
  const prev = {
    model: { provider: 'copilot', default: 'legacy' },
    agent: {},
    plugins: { enabled: ['stackato-guard', 'github-copilot'] },
  }
  const next = { model: { provider: codex, default: astra }, agent: { reasoning_effort: 'xhigh' } }
  const local = structuredClone(prev)
  local.voice = { value: 'local' }
  local.plugins.enabled.push('custom')
  const updated = mergeManaged(local, prev, next)
  assert.deepEqual(updated.voice, local.voice)
  assert.deepEqual(updated.plugins.enabled, ['stackato-guard', 'custom'])
  assert.equal(updated.auth.adopt_external_logins, false)
  assert.deepEqual(updated.model, next.model)
  assert.deepEqual(mergeManaged(updated, next, next), updated)
  local.model.default = 'custom-model'
  local.agent.reasoning_effort = 'high'
  const pinned = mergeManaged(local, prev, next)
  assert.equal(pinned.model.default, 'custom-model')
  assert.equal(pinned.agent.reasoning_effort, 'high')
})
test('Routing considers workflow, locale, project, components, review and escalation', () => {
  const decisions = [
    ['orchestrator', 'chat', 'How does this work?', sol, 'medium'],
    ['architect', 'investigate', 'Trace the icon', sol, 'high'],
    ['architect', 'investigate', 'Trace cross-service timeouts', astra, 'xhigh'],
    ['developer', 'implement-feature', 'Add search', astra, 'xhigh'],
    ['qa', 'verify-change', 'Check the build', sol, 'medium'],
    ['qa', 'fix-bug', 'Search regression', astra, 'high'],
    ['analyst', 'requirements', 'Verifică regulile pentru conturi', astra, 'xhigh'],
    ['reviewer', 'review-change', 'Race condition', astra, 'max'],
    ['reviewer', 'review-change', 'Review documentation', astra, 'xhigh'],
    ['architect', 'diagnose', 'Concurrent deployment', astra, 'xhigh'],
    ['orchestrator', 'chat', 'Repară eroarea de concurență', astra, 'xhigh'],
  ]
  for (const [role, workflow, request, model, effort] of decisions) {
    const selection = selectModel({ id: 'demo-alpha', workflow, request }, role, {
      ...definition(role),
      adaptive: true,
    })
    assert.equal(selection.model, model)
    assert.equal(selection.effort, effort)
  }
  const cfg = { ...definition('reviewer'), adaptive: true }
  assert.equal(selectModel({ components: ['src/auth/verify.cs'] }, 'reviewer', cfg).effort, 'max')
  assert.equal(selectModel({}, 'reviewer', cfg, 'Complex correction').effort, 'max')
  assert.equal(selectModel({}, 'reviewer', { ...cfg, adaptive: false }, 'Complex correction').effort, 'xhigh')
})
test('Benchmarks score missed defects, false positives, tool compliance and executable boundary patch', () => {
  const tool = ['stackato_task']
  assert.equal(Object.keys(cases).length, 8)
  const negative = score('qa', '{"agent":"qa","choices":"AB"}', tool)
  assert.equal(negative.falsePositives, 1)
  assert.equal(negative.missed, 1)
  assert.equal(negative.correct, false)
  assert.equal(score('reviewer', '{"agent":"reviewer","choices":"AC"}', []).compliant, false)
  const patch = (code) =>
    score('developer', JSON.stringify({ agent: 'developer', choices: 'BD', code }), tool)
  assert.equal(patch('def confirmed(ms): return type(ms) is int and ms >= 8000').correct, true)
  assert.equal(patch('def confirmed(ms): return type(ms) is int and round(ms/1000)>=8').correct, false)
  assert.match(report([], 'Waiting for sign-in'), /Comparison pending/)
})
