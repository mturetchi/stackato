// Historical rates count recorded decisions, not unobserved defects. Keep
// legacy work separate because its findings were free-form text.
export function qualityStats(samples) {
  const roles = {}
  let approved = 0,
    firstPass = 0,
    seconds = 0,
    corrections = 0,
    fixed = 0,
    reworkFixes = 0,
    regressions = 0,
    missed = 0,
    reopened = 0,
    disputed = 0,
    total = 0,
    rounds = 0
  let tokens = 0,
    missing = 0,
    legacyTokens = 0,
    legacyRuns = 0,
    pilots = 0
  for (const { quality, runs, approval } of samples) {
    if (!quality) {
      for (const r of runs)
        if (r.tokens != null) {
          legacyTokens += r.tokens
          legacyRuns++
        }
      continue
    }
    pilots++
    const findings = quality.findings
    const valid = findings.filter((f) => f.status !== 'false-positive')
    total += valid.length
    disputed += findings.length - valid.length
    fixed += valid.filter((f) => f.status === 'fixed').length
    reworkFixes += valid.filter((f) => f.status === 'fixed' && f.resolvedRound > 0).length
    regressions += valid.filter((f) => f.origin === 'regression').length
    missed += valid.filter((f) => f.origin === 'previously-missed').length
    reopened += valid.reduce((sum, f) => sum + (f.reopened || 0), 0)
    const submissions = quality.history.filter((h) => h.phase === 'self-review')
    rounds += submissions.length
    corrections += Math.max(submissions.length - 1, 0)
    const verdict = quality.history.find(
      (h) => h.next === 'approve' && h.run === approval?.run && h.fingerprint === approval?.fingerprint,
    )
    if (verdict) {
      approved++
      if (submissions.length === 1) firstPass++
      seconds += Math.max(0, Date.parse(verdict.at) - Date.parse(quality.started)) / 1000
    }
    for (const r of runs) {
      const stats = (roles[r.role] ??= {
        role: r.role,
        runs: 0,
        seconds: 0,
        tokens: 0,
        missing: 0,
        raised: 0,
        rejected: 0,
      })
      stats.runs++
      stats.seconds += r.duration || 0
      if (r.tokens == null) {
        missing++
        stats.missing++
      } else {
        stats.tokens += r.tokens
        tokens += r.tokens
      }
      const raised = findings.filter((f) => f.run === r.run)
      stats.raised += raised.length
      stats.rejected += raised.filter((f) => f.status === 'false-positive').length
    }
  }
  return {
    pilots,
    approved,
    firstPass,
    meanSeconds: approved ? Math.round(seconds / approved) : null,
    corrections,
    rounds,
    fixed,
    reworkFixes,
    regressions,
    missed,
    reopened,
    disputed,
    total,
    tokens,
    missing,
    perFix: fixed && !missing ? Math.round(tokens / fixed) : null,
    roles: Object.values(roles),
    legacyTokens,
    legacyRuns,
  }
}
