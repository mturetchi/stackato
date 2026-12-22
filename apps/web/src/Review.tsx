import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, CheckCircle2, FileWarning, MessageSquareText, Send } from 'lucide-react'
import { api, Button, Modal, pretty, Stamp, type Detail } from './ui'

export function ReviewReport({ task, detail }: { task: string; detail: Detail }) {
  const client = useQueryClient()
  const [selection, select] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const review = detail.review
  const pr = detail.comparison
  if (!review) return null
  const complete = detail.cards.every((c) => c.status === 'done')
  const findings = review.findings
  const posted = findings.filter((f) => f.posted).length
  const pending = findings.filter((f) => f.eligible && !f.posted && !f.pending)
  const chosen = pending.filter((f) => selection?.includes(f.id))
  const canPost = !!pr && review.current && !detail.stale && complete && !detail.write
  const approved = review.verdict === 'approve' && !!detail.approval && !detail.stale
  const title = detail.stale
    ? 'Review out of date'
    : approved
      ? 'Approved'
      : review.verdict === 'changes-required'
        ? 'Changes required'
        : 'Approval unverified'
  const source = (path: string) => {
    const m = /^(.+):(\d+)/.exec(path)
    if (!pr || !m || m[1].split('/').includes('..')) return <code>{path}</code>
    const url =
      pr.url.split('/pull-requests/')[0] +
      '/src/' +
      detail.head +
      '/' +
      m[1].split('/').map(encodeURIComponent).join('/') +
      '#lines-' +
      m[2]
    return (
      <a href={url} target="_blank" rel="noreferrer">
        <code>{path}</code>
        <ArrowUpRight size={12} />
      </a>
    )
  }
  async function publish() {
    if (!canPost || !chosen.length || busy) return
    setBusy(true)
    setError('')
    try {
      for (const f of chosen) {
        await api('tasks/' + task + '/comments', { finding: f.id, confirm: true })
      }
    } catch (e: any) {
      setError(e.message)
    } finally {
      await client.invalidateQueries({ queryKey: ['detail'] })
      select(null)
      setBusy(false)
    }
  }
  return (
    <section className="review-report box" aria-label="Review findings">
      <div className="review-title">
        <div>
          <div className="flex items-center gap-2">
            {approved ? (
              <CheckCircle2 size={19} className="text-accent" />
            ) : (
              <FileWarning size={19} className="warning" />
            )}
            <h2>{title}</h2>
          </div>
          <div className="flex gap-x-4 flex-wrap">
            <Stamp at={detail.cards[0]?.created} label="Created" />
            <Stamp at={review.at} label="Reviewed" />
          </div>
        </div>
        {pr && (
          <a href={pr.url} target="_blank" rel="noreferrer">
            Bitbucket PR #{pr.prId}
            <ArrowUpRight size={14} />
          </a>
        )}
      </div>
      <div className="review-summary">
        {pr && (
          <span>
            {pr.source} → {pr.destination}
          </span>
        )}
        <code>{detail.head.slice(0, 8)}</code>
        <span>{detail.files.length} files</span>
        <span>
          {findings.length} {findings.length === 1 ? 'finding' : 'findings'}
        </span>
      </div>
      {pr && !!findings.length && (
        <div className="review-toolbar">
          <span>
            <MessageSquareText size={15} />{' '}
            {posted ? posted + ' of ' + findings.length + ' posted' : 'No comments posted by Stackato'}
          </span>
          {canPost && pending.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setError('')
                select(pending.map((f) => f.id))
              }}
            >
              Preview comments
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      {pr && !review.current && (
        <p className="warning">Missing or stale review evidence. Run a fresh review before posting.</p>
      )}
      {!findings.length && !approved && (
        <p className="mt-3">No individual findings were saved. See the reviewer’s evidence below.</p>
      )}
      {findings.map((f, i) => (
        <article key={f.id} className="finding">
          <div className="finding-heading">
            <span className="finding-number">{i + 1}</span>
            <h3>{f.title}</h3>
            {f.severity && <span className={'severity ' + f.severity}>{pretty(f.severity)}</span>}
          </div>
          <div className="finding-body">
            {f.location && source(f.location)}
            <p>{f.problem}</p>
            {f.fix && (
              <p>
                <strong>Suggested change</strong> {f.fix}
              </p>
            )}
            {f.related.length > 0 && (
              <details>
                <summary>Related locations · {f.related.length}</summary>
                {f.related.map((path) => (
                  <div key={path}>{source(path)}</div>
                ))}
              </details>
            )}
            {f.posted && pr && (
              <div className="mt-2">
                <a href={pr.url + '#comment-' + f.posted} target="_blank" rel="noreferrer">
                  Posted to Bitbucket <ArrowUpRight size={12} />
                </a>{' '}
                <Stamp at={f.postedAt} />
              </div>
            )}
            {f.pending && (
              <p className="warning">Post awaiting confirmation. Check Bitbucket before retrying.</p>
            )}
            {pr && review.current && !f.eligible && (
              <p className="warning">Check the location and text before sharing this finding manually.</p>
            )}
          </div>
        </article>
      ))}
      <div className="review-evidence">
        {review.checks.length > 0 && (
          <details>
            <summary>Checks · {review.checks.length}</summary>
            <ul>
              {review.checks.map((v, i) => (
                <li key={i}>{v}</li>
              ))}
            </ul>
          </details>
        )}
        {review.limits.length > 0 && (
          <details>
            <summary className="warning">Verification gaps · {review.limits.length}</summary>
            <ul>
              {review.limits.map((v, i) => (
                <li key={i}>{v}</li>
              ))}
            </ul>
          </details>
        )}
        {!!review.evidence.length && (
          <details>
            <summary>Reviewer evidence</summary>
            {review.evidence.map((e) => (
              <p key={e.key}>
                <b>{pretty(e.key)}</b> {e.text}
              </p>
            ))}
          </details>
        )}
        <Stamp at={review.reported} label="Final report" />
      </div>
      {selection && pr && (
        <Modal
          title={'Post comments to PR #' + pr.prId + '?'}
          close={() => {
            if (!busy) select(null)
          }}
        >
          <p className="text-sm">
            Selected comments will be visible to Bitbucket participants on{' '}
            <b>
              {pr.source} → {pr.destination}
            </b>{' '}
            at <code>{detail.head.slice(0, 8)}</code>. The PR approval status stays unchanged.
          </p>
          {pending.map((f) => (
            <label key={f.id} className="comment-preview">
              <input
                type="checkbox"
                disabled={busy}
                checked={selection.includes(f.id)}
                onChange={(e) =>
                  select(e.target.checked ? [...selection, f.id] : selection.filter((id) => id !== f.id))
                }
              />
              <span>
                <b>{f.anchor ? 'Inline · ' + f.anchor.path + ':' + f.anchor.line : 'General PR comment'}</b>
                <span className="block whitespace-pre-wrap mt-2">{f.body}</span>
              </span>
            </label>
          ))}
          <div className="row mt-4">
            <Button variant="secondary" disabled={busy} onClick={() => select(null)}>
              Cancel
            </Button>
            <Button disabled={busy || !chosen.length || !canPost} onClick={publish}>
              <Send size={14} />
              {busy ? 'Posting…' : 'Post ' + chosen.length + (chosen.length === 1 ? ' comment' : ' comments')}
            </Button>
          </div>
        </Modal>
      )}
    </section>
  )
}
