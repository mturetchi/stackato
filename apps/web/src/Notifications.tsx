import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowRight,
  Bell,
  BellOff,
  CheckCheck,
  CircleAlert,
  CircleCheck,
  CirclePause,
  MessageCircleQuestion,
  ShieldCheck,
} from 'lucide-react'
import type { NotificationFeed, TaskNotification } from '../../../packages/contracts/index'
import { api, Button, Modal, Stamp, type Project } from './ui'

const icons = {
  completed: CircleCheck,
  stopped: CirclePause,
  blocked: CirclePause,
  error: CircleAlert,
  input: MessageCircleQuestion,
  confirm: ShieldCheck,
}

export function Notifications({
  projects,
  visit,
}: {
  projects: Project[]
  visit: (item: TaskNotification) => boolean
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const feed = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<NotificationFeed>('notifications'),
    refetchInterval: 4000,
    refetchOnWindowFocus: true,
  })
  const { items = [], unread = 0, desktop, warning } = feed.data || {}
  const visible = items.filter((n) => !unreadOnly || !n.read)
  const label = unread ? 'Notifications, ' + unread + ' unread' : 'Notifications'
  useEffect(() => {
    document.title = (unread ? '(' + unread + ') ' : '') + 'Stackato'
  }, [unread])
  async function update(path: string, body: object) {
    setBusy(true)
    setMessage('')
    try {
      await api(path, body)
      if (path === 'notifications/test') setMessage('Test sent to your desktop.')
    } catch (e: any) {
      setMessage(e.message)
    } finally {
      await feed.refetch()
      setBusy(false)
    }
  }
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        className="relative shrink-0"
        title={label}
        aria-label={label}
        onClick={() => {
          setMessage('')
          setOpen(true)
          setUnreadOnly(false)
          void feed.refetch()
        }}
      >
        <Bell size={17} />
        {!!unread && <span className="bell-count">{unread > 99 ? '99+' : unread}</span>}
        {!unread && (warning || feed.error) && <span className="bell-count">!</span>}
      </Button>
      <span className="sr-only" role="status">
        {unread ? label : ''}
      </span>
      {open && (
        <Modal title="Notifications" close={() => setOpen(false)}>
          <div className="notification-center">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex gap-1">
                {[false, true].map((only) => (
                  <Button
                    key={String(only)}
                    variant={only === unreadOnly ? 'secondary' : 'ghost'}
                    size="sm"
                    aria-pressed={only === unreadOnly}
                    onClick={() => setUnreadOnly(only)}
                  >
                    {only ? 'Unread · ' + unread : 'All projects'}
                  </Button>
                ))}
              </div>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy || !unread}
                onClick={() => update('notifications/read', { through: items[0].id })}
              >
                <CheckCheck size={15} />
                Mark all as read
              </Button>
            </div>
            {(warning || feed.error) && <p className="warning">{feed.error?.message || warning}</p>}
            <div className="notification-list">
              {!visible.length && (
                <div className="py-8 text-center text-muted">
                  <Bell size={22} className="mx-auto mb-3" />
                  {feed.isPending
                    ? 'Loading notifications…'
                    : unreadOnly
                      ? 'No unread notifications'
                      : 'No notifications yet'}
                  <p className="mt-1 text-xs">
                    Task results, interruptions and requests for your input appear here.
                  </p>
                </div>
              )}
              {visible.map((n) => {
                const Icon = icons[n.kind]
                const name = projects.find((p) => p.id === n.project)?.name || n.project
                return (
                  <button
                    key={n.id}
                    disabled={busy}
                    className={'notification-item ' + n.kind + (n.read ? '' : ' unread')}
                    onClick={() => {
                      if (!visit(n)) return
                      setOpen(false)
                      if (!n.read) void update('notifications/read', { id: n.id })
                    }}
                  >
                    <Icon size={17} />
                    <span className="min-w-0">
                      <span className="flex items-center gap-x-2 flex-wrap">
                        <strong>{n.title}</strong>
                        {!n.read && <i aria-label="Unread" />}
                      </span>
                      <span className="block text-xs text-muted mt-1">
                        {name} · <Stamp at={n.at} />
                      </span>
                      <span className="notification-preview">{n.message}</span>
                    </span>
                    <ArrowRight size={15} className="text-muted" />
                  </button>
                )
              })}
            </div>
            <div className="flex gap-2 items-center justify-between">
              <label className="flex gap-2 items-center">
                <input
                  type="checkbox"
                  disabled={busy || !feed.data}
                  checked={!!desktop}
                  onChange={(e) => update('preferences', { desktopNotifications: e.target.checked })}
                />
                Desktop notifications
              </label>
              <Button
                variant="secondary"
                size="sm"
                disabled={!desktop || busy}
                onClick={() => update('notifications/test', {})}
              >
                {desktop ? <Bell size={14} /> : <BellOff size={14} />}Test
              </Button>
            </div>
            <p className="text-muted text-xs" role="status">
              {message ||
                'Desktop alerts work while the local Stackato server is running, even with this tab closed.'}
            </p>
          </div>
        </Modal>
      )}
    </>
  )
}
