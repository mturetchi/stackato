import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, CheckCircle2, FileWarning, MessageSquareText, Send } from 'lucide-react'
import { api, Button, Modal, pretty, Stamp, type Detail } from './ui'

export function ReviewCoverage({ pr }: { pr: Detail['comparison'] }) {
  if (!pr) return null
  const discussion = pr.discussion
  return (
    <>
      {discussion &&
        (discussion.available ? (
          <p className="text-xs mt-2">
            Bitbucket discussion · {discussion.count} comments · {discussion.threads.length} threads ·{' '}
            {discussion.threads.filter((t) => t.resolved).length} resolved in Bitbucket
          </p>
        ) : (
          <p className="warning mt-2">
            Bitbucket discussion unavailable. Review coverage is partial. Approval and posting are disabled.
          </p>
        ))}
      {!!pr.excluded?.length && <FileCoverage pr={pr} />}
    </>
  )
}
function FileCoverage({ pr }: { pr: NonNullable<Detail['comparison']> }) {
  if (!pr.excluded?.length) return null
  return (
    <div className="warning mt-2 break-words">
      <strong>
        Partial review · {pr.files - pr.excluded.length} of {pr.files} files available
      </strong>
      <p>Protected files excluded from review · {pr.excluded.join(', ')}</p>
      <p>Check these changes separately. Stackato cannot approve this PR.</p>
    </div>
  )
}

export function ReviewReport({
  task,
  detail,
  openReview,
}: {
  task: string
  detail: Detail
  openReview: (conversation: string) => void
}) {
  const client = useQueryClient()
  const [selection, select] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')
  const locked = useRef(false)
  const status = useQuery({
    queryKey: ['comment-status', task],
    queryFn: () =>
      api<{ current: boolean; message: string; canRefresh: boolean }>('tasks/' + task + '/comment-status'),
    enabled: selection !== null,
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const verified = status.data?.current && !status.isFetching && !status.error
  const review = detail.review
  const pr = detail.comparison
  if (!review) return null
  const complete = detail.cards.every((c) => c.status === 'done')
  const findings = review.findings
  const posted = findings.filter((f) => f.posted).length
  const pending = findings.filter((f) => f.eligible && f.anchor && !f.posted && !f.pending)
  const chosen = pending.filter((f) => selection?.includes(f.id))
  const canPost = !!pr && review.current && !detail.stale && complete && !detail.write
  const approved =
    pr?.discussion?.available !== false &&
    !pr?.excluded?.length &&
    review.verdict === 'approve' &&
    !!detail.approval &&
    !detail.stale
  const title =
    detail.stale || status.data?.current === false
      ? 'Review out of date'
      : approved
        ? 'Approved'
        : review.verdict === 'changes-required'
          ? 'Changes required'
          : review.verdict === 'incomplete' || pr?.excluded?.length || pr?.discussion?.available === false
            ? 'Review incomplete'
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
    if (!canPost || !chosen.length || locked.current || !verified) return
    locked.current = true
    setBusy(true)
    setError('')
    let sent = 0
    try {
      for (const f of chosen) {
        setProgress('Posting comment ' + (sent + 1) + ' of ' + chosen.length + ' · ' + sent + ' confirmed')
        const receipt = await api('tasks/' + task + '/comments', { finding: f.id, confirm: true })
        if (!receipt?.commentId) throw Error('Bitbucket did not confirm the comment.')
        sent++
        select((ids) => ids?.filter((id) => id !== f.id) ?? null)
        if (receipt.locationUnverified)
          throw Error(
            'Bitbucket created the comment but did not confirm its location. Posting paused. Check the linked comment.',
          )
      }
      select(null)
    } catch (e: any) {
      setError(sent + ' of ' + chosen.length + ' confirmed. ' + e.message)
      void status.refetch()
    } finally {
      await client.invalidateQueries({ queryKey: ['detail'] })
      setProgress('')
      locked.current = false
      setBusy(false)
    }
  }
  async function reviewAgain() {
    if (locked.current || !status.data?.canRefresh) return
    locked.current = true
    setBusy(true)
    setProgress('Preparing the latest read-only review…')
    setError('')
    try {
      const next = await api('tasks/' + task + '/review-again', { confirm: true })
      select(null)
      openReview(next.conversation)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setProgress('')
      locked.current = false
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
        <code>{(detail.approval?.commit || detail.head).slice(0, 8)}</code>
        <span>{detail.files.length} files</span>
        {pr?.verification === 'mcp-revisions' && <span>Git comparison · MCP-verified revisions</span>}
        <span>
          {findings.length} {findings.length === 1 ? 'finding' : 'findings'}
        </span>
      </div>
      <ReviewCoverage pr={pr} />
      {pr && !!review.discussion?.length && (
        <div className="review-evidence">
          <details>
            <summary>Thread assessments · {review.discussion.length}</summary>
            {review.discussion.map((row) => (
              <div className="hand" key={row.threadId}>
                <a href={pr.url + '#comment-' + row.threadId} target="_blank" rel="noreferrer">
                  Thread #{row.threadId}
                </a>
                {' · '}
                {row.deleted ? 'Deleted root' : row.resolved ? 'Resolved in Bitbucket' : 'Open in Bitbucket'}
                {' · '}
                <strong>Reviewer · {pretty(row.status)}</strong>
                {row.decisionCommentId && (
                  <>
                    {' '}
                    ·{' '}
                    <a href={pr.url + '#comment-' + row.decisionCommentId} target="_blank" rel="noreferrer">
                      Decision #{row.decisionCommentId}
                    </a>
                  </>
                )}
                {row.duplicateOf && <> · Duplicate of #{row.duplicateOf}</>}
                <p>{row.evidence}</p>
              </div>
            ))}
          </details>
        </div>
      )}
      {!!review.reassessment?.length && (
        <div className="review-evidence">
          <details open>
            <summary>
              Prior findings · {review.reassessment.filter((row) => row.status === 'fixed').length} of{' '}
              {review.reassessment.length} fixed since {detail.previousReview?.revision.slice(0, 8)}
            </summary>
            {review.reassessment.map((row, i) => (
              <div className="hand" key={i}>
                <strong className={row.status === 'fixed' ? 'text-accent' : 'warning'}>
                  {pretty(row.status)}
                </strong>
                {' · '}
                {i + 1}. {row.title}
                <p>{row.evidence}</p>
              </div>
            ))}
          </details>
        </div>
      )}
      {pr && !!findings.length && (
        <div className="review-toolbar">
          <span>
            <MessageSquareText size={15} />{' '}
            {pr.discussion?.available && (
              <>
                {findings.filter((f) => !f.threadId).length} new · {findings.filter((f) => f.threadId).length}{' '}
                existing ·{' '}
              </>
            )}
            {posted ? posted + ' of ' + findings.length + ' posted' : 'No comments posted by Stackato'}
          </span>
          {canPost && pending.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setError('')
                select(pending.filter((f) => !f.threadId).map((f) => f.id))
                void status.refetch()
              }}
            >
              Preview comments
            </Button>
          )}
        </div>
      )}
      {!selection && (error || status.data?.message) && (
        <p role="alert" className="warning">
          {error || status.data?.message}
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
            {pr?.discussion?.available &&
              (f.threadId ? (
                <a href={pr.url + '#comment-' + f.threadId} target="_blank" rel="noreferrer">
                  Existing thread #{f.threadId} ↗
                </a>
              ) : (
                <strong>New finding</strong>
              ))}
            {pr?.discussion?.available && ' · '}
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
                  {f.overview ? 'Posted in Overview' : 'Posted to Bitbucket'} <ArrowUpRight size={12} />
                </a>{' '}
                <Stamp at={f.postedAt} />
              </div>
            )}
            {f.pending && (
              <p className="warning">Post awaiting confirmation. Check Bitbucket before retrying.</p>
            )}
            {f.locationUnverified && (
              <p className="warning">Bitbucket did not confirm the requested file location.</p>
            )}
            {pr && review.current && !f.eligible && !f.posted && !f.pending && (
              <p className="warning">
                {pr.discussion?.available === false
                  ? 'Review the discussion before posting.'
                  : f.duplicate
                    ? 'This comment already exists on Bitbucket.'
                    : f.threadId &&
                        pr.discussion?.threads.some((t) => t.id === f.threadId && (t.deleted || t.resolved))
                      ? 'This thread is resolved or deleted. The finding stays local.'
                      : f.anchor
                        ? 'Check the text before sharing this finding manually.'
                        : 'No verified location in the PR. This finding will stay local.'}
              </p>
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
          {pending.some((f) => f.threadId) && (
            <p className="text-sm mt-2">
              Replies are unchecked by default. Select each thread you want to update.
            </p>
          )}
          <div className="comment-list">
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
                  <b>
                    {f.anchor && 'parentCommentId' in f.anchor
                      ? 'Reply to thread #' + f.anchor.parentCommentId
                      : f.anchor?.line
                        ? 'Inline · ' + f.anchor.path + ':' + f.anchor.line
                        : 'File · ' + f.anchor?.path}
                  </b>
                  <span className="block whitespace-pre-wrap mt-2">{f.body}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="comment-actions">
            {progress && <p role="status">{progress}</p>}
            {error && (
              <p role="alert" className="warning">
                {error}
              </p>
            )}
            {status.isFetching && !busy && <p role="status">Checking the current Bitbucket revision…</p>}
            {!status.isFetching && (status.error || status.data?.message) && (
              <p role="alert" className="warning">
                {status.error?.message || status.data?.message}
              </p>
            )}
            <div className="row">
              <Button variant="secondary" disabled={busy} onClick={() => select(null)}>
                Cancel
              </Button>
              {!status.isFetching && status.data?.canRefresh ? (
                <Button disabled={busy} onClick={reviewAgain}>
                  Review latest revision
                </Button>
              ) : !status.isFetching && (status.error || status.data?.current === false) ? (
                <Button disabled={busy} onClick={() => void status.refetch()}>
                  Check again
                </Button>
              ) : (
                <Button disabled={busy || !chosen.length || !canPost || !verified} onClick={publish}>
                  <Send size={14} />
                  {busy
                    ? 'Posting…'
                    : 'Post ' + chosen.length + (chosen.length === 1 ? ' comment' : ' comments')}
                </Button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}
