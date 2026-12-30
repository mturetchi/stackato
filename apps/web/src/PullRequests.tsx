import { useEffect, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, GitPullRequest, LoaderCircle, RefreshCw } from 'lucide-react'
import type { Atlassian, PullRequest, PullRequestPage } from '../../../packages/contracts/index'
import { api, Button, Modal, Stamp, signInAtlassian } from './ui'

function Account({ project, reload, error }: { project: string; reload: () => void; error: string }) {
  const client = useQueryClient()
  const [watch, setWatch] = useState(() => client.getQueryData<Atlassian>(['atlassian'])?.state === 'waiting')
  const status = useQuery({
    queryKey: ['atlassian'],
    queryFn: () => api<Atlassian>('integrations/atlassian'),
    enabled: watch,
    refetchInterval: (q) => (q.state.data?.state === 'waiting' ? 1500 : false),
  })
  const login = useMutation({
    mutationFn: (cancel: boolean) =>
      cancel ? api<Atlassian>('integrations/atlassian/cancel', {}) : signInAtlassian(project),
    onSuccess: (result) => {
      client.setQueryData(['atlassian'], result)
      setWatch(result.state === 'waiting')
    },
  })
  useEffect(() => {
    if (watch && status.data?.state === 'connected') {
      setWatch(false)
      reload()
    }
  }, [watch, status.data?.state, reload])
  const pending = status.data?.state === 'waiting' && !status.error
  const problem = login.error?.message || status.error?.message || (watch && status.data?.error) || error
  return (
    <div className="pr-account">
      {!pending && (
        <p className="warning" role="alert">
          {problem}
        </p>
      )}
      <p>
        {pending
          ? 'Finish sign-in in the new tab. Stackato will check repository access and refresh this list.'
          : 'Choose the Bitbucket account with repository access in the new tab. A successful sign-in and access check switches all projects to this account.'}
      </p>
      <Button size="sm" variant="secondary" disabled={login.isPending} onClick={() => login.mutate(pending)}>
        {pending ? 'Cancel sign-in' : 'Sign in to Atlassian'}
      </Button>
    </div>
  )
}

export function PullRequests({
  project,
  name,
  current,
  resolve = false,
  close,
  select,
  local,
}: {
  project: string
  name: string
  current?: number
  resolve?: boolean
  close: () => void
  select: (pr: PullRequest) => void
  local?: () => void
}) {
  const [search, setSearch] = useState('')
  const list = useInfiniteQuery({
    queryKey: ['pull-requests', project],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api<PullRequestPage>('projects/' + project + '/pull-requests?page=' + pageParam),
    getNextPageParam: (page) => page.nextPage ?? undefined,
    gcTime: 0,
  })
  const items = new Map(list.data?.pages.flatMap((page) => page.items.map((pr) => [pr.id, pr] as const)))
  const term = search.trim().toLowerCase()
  const results = [...items.values()].filter((pr) =>
    [String(pr.id), '#' + pr.id, pr.title, pr.author, pr.source, pr.destination].some((value) =>
      value.toLowerCase().includes(term),
    ),
  )
  return (
    <Modal title={resolve ? 'Resolve merge conflicts' : 'Choose a pull request'} close={close}>
      <div className="pr-picker">
        <div className="row">
          <span>{name} · Open pull requests</span>
          <Button size="sm" variant="ghost" onClick={() => list.refetch()} disabled={list.isFetching}>
            <RefreshCw className={list.isFetching ? 'spin' : ''} /> Refresh
          </Button>
        </div>
        {resolve && (
          <p className="text-xs text-muted">
            Choose a PR to check for conflicts. After confirmation, Developer merges the destination into the
            source branch in an isolated checkout. The PR stays open.
          </p>
        )}
        <input
          autoFocus
          aria-label="Search pull requests"
          placeholder="Search by number, title, author or branch"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="pr-list" aria-busy={list.isFetching}>
          {list.isPending ? (
            <p role="status">
              <LoaderCircle className="spin" size={16} /> Loading from Bitbucket…
            </p>
          ) : (
            !list.error &&
            !results.length && (
              <p role="status">
                {items.size
                  ? 'No matches in the loaded pull requests.'
                  : 'No open pull requests in this repository.'}
              </p>
            )
          )}
          {results.map((pr) => (
            <button
              key={pr.id}
              aria-pressed={current === pr.id}
              className="pr-item"
              onClick={() => select(pr)}
            >
              <GitPullRequest size={17} />
              <span>
                <strong>
                  <b>#{pr.id}</b> {pr.title}
                </strong>
                <span className="pr-branches">
                  {pr.source} <ArrowRight size={13} /> {pr.destination}
                </span>
                <span className="pr-byline">
                  {pr.author}
                  <Stamp at={pr.created} label="Created" />
                </span>
              </span>
            </button>
          ))}
          {list.hasNextPage && (
            <Button
              size="sm"
              variant="secondary"
              disabled={list.isFetching}
              onClick={() => list.fetchNextPage()}
            >
              Load more
            </Button>
          )}
        </div>
        {list.error && <Account project={project} reload={list.refetch} error={list.error.message} />}
        {local && (
          <div className="pr-footer">
            <span>You can also paste a Bitbucket PR link in your request.</span>
            <Button size="sm" variant="secondary" onClick={local}>
              Review local changes
            </Button>
          </div>
        )}
      </div>
    </Modal>
  )
}
