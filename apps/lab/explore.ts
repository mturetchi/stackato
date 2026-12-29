import { z } from 'zod'
import { parse, schemaOf, type Sample } from './fixture.ts'
import { executeCases } from './scenarios.ts'
import { PolicyError } from './codex.ts'
import type { Packet, Progress, Usage } from './contracts.ts'

const selection = z
  .object({
    actions: z
      .array(
        z.object({ tool: z.enum(['read', 'search', 'diff', 'test']), argument: z.string().max(80) }).strict(),
      )
      .max(6),
  })
  .strict()
const schema = schemaOf(selection)
export type Call = (p: Packet, report: Progress) => Promise<string>
export async function explore(sample: Sample, call: Call, progress: Progress, signal: AbortSignal) {
  const { data, diff } = sample.tools!
  const { packet } = sample
  const evidence: string[] = []
  const seen = new Set<string>()
  const totals: Usage = {}
  const counters = ['input', 'output', 'cached', 'cacheWrite', 'reasoning', 'compactions'] as const
  let completed = 0
  let calls = 0,
    tested = false
  async function turn(p: Packet) {
    const usage: Usage = {}
    const reply = await call(p, (message, update) => {
      Object.assign(usage, update)
      const current: Usage = { tools: calls }
      for (const key of Object.keys(usage) as (keyof Usage)[]) {
        if (key !== 'tools' && usage[key] != null && (!completed || totals[key] != null))
          current[key] = (totals[key] ?? 0) + usage[key]!
      }
      progress(message, current)
    })
    for (const key of counters)
      totals[key] =
        usage[key] == null || (completed && totals[key] == null)
          ? undefined
          : (totals[key] ?? 0) + usage[key]!
    completed++
    signal.throwIfAborted()
    progress('Model call completed', { ...totals, tools: calls })
    return reply
  }
  const files = Object.entries(data.after)
  for (let n = 1; n <= 3; n++) {
    const text = `Plan evidence for a read-only ledger review. Choose up to six new actions this round (${n}/3). Return only JSON matching ${JSON.stringify(schema)}.
read: exact filename. search: literal substring. diff: * for all changes. test: * for all candidate cases or exact case ID. Inspect source and run tests before finishing. Return empty actions when ready. Never repeat actions.
${data.contract}\nFiles: ${files.map(([name]) => name).join(', ')}\nCases: ${JSON.stringify(data.inputs)}\n${evidence.join('\n')}`
    const raw = await turn({ ...packet, text, schema })
    let value: unknown
    try {
      value = parse(raw)
    } catch {
      throw Error('Invalid tool plan. Exploration stopped.')
    }
    const actions = selection.safeParse(value)
    if (!actions.success) throw new PolicyError('Unsupported tool request. Exploration stopped.')
    if (!actions.data.actions.length) break
    for (const { tool, argument } of actions.data.actions) {
      signal.throwIfAborted()
      const key = tool + ' ' + argument
      if (seen.has(key)) throw Error('Repeated tool request. Exploration stopped.')
      seen.add(key)
      let output: string
      if (tool === 'diff' && argument === '*') output = diff
      else if (tool === 'read' && Object.hasOwn(data.after, argument)) output = data.after[argument]
      else if (tool === 'search' && argument)
        output =
          files
            .flatMap(([name, src]) =>
              src
                .split('\n')
                .flatMap((line, i) => (line.includes(argument) ? [name + ':' + (i + 1) + ' ' + line] : [])),
            )
            .join('\n') || 'No matches'
      else if (tool === 'test' && (argument === '*' || Object.hasOwn(data.inputs, argument))) {
        const ids = argument === '*' ? Object.keys(data.inputs) : [argument]
        const results = executeCases(data, 'after', ids)
        // Compare executable revisions without consulting or returning the scoring key.
        const reference = executeCases(data, 'before', ids)
        const failures = ids.filter((id) => results[id] !== reference[id])
        output =
          JSON.stringify(results) +
          '\nRegression tests against the original revision: ' +
          (ids.length - failures.length) +
          '/' +
          ids.length +
          ' passed. Changed cases: ' +
          (failures.join(', ') || 'none')
        progress('Regression tests · ' + (ids.length - failures.length) + '/' + ids.length + ' passed')
        tested = true
      } else throw new PolicyError('Out-of-scope tool request. Exploration stopped.')
      evidence.push(key + '\n' + output)
      progress('Tool · ' + key, { tools: ++calls })
    }
    if (tested && seen.has('diff *')) break
  }
  if (!tested || !Array.from(seen).some((k) => /^(read|diff|search) /.test(k)))
    throw Error('Required inspection and test execution were not completed.')
  return turn({ ...packet, text: packet.text + '\nHost tool results:\n' + evidence.join('\n') })
}
