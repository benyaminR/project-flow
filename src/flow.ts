// Flow loader: parses one flow file into a typed flow model, or a list of flow errors.
import { readFileSync } from 'node:fs'
import { basename, dirname, extname } from 'node:path'
import { parse } from 'yaml'

export interface ShellNode { id: string, shell: string }

export interface GateNode { id: string, gate: string }

export type FlowNode = ShellNode | GateNode

export interface Check { id: string, run: string, cwd?: string, retry_on?: string, timeout?: string }

/** A group runs its children together (`parallel`) or in order (`checks`). */
export type CheckGroup = { id: string, parallel: CheckOrGroup[] } | { id: string, checks: CheckOrGroup[] }

export type CheckOrGroup = Check | CheckGroup

export interface Gate { retry_on?: string, timeout?: string, checks: CheckOrGroup[] }

const DURATION = /^(\d+)(s|m|h)$/
const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000 }

/** A duration like `30s`, `45m` or `2h`, in milliseconds; null if it isn't one. */
export function parseDuration(text: string): number | null {
  const m = DURATION.exec(text)
  return m ? Number(m[1]) * UNIT_MS[m[2]] : null
}

export interface Flow {
  name: string
  path: string
  dir: string
  source: string
  base?: string
  runBranch?: string
  gates: Record<string, Gate>
  nodes: FlowNode[]
}

export type LoadResult = { ok: true, flow: Flow } | { ok: false, errors: string[] }

const TOP_LEVEL_KEYS = ['inputs', 'base', 'run_branch', 'gates', 'handlers', 'defaults', 'nodes']
const PAYLOAD_KEYS = ['agent', 'shell', 'gate', 'merge']
const COMMON_KEYS = ['id', 'when', 'retry_from', 'on_failure', 'continue_on_error', 'timeout', 'max_runs']
const NODE_KEYS: Record<string, string[]> = {
  agent: [...COMMON_KEYS, 'agent', 'env'],
  shell: [...COMMON_KEYS, 'shell', 'env', 'dry_run'],
  gate: [...COMMON_KEYS, 'gate'],
  merge: [...COMMON_KEYS, 'merge'],
}
const GATE_KEYS = ['changed_only', 'retry_on', 'timeout', 'checks']
const CHECK_KEYS = ['id', 'run', 'cwd', 'paths', 'retry_on', 'timeout']
const GROUP_KEYS = ['id', 'paths', 'parallel', 'checks']
/** A check id names its log file, so it must be a plain file name. */
const CHECK_ID = /^(?!\.\.?$)[\w.-]+$/
const BLOCK_KEYS = [...COMMON_KEYS, 'nodes', 'for_each', 'concurrency', 'item_branch', 'catch_up', 'catch_up_on_failure', 'lock']
/** Node types this build can run; the others are valid schema but refused for now. */
const SUPPORTED = ['shell', 'gate']

type Raw = Record<string, unknown>

const isMap = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)

export function loadFlow(path: string): LoadResult {
  const source = readFileSync(path, 'utf8')
  let doc: unknown
  try {
    doc = parse(source)
  } catch (err) {
    return { ok: false, errors: [`not valid YAML: ${(err as Error).message}`] }
  }
  if (!isMap(doc)) return { ok: false, errors: ['a flow must be a YAML map'] }

  const errors: string[] = []
  for (const key of Object.keys(doc)) {
    if (!TOP_LEVEL_KEYS.includes(key) && !key.startsWith('x-')) errors.push(`unknown key "${key}"`)
  }
  for (const key of ['base', 'run_branch']) {
    if (doc[key] !== undefined && typeof doc[key] !== 'string') errors.push(`"${key}" must be a string`)
    else if (typeof doc[key] === 'string' && doc[key].includes('{{')) errors.push(`"${key}": templates are not supported yet`)
  }

  const seen = new Set<string>()
  const checkList = (list: unknown, where: string): void => {
    if (list === undefined) return
    if (!Array.isArray(list)) { errors.push(`"${where}" must be a list`); return }
    list.forEach((node, i) => checkNode(node, `${where === 'nodes' ? 'node' : where} ${i + 1}`))
  }
  const checkNode = (node: unknown, position: string): void => {
    if (!isMap(node)) { errors.push(`${position}: must be a map`); return }
    let label = position
    if (node.id === undefined) errors.push(`${position}: missing id`)
    else if (typeof node.id !== 'string' || node.id === '') errors.push(`${position}: id must be a non-empty string`)
    else {
      label = `node "${node.id}"`
      if (seen.has(node.id)) errors.push(`duplicate id "${node.id}"`)
      seen.add(node.id)
    }
    if ('nodes' in node) {
      for (const key of Object.keys(node)) if (!BLOCK_KEYS.includes(key)) errors.push(`${label}: unknown key "${key}"`)
      errors.push(`${label}: blocks (for_each, lock) are not supported yet`)
      checkList(node.nodes, `${label} nodes`)
      return
    }
    const payloads = PAYLOAD_KEYS.filter((k) => k in node)
    if (payloads.length !== 1) {
      errors.push(`${label}: needs exactly one of ${PAYLOAD_KEYS.join(', ')}${payloads.length ? ` (has ${payloads.join(', ')})` : ''}`)
      return
    }
    const type = payloads[0]
    for (const key of Object.keys(node)) if (!NODE_KEYS[type].includes(key)) errors.push(`${label}: unknown key "${key}"`)
    if (!SUPPORTED.includes(type)) errors.push(`${label}: ${type} nodes are not supported yet`)
    if (type === 'shell' && typeof node.shell !== 'string') errors.push(`${label}: shell must be a string`)
    if (type === 'gate') {
      if (typeof node.gate !== 'string') errors.push(`${label}: gate must be a gate name`)
      else if (!isMap(doc.gates) || !Object.hasOwn(doc.gates, node.gate)) errors.push(`${label}: no gate named "${node.gate}"`)
    }
  }

  /** The fields a gate and a check share: retry_on and timeout, as defaults or overrides. */
  const checkRetryAndTimeout = (map: Raw, label: string): void => {
    if (map.retry_on !== undefined) {
      try {
        if (typeof map.retry_on !== 'string') throw new Error('not a string')
        new RegExp(map.retry_on)
      } catch {
        errors.push(`${label}: retry_on is not a valid regex`)
      }
    }
    if (map.timeout !== undefined && (typeof map.timeout !== 'string' || parseDuration(map.timeout) === null)) {
      errors.push(`${label}: timeout must be a duration like 30s, 45m or 2h`)
    }
  }
  const checkGate = (name: string, gate: unknown): void => {
    if (!isMap(gate)) { errors.push(`gate "${name}": must be a map`); return }
    const ids = new Set<string>()
    const checkChecks = (list: unknown, where: string): void => {
      if (!Array.isArray(list)) { errors.push(`${where} must be a list`); return }
      list.forEach((entry: unknown, i) => {
        let label = `gate "${name}": check ${i + 1}`
        if (!isMap(entry)) { errors.push(`${label}: must be a map`); return }
        if (entry.id === undefined) errors.push(`${label}: missing id`)
        else if (typeof entry.id !== 'string' || entry.id === '') errors.push(`${label}: id must be a non-empty string`)
        else if (!CHECK_ID.test(entry.id)) errors.push(`${label}: id "${entry.id}" may only use letters, digits, ., _ and - (it names the check's log file)`)
        else {
          label = `gate "${name}": check "${entry.id}"`
          if (ids.has(entry.id)) errors.push(`gate "${name}": duplicate check id "${entry.id}"`)
          ids.add(entry.id)
        }
        const shapes = ['run', 'parallel', 'checks'].filter((k) => k in entry)
        if (shapes.length !== 1) {
          errors.push(`${label}: needs run, parallel or checks${shapes.length ? ` (has ${shapes.join(', ')})` : ''}`)
          return
        }
        const allowed = shapes[0] === 'run' ? CHECK_KEYS : GROUP_KEYS
        for (const key of Object.keys(entry)) if (!allowed.includes(key)) errors.push(`${label}: unknown key "${key}"`)
        if ('paths' in entry) errors.push(`${label}: paths is not supported yet`)
        if (shapes[0] === 'run') {
          for (const key of ['run', 'cwd']) {
            if (entry[key] !== undefined && typeof entry[key] !== 'string') errors.push(`${label}: ${key} must be a string`)
          }
          checkRetryAndTimeout(entry, label)
        }
        if (shapes[0] !== 'run') checkChecks(entry[shapes[0]], `${label}: ${shapes[0]}`)
      })
    }
    for (const key of Object.keys(gate)) if (!GATE_KEYS.includes(key)) errors.push(`gate "${name}": unknown key "${key}"`)
    if ('changed_only' in gate) errors.push(`gate "${name}": changed_only is not supported yet`)
    checkRetryAndTimeout(gate, `gate "${name}"`)
    checkChecks(gate.checks, `gate "${name}": checks`)
  }

  if (doc.gates !== undefined && !isMap(doc.gates)) errors.push('"gates" must be a map of named gates')
  if (isMap(doc.gates)) for (const [name, gate] of Object.entries(doc.gates)) checkGate(name, gate)
  checkList(doc.handlers, 'handlers')
  if (doc.nodes === undefined) errors.push('missing "nodes"')
  checkList(doc.nodes, 'nodes')

  if (errors.length) return { ok: false, errors }
  return {
    ok: true,
    flow: {
      name: basename(path, extname(path)),
      path,
      dir: dirname(path),
      source,
      base: doc.base as string | undefined,
      runBranch: doc.run_branch as string | undefined,
      gates: (doc.gates ?? {}) as Record<string, Gate>,
      nodes: doc.nodes as FlowNode[],
    },
  }
}
