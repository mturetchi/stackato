import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, GitBranch, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react'
import type { DeletedProject } from '../../../packages/contracts/index'
import { api, Button, Glyph, Modal, type Project, Tool } from './ui'

type Dialog =
  | { action: 'create' }
  | { action: 'edit' | 'remove'; project: Project }
  | { action: 'restore'; project: DeletedProject }
const titles = {
  create: 'Add project',
  edit: 'Edit project',
  remove: 'Delete project',
  restore: 'Restore project',
}
const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 39)
    .replace(/-+$/, '')

function ProjectDialog({ dialog, close }: { dialog: Dialog; close: () => void }) {
  const client = useQueryClient()
  const { action } = dialog
  const current = dialog.action === 'create' ? undefined : dialog.project
  const [name, setName] = useState(current?.name ?? '')
  const [customId, setId] = useState<string>()
  const id = current?.id ?? customId ?? slug(name)
  const [repo, setRepo] = useState(current?.repo ?? '')
  const [brief, setBrief] = useState(dialog.action === 'edit' ? dialog.project.brief : '')
  const mutation = useMutation({
    mutationFn: async () => {
      const path = 'projects/' + id
      const input = { name, repo, brief }
      const revision = current?.revision
      if (action === 'create') return api('projects', { id, ...input })
      if (action === 'edit') return api(path, { revision, ...input }, 'PUT')
      if (action === 'remove') return api(path, { revision }, 'DELETE')
      return api(path + '/restore', { revision })
    },
    onSuccess: async () => {
      await Promise.all(
        ['projects', 'conversations', 'notifications', 'metrics'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      )
      close()
    },
  })
  const busy = mutation.isPending
  const cancel = () => {
    if (!busy) close()
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!busy) mutation.mutate()
  }
  return (
    <Modal title={titles[action]} close={cancel}>
      <form onSubmit={submit} className="grid gap-4 text-sm">
        {action === 'edit' || action === 'create' ? (
          <>
            <label className="grid gap-1">
              Project name
              <input
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="My application"
              />
            </label>
            <label className="grid gap-1">
              Project ID
              <input
                required
                disabled={!!current}
                className="disabled:opacity-60"
                maxLength={39}
                pattern="[a-z][a-z0-9\-]{0,38}"
                title="Start with a lowercase letter. Use lowercase letters, numbers and hyphens."
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder="my-application"
              />
            </label>
            <p className="-mt-3 text-xs">
              This permanent ID connects the Hermes board, conversations and memory.
            </p>
            <label className="grid gap-1">
              Local Git repository
              <input
                required
                maxLength={4096}
                pattern="/.+"
                title="Enter an absolute path to the Git root."
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                placeholder="/home/user/work/my-application"
              />
            </label>
            <p className="-mt-3 text-xs">
              {current
                ? 'The new folder must belong to the same Git repository.'
                : 'Use the absolute path of a trusted, existing checkout. Stackato will create a Hermes board.'}
            </p>
            <label>
              Agent instructions
              <textarea
                rows={5}
                maxLength={8000}
                value={brief}
                onChange={(e) => setBrief(e.target.value)}
                placeholder="Inspect repository instructions and documented build/test commands before acting."
              />
            </label>
          </>
        ) : (
          <div className="grid gap-2 wrap-anywhere">
            <strong>
              {name} · {id}
            </strong>
            <p>{repo}</p>
            <p>
              {action === 'remove'
                ? 'Remove this project from Stackato? Your Git files, conversations, memory and Hermes board will be kept. You can restore it from Deleted projects.'
                : 'The project and its existing conversations, memory and board will be available again.'}
            </p>
          </div>
        )}
        {mutation.error && (
          <p role="alert" className="text-amber-500">
            {mutation.error.message}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={busy} onClick={cancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy} variant={action === 'remove' ? 'danger' : 'default'}>
            {busy ? 'Saving…' : action === 'edit' ? 'Save changes' : titles[action]}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export function Projects({ list, select }: { list: Project[]; select: (id: string) => void }) {
  const [dialog, setDialog] = useState<Dialog>()
  const deleted = useQuery({
    queryKey: ['projects', 'deleted'],
    queryFn: () => api<DeletedProject[]>('projects/deleted'),
    refetchOnWindowFocus: true,
  })
  return (
    <div className="page">
      <div className="row flex-wrap gap-2">
        <h1>Projects</h1>
        <Button onClick={() => setDialog({ action: 'create' })}>
          <Plus size={16} /> Add project
        </Button>
      </div>
      <p>
        {list.length
          ? 'Each repository has its own conversations, knowledge and Kanban board.'
          : 'Add a local Git repository or restore a deleted project to start working.'}
      </p>
      {list.map((p) => (
        <section key={p.id} className="box">
          <div className="flex gap-2 items-center">
            <button
              className="flex items-center gap-2 text-left min-w-0 flex-1 hover:underline"
              onClick={() => select(p.id)}
            >
              <Glyph name={p.id} />
              <h3>{p.name}</h3>
              <ChevronRight size={16} />
            </button>
            <Tool
              icon={Pencil}
              title={'Edit ' + p.name}
              click={() => setDialog({ action: 'edit', project: p })}
            />
            <Tool
              icon={Trash2}
              title={'Delete ' + p.name}
              click={() => setDialog({ action: 'remove', project: p })}
            />
          </div>
          <p className="mt-2">{p.repo}</p>
          <div className="flex items-center gap-2 text-xs mt-2 flex-wrap">
            <GitBranch size={14} />
            {p.branch} {p.head.slice(0, 10)} · {p.board ? 'Board connected' : 'Board missing'} · {p.id}
          </div>
          {!p.checks.length && (
            <p className="mt-2 text-amber-500">
              Approval requires trusted checks in ~/.local/share/stackato/project-policies.json.
            </p>
          )}
          <details className="mt-3">
            <summary>Agent instructions</summary>
            <p className="mt-2 whitespace-pre-wrap">{p.brief}</p>
          </details>
        </section>
      ))}
      {deleted.error && <p role="alert">{deleted.error.message}</p>}
      {!!deleted.data?.length && (
        <details className="box">
          <summary>Deleted projects · {deleted.data.length}</summary>
          {deleted.data.map((p) => (
            <div key={p.id} className="row mt-4 flex-wrap gap-2">
              <div>
                <strong>
                  {p.name} · {p.id}
                </strong>
                <p>{p.repo}</p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                aria-label={'Restore ' + p.name}
                onClick={() => setDialog({ action: 'restore', project: p })}
              >
                <RotateCcw size={14} />
                Restore
              </Button>
            </div>
          ))}
        </details>
      )}
      {dialog && <ProjectDialog dialog={dialog} close={() => setDialog(undefined)} />}
    </div>
  )
}
