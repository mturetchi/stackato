import type { Detail, ModelRun, Line, RequestRow, Thread } from '../../../packages/contracts/index.ts'

type Turn = { messages: Line[]; request?: RequestRow }

function matches(row: RequestRow, text: string) {
  if (text === row.text) return true
  // Automatic PR follow-ups append the resolved URL only to the Hermes message.
  const pr = row.plan.target?.prId
  return (
    !!pr && text.startsWith(row.text + '\nhttps://bitbucket.org/') && text.endsWith('/pull-requests/' + pr)
  )
}

export function chatTurns({ messages, requests }: Thread): Turn[] {
  // A request may have no transcript (Review latest revision, failed admission,
  // or compacted history). Never zip the two arrays by position.
  const turns: Turn[] = []
  let next = 0
  const flush = (end: number) => {
    while (next < end) turns.push({ request: requests[next++], messages: [] })
  }
  for (const message of messages) {
    if (message.role !== 'user') {
      if (!turns.length) turns.push({ messages: [] })
      turns.at(-1)!.messages.push(message)
      continue
    }
    // Requests are recorded before Hermes accepts the turn. Repeated prompts
    // belong to the last matching submission before this message.
    let match = -1
    let end = next
    while (end < requests.length && (message.at == null || requests[end].at <= message.at)) {
      if (matches(requests[end], message.text)) {
        match = end
        if (message.at == null || requests[end].at === message.at) break
      }
      end++
    }
    if (match >= 0) flush(match)
    else if (message.at != null) flush(end)
    turns.push({ messages: [message], request: match >= 0 ? requests[next++] : undefined })
  }
  flush(requests.length)
  return turns
}

// Keep historical owners visible when Hermes reassigns a card. A model
// selection by itself does not establish that an agent started working.
export function activitySteps({ cards, models = [] }: Pick<Detail, 'cards' | 'models'>) {
  const byCard = new Map<string, ModelRun[]>()
  for (const run of models
    .filter((m) => m.run != null)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.run! - b.run!)) {
    if (!byCard.has(run.card)) byCard.set(run.card, [])
    byCard.get(run.card)!.push(run)
  }
  return cards.flatMap((card, index) => {
    const runs = byCard.get(card.card) || []
    const next = cards[index + 1]
    const nextRole = next && (byCard.get(next.card)?.[0]?.role || next.role)
    const latest = runs.at(-1)
    const waiting =
      !latest ||
      latest.role !== card.role ||
      (!!latest.ended && ['ready', 'running', 'review', 'todo'].includes(card.status))
    const attempts: (ModelRun | undefined)[] = waiting ? [...runs, undefined] : runs
    let round = 0
    return attempts.map((run, i) => {
      const current = i === attempts.length - 1
      const role = run?.role || card.role
      const outcome = run?.authorizedAt || run?.handoffTo === 'developer' ? 'changes_requested' : run?.outcome
      const status =
        current && card.stopped
          ? 'stopped'
          : outcome === 'changes_requested' || outcome === 'review_requested'
            ? outcome
            : current
              ? card.status
              : outcome || run?.status || 'ended'
      const to =
        outcome === 'review_requested'
          ? run?.handoffTo || 'reviewer'
          : outcome === 'changes_requested'
            ? 'developer'
            : run?.ended && status === 'done'
              ? nextRole
              : undefined
      const pass = attempts.slice(0, i).filter((r) => r?.role === role).length + 1
      if (outcome === 'changes_requested') round++
      return {
        key: card.id + '-' + (run?.run ?? 'pending'),
        card,
        role,
        run,
        status,
        to,
        pass,
        round,
        created: i === 0 ? card.created : undefined,
        started: run ? Date.parse(run.at) : !latest ? card.started : undefined,
        ended: run?.ended ?? (!latest ? card.ended : undefined),
        text:
          run?.summary ||
          (current && (status === 'blocked' || status === 'triage' || status === 'done')
            ? card.failure || (!runs.length || runs.length === 1 ? card.result || card.comment : undefined)
            : undefined),
      }
    })
  })
}

export type ActivityStep = ReturnType<typeof activitySteps>[number]
