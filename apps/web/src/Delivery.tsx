import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, GitCommitHorizontal, Upload, LoaderCircle } from 'lucide-react'
import { api, Button, CheckSummary, Modal, Stamp, type Detail } from './ui'

export function Delivery({ task, detail }: { task: string; detail: Detail }) {
  return (
    <>
      {(detail.mergeComparison || detail.mergeReview) && (
        <ComparisonChecks key={task + detail.mergeComparison?.digest} detail={detail} />
      )}
      <Publish task={task} detail={detail} key={task + detail.deliveryPlan?.digest} />
    </>
  )
}

function KnownCases({ detail }: { detail: Detail }) {
  const cases = detail.mergeComparison?.known || []
  return (
    <>
      {['fail', 'skip'].map((status) => {
        const list = cases.filter((c) => c.status === status)
        if (!list.length) return null
        return (
          <details key={status} open={status === 'fail'}>
            <summary>
              {status === 'fail' ? 'Existing failures' : 'Existing skips'} · {list.length}
            </summary>
            <ul className="max-h-48 overflow-auto text-xs break-all">
              {list.map((c) => (
                <li className="mt-1" key={c.check + c.case}>
                  {c.test} · {c.case}
                </li>
              ))}
            </ul>
          </details>
        )
      })}
    </>
  )
}

function ComparisonChecks({ detail }: { detail: Detail }) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [confirm, setConfirm] = useState(false)
  const report = detail.mergeComparison
  const offer = detail.mergeReview
  const status = report?.status
  const repair = report?.kind === 'fix' || offer?.next === 'qa'
  const actionLabel = repair ? 'Continue to independent QA' : 'Start independent review'
  const revisions = repair ? ['Candidate', 'Original PR'] : ['Merge', 'Source', 'Destination']
  async function run() {
    if (!offer || busy) return
    setBusy(true)
    setMessage('')
    try {
      const { key, ...body } = offer
      const out = await api('tasks/' + key + '/merge-review', {
        ...body,
        confirm: true,
        comparison: report?.digest,
      })
      setMessage(out.warning || '')
      if (out.started) {
        // The detached runner publishes progress once it owns the assignment lock.
        setTimeout(() => void client.invalidateQueries({ queryKey: ['detail'] }), 1500)
      }
      await Promise.all(
        ['detail', 'cards', 'conversations', 'notifications'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      )
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Could not continue this assignment.')
    } finally {
      setBusy(false)
      setConfirm(false)
    }
  }
  return (
    <div className="box space-y-3">
      <div className="row">
        <h3>{repair ? 'PR verification' : 'Merge verification'}</h3>
        <span className="tag">
          {status === 'known' ? 'Pre-existing only' : status === 'clean' ? 'All passed' : status || 'Ready'}
        </span>
      </div>
      {(offer || detail.initialVerification) && (
        <details>
          <summary>Initial Developer verification</summary>
          {Object.entries(detail.initialVerification ?? detail.results ?? {}).map(
            ([name, r]) =>
              r?.role === 'developer' && (
                <div key={name}>
                  <strong>{name}</strong>
                  <CheckSummary receipt={r} />
                </div>
              ),
          )}
          {offer && (
            <p className="whitespace-pre-wrap">{detail.cards.find((c) => c.id === offer.key)?.result}</p>
          )}
        </details>
      )}
      {!report && (
        <p>
          Compare this commit with {repair ? 'the original PR revision' : 'both PR branches'} using the
          registered tests. No code changes or push.
        </p>
      )}
      {status === 'running' && (
        <p role="status">
          <LoaderCircle size={15} className="spin inline" /> {report?.check} · {report?.completed} of{' '}
          {report?.total} runs complete
        </p>
      )}
      {status === 'error' && (
        <p className="warning">
          The runner did not produce complete evidence. Check the offline dependencies and timeout.
        </p>
      )}
      {status === 'stale' && (
        <p className="warning">
          The commit or check configuration changed. Prior results cannot authorize a push.
        </p>
      )}
      {report?.suites?.map((s) => (
        <div key={s.name} className="overflow-auto">
          <table className="text-xs text-right w-full">
            <caption className="text-left pb-2">{s.name}</caption>
            <thead>
              <tr>
                <th className="text-left">Revision</th>
                <th>Passed</th>
                <th>Failed</th>
                <th>Skipped</th>
              </tr>
            </thead>
            <tbody>
              {s.counts.map((c, i) => (
                <tr key={c.revision}>
                  <td className="py-1 text-left">
                    {revisions[i]} · <code>{c.revision.slice(0, 8)}</code>
                  </td>
                  <td>{c.passed}</td>
                  <td>{c.failed}</td>
                  <td>{c.notRun}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {status === 'known' && (
        <p>
          Every failed or skipped case has the same outcome and diagnostic{' '}
          {repair ? 'on the original PR revision' : 'on both parents'}. These checks did not all pass.
        </p>
      )}
      {status === 'blocked' && (
        <details open>
          <summary className="warning">Push blocked · {report?.blockers?.length} differences or gaps</summary>
          <ul className="max-h-48 overflow-auto break-all text-xs">
            {report?.blockers?.map((c) => (
              <li key={c.check + c.case} className="mt-2">
                {c.reason} · {c.test} · {c.case}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!!report?.replayed?.length && (
        <details open className="warning">
          <summary>Original tests passed separately · {report.replayed.length}</summary>
          <p>
            These tests are missing from the current suite. QA and Code Review must check the replacement
            coverage.
          </p>
          {report.replayed.map((r) => (
            <p key={r.check + r.case} className="text-xs break-all">
              {r.test} · {r.file}
            </p>
          ))}
        </details>
      )}
      <KnownCases detail={detail} />
      {repair && status === 'blocked' && (
        <p className="warning">
          Independent QA requires complete evidence with no new failures or missing cases. Inspect the
          differences in Changes before resuming Developer.
        </p>
      )}
      {offer && status !== 'running' && !(repair && status === 'blocked') && (
        <Button disabled={busy} onClick={() => (report?.digest ? setConfirm(true) : void run())}>
          {busy ? <LoaderCircle size={15} className="spin" /> : null}
          {report?.digest ? actionLabel : repair ? 'Compare with original PR' : 'Compare with both parents'}
        </Button>
      )}
      {confirm && (
        <Modal title={actionLabel + '?'} close={() => !busy && setConfirm(false)}>
          <p>
            {repair
              ? 'Murat will run independent QA before Code Review on commit'
              : 'Code Review will inspect commit'}{' '}
            <code>{report?.commit?.slice(0, 8)}</code> and its test results using your model allowance. This
            skips another Developer run and turns off automatic push.
          </p>
          {status === 'blocked' && (
            <p className="warning">
              The reviewer can investigate differences. Approval and push remain blocked.
            </p>
          )}
          <div className="flex justify-end gap-2 mt-4">
            <Button variant="secondary" disabled={busy} onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={run}>
              {repair ? 'Start QA' : 'Review this commit'}
            </Button>
          </div>
        </Modal>
      )}
      {message && (
        <p role="alert" className="warning">
          {message}
        </p>
      )}
    </div>
  )
}

function Publish({ task, detail }: { task: string; detail: Detail }) {
  const client = useQueryClient()
  const [target, setTarget] = useState<'branch' | 'pr' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const plan = detail.deliveryPlan
  const [accepted, setAccepted] = useState(false)
  const delivery = detail.delivery
  const conditional = !!plan?.comparison
  const known = conditional && detail.mergeComparison?.status === 'known'
  const canAccept =
    !conditional ||
    (plan?.comparison === detail.mergeComparison?.digest &&
      (detail.mergeComparison?.status === 'clean' || (known && accepted)))
  if (!detail.write || detail.stale || !detail.approval) return null
  if (delivery?.status === 'pushed')
    return (
      <div className="box">
        <h3 className="flex items-center gap-2">
          <CheckCircle2 className="text-[var(--accent)]" size={17} /> Pushed to origin/{delivery.branch}
        </h3>
        <p>
          {delivery.prUrl && (
            <>
              <a href={delivery.prUrl} target="_blank" rel="noreferrer" className="underline">
                PR #{delivery.prId}
              </a>{' '}
              ·{' '}
            </>
          )}
          <code>{delivery.commit.slice(0, 8)}</code> · <Stamp at={delivery.at} />
        </p>
      </div>
    )
  if (!plan) return detail.deliveryIssue ? <p className="warning">{detail.deliveryIssue}</p> : null
  const sameBranch = plan.pr?.source === plan.branch
  const branch = target === 'pr' ? plan.pr?.source : plan.branch
  const count = plan.count + ' ' + (plan.count === 1 ? 'commit' : 'commits')
  function choose(value: 'branch' | 'pr') {
    setError('')
    setAccepted(false)
    setTarget(value)
  }
  async function publish() {
    if (lock.current || !target || !plan || !canAccept) return
    lock.current = true
    setBusy(true)
    try {
      await api('tasks/' + task + '/publish', {
        confirm: true,
        digest: plan.digest,
        destination: target,
        acceptComparison: plan.comparison,
      })
      setTarget(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Push failed. Check Git access.')
    } finally {
      await client.invalidateQueries({ queryKey: ['detail'] })
      setBusy(false)
      lock.current = false
    }
  }
  return (
    <div className="box space-y-3">
      <div className="row">
        <h3 className="flex items-center gap-2">
          <GitCommitHorizontal size={18} /> {known ? 'Technical review approved' : 'Ready to push'}
        </h3>
        <span className="tag">Committed locally</span>
      </div>
      <p>
        {count} ·{' '}
        <code>
          {plan.base.slice(0, 8)} → {plan.commit.slice(0, 8)}
        </code>
      </p>
      <details>
        <summary>
          View {count}
          {plan.count > detail.commits.length ? ' (most recent ' + detail.commits.length + ')' : ''}
        </summary>
        {detail.commits.map((line) => (
          <p className="break-words mt-1" key={line}>
            {line}
          </p>
        ))}
      </details>
      {delivery?.error && <p className="warning">{delivery.error}</p>}
      <div className="flex flex-wrap gap-2">
        {plan.pr && (
          <Button onClick={() => choose('pr')}>
            <Upload size={15} /> {known ? 'Accept known failures & push' : 'Update PR #' + plan.pr.id}
          </Button>
        )}
        {!sameBranch && (
          <Button variant={plan.pr ? 'secondary' : 'default'} onClick={() => choose('branch')}>
            <Upload size={15} /> Push {plan.pr ? 'separate branch' : 'to origin'}
          </Button>
        )}
      </div>
      <p className="text-xs break-all">
        {plan.pr && (
          <>
            PR #{plan.pr.id} · origin/{plan.pr.source}
          </>
        )}
        {!sameBranch && (
          <>
            {plan.pr && ' | Separate branch · '}origin/{plan.branch}
          </>
        )}
      </p>
      {target && (
        <Modal
          title={target === 'pr' ? 'Update PR #' + plan.pr?.id + '?' : 'Push approved commits?'}
          close={() => {
            if (!busy) setTarget(null)
          }}
        >
          <p>
            Push {count} to <strong className="break-all">origin/{branch}</strong>.
          </p>
          <p className="my-3 break-all">
            Approved commit · <code>{plan.commit}</code>
          </p>
          <p>
            {target === 'pr'
              ? 'Stackato will check the open PR and its source revision before updating the branch. This does not merge the PR.'
              : plan.pr
                ? 'The original PR branch stays unchanged.'
                : 'This publishes the assignment branch.'}
          </p>
          {known && (
            <div className="space-y-2 mt-3">
              <KnownCases detail={detail} />
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} /> I
                accept these pre-existing failures and skips for this exact commit.
              </label>
            </div>
          )}
          {error && (
            <p role="alert" className="warning mt-3">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 mt-4">
            <Button disabled={busy} variant="secondary" onClick={() => setTarget(null)}>
              Cancel
            </Button>
            <Button disabled={busy || !canAccept} onClick={publish}>
              {busy ? (
                <>
                  <LoaderCircle className="spin" size={15} /> Pushing…
                </>
              ) : (
                'Confirm push'
              )}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  )
}
