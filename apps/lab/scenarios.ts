import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Scenario } from './contracts.ts'

export type Cases = {
  before: Record<string, string>
  after: Record<string, string>
  contract: string
  inputs: Record<string, { module: string; args: number[] }>
  answers: Record<string, { file: string; lines: number[]; expected: number; actual: number }>
}

function discounts(size: number): Cases {
  const data: Cases = { before: {}, after: {}, inputs: {}, answers: {}, contract: '' }
  const rules = [
    'Deduct a flat rebate at or above the threshold',
    'Cap the charge at the threshold, then add a service fee',
    'Discount only the excess above the threshold by half, rounding the discount down',
    'Add a fee below the threshold only',
    'Credit one rebate for each full block of threshold units',
  ]
  const groups = size === 104 ? 4 : 1
  const rows = [
    'Package pricing in cents. All quantities are integers. Evaluate quote(amount) for each case. For a package with multiple steps, apply each rule to the preceding result in ascending module order within the package. All rules are applied once.',
    'Rule,threshold,adjustment,contract',
  ]
  for (let i = 0; i < size; i++) {
    const n = i % rules.length,
      threshold = 1000 + i * 17,
      k = 13 + (i % 17)
    const name = 'rate_' + String(i + 1).padStart(3, '0'),
      file = name + '.py'
    const step = i % groups
    const targetStep = groups === 4 && (i - step) % 5 === 2 ? 1 : 0
    const bad = groups === 4 ? step === targetStep : size === 5 || (i * 7 + 3) % 30 < 15
    const vars = [
      'value - (K if value >= T else 0)',
      'min(value, T) + K',
      'value - max(0, value - T) // 2',
      'value + (K if value < T else 0)',
      'value - (value // T) * K',
    ]
    const changes = [
      'value - (K if value > T else 0)',
      'min(value + K, T)',
      'value - (max(0, value - T) + 1) // 2',
      'value + (K if value <= T else 0)',
      'value - ((value + T - 1) // T) * K',
    ]
    const prev = 'rate_' + String(i).padStart(3, '0')
    const source = (expression: string, rename: string) =>
      (step ? 'import ' + prev + '\n' : '') +
      'T = ' +
      threshold +
      '\nK = ' +
      k +
      '\n\ndef quote(amount):\n    ' +
      rename +
      ' = ' +
      (step ? prev + '.quote(amount)' : 'amount') +
      '\n    return ' +
      expression.replaceAll('value', rename) +
      '\n'
    data.before[file] = source(vars[n], 'value')
    data.after[file] = source(bad ? changes[n] : vars[n], 'net')
    rows.push([name, threshold, k, rules[n]].join(','))
    if (step === groups - 1) {
      const start = i - step,
        index = Math.floor(i / groups)
      const fault = start + targetStep
      // Find a distinguishing boundary at the target step, using the contract only.
      const run = (j: number, x: number) => {
        const t = 1000 + j * 17,
          a = 13 + (j % 17)
        return [
          x - (x >= t ? a : 0),
          Math.min(x, t) + a,
          x - Math.floor(Math.max(0, x - t) / 2),
          x + (x < t ? a : 0),
          x - Math.floor(x / t) * a,
        ][j % 5]
      }
      let matched = false
      for (let x = 1000 + fault * 17 - 100; x <= 1000 + fault * 17 + 400; x++) {
        let y = x
        for (let j = start; j < fault; j++) y = run(j, y)
        const t = 1000 + fault * 17,
          a = 13 + (fault % 17)
        let z = [
          y - (y > t ? a : 0),
          Math.min(y + a, t),
          y - Math.floor((Math.max(0, y - t) + 1) / 2),
          y + (y <= t ? a : 0),
          y - Math.ceil(y / t) * a,
        ][fault % 5]
        y = run(fault, y)
        for (let j = fault + 1; j <= i; j++) {
          y = run(j, y)
          z = run(j, z)
        }
        if (y === z) continue
        const id = 'P' + (index * 2 + 1 + (index % 2))
        data.inputs['P' + (index * 2 + 2 - (index % 2))] = { module: name, args: [0] }
        data.inputs[id] = { module: name, args: [x] }
        if (groups === 4 || bad)
          data.answers[id] = {
            file: 'rate_' + String(fault + 1).padStart(3, '0') + '.py',
            lines: [fault % groups ? 7 : 6],
            expected: y,
            actual: z,
          }
        matched = true
        break
      }
      if (!matched) throw Error('Unreachable pricing boundary at ' + fault)
    }
  }
  data.contract = rows.join('\n')
  return data
}

function ledger(): Cases {
  const data: Cases = {
    before: {},
    after: {},
    contract: 'Return the change to the ledger balance in cents. Flags use 1 for true and 0 for false.',
    inputs: {},
    answers: {},
  }
  const rules: [string, string, string, string, number[], number[], number, number][] = [
    [
      'retry',
      'amount, applied, acknowledged',
      'A retry credits only if the operation was never applied, even after a lost acknowledgement.',
      'not applied',
      [250, 1, 0],
      [100, 0, 0],
      0,
      250,
    ],
    [
      'race',
      'amount, seen_version, live_version',
      'A concurrent update invalidates the observed version. Credit only on an exact version match.',
      'seen_version == live_version',
      [420, 2, 3],
      [420, 3, 3],
      0,
      420,
    ],
    [
      'transfer',
      'amount, debit_ok, credit_ok',
      'A transfer is atomic. Debit the source only if both writes succeed.',
      'debit_ok and credit_ok',
      [350, 1, 0],
      [300, 1, 1],
      0,
      -350,
    ],
    [
      'expiry',
      'amount, now, deadline',
      'A reservation is valid strictly before its deadline.',
      'now < deadline',
      [600, 10, 10],
      [600, 9, 10],
      0,
      600,
    ],
    [
      'replay',
      'amount, event_seq, last_seq',
      'Credit only the immediate successor. Ignore duplicates and hold gaps.',
      'event_seq == last_seq + 1',
      [150, 8, 6],
      [120, 7, 6],
      0,
      150,
    ],
    [
      'cancel',
      'amount, cancelled, scheduled',
      'A scheduled operation cancelled before dispatch must never credit.',
      'scheduled and not cancelled',
      [800, 1, 1],
      [800, 0, 1],
      0,
      800,
    ],
  ]
  const faults = [
    'not acknowledged',
    'seen_version <= live_version',
    'debit_ok',
    'now <= deadline',
    'event_seq > last_seq',
    'scheduled',
  ]
  for (const [i, [name, params, rule, expression, example, control, expected, actual]] of rules.entries()) {
    const file = name + '.py'
    const code = (condition: string) =>
      'def quote(' +
      params +
      '):\n    if ' +
      condition +
      ':\n        return ' +
      (name === 'transfer' ? '-' : '') +
      'amount\n    return 0\n'
    data.before[file] = code(expression)
    data.after[file] = code(faults[i])
    data.contract += '\n' + name + '(' + params + '): ' + rule
    const id = 'L' + (i * 2 + 1 + (i % 2))
    data.inputs[id] = { module: name, args: example }
    data.inputs['L' + (i * 2 + 2 - (i % 2))] = { module: name, args: control }
    data.answers[id] = { file, lines: [2], expected, actual }
  }
  return data
}
export function generate(id: Exclude<Scenario, 'shipping' | 'pr'>) {
  return id === 'business' || id === 'agentic'
    ? ledger()
    : discounts({ small: 5, medium: 30, large: 104 }[id])
}

// Only built-in synthetic modules ever enter this runner. The model can select
// a case ID, never a command, path, source string or interpreter argument.
export function executeCases(
  data: Cases,
  which: 'before' | 'after',
  ids = Object.keys(data.inputs),
): Record<string, number> {
  const dir = mkdtempSync(join(tmpdir(), 'stackato-cases-'))
  try {
    for (const [name, code] of Object.entries(data[which])) writeFileSync(join(dir, name), code)
    const input = Object.fromEntries(ids.map((id) => [id, data.inputs[id]]))
    return JSON.parse(
      execFileSync(
        '/usr/bin/python3',
        [
          '-IBS',
          '-c',
          `import sys,json,importlib
sys.path.append('.')
print(json.dumps({k: importlib.import_module(v['module']).quote(*v['args']) for k,v in json.load(sys.stdin).items()}))`,
        ],
        { cwd: dir, env: {}, input: JSON.stringify(input), encoding: 'utf8', timeout: 2500 },
      ),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
