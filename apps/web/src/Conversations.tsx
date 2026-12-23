import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { GitPullRequest, LoaderCircle, MessageSquare, RotateCcw, Trash2 } from 'lucide-react'
import { api, Button, Modal, Stamp, type Conversation, type Project } from './ui'

const title = (c: Conversation) => (c.prId ? 'PR #' + c.prId + ' · ' + c.title : c.title)
const requests = (n: number) => n + ' request' + (n === 1 ? '' : 's')
const shortDate = (at: number) => {
  const date = new Date(at)
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
      })
}

type RowProps = {
  item: Conversation
  current: string
  select: (project: string, id: string) => void
  remove: (c: Conversation) => void
  projectName?: string
  restore?: (id: string) => void
  busy?: boolean
}
export function ConversationRow({ item: c, current, select, remove, projectName, restore, busy }: RowProps) {
  const Icon = c.prId ? GitPullRequest : MessageSquare
  const label = title(c)
  const preview = c.preview?.replace(/\s+/g, ' ').trim()
  const content = (
    <>
      {c.inProgress ? (
        <LoaderCircle size={15} className="chat-spinner" role="img" aria-label="In progress" />
      ) : (
        <Icon size={15} />
      )}
      <span className="conversation-label">
        <span>{label}</span>
        {projectName ? (
          <>
            {preview && !preview.startsWith(c.title) && <small className="truncate">{preview}</small>}
            <small>
              {projectName} · {requests(c.requestCount)} ·{' '}
              <Stamp label={restore ? 'Removed' : 'Updated'} at={c.removedAt ?? c.updated} />
            </small>
          </>
        ) : (
          <small>
            {requests(c.requestCount)} ·{' '}
            <time dateTime={new Date(c.updated).toISOString()}>{shortDate(c.updated)}</time>
          </small>
        )}
      </span>
    </>
  )
  return (
    <div className={'conversation-row' + (current === c.id ? ' selected' : '')}>
      {restore ? (
        <div className="conversation-link">{content}</div>
      ) : (
        <button
          className="conversation-link"
          title={c.inProgress ? 'In progress · ' + label : label}
          aria-current={current === c.id ? 'page' : undefined}
          onClick={() => select(c.project, c.id)}
        >
          {content}
        </button>
      )}
      {restore ? (
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => restore(c.id)}>
          <RotateCcw />
          Restore
        </Button>
      ) : (
        <button
          className="remove-chat"
          title="Remove conversation"
          aria-label={'Remove conversation ' + label}
          onClick={() => remove(c)}
        >
          <Trash2 size={15} />
        </button>
      )}
    </div>
  )
}

export function ConversationHistory({
  projects,
  items,
  current,
  select,
  remove,
  close,
}: {
  projects: Project[]
  items: Conversation[]
  current: string
  select: RowProps['select']
  remove: RowProps['remove']
  close: () => void
}) {
  const [search, setSearch] = useState('')
  const [project, setProject] = useState('')
  const [removed, setRemoved] = useState(false)
  const client = useQueryClient()
  const trash = useQuery({
    queryKey: ['conversations', 'removed'],
    queryFn: () => api<Conversation[]>('conversations?removed=true'),
    enabled: removed,
    refetchInterval: 4000,
  })
  const restore = useMutation({
    mutationFn: (id: string) => api('conversations/' + id + '/restore', {}),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['conversations'] })
    },
  })
  const name = (id: string) => projects.find((p) => p.id === id)?.name || id
  const term = search.trim().toLowerCase()
  const filtered = (removed ? trash.data || [] : items).filter(
    (c) =>
      (!project || project === c.project) &&
      [title(c), name(c.project), c.project, c.preview].join(' ').toLowerCase().includes(term),
  )
  return (
    <Modal title="Conversation history" close={close}>
      <div className="conversation-history">
        <div className="history-tabs">
          <button aria-pressed={!removed} onClick={() => setRemoved(false)}>
            All conversations
          </button>
          <button aria-pressed={removed} onClick={() => setRemoved(true)}>
            Removed
          </button>
        </div>
        <div className="history-filters">
          <input
            autoFocus
            aria-label="Search conversations"
            placeholder="Search conversations…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select aria-label="Filter by project" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        {removed && (trash.error || restore.error) && (
          <p role="alert" className="warning">
            {trash.error?.message || restore.error?.message}
          </p>
        )}
        {removed && restore.isSuccess && <p role="status">Conversation restored to its project.</p>}
        <div className="history-list">
          {filtered.map((c) => (
            <ConversationRow
              key={c.id}
              item={c}
              projectName={name(c.project)}
              current={current}
              remove={remove}
              select={select}
              restore={removed ? restore.mutate : undefined}
              busy={restore.isPending}
            />
          ))}
          {!filtered.length && (
            <p>
              {removed && trash.isPending
                ? 'Loading…'
                : term || project
                  ? 'No matching conversations.'
                  : removed
                    ? 'No removed conversations.'
                    : 'No conversations yet.'}
            </p>
          )}
        </div>
      </div>
    </Modal>
  )
}

export function RemoveConversation({
  item,
  projectName,
  close,
  removed,
}: {
  item: Conversation
  projectName: string
  close: () => void
  removed: (id: string) => void
}) {
  const client = useQueryClient()
  const change = useMutation({
    mutationFn: () => api('conversations/' + item.id + '/remove', { confirm: true }),
    onSuccess: () => {
      removed(item.id)
      void client.invalidateQueries({ queryKey: ['conversations'] })
      close()
    },
  })
  return (
    <Modal
      title="Remove conversation?"
      close={() => {
        if (!change.isPending) close()
      }}
    >
      <div className="conversation-confirm">
        <strong>{title(item)}</strong>
        <small>
          {projectName} · <Stamp label="Updated" at={item.updated} />
        </small>
        <p>
          You can restore this chat from <b>Conversation history → Removed</b>. Its Hermes session, tasks and
          review results will be kept. Running work will continue.
        </p>
        {change.error && (
          <p className="warning" role="alert">
            {change.error.message}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={change.isPending} onClick={close}>
            Cancel
          </Button>
          <Button variant="danger" disabled={change.isPending} onClick={() => change.mutate()}>
            <Trash2 />
            Remove conversation
          </Button>
        </div>
      </div>
    </Modal>
  )
}
