import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { BookOpen, LockKeyhole, Users, Plus, Settings2, History, Search } from 'lucide-react'
import { api, Button, Modal, Stamp, Badge, Empty } from './ui'
import type { Action } from './Panels'

type Lesson = {
  id: string
  title: string
  note: string
  source: string
  type: string
  revision: string
  state: string
  validity: string
  created: string
  obs?: number
  validated?: string
  topic: string
  role?: string
}
type Runtime = {
  version?: string
  enabled?: boolean
  installed: boolean
  pin: string
  update?: boolean
  previous?: string
  learning?: boolean
}
type Event = {
  at: number
  kind: string
  entry: string
  eventId?: string
  ids?: string[]
  ratings?: Record<string, boolean>
  selected?: number
  role?: string
}
type Library = {
  state: string
  server: string
  project: string
  role?: string
  key: string
  entries: { id: string; status: string; body: Lesson; version: number; created: string }[]
}
const categories = [
  'architecture',
  'business_rule',
  'procedure',
  'bugfix',
  'known_issue',
  'experience',
  'decision',
]
const tabs = [
  'Overview',
  'Personal',
  'Project knowledge',
  'Business rules',
  'Procedures',
  'Agent experience',
  'Pending approval',
  'Team library',
  'Activity & audit',
  'Settings',
]
const field = 'w-full rounded-lg border p-2 bg-transparent'
export function Knowledge({ id, action }: { id: string; action: Action }) {
  const base = 'projects/' + id
  const [tab, choose] = useState(tabs[0])
  const [q, search] = useState('')
  const [editing, open] = useState<{ op: string; value: Lesson; personal: boolean; key?: string }>()
  const [server, setServer] = useState('')
  const [slug, setSlug] = useState('')
  const [device, setDevice] = useState<{ code: string; url: string }>()
  const [log, setLog] = useState('')
  const runtime = useQuery({ queryKey: ['engram'], queryFn: () => api<Runtime>('knowledge') })
  const config = runtime.data
  const notes = useQuery({
    queryKey: ['lessons', id],
    queryFn: () =>
      api<{ project: Lesson[]; personal: Lesson[]; events: Event[]; privateEvents: Event[] }>(
        base + '/knowledge',
      ),
    enabled: !!config?.installed,
    refetchInterval: 30000,
  })
  const team = useQuery({
    queryKey: ['library', id],
    queryFn: () => api<Library>(base + '/library'),
    enabled: tab === 'Team library' || !!editing?.key,
    refetchInterval: (r) => (r.state.data?.state === 'pending' ? 2500 : 30000),
    retry: false,
  })
  const library = team.error ? undefined : team.data
  const [personal, setPersonal] = useState(false)
  const all = notes.data?.project || []
  const mine = notes.data?.personal || []
  const pending = (v: Lesson) => ['pending', 'conflict'].includes(v.state)
  const show =
    tab === 'Personal'
      ? mine
      : tab === 'Pending approval'
        ? [...all, ...mine].filter(pending)
        : tab === 'Project knowledge'
          ? all
          : tab === 'Overview'
            ? [...all, ...mine]
            : all.filter(
                (e) =>
                  e.type ===
                  (
                    {
                      'Business rules': 'business_rule',
                      Procedures: 'procedure',
                      'Agent experience': 'experience',
                    } as Record<string, string>
                  )[tab],
              )
  function run(path: string, body: unknown, inspect = false) {
    action(async () => {
      const data = await api(path, body)
      if (inspect) setLog(data.timeline || JSON.stringify(data, null, 2))
      open(undefined)
      await runtime.refetch()
      if (config?.installed) await notes.refetch()
      if (path.includes('/library/')) await team.refetch()
    })
  }
  const toggle = (data: unknown) => run('knowledge', data)
  const dispatch = (op: string, v: Lesson) => {
    const isPrivate = v.type === 'personal'
    if (['create', 'edit', 'forget'].includes(op)) open({ op, value: v, personal: isPrivate })
    else run(base + '/knowledge/' + op, { personal: isPrivate, entry: v.id }, op === 'timeline')
  }
  const connect = () =>
    action(async () => {
      const v = await api(base + '/library/login', { server, project: slug })
      setDevice(v)
      await team.refetch()
    })
  return (
    <section className="my-5">
      <div className="box">
        <div className="row">
          <strong className="flex gap-2 items-center">
            <BookOpen size={17} />
            Engram {config?.version}
          </strong>
          <Badge status={config?.enabled ? 'enabled' : 'disabled'} />
        </div>
        <p>
          Agents use selected English lessons in model requests. Only you can publish a lesson to the team.
        </p>
        {config?.update && <p>Version {config.pin} is available.</p>}
        {config && !config.installed && (
          <Button onClick={() => toggle({ install: 'pin' })}>Install Engram {config.pin}</Button>
        )}
        {config?.enabled && (
          <div className="flex gap-5 mt-3 text-sm flex-wrap">
            <span>{all.filter((e) => e.state === 'approved' && e.validity === 'current').length} active</span>
            <button className="text-accent" onClick={() => choose('Pending approval')}>
              {[...all, ...mine].filter(pending).length} pending approval
            </button>
            <span>{all.filter((e) => e.validity !== 'current').length} to recheck</span>
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-1 my-4">
        {tabs.map((t) => (
          <Button key={t} size="sm" variant={tab === t ? 'default' : 'ghost'} onClick={() => choose(t)}>
            {t === 'Team library' ? (
              <Users />
            ) : t === 'Personal' ? (
              <LockKeyhole />
            ) : t === 'Settings' ? (
              <Settings2 />
            ) : t === 'Activity & audit' ? (
              <History />
            ) : null}
            {t}
          </Button>
        ))}
      </div>
      {(runtime.error || notes.error) && <Empty>{(runtime.error || notes.error)?.message}</Empty>}
      {tab === 'Settings' ? (
        <div className="box">
          <h3>Local memory</h3>
          {config?.installed && (
            <>
              <label className="block my-3">
                <input
                  type="checkbox"
                  checked={config.enabled}
                  onChange={() => toggle({ enabled: !config.enabled })}
                />{' '}
                Use Engram for new sessions
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={config.learning}
                  onChange={() => toggle({ learning: !config.learning })}
                />{' '}
                Learn after completed tasks
              </label>
              <p>
                One additional model call per eligible task. Up to 12,000 input tokens and a target of 2,000
                output tokens.
              </p>
              <Button variant="secondary" onClick={() => toggle({ install: 'pin' })}>
                Install pinned version {config.pin}
              </Button>
              {config.previous && (
                <Button variant="ghost" onClick={() => toggle({ install: 'rollback' })}>
                  Roll back to {config.previous}
                </Button>
              )}
            </>
          )}
        </div>
      ) : tab === 'Activity & audit' ? (
        <>
          <label>
            <input type="checkbox" checked={personal} onChange={() => setPersonal(!personal)} /> Personal
            events
          </label>
          {(personal ? notes.data?.privateEvents : notes.data?.events)?.map((event, i) => (
            <div key={event.eventId || i} className="py-2 border-b">
              <div className="row">
                <span>
                  {event.kind} · {event.role || event.entry.slice(0, 8)}{' '}
                  {event.selected != null && event.selected + ' selected'}
                </span>
                <Stamp at={event.at} />
              </div>
              {event.eventId &&
                event.ids?.map((entry) => {
                  const lesson = all.find((e) => e.id === entry)
                  return (
                    lesson && (
                      <div key={entry} className="row mt-2">
                        <span>{lesson.title}</span>
                        <div className="flex gap-1">
                          {[true, false].map((relevant) => (
                            <Button
                              key={String(relevant)}
                              size="sm"
                              variant={event.ratings?.[entry] === relevant ? 'default' : 'secondary'}
                              onClick={() =>
                                run(base + '/knowledge/rate', {
                                  personal: false,
                                  eventId: event.eventId,
                                  entry,
                                  relevant,
                                })
                              }
                            >
                              {relevant ? 'Relevant' : 'Irrelevant'}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )
                  )
                })}
            </div>
          ))}
        </>
      ) : tab === 'Team library' ? (
        <>
          {team.error && <Empty>{team.error.message}</Empty>}
          <div className="box grid gap-3">
            <div className="row">
              <strong>
                {library?.project || 'Team library'} · {library?.role || library?.state}
              </strong>
              {library && library.state !== 'disconnected' && (
                <Button variant="secondary" onClick={() => run(base + '/library/disconnect', {})}>
                  Disconnect
                </Button>
              )}
            </div>
            {library?.state === 'connected' ? (
              <>
                <p>{library.server} · Only selected lessons are published. Personal notes are private.</p>
                {['Administrator', 'Maintainer'].includes(library.role!) && (
                  <Button variant="secondary" onClick={() => run(base + '/library/audit', {}, true)}>
                    View team audit
                  </Button>
                )}
                {library.role !== 'Reader' && (
                  <details>
                    <summary>Choose a lesson to publish</summary>
                    {all
                      .filter((e) => e.state === 'approved' && e.validity === 'current')
                      .map((e) => (
                        <div key={e.id} className="row my-2">
                          {e.title}
                          <Button
                            onClick={() =>
                              open({ value: e, personal: false, op: 'publish', key: library.key })
                            }
                          >
                            Preview
                          </Button>
                        </div>
                      ))}
                  </details>
                )}
              </>
            ) : library?.state === 'pending' && device ? (
              <p>
                Enter <strong>{device.code}</strong> at{' '}
                <a href={device.url} target="_blank" rel="noreferrer">
                  your identity provider
                </a>
                .
              </p>
            ) : (
              <>
                <input
                  aria-label="Team server"
                  className={field}
                  placeholder="https://knowledge.example.com"
                  value={server}
                  onChange={(e) => setServer(e.target.value)}
                />
                <input
                  aria-label="Team project"
                  className={field}
                  placeholder="Team project ID"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                />
                <Button onClick={connect}>Connect with SSO</Button>
              </>
            )}
          </div>
          {library?.entries.map((r) => (
            <div className="box" key={r.id}>
              <div className="row">
                <strong>{r.body.title}</strong>
                <Badge status={r.status} />
              </div>
              <p>{r.body.note}</p>
              <Stamp at={r.created} />
              {[
                'history',
                ...(['Administrator', 'Maintainer'].includes(library.role!)
                  ? [...(r.status === 'pending' ? ['approve'] : []), 'withdraw']
                  : []),
              ].map((op) => (
                <Button
                  key={op}
                  variant="ghost"
                  onClick={() =>
                    run(base + '/library/' + op, { id: r.id, version: r.version }, op === 'history')
                  }
                >
                  {op}
                </Button>
              ))}
            </div>
          ))}
        </>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <Search size={18} />
            <input
              className={field}
              placeholder="Search title, source or text"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
            {config?.enabled && (
              <Button
                onClick={() =>
                  dispatch('create', {
                    id: '',
                    type: tab === 'Personal' ? 'personal' : 'architecture',
                    title: '',
                    note: '',
                    source: '@project',
                    revision: '',
                    validity: '',
                    topic: '',
                    state: '',
                    created: '',
                  })
                }
              >
                <Plus />
                New lesson
              </Button>
            )}
          </div>
          {show.length === 0 && <Empty>No lessons in this view yet.</Empty>}
          {show
            .filter((e) => (e.title + ' ' + e.note + ' ' + e.source).toLowerCase().includes(q.toLowerCase()))
            .map((e) => (
              <article className="box mt-3" key={e.id}>
                <div className="row">
                  <strong>{e.title}</strong>
                  <Badge status={e.state} />
                </div>
                <p>{e.note}</p>
                <small>
                  {e.type.replaceAll('_', ' ')} · {e.source} · {e.revision.slice(0, 10)} · {e.validity}
                </small>
                <div>
                  <Stamp label="Created" at={e.created} />
                  {e.validated && <Stamp label="Validated" at={e.validated} />}
                  {e.role && <small> · {e.role}</small>}
                </div>
                {e.state === 'conflict' && (
                  <div className="border-l-2 pl-3 my-2">
                    <strong>Compare before approval</strong>
                    <p>Approval replaces any active version of this lesson.</p>
                    {[...all, ...mine]
                      .filter(
                        (previous) =>
                          previous.topic === e.topic &&
                          previous.id !== e.id &&
                          ['pending', 'approved', 'conflict'].includes(previous.state),
                      )
                      .map((previous) => (
                        <p key={previous.id}>
                          <Badge status={previous.state} /> {previous.note}
                        </p>
                      ))}
                  </div>
                )}
                <div className="flex flex-wrap gap-1 mt-2">
                  {[
                    ...(config?.enabled && pending(e) && e.validity === 'current' ? ['approve'] : []),
                    ...(config?.enabled ? ['edit'] : []),
                    ...(e.obs ? ['timeline'] : []),
                    ...(e.state === 'approved' ? ['invalidate'] : []),
                    'forget',
                  ].map((op) => (
                    <Button
                      key={op}
                      size="sm"
                      variant={op === 'approve' ? 'default' : 'secondary'}
                      onClick={() => dispatch(op, e)}
                    >
                      {op[0].toUpperCase() + op.slice(1)}
                    </Button>
                  ))}
                </div>
              </article>
            ))}
        </>
      )}
      {editing && (
        <Modal
          title={
            editing.op === 'publish'
              ? 'Publish to ' + library?.project + ' at ' + library?.server + '?'
              : editing.op === 'forget'
                ? 'Forget this lesson?'
                : 'English lesson'
          }
          close={() => open(undefined)}
        >
          <div className="grid gap-3">
            {editing.op === 'forget' ? (
              <p>{editing.value.title}</p>
            ) : (
              <>
                <input
                  className={field}
                  placeholder="Title"
                  value={editing.value.title}
                  onChange={(e) => open({ ...editing, value: { ...editing.value, title: e.target.value } })}
                />
                <textarea
                  className={field}
                  rows={5}
                  placeholder="What should the agent remember?"
                  value={editing.value.note}
                  onChange={(e) => open({ ...editing, value: { ...editing.value, note: e.target.value } })}
                />
                {editing.op === 'create' && !editing.personal ? (
                  <>
                    <select
                      className={field}
                      value={editing.value.type}
                      onChange={(e) =>
                        open({ ...editing, value: { ...editing.value, type: e.target.value } })
                      }
                    >
                      {categories.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                    <label>
                      Tracked source path or @project
                      <input
                        className={field}
                        value={editing.value.source}
                        onChange={(e) =>
                          open({ ...editing, value: { ...editing.value, source: e.target.value } })
                        }
                      />
                    </label>
                  </>
                ) : (
                  <small>
                    {editing.value.type} · {editing.value.source} · {editing.value.revision}
                  </small>
                )}
                {editing.op === 'publish' && (
                  <p>
                    Shares the text above, category, source path, revision and source fingerprint. No private
                    history is included.
                  </p>
                )}
              </>
            )}
            <Button
              onClick={() => {
                const { id: entry, title, note, source, type } = editing.value
                if (editing.op === 'publish')
                  run(base + '/library/publish', { entry, title, note, key: editing.key, confirm: true })
                else
                  run(base + '/knowledge/' + editing.op, {
                    entry: entry || undefined,
                    personal: editing.personal,
                    title,
                    note,
                    source,
                    type,
                  })
              }}
            >
              {editing.op === 'publish'
                ? 'Publish to team'
                : editing.op === 'forget'
                  ? 'Forget permanently'
                  : 'Save for approval'}
            </Button>
          </div>
        </Modal>
      )}
      {log && (
        <Modal title="History" close={() => setLog('')}>
          <pre className="whitespace-pre-wrap break-all">{log}</pre>
        </Modal>
      )}
    </section>
  )
}
