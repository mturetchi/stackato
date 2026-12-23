import type { Line, RequestRow, Thread } from '../../../packages/contracts/index.ts'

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
