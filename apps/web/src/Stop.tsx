import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { LoaderCircle, Square } from 'lucide-react'
import { api, Button, Modal, roleName, type Card } from './ui'

export function StopTasks({ cards }: { cards: Card[] }) {
  const client = useQueryClient()
  const [target, select] = useState<Card>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const available = cards.filter((card) => card.stopToken)
  async function stop() {
    if (!target || busy) return
    setBusy(true)
    setError('')
    try {
      await api('tasks/' + target.id + '/stop', { token: target.stopToken })
      select(undefined)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
      await Promise.all(
        ['detail', 'cards', 'conversations', 'notifications'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      )
    }
  }
  return (
    <>
      {available.map((card) => (
        <Button
          key={card.id}
          variant="secondary"
          size="sm"
          className="mt-3 mr-2"
          title={card.title}
          onClick={() => {
            setError('')
            select(card)
          }}
        >
          <Square size={12} fill="currentColor" /> Stop {roleName(card.role)}
          {available.length > 1 && ' · ' + card.card}
        </Button>
      ))}
      {target && (
        <Modal
          title="Stop this assignment?"
          close={() => {
            if (!busy) select(undefined)
          }}
        >
          <h3>
            {roleName(target.role)} · {target.title}
          </h3>
          <p className="my-3">
            Hermes will pause this assignment and its next steps. Files, commits and chat history stay in
            place. Resume manually in Changes &amp; review.
          </p>
          <p>
            A command already in progress may finish first. Published changes cannot be undone by stopping.
          </p>
          {error && (
            <p className="warning mt-3" role="alert">
              {error}
            </p>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="secondary" disabled={busy} onClick={() => select(undefined)}>
              Cancel
            </Button>
            <Button variant="danger" disabled={busy} onClick={stop}>
              {busy ? (
                <>
                  <LoaderCircle className="spin" /> Stopping…
                </>
              ) : (
                'Stop assignment'
              )}
            </Button>
          </div>
        </Modal>
      )}
    </>
  )
}
