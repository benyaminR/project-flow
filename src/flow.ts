// Flow loader: parses one flow file into a typed flow model, or a list of flow errors.
import { readFileSync } from 'node:fs'
import { basename, dirname, extname } from 'node:path'
import { parse } from 'yaml'
import { references } from './template.ts'

export interface ShellNode { id: string, shell: string, env?: Record<string, string>, when?: string, continue_on_error?: boolean, timeout?: string }

export type FlowNode = ShellNode

export type InputType = 'string' | 'number' | 'boolean'
export type InputValue = string | number | boolean

export interface Input { name: string, type: InputType, default?: InputValue, description?: string }

export interface Flow {
  name: string
  path: string
  dir: string
  source: string
  base?: string
  runBranch?: string
  inputs: Input[]
  defaults: { timeout?: string }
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

/** Template roots that aren't nodes. */
const RESERVED_IDS = ['inputs', 'run', 'item', 'last_failure']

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
  }

  const inputs = checkInputs(doc.inputs, errors)
  if (doc.defaults !== undefined) {
    if (!isMap(doc.defaults)) errors.push('"defaults" must be a map')
    else {
      for (const key of Object.keys(doc.defaults)) if (key !== 'timeout') errors.push(`"defaults": unknown key "${key}"`)
      checkDuration(doc.defaults.timeout, '"defaults"', errors)
    }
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
      if (RESERVED_IDS.includes(node.id)) errors.push(`${label}: id "${node.id}" is reserved`)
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
    if (node.continue_on_error !== undefined && typeof node.continue_on_error !== 'boolean') {
      errors.push(`${label}: continue_on_error must be true or false`)
    }
    checkDuration(node.timeout, label, errors)
    if (node.when !== undefined && typeof node.when !== 'string') errors.push(`${label}: when must be a string`)
    if (node.env !== undefined && (!isMap(node.env) || !Object.values(node.env).every((v) => typeof v === 'string'))) {
      errors.push(`${label}: env must be a map of strings`)
    }
  }

  checkList(doc.handlers, 'handlers')
  if (doc.nodes === undefined) errors.push('missing "nodes"')
  checkList(doc.nodes, 'nodes')

  if (!errors.length) checkReferences(doc, inputs, seen, errors)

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
      inputs,
      defaults: (doc.defaults ?? {}) as { timeout?: string },
      nodes: doc.nodes as FlowNode[],
    },
  }
}

const INPUT_TYPES = ['string', 'number', 'boolean']
const INPUT_KEYS = ['type', 'default', 'description']
/** The CLI's own flags on `start`; an input can't take their names, or a flag would be ambiguous. */
const CLI_FLAGS = ['dry-run', 'plain', 'help']

function checkInputs(raw: unknown, errors: string[]): Input[] {
  if (raw === undefined) return []
  if (!isMap(raw)) { errors.push('"inputs" must be a map'); return [] }
  const inputs: Input[] = []
  for (const [name, spec] of Object.entries(raw)) {
    const label = `input "${name}"`
    if (!isMap(spec)) { errors.push(`${label}: must be a map`); continue }
    if (CLI_FLAGS.includes(name)) errors.push(`${label}: collides with the CLI flag --${name}`)
    for (const key of Object.keys(spec)) if (!INPUT_KEYS.includes(key)) errors.push(`${label}: unknown key "${key}"`)
    if (typeof spec.type !== 'string' || !INPUT_TYPES.includes(spec.type)) {
      errors.push(`${label}: type must be one of ${INPUT_TYPES.join(', ')}`)
      continue
    }
    if (spec.default !== undefined && typeof spec.default !== spec.type) errors.push(`${label}: default must be a ${spec.type}`)
    if (spec.description !== undefined && typeof spec.description !== 'string') errors.push(`${label}: description must be a string`)
    inputs.push({ name, type: spec.type as InputType, default: spec.default as InputValue | undefined, description: spec.description as string | undefined })
  }
  return inputs
}

const RUN_FIELDS = ['id', 'branch', 'base', 'last_green', 'worktree']
const NODE_FIELDS = ['output', 'status']

/** Every template must refer to something that exists by the time it renders. */
function checkReferences(doc: Raw, inputs: Input[], ids: Set<string>, errors: string[]): void {
  const inputNames = new Set(inputs.map((i) => i.name))
  const check = (text: unknown, label: string, runFields: string[], earlier: Set<string>): void => {
    if (typeof text !== 'string') return
    for (const path of references(text)) {
      const [root, field, ...rest] = path
      const ref = `${label}: {{${path.join('.')}}}`
      if (root === 'inputs') {
        if (field === undefined) errors.push(`${ref}: name an input, as in {{inputs.<name>}}`)
        else if (!inputNames.has(field)) errors.push(`${ref}: no input "${field}"`)
        else if (rest.length) errors.push(`${ref}: an input has no fields`)
      } else if (root === 'run') {
        if (field === undefined) errors.push(`${ref}: name a field of run, one of ${RUN_FIELDS.join(', ')}`)
        else if (!RUN_FIELDS.includes(field)) errors.push(`${ref}: run has no "${field}"`)
        else if (!runFields.includes(field)) errors.push(`${ref}: run has no "${field}" yet`)
        else if (rest.length) errors.push(`${ref}: run.${field} has no fields`)
      } else if (earlier.has(root)) {
        if (field === undefined || !NODE_FIELDS.includes(field)) errors.push(`${ref}: a node has only "output" and "status"`)
        // Only an output can be a JSON document to walk into.
        else if (field === 'status' && rest.length) errors.push(`${ref}: a node's status has no fields`)
      } else if (ids.has(root)) {
        errors.push(`${ref} refers to "${root}", which can't have run yet`)
      } else {
        errors.push(`${ref} refers to nothing named "${root}"`)
      }
    }
  }
  check(doc.base, '"base"', ['id'], new Set())
  check(doc.run_branch, '"run_branch"', ['id', 'base'], new Set())
  const earlier = new Set<string>()
  for (const node of doc.nodes as Raw[]) {
    const label = `node "${node.id}"`
    check(node.when, label, RUN_FIELDS, earlier)
    check(node.shell, label, RUN_FIELDS, earlier)
    for (const value of Object.values((node.env ?? {}) as Raw)) check(value, label, RUN_FIELDS, earlier)
    earlier.add(node.id as string)
  }
}

const DURATION = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/

/** A duration like `45m`, `90s` or `1h30m`, in milliseconds; null if it isn't one. */
export function parseDuration(text: string): number | null {
  const m = DURATION.exec(text)
  if (!m || text === '') return null
  const [h, min, s] = m.slice(1).map((v) => Number(v ?? 0))
  return ((h * 60 + min) * 60 + s) * 1000
}

function checkDuration(value: unknown, label: string, errors: string[]): void {
  if (value === undefined) return
  if (typeof value !== 'string' || parseDuration(value) === null) {
    errors.push(`${label}: timeout must be a duration like 45m, got "${value}"`)
  }
}
