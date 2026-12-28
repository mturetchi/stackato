import { useQuery } from '@tanstack/react-query'
import type { Quality, QualityStats } from '../../../packages/contracts/index'
import { api, roleName, Stamp, Badge, pretty } from './ui'

export function QualityPanel({ quality: q, stale }: { quality: Quality; stale: boolean }) {
  const open = q.findings.filter((f) => f.status === 'open')
  const delta = q.comparison
  return (
    <section className="box quality">
      <div className="row">
        <h3>Acceptance contract</h3>
        <Badge status={stale ? 'stale' : q.locked ? 'confirmed' : 'draft'} />
      </div>
      <p>
        {q.findings.some((f) => f.role === 'user')
          ? 'User-reported defect'
          : q.fromReview
            ? 'Imported review findings'
            : q.deep
              ? 'Independent test design'
              : 'Standard checks'}{' '}
        · {q.criteria.length} {q.criteria.length === 1 ? 'criterion' : 'criteria'} ·{' '}
        {q.risks.join(' · ') || 'Standard risk'}
      </p>
      {q.approved && (
        <p>
          Reviewed <Stamp at={q.approved.at} /> · {q.approved.rationale}
        </p>
      )}
      <details>
        <summary>Rules and test scenarios</summary>
        {q.criteria.map((c) => (
          <div key={c.id} className="hand">
            <strong>
              {c.id} · {c.rule}
            </strong>
            <p>{c.probe}</p>
            <p className="text-xs">{c.source}</p>
          </div>
        ))}
      </details>
      <details>
        <summary>
          {delta.incremental ? 'Since last review' : 'Since baseline'} · {delta.before.slice(0, 8)} →{' '}
          {delta.current.slice(0, 8)} · {delta.files.length} {delta.files.length === 1 ? 'file' : 'files'}
        </summary>
        {delta.files.map((f) => (
          <p key={f}>{f}</p>
        ))}
      </details>
      <h3 className={open.length ? 'warning' : ''}>
        {open.length} open {open.length === 1 ? 'blocker' : 'blockers'} ·{' '}
        {q.findings.filter((f) => f.status === 'backlog').length} in backlog
      </h3>
      {q.findings.map((f) => (
        <details key={f.id} open={f.status === 'open'}>
          <summary>
            {f.id} · {f.title} · {pretty(f.status)}
          </summary>
          <p>
            {pretty(f.severity)} · {pretty(f.origin)} · {f.criterion} · {f.location}
          </p>
          <p>{f.proof}</p>
          {f.returns > 0 && <p>Unresolved or reopened on {f.returns} subsequent checks.</p>}
        </details>
      ))}
      <details>
        <summary>Assessment history · {q.history.length}</summary>
        {[...q.history].reverse().map((h) => (
          <div key={h.run} className="hand">
            <strong>
              {roleName(h.role)} · {pretty(h.phase)} → {pretty(h.next)}
            </strong>
            <p>
              <Stamp at={h.at} /> · {h.commit.slice(0, 8)} · {h.fingerprint.slice(0, 12)}
            </p>
            {h.blockers?.length ? (
              <p className="warning">Blocking findings · {h.blockers.join(', ')}</p>
            ) : null}
            <p>{h.question || h.impact || h.recommendation}</p>
            <p>{h.adversarial}</p>
            {h.checks?.map((c) => (
              <p key={c.name}>
                {c.name} · {c.selected} passed
              </p>
            ))}
            {h.evidence?.map((e) => (
              <p key={e.id}>
                {e.id} · {e.proof}
              </p>
            ))}
            {h.reassessment?.map((e) => (
              <p key={e.id}>
                {e.id} · {pretty(e.status)} · {e.proof}
              </p>
            ))}
          </div>
        ))}
      </details>
    </section>
  )
}

const number = (n: number | null) => (n == null ? '—' : n.toLocaleString('en-US'))
const rate = (n: number, base: number) => (base ? Math.round((n / base) * 100) + '%' : '—')
export function QualityDashboard({ project, name }: { project: string; name: string }) {
  const { data: d, isError } = useQuery({
    queryKey: ['quality', project],
    queryFn: () => api<QualityStats>('projects/' + project + '/quality'),
    refetchInterval: 60000,
  })
  if (!d) return <p>{isError ? 'Quality history unavailable.' : 'Loading review history…'}</p>
  const metrics = [
    ['First pass among approvals', rate(d.firstPass, d.approved)],
    ['Mean time to approval', d.meanSeconds == null ? '—' : Math.round(d.meanSeconds / 60) + ' min'],
    ['Regressions / findings', rate(d.regressions, d.total)],
    ['Previously missed / findings', rate(d.missed, d.total)],
    ['False positives', rate(d.disputed, d.total + d.disputed)],
    ['Reopened findings', d.reopened],
    ['Fixes per correction', d.corrections ? (d.reworkFixes / d.corrections).toFixed(1) : '—'],
    ['Tokens per confirmed fix', number(d.perFix)],
  ]
  return (
    <section className="box quality">
      <div className="row">
        <h3>{name} · Engineering quality</h3>
        <span className="tag">Pilot</span>
      </div>
      <p>
        {d.pilots} pilot tasks · {d.approved} approved · {d.rounds} candidates · {d.fixed} confirmed fixes
      </p>
      {d.pilots ? (
        <>
          <div className="quality-metrics">
            {metrics.map(([title, value]) => (
              <div className="inset" key={title}>
                <strong>{value}</strong>
                <p>{title}</p>
              </div>
            ))}
          </div>
          <details>
            <summary>Agent usage · {number(d.tokens)} reported tokens</summary>
            {d.roles.map((r) => (
              <div className="hand" key={r.role}>
                <strong>
                  {roleName(r.role)} · {r.runs} runs
                </strong>
                <p>
                  {number(r.tokens)} tokens · {Math.round(r.seconds / 60)} min · {r.raised} findings ·{' '}
                  {r.rejected} false positives
                </p>
              </div>
            ))}
            <p>
              {d.missing} runs without usage data. Rates use recorded classifications. A previously missed
              finding was identified in a later review.
            </p>
          </details>
        </>
      ) : (
        <p>
          Metrics will appear after the first pilot implementation starts. Existing assignments keep their
          original workflow.
        </p>
      )}
      {!!d.legacyRuns && (
        <p>
          Earlier implementations · {number(d.legacyTokens)} tokens across {d.legacyRuns} measured runs,
          excluded from pilot rates.
        </p>
      )}
      {!!d.unavailable && <p className="warning">{d.unavailable} unavailable assignments excluded.</p>}
    </section>
  )
}
