// Flow loader: parses one flow file into a typed flow model, or a list of flow errors.
import { readFileSync } from 'node:fs'
import { basename, dirname, extname } from 'node:path'
import { parse } from 'yaml'

export interface ShellNode { id: string, shell: string, timeout?: string }

export type FlowNode = ShellNode

export interface Flow {
  name: string
  path: string
  dir: string
  source: string
  base?: string
  runBranch?: string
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
const BLOCK_KEYS = [...COMMON_KEYS, 'nodes', 'for_each', 'concurrency', 'item_branch', 'catch_up', 'catch_up_on_failure', 'lock']
/** Node types this build can run; the others are valid schema but refused for now. */
const SUPPORTED = ['shell']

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
    if (node.timeout !== undefined && parseDuration(node.timeout) === null) errors.push(`${label}: timeout "${node.timeout}" is not a duration like 90s, 45m or 2h`)
  }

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
      nodes: doc.nodes as FlowNode[],
    },
  }
}

const DURATION_UNITS: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }

/** A duration like `90s`, `45m` or `2h`, in milliseconds; null if it isn't one. */
export function parseDuration(value: unknown): number | null {
  const m = typeof value === 'string' ? /^(\d+)(ms|s|m|h)$/.exec(value) : null
  return m ? Number(m[1]) * DURATION_UNITS[m[2]] : null
}
