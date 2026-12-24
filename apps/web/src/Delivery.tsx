import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, GitCommitHorizontal, Upload, LoaderCircle } from 'lucide-react'
import { api, Button, Modal, Stamp, type Detail } from './ui'

export function Delivery({ task, detail }: { task: string; detail: Detail }) {
  const client = useQueryClient()
  const [target, setTarget] = useState<'branch' | 'pr' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const plan = detail.deliveryPlan
  const delivery = detail.delivery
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
    setTarget(value)
  }
  async function publish() {
    if (lock.current || !target || !plan) return
    lock.current = true
    setBusy(true)
    try {
      await api('tasks/' + task + '/publish', { confirm: true, digest: plan.digest, destination: target })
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
          <GitCommitHorizontal size={18} /> Ready to push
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
            <Upload size={15} /> Update PR #{plan.pr.id}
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
          {error && (
            <p role="alert" className="warning mt-3">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 mt-4">
            <Button disabled={busy} variant="secondary" onClick={() => setTarget(null)}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={publish}>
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
