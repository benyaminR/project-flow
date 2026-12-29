// Flow loader: parses one flow file into a typed flow model, or a list of flow errors.
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, extname, resolve } from 'node:path'
import { parse } from 'yaml'
import type { BlockedCommands } from './blocked-commands.ts'
import { readReferences } from './template.ts'

/** What every node and block may set: when it runs, and what happens when it fails. */
export interface NodeCommon {
  id: string
  /** A readable name the app shows instead of the id. */
  label?: string
  /** What the node does, in a sentence or two, for the app's sidebar. */
  description?: string
  /** Where in the flow this node begins a phase, such as "Build": it and the nodes after it, up to the next phase. */
  phase?: string
  /** Which of several ways through the flow this top-level node is on: the app draws nodes in a row with a path side by side, one lane per path. */
  path?: string
  /** Top-level nodes in a row with the same name here run at the same time. */
  together?: string
  when?: string
  /** Its own failure doesn't stop what comes after it. A for-each before it that failed still does. */
  continue_on_error?: boolean
  timeout?: string
  /** An earlier node of the same body that a failure sends the work back to. */
  retry_from?: string
  /** Handlers to run, in the caller's context, when this node fails. */
  on_failure?: string[]
  /** As a retry target: how many times it may run per item (default 1). */
  max_runs?: number
  /** Inside a for-each: the lock this node holds while it runs, one item at a time. */
  lock?: string
  /** What kind of result its output is, so that the app picks the screen for it: a `test-report` is shown as the tester's. */
  result?: 'test-report'
}

/** A node whose sessions are Claude's: what they may not run, on top of the flow's `defaults` or less of it. */
export interface CommandLimits {
  /** Refused to this node's sessions too. */
  blocked_commands?: BlockedCommands[]
  /** The ids of the flow's blocked commands that this node's sessions need, and may run. */
  allowed_commands?: string[]
}

/** `dry_run: run`: a read-only shell (discovery, a precheck) that a dry run runs for real. */
export interface ShellNode extends NodeCommon { shell: string, env?: Record<string, string>, dry_run?: 'run' }

export interface GateNode extends NodeCommon { gate: string }

/** `agent` is the prompt as written: inline, or a `.md` path (one word) relative to the flow file. `prompt` is the template to render. */
export interface AgentNode extends NodeCommon, CommandLimits {
  agent: string, prompt: string, env?: Record<string, string>
  /** The session ends its turn with a list of questions, which becomes the node's output once it reads. */
  writes_questions?: boolean
  /** The agent may ask rounds of questions while it works; each round's answers go to its own session. */
  can_ask?: boolean
}

/** Merges the item branch into the run branch, in the run worktree. */
export interface MergeNode extends NodeCommon { merge: Record<string, never> }

/** One option of a question fixed in the flow. */
export interface AskOption { label: string, explanation?: string }

/** A question fixed in the flow; `show` lists files in the caller's worktree, or links, for the user to look at. */
export interface AskQuestion {
  question: string, title?: string, options?: AskOption[], recommended?: string | string[], why?: string, pick_several?: boolean, show?: string[]
}

/**
 * Asks the user: one question fixed in the flow, or a list of questions an earlier agent wrote, as one
 * template naming its output. With `retry_from` it is an approval: a No sends the user's comment back.
 */
export interface AskNode extends NodeCommon {
  ask: AskQuestion | string
  /**
   * What kind of questions it asks, so that the app picks the screen for them: `gaps` are decided one at a
   * time; `changes` is the merge approval of the changes made for the gaps of the ask its `gaps` names;
   * `plan` approves the plan its `plan` file holds, to start the build now or later.
   */
  kind?: 'gaps' | 'changes' | 'plan'
  /** For `kind: plan`: the JSON file with the plan, `{ summary, issues: [{ id, number?, title, body, depends_on }] }`. */
  plan?: string
  /** Its gaps are the run branch's PR checklist: each decision is written to it right away, and never read back. */
  pr_checklist?: boolean
  /** For `kind: changes`: the earlier top-level ask of gaps whose decisions the changes made. */
  gaps?: string
  /**
   * For `kind: changes`: Merge merges the run branch's pull request. It takes in what was pushed to the PR's
   * branch, brings in the latest base, runs this gate again, pushes and calls `gh pr merge`.
   */
  pr_merge?: string
}

/**
 * The tester: walks the approved test paths in the real app on an iOS simulator, on video, and only
 * reports. Inside a for-each it tests the item's branch, one item at a time. `test` is the prompt of each
 * test path's session and `start_app` that of the session that reads the test setup, each inline or a `.md`
 * path; `prompt` and `startPrompt` are the templates to render.
 */
export interface TestNode extends NodeCommon, CommandLimits {
  test: string, prompt: string, start_app: string, startPrompt: string
  /** The JSON file with the approved test paths: `{ test_paths: [...], no_test_paths? }`. */
  test_paths: string
  /** The design file, `{ screens: [{ id, title, file }] }`, that the screens are compared with. */
  design?: string
  /** How many test paths are walked at the same time, 1 to `MAX_LANES` (default `DEFAULT_LANES`), or a template naming a number input. */
  lanes?: number | string
}

export const MAX_LANES = 5
export const DEFAULT_LANES = 3

export type FlowNode = ShellNode | GateNode | AgentNode | MergeNode | AskNode | TestNode

/** Inside a for-each: a run of nodes one item at a time goes through, holding the named lock. */
export interface LockBlock { id: string, label?: string, description?: string, lock: string, nodes: FlowNode[] }

/** Runs its body once per item of an earlier node's JSON list, items in parallel where their dependencies allow. */
export interface ForEachBlock extends NodeCommon {
  for_each: string
  concurrency?: number
  item_branch?: string
  /** Merge the last green commit into the item branch before its retry target runs again. */
  catch_up?: boolean
  /** Handlers to run, in the item's worktree, when a catch-up merge conflicts. */
  catch_up_on_failure?: string[]
  /** Read the list again after each item, by running the node that made it once more: work added while it runs is picked up. */
  reread?: boolean
  /**
   * With `reread`: a cheap command that prints a version of the list, such as a hash, run in the run's worktree
   * by the helper while the run waits for the user: the run is continued, and its list read again, only when it changed.
   */
  list_version?: string
  nodes: (FlowNode | LockBlock)[]
}

export type TopLevelNode = FlowNode | ForEachBlock

export interface Check { id: string, run: string, cwd?: string, paths?: string[], retry_on?: string, timeout?: string }

/** A group runs its children together (`parallel`) or in order (`checks`). */
export type CheckGroup = { id: string, paths?: string[], parallel: CheckOrGroup[] } | { id: string, paths?: string[], checks: CheckOrGroup[] }

export type CheckOrGroup = Check | CheckGroup

export interface Gate {
  changed_only?: boolean, retry_on?: string, timeout?: string, checks: CheckOrGroup[]
  /** A JSON file in the repo, `{ "checks": [...] }`: where the repo has it, its checks run instead of these. */
  checks_file?: string
}

/** `files`: files and links, one per line; a value of it is text. */
export type InputType = 'string' | 'number' | 'boolean' | 'files'
export type InputValue = string | number | boolean

export interface Input { name: string, type: InputType, default?: InputValue, description?: string }

/** What holds for every node: a `timeout` where it has none of its own, and what agent sessions may not run or write. */
export interface Defaults {
  timeout?: string
  blocked_commands?: BlockedCommands[]
  /** Files that no agent session may change; the flow's own shells may. */
  locked_files?: string[]
}

export interface Flow {
  name: string
  path: string
  dir: string
  source: string
  base?: string
  runBranch?: string
  gates: Record<string, Gate>
  inputs: Input[]
  defaults: Defaults
  nodes: TopLevelNode[]
  /** Nodes that run only when an on_failure names them. */
  handlers: FlowNode[]
}

export type LoadResult = { ok: true, flow: Flow } | { ok: false, errors: string[] }

const TOP_LEVEL_KEYS = ['inputs', 'base', 'run_branch', 'gates', 'handlers', 'defaults', 'nodes']
const DEFAULTS_KEYS = ['timeout', 'blocked_commands', 'locked_files']
const PAYLOAD_KEYS = ['agent', 'shell', 'gate', 'merge', 'ask', 'test']
/** What the app shows of a node, and where it draws it. */
const SHOWN_KEYS = ['id', 'label', 'description', 'phase', 'path']
const COMMON_KEYS = [...SHOWN_KEYS, 'when', 'retry_from', 'on_failure', 'continue_on_error', 'timeout', 'max_runs']
const NODE_KEYS: Record<string, string[]> = {
  agent: [...COMMON_KEYS, 'together', 'lock', 'agent', 'env', 'writes_questions', 'can_ask', 'result', 'blocked_commands', 'allowed_commands'],
  shell: [...COMMON_KEYS, 'together', 'lock', 'shell', 'env', 'dry_run', 'result'],
  gate: [...COMMON_KEYS, 'together', 'lock', 'gate'],
  merge: [...COMMON_KEYS, 'lock', 'merge'],
  ask: [...SHOWN_KEYS, 'when', 'retry_from', 'ask', 'kind', 'pr_checklist', 'gaps', 'pr_merge', 'plan'],
  test: [...SHOWN_KEYS, 'together', 'when', 'continue_on_error', 'timeout', 'test', 'start_app', 'test_paths', 'design', 'lanes', 'result', 'blocked_commands', 'allowed_commands'],
}
const BLOCKED_COMMANDS_KEYS = ['id', 'commands', 'instead', 'unless_files', 'never']
const ASK_KEYS = ['question', 'title', 'options', 'recommended', 'why', 'pick_several', 'show']
/**
 * A lock block only groups nodes under one lock: `when`, `retry_from`, `on_failure`,
 * `continue_on_error` and `timeout` go on its nodes. No block takes `retry_from`, which names a node.
 */
const LOCK_BLOCK_KEYS = ['id', 'label', 'description', 'lock', 'nodes']
const GATE_KEYS = ['changed_only', 'retry_on', 'timeout', 'checks', 'checks_file']
const CHECK_KEYS = ['id', 'run', 'cwd', 'paths', 'retry_on', 'timeout']
const GROUP_KEYS = ['id', 'paths', 'parallel', 'checks']
/** A check id names its log file, so it must be a plain file name. */
const CHECK_ID_PATTERN = /^(?!\.\.?$)[\w.-]+$/
const BLOCK_KEYS = [...COMMON_KEYS, 'nodes', 'for_each', 'concurrency', 'item_branch', 'catch_up', 'catch_up_on_failure', 'reread', 'list_version', 'lock']

/** Template roots that aren't nodes. */
const RESERVED_IDS = ['inputs', 'flow', 'run', 'item', 'last_failure']

type Raw = Record<string, unknown>

const isMap = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A body with each lock block followed by its own nodes, in the order they run. */
export function flattenLockBlocks<T>(nodes: T[]): T[] {
  return nodes.flatMap((n) => isMap(n) && 'lock' in n && Array.isArray(n.nodes) ? [n, ...n.nodes as T[]] : [n])
}

/** One node of a for-each's body as it runs, with the locked section it belongs to, if any. */
export interface Section {
  node: FlowNode
  /** The id of the node with `lock:`, or of the lock block, that holds the lock; undefined outside a lock. */
  sectionId?: string
  lock?: string
  /** Whether the section is a lock block, whose nodes run in the run worktree. */
  isBlock: boolean
}

/** A for-each's body as the nodes it runs, in order, each lock block opened into its own nodes. */
export function listSections(body: (FlowNode | LockBlock)[]): Section[] {
  return body.flatMap((node): Section[] => 'nodes' in node
    ? node.nodes.map((inner) => ({ node: inner, sectionId: node.id, lock: node.lock, isBlock: true }))
    : [{ node, sectionId: node.lock === undefined ? undefined : node.id, lock: node.lock, isBlock: false }])
}

export function loadFlow(path: string): LoadResult {
  return parseFlow(readFileSync(path, 'utf8'), path)
}

/**
 * Parses a flow file's source. `path` is where it lives, for its name and its prompt files.
 * Without `isPromptFileRead`, an agent's `.md` prompt file is not read: a prompt is then as written.
 */
export function parseFlow(source: string, path: string, { isPromptFileRead = true } = {}): LoadResult {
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
      for (const key of Object.keys(doc.defaults)) if (!DEFAULTS_KEYS.includes(key)) errors.push(`"defaults": unknown key "${key}"`)
      checkDuration(doc.defaults.timeout, '"defaults"', errors)
      checkBlockedCommands(doc.defaults.blocked_commands, '"defaults"', errors)
      const files = doc.defaults.locked_files
      if (files !== undefined && (!Array.isArray(files) || !files.every((file) => typeof file === 'string' && /^(\/|\{\{\s*run\.home\s*\}\}\/)/.test(file)))) {
        errors.push('"defaults": locked_files must be a list of full paths, such as "{{run.home}}/plan.json"')
      }
    }
  }

  const blocked = isMap(doc.defaults) && Array.isArray(doc.defaults.blocked_commands) ? doc.defaults.blocked_commands.filter(isMap) : []
  /** What a node's sessions are refused beyond the flow's own list, and what of that list they may run. */
  const checkCommandLimits = (node: Raw, label: string): void => {
    checkBlockedCommands(node.blocked_commands, label, errors, blocked.map((entry) => entry.id))
    if (node.allowed_commands === undefined) return
    if (!Array.isArray(node.allowed_commands)) { errors.push(`${label}: allowed_commands must be a list of ids from the flow's blocked_commands`); return }
    for (const id of node.allowed_commands) {
      const entry = blocked.find((entry) => entry.id === id)
      if (entry === undefined) errors.push(`${label}: allowed_commands names no blocked commands "${String(id)}"`)
      else if (entry.never === true) errors.push(`${label}: allowed_commands: "${String(id)}" is never allowed`)
    }
  }

  const seen = new Set<string>()
  const checkList = (list: unknown, where: string, isInForEach = false, isInLock = false): void => {
    if (list === undefined) return
    if (!Array.isArray(list)) { errors.push(`"${where}" must be a list`); return }
    list.forEach((node, i) => checkNodeShape(node, `${where === 'nodes' ? 'node' : where} ${i + 1}`, isInForEach, isInLock))
    // A lock block's nodes are checked with the body around them, which they can send work back into.
    if (isInLock) return
    if (where !== 'handlers') checkRetryFrom(flattenLockBlocks(list))
    else for (const node of list.filter(isMap)) checkHandler(node)
  }
  /** A handler is one ordinary node that runs where it is called from; it never sends work anywhere itself. */
  const checkHandler = (node: Raw): void => {
    const label = `node "${String(node.id)}"`
    if ('nodes' in node) errors.push(`${label}: a handler can't be a block`)
    if ('ask' in node) errors.push(`${label}: a handler can't ask`)
    if ('test' in node) errors.push(`${label}: a handler can't be a test node`)
    for (const key of ['retry_from', 'on_failure', 'lock']) if (key in node) errors.push(`${label}: a handler can't have ${key}`)
  }
  /** A retry_from sends work back to an earlier node of the same body, to run on from there in the same worktree. */
  const checkRetryFrom = (list: unknown[]): void => {
    const earlier = new Set<unknown>()
    const blocks = new Set<unknown>()
    for (const node of list) {
      if (!isMap(node)) continue
      const [label, target] = [`node "${String(node.id)}"`, String(node.retry_from)]
      if (node.retry_from !== undefined) {
        if ('nodes' in node) errors.push(`${label}: a block can't have retry_from`)
        else if (blocks.has(node.retry_from)) errors.push(`${label}: retry_from "${target}" names a block; it must name a node`)
        else if (!earlier.has(node.retry_from)) errors.push(`${label}: retry_from "${target}" must name an earlier node in the same body`)
      }
      earlier.add(node.id)
      if ('nodes' in node) blocks.add(node.id)
    }
  }
  const handlerIds = new Set(Array.isArray(doc.handlers) ? doc.handlers.filter(isMap).map((h) => h.id) : [])
  /** on_failure names handlers by id. */
  const checkOnFailure = (node: Raw, label: string): void => {
    if (node.on_failure === undefined) return
    if (!Array.isArray(node.on_failure)) { errors.push(`${label}: on_failure must be a list of handler ids`); return }
    for (const id of node.on_failure) {
      if (!handlerIds.has(id)) errors.push(`${label}: on_failure names no handler "${String(id)}"`)
    }
  }
  const checkMaxRuns = (node: Raw, label: string): void => {
    if (node.max_runs !== undefined && !(Number.isInteger(node.max_runs) && (node.max_runs as number) > 0)) {
      errors.push(`${label}: max_runs must be a whole number above 0`)
    }
  }
  const checkNodeShape = (node: unknown, position: string, isInForEach: boolean, isInLock = false): void => {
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
    for (const key of ['label', 'description', 'phase', 'path', 'together']) {
      if (node[key] !== undefined && (typeof node[key] !== 'string' || node[key].trim() === '')) errors.push(`${label}: ${key} must be a non-empty string`)
    }
    if (isInForEach) for (const key of ['phase', 'path', 'together']) if (key in node) errors.push(`${label}: only a top-level node has ${key}`)
    if ('together' in node) {
      // What runs at the same time can't send work back past the others, or stop halfway to ask.
      for (const key of ['retry_from', 'on_failure']) if (key in node) errors.push(`${label}: a node that runs together with others can't have ${key}`)
      if (node.can_ask === true) errors.push(`${label}: a node that runs together with others can't ask`)
    }
    if ('nodes' in node) {
      for (const key of Object.keys(node)) if (!BLOCK_KEYS.includes(key)) errors.push(`${label}: unknown key "${key}"`)
      const kinds = ['for_each', 'lock'].filter((k) => k in node)
      if (kinds.length !== 1) errors.push(`${label}: a block needs exactly one of for_each, lock${kinds.length ? ` (has ${kinds.join(', ')})` : ''}`)
      else if (kinds[0] === 'lock') {
        for (const key of Object.keys(node)) if (BLOCK_KEYS.includes(key) && !LOCK_BLOCK_KEYS.includes(key)) errors.push(`${label}: a lock block can't have ${key}`)
        checkLock(node.lock, label)
        if (!isInForEach) errors.push(`${label}: a lock only runs inside a for-each, one item at a time`)
        else if (isInLock) errors.push(`${label}: a lock block can't be nested inside another lock block`)
        if (!Array.isArray(node.nodes) || !node.nodes.length) errors.push(`${label}: nodes must be a non-empty list`)
        checkList(node.nodes, `${label} nodes`, true, true)
        return
      } else if (isInForEach) errors.push(`${label}: a for-each can't be nested inside another for-each`)
      else checkForEach(node, label)
      checkMaxRuns(node, label)
      checkOnFailure(node, label)
      checkList(node.nodes, `${label} nodes`, true)
      return
    }
    const payloads = PAYLOAD_KEYS.filter((k) => k in node)
    if (payloads.length !== 1) {
      errors.push(`${label}: needs exactly one of ${PAYLOAD_KEYS.join(', ')}${payloads.length ? ` (has ${payloads.join(', ')})` : ''}`)
      return
    }
    const type = payloads[0]
    for (const key of Object.keys(node)) if (!NODE_KEYS[type].includes(key)) errors.push(`${label}: unknown key "${key}"`)
    if (node.lock !== undefined) {
      checkLock(node.lock, label)
      if (!isInForEach) errors.push(`${label}: a lock only runs inside a for-each, one item at a time`)
      else if (isInLock) errors.push(`${label}: a node inside a lock block can't take a lock itself`)
    }
    if (type === 'merge') {
      if (!isMap(node.merge) || Object.keys(node.merge).length) errors.push(`${label}: merge takes no settings; write merge: {}`)
      if (!isInForEach) errors.push(`${label}: a merge only runs inside a for-each, where it merges the item branch`)
    }
    if (type === 'ask') checkAsk(node.ask, label)
    if (type === 'ask' && node.kind !== undefined && node.kind !== 'gaps' && node.kind !== 'changes' && node.kind !== 'plan') errors.push(`${label}: kind must be gaps, changes or plan`)
    else if (type === 'ask' && node.kind === 'gaps' && isMap(node.ask)) errors.push(`${label}: gaps are a list of questions an earlier agent wrote, so an ask with kind gaps can't be one fixed question`)
    else if (type === 'ask' && node.kind === 'changes' && (!isMap(node.ask) || node.retry_from === undefined)) errors.push(`${label}: a merge approval is an approval: one fixed question with retry_from naming the node that makes the changes`)
    else if (type === 'ask' && node.kind === 'plan' && (!isMap(node.ask) || node.retry_from === undefined)) errors.push(`${label}: a plan approval is an approval: one fixed question with retry_from naming the node that makes the plan`)
    if (type === 'ask' && node.kind === 'plan' && typeof node.plan !== 'string') errors.push(`${label}: an ask with kind plan needs plan, the JSON file that holds the plan`)
    else if (type === 'ask' && node.plan !== undefined && node.kind !== 'plan') errors.push(`${label}: only an ask with kind plan has plan`)
    if (type === 'ask' && node.kind === 'changes' && typeof node.gaps !== 'string') errors.push(`${label}: an ask with kind changes needs gaps, naming the ask whose decisions the changes made`)
    else if (type === 'ask' && node.gaps !== undefined && node.kind !== 'changes') errors.push(`${label}: only an ask with kind changes has gaps`)
    if (type === 'ask' && node.pr_merge !== undefined) {
      if (node.kind !== 'changes') errors.push(`${label}: only a merge approval (an ask with kind changes) has pr_merge`)
      else if (typeof node.pr_merge !== 'string') errors.push(`${label}: pr_merge must be a gate name`)
      else if (!isMap(doc.gates) || !Object.hasOwn(doc.gates, node.pr_merge)) errors.push(`${label}: pr_merge: no gate named "${node.pr_merge}"`)
    }
    if (type === 'ask' && node.pr_checklist !== undefined && typeof node.pr_checklist !== 'boolean') errors.push(`${label}: pr_checklist must be true or false`)
    else if (type === 'ask' && node.pr_checklist === true && node.kind !== 'gaps') errors.push(`${label}: only an ask with kind gaps keeps the PR checklist`)
    // An approval is answered Yes or No, so its options are fixed.
    if (type === 'ask' && node.retry_from !== undefined && isMap(node.ask)) {
      for (const key of ['options', 'recommended', 'pick_several']) if (key in node.ask) errors.push(`${label}: an approval (ask with retry_from) is answered Yes or No, so it can't have "${key}"`)
    }
    if (node.result !== undefined && node.result !== 'test-report') errors.push(`${label}: result must be test-report`)
    if (type === 'shell' && typeof node.shell !== 'string') errors.push(`${label}: shell must be a string`)
    if (type === 'shell' && node.dry_run !== undefined && node.dry_run !== 'run') errors.push(`${label}: dry_run must be run`)
    /** A prompt as written: inline, or a `.md` file (one word) relative to the flow file, which is read. */
    const readPrompt = (key: string): string | undefined => {
      const value = node[key]
      if (typeof value !== 'string') {
        errors.push(`${label}: ${key} must be a prompt or a .md prompt file`)
        return undefined
      }
      if (!isPromptFileRead || !/^\S+\.md$/.test(value.trim())) return value
      const file = resolve(dirname(path), value.trim())
      if (existsSync(file)) return readFileSync(file, 'utf8')
      errors.push(`${label}: no prompt file ${file}`)
      return undefined
    }
    if (type === 'test' || type === 'agent') checkCommandLimits(node, label)
    if (type === 'test') {
      node.prompt = readPrompt('test')
      node.startPrompt = readPrompt('start_app')
      if (typeof node.test_paths !== 'string') errors.push(`${label}: a test node needs test_paths, the JSON file with the test paths`)
      if (node.design !== undefined && typeof node.design !== 'string') errors.push(`${label}: design must be the design's JSON file`)
      if (node.lanes !== undefined && !isLanes(node.lanes)) errors.push(`${label}: lanes must be a whole number from 1 to ${MAX_LANES}, or one number input, as in "{{inputs.lanes}}"`)
    }
    if (type === 'agent') {
      node.prompt = readPrompt('agent')
      if (node.writes_questions !== undefined && typeof node.writes_questions !== 'boolean') errors.push(`${label}: writes_questions must be true or false`)
      if (node.can_ask !== undefined && typeof node.can_ask !== 'boolean') errors.push(`${label}: can_ask must be true or false`)
      if (node.can_ask === true && node.writes_questions === true) errors.push(`${label}: can_ask and writes_questions can't both be true`)
    }
    if (type === 'gate') {
      if (typeof node.gate !== 'string') errors.push(`${label}: gate must be a gate name`)
      else if (!isMap(doc.gates) || !Object.hasOwn(doc.gates, node.gate)) errors.push(`${label}: no gate named "${node.gate}"`)
    }
    if (node.continue_on_error !== undefined && typeof node.continue_on_error !== 'boolean') {
      errors.push(`${label}: continue_on_error must be true or false`)
    }
    checkDuration(node.timeout, label, errors)
    checkMaxRuns(node, label)
    checkOnFailure(node, label)
    if (node.when !== undefined && typeof node.when !== 'string') errors.push(`${label}: when must be a string`)
    if (node.env !== undefined && (!isMap(node.env) || !Object.values(node.env).every((v) => typeof v === 'string'))) {
      errors.push(`${label}: env must be a map of strings`)
    }
  }

  /** A number of lanes, or one template naming a number input whose default is one. */
  const isLanes = (lanes: unknown): boolean => {
    const isInRange = (n: unknown): boolean => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_LANES
    if (typeof lanes !== 'string') return isInRange(lanes)
    const name = /^\s*\{\{\s*inputs\.([^{}\s]+)\s*\}\}\s*$/.exec(lanes)?.[1]
    const input = inputs.find((i) => i.name === name)
    return input?.type === 'number' && (input.default === undefined || isInRange(input.default))
  }

  /** A question fixed in the flow, or one template naming an earlier node's output: a list of questions. */
  const checkAsk = (ask: unknown, label: string): void => {
    if (typeof ask === 'string') {
      if (!/^\s*\{\{[^{}]*\}\}\s*$/.test(ask) || readReferences(ask)[0][1] !== 'output') {
        errors.push(`${label}: ask must be a question, or one template naming an earlier node's output, as in "{{gaps.output}}"`)
      }
      return
    }
    if (!isMap(ask)) { errors.push(`${label}: ask must be a question, or one template naming an earlier node's output`); return }
    for (const key of Object.keys(ask)) if (!ASK_KEYS.includes(key)) errors.push(`${label}: ask: unknown key "${key}"`)
    if (typeof ask.question !== 'string' || ask.question.trim() === '') errors.push(`${label}: ask needs a "question"`)
    for (const key of ['title', 'why']) if (ask[key] !== undefined && typeof ask[key] !== 'string') errors.push(`${label}: ask: "${key}" must be text`)
    if (ask.pick_several !== undefined && typeof ask.pick_several !== 'boolean') errors.push(`${label}: ask: "pick_several" must be true or false`)
    if (ask.show !== undefined && !(Array.isArray(ask.show) && ask.show.every((s) => typeof s === 'string'))) errors.push(`${label}: ask: "show" must be a list of files or links`)
    if (ask.options !== undefined) {
      if (!Array.isArray(ask.options)) errors.push(`${label}: ask: "options" must be a list`)
      else for (const [i, option] of ask.options.entries()) {
        if (!isMap(option) || typeof option.label !== 'string' || (option.explanation !== undefined && typeof option.explanation !== 'string')) {
          errors.push(`${label}: ask: option ${i + 1} needs a "label", and may have an "explanation"`)
        }
      }
    }
    if (ask.recommended !== undefined && typeof ask.recommended !== 'string' && !(Array.isArray(ask.recommended) && ask.recommended.every((r) => typeof r === 'string'))) {
      errors.push(`${label}: ask: "recommended" must be an option's label, or a list of them`)
    }
  }
  const checkLock = (lock: unknown, label: string): void => {
    if (typeof lock !== 'string' || lock === '') errors.push(`${label}: lock must be a lock name`)
  }
  const checkForEach = (block: Raw, label: string): void => {
    if (typeof block.for_each !== 'string' || !/^\s*\{\{[^{}]*\}\}\s*$/.test(block.for_each) || readReferences(block.for_each)[0][1] !== 'output') {
      errors.push(`${label}: for_each must be one template naming an earlier node's output, as in "{{discover.output}}"`)
    }
    if (block.concurrency !== undefined && !(Number.isInteger(block.concurrency) && (block.concurrency as number) > 0)) {
      errors.push(`${label}: concurrency must be a whole number above 0`)
    }
    if (block.item_branch !== undefined && typeof block.item_branch !== 'string') errors.push(`${label}: item_branch must be a string`)
    if (block.catch_up !== undefined && typeof block.catch_up !== 'boolean') errors.push(`${label}: catch_up must be true or false`)
    if (block.reread !== undefined && typeof block.reread !== 'boolean') errors.push(`${label}: reread must be true or false`)
    if (block.list_version !== undefined) {
      if (typeof block.list_version !== 'string' || block.list_version.trim() === '') errors.push(`${label}: list_version must be a command`)
      if (block.reread !== true) errors.push(`${label}: list_version needs reread: true`)
    }
    if (block.catch_up_on_failure !== undefined) {
      if (!Array.isArray(block.catch_up_on_failure)) errors.push(`${label}: catch_up_on_failure must be a list of handler ids`)
      else for (const id of block.catch_up_on_failure) {
        if (!handlerIds.has(id)) errors.push(`${label}: catch_up_on_failure names no handler "${String(id)}"`)
      }
    }
    if (!Array.isArray(block.nodes) || !block.nodes.length) errors.push(`${label}: nodes must be a non-empty list`)
    if (block.continue_on_error !== undefined && typeof block.continue_on_error !== 'boolean') {
      errors.push(`${label}: continue_on_error must be true or false`)
    }
    if (block.when !== undefined && typeof block.when !== 'string') errors.push(`${label}: when must be a string`)
    checkDuration(block.timeout, label, errors)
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
    checkDuration(map.timeout, label, errors)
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
        else if (!CHECK_ID_PATTERN.test(entry.id)) errors.push(`${label}: id "${entry.id}" may only use letters, digits, ., _ and - (it names the check's log file)`)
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
        if (entry.paths !== undefined && !(Array.isArray(entry.paths) && entry.paths.every((p) => typeof p === 'string'))) {
          errors.push(`${label}: paths must be a list of globs`)
        }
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
    if (gate.changed_only !== undefined && typeof gate.changed_only !== 'boolean') {
      errors.push(`gate "${name}": changed_only must be true or false`)
    }
    checkRetryAndTimeout(gate, `gate "${name}"`)
    if (gate.checks_file !== undefined && typeof gate.checks_file !== 'string') errors.push(`gate "${name}": checks_file must be a file of the repo`)
    checkChecks(gate.checks, `gate "${name}": checks`)
  }

  if (doc.gates !== undefined && !isMap(doc.gates)) errors.push('"gates" must be a map of named gates')
  if (isMap(doc.gates)) for (const [name, gate] of Object.entries(doc.gates)) checkGate(name, gate)
  checkList(doc.handlers, 'handlers')
  if (doc.nodes === undefined) errors.push('missing "nodes"')
  checkList(doc.nodes, 'nodes')
  checkMaxRunsHasEffect(doc, errors)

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
      gates: (doc.gates ?? {}) as Record<string, Gate>,
      inputs,
      defaults: (doc.defaults ?? {}) as Defaults,
      nodes: doc.nodes as TopLevelNode[],
      handlers: (doc.handlers ?? []) as FlowNode[],
    },
  }
}

/** A list of commands that agent sessions are refused; `takenIds` are those of the list it adds to. */
function checkBlockedCommands(list: unknown, label: string, errors: string[], takenIds: unknown[] = []): void {
  if (list === undefined) return
  if (!Array.isArray(list)) { errors.push(`${label}: blocked_commands must be a list`); return }
  const ids = new Set(takenIds)
  for (const [i, entry] of list.entries()) {
    const at = `${label}: blocked_commands ${i + 1}`
    if (!isMap(entry)) { errors.push(`${at}: must be a map`); continue }
    for (const key of Object.keys(entry)) if (!BLOCKED_COMMANDS_KEYS.includes(key)) errors.push(`${at}: unknown key "${key}"`)
    if (typeof entry.id !== 'string' || !entry.id.trim()) errors.push(`${at}: id must be a non-empty string`)
    else if (ids.has(entry.id)) errors.push(`${at}: duplicate id "${entry.id}"`)
    ids.add(entry.id)
    const { commands } = entry
    // Brackets and commas would end a rule of Claude Code's own, which `never` writes.
    if (!Array.isArray(commands) || !commands.length || !commands.every((c) => typeof c === 'string' && c.trim() === c && c !== '' && !/[(),]/.test(c))) {
      errors.push(`${at}: commands must be a non-empty list of commands, without brackets or commas`)
    }
    if (typeof entry.instead !== 'string' || !entry.instead.trim()) errors.push(`${at}: instead must say what to do instead`)
    for (const key of ['unless_files', 'never']) if (entry[key] !== undefined && typeof entry[key] !== 'boolean') errors.push(`${at}: ${key} must be true or false`)
    if (entry.unless_files === true && entry.never === true) errors.push(`${at}: never has no exception, so it can't have unless_files`)
  }
}

const INPUT_TYPES = ['string', 'number', 'boolean', 'files']
const INPUT_KEYS = ['type', 'default', 'description']
/** The CLI's own flags on `start`; an input can't take their names, or a flag would be ambiguous. */
const CLI_FLAGS = ['dry-run', 'plain', 'help']

function checkInputs(raw: unknown, errors: string[]): Input[] {
  if (raw === undefined) return []
  if (!isMap(raw)) { errors.push('"inputs" must be a map'); return [] }
  const inputs: Input[] = []
  for (const [name, declaration] of Object.entries(raw)) {
    const label = `input "${name}"`
    if (!isMap(declaration)) { errors.push(`${label}: must be a map`); continue }
    if (CLI_FLAGS.includes(name)) errors.push(`${label}: collides with the CLI flag --${name}`)
    for (const key of Object.keys(declaration)) if (!INPUT_KEYS.includes(key)) errors.push(`${label}: unknown key "${key}"`)
    if (typeof declaration.type !== 'string' || !INPUT_TYPES.includes(declaration.type)) {
      errors.push(`${label}: type must be one of ${INPUT_TYPES.join(', ')}`)
      continue
    }
    const valueType = declaration.type === 'files' ? 'string' : declaration.type
    if (declaration.default !== undefined && typeof declaration.default !== valueType) errors.push(`${label}: default must be a ${valueType}`)
    if (declaration.description !== undefined && typeof declaration.description !== 'string') errors.push(`${label}: description must be a string`)
    inputs.push({ name, type: declaration.type as InputType, default: declaration.default as InputValue | undefined, description: declaration.description as string | undefined })
  }
  // `--no-<x>` sets a boolean input <x> to false, so an input named no-<x> could never be given.
  for (const input of inputs) {
    const negated = inputs.find((other) => other.type === 'boolean' && `no-${other.name}` === input.name)
    if (negated) errors.push(`input "${input.name}": collides with --${input.name}, the negation of boolean input "${negated.name}"`)
  }
  return inputs
}

/** max_runs is a retry target's budget: anywhere else it does nothing, so it is refused. */
function checkMaxRunsHasEffect(doc: Raw, errors: string[]): void {
  const nodes = Array.isArray(doc.nodes) ? doc.nodes.filter(isMap) : []
  const handlers = Array.isArray(doc.handlers) ? doc.handlers.filter(isMap) : []
  const all = [...handlers, ...nodes.flatMap((node) => [node, ...flattenLockBlocks(Array.isArray(node.nodes) ? node.nodes.filter(isMap) : [])])]
  const retryTargets = new Set<unknown>(all.map((node) => node.retry_from).filter((id) => id !== undefined))
  for (const node of all) {
    if (node.max_runs === undefined) continue
    if ('nodes' in node || handlers.includes(node) || !retryTargets.has(node.id)) {
      errors.push(`node "${String(node.id)}": max_runs has no effect; only a node that a retry_from names runs again`)
    }
  }
}

const RUN_FIELDS = ['id', 'branch', 'base', 'last_green', 'worktree', 'home']
const NODE_FIELDS = ['output', 'status']
const MERGE_FIELDS = [...NODE_FIELDS, 'pre_sha', 'merged_sha']
/** An ask of gaps also says whether any decision needs work, and lists the gaps that do. */
const GAPS_FIELDS = [...NODE_FIELDS, 'needs_work', 'work']

/** Every template must refer to something that exists by the time it renders. */
function checkReferences(doc: Raw, inputs: Input[], ids: Set<string>, errors: string[]): void {
  const inputNames = new Set(inputs.map((i) => i.name))
  const merges = new Set<unknown>()
  for (const node of doc.nodes as Raw[]) for (const n of flattenLockBlocks((node.nodes ?? []) as Raw[])) if ('merge' in n) merges.add(n.id)
  const gapAsks = new Set<unknown>((doc.nodes as Raw[]).filter((node) => 'ask' in node && node.kind === 'gaps').map((node) => node.id))
  /** Each for-each's id and its body's ids: nothing outside that for-each may refer to them. */
  const forEachIds = new Map<string, string>()
  for (const node of doc.nodes as Raw[]) {
    if (!('nodes' in node)) continue
    forEachIds.set(node.id as string, node.id as string)
    for (const inner of flattenLockBlocks(node.nodes as Raw[])) forEachIds.set(inner.id as string, node.id as string)
  }
  /** Retry targets and handlers are the only nodes that can see last_failure. */
  const retryTargets = new Set<unknown>()
  for (const node of doc.nodes as Raw[]) {
    for (const n of [node, ...flattenLockBlocks((node.nodes ?? []) as Raw[])]) if (n.retry_from !== undefined) retryTargets.add(n.retry_from)
  }
  const check = (
    text: unknown, label: string, runFields: string[], earlier: Set<string>, forEach?: string, isFailureVisible = false,
  ): void => {
    if (typeof text !== 'string') return
    for (const path of readReferences(text)) {
      const [root, field, ...rest] = path
      const ref = `${label}: {{${path.join('.')}}}`
      if (root === 'last_failure') {
        if (!isFailureVisible) errors.push(`${ref}: last_failure is only available in retry targets and handlers`)
        else if (field !== undefined) errors.push(`${ref}: last_failure has no fields`)
      } else if (root === 'inputs') {
        if (field === undefined) errors.push(`${ref}: name an input, as in {{inputs.<name>}}`)
        else if (!inputNames.has(field)) errors.push(`${ref}: no input "${field}"`)
        else if (rest.length) errors.push(`${ref}: an input has no fields`)
      } else if (root === 'flow') {
        if (field !== 'dir' || rest.length) errors.push(`${ref}: flow has only "dir", the folder of the flow file`)
      } else if (root === 'run') {
        if (field === undefined) errors.push(`${ref}: name a field of run, one of ${RUN_FIELDS.join(', ')}`)
        else if (!RUN_FIELDS.includes(field)) errors.push(`${ref}: run has no "${field}"`)
        else if (!runFields.includes(field)) errors.push(`${ref}: run has no "${field}" yet`)
        else if (rest.length) errors.push(`${ref}: run.${field} has no fields`)
      } else if (root === 'item') {
        if (forEach === undefined) errors.push(`${ref}: item is only defined inside a for-each`)
        else if (field === undefined) errors.push(`${ref}: name a field of the item, as in {{item.id}}`)
      } else if (earlier.has(root)) {
        if (merges.has(root)) {
          if (field === undefined || !MERGE_FIELDS.includes(field)) errors.push(`${ref}: a merge has only "output", "status", "pre_sha" and "merged_sha"`)
          else if (field !== 'output' && rest.length) errors.push(`${ref}: a merge's ${field} has no fields`)
        } else if (gapAsks.has(root)) {
          if (field === undefined || !GAPS_FIELDS.includes(field)) errors.push(`${ref}: an ask of gaps has only "output", "status", "needs_work" and "work"`)
          else if (field === 'status' || field === 'needs_work') { if (rest.length) errors.push(`${ref}: its ${field} has no fields`) }
        } else if (field === undefined || !NODE_FIELDS.includes(field)) errors.push(`${ref}: a node has only "output" and "status"`)
        // Only an output can be a JSON document to walk into.
        else if (field === 'status' && rest.length) errors.push(`${ref}: a node's status has no fields`)
      } else if (forEachIds.has(root) && forEachIds.get(root) !== forEach) {
        errors.push(`${ref} refers to "${root}", which is inside the for-each "${forEachIds.get(root)}"; only nodes of that for-each can refer to it`)
      } else if (ids.has(root)) {
        errors.push(`${ref} refers to "${root}", which can't have run yet`)
      } else {
        errors.push(`${ref} refers to nothing named "${root}"`)
      }
    }
  }
  /** Where each handler is called from: the nodes that have run there, and the caller's for-each. */
  const callers = new Map<unknown, { caller: string, earlier: Set<string>, forEach?: string }[]>()
  const addCaller = (node: Raw, earlier: Set<string>, forEach?: string): void => {
    if (!Array.isArray(node.on_failure)) return
    for (const id of node.on_failure) {
      callers.set(id, [...callers.get(id) ?? [], { caller: node.id as string, earlier: new Set([...earlier, node.id as string]), forEach }])
    }
  }
  const checkNodeTemplates = (node: Raw, label: string, earlier: Set<string>, forEach?: string, isFailureVisible = retryTargets.has(node.id)): void => {
    check(node.when, label, RUN_FIELDS, earlier, forEach, isFailureVisible)
    check(node.shell, label, RUN_FIELDS, earlier, forEach, isFailureVisible)
    check(node.prompt, label, RUN_FIELDS, earlier, forEach, isFailureVisible)
    if (typeof node.ask === 'string') check(node.ask, label, RUN_FIELDS, earlier, forEach)
    else if (isMap(node.ask)) {
      for (const value of [node.ask.question, node.ask.title, ...Array.isArray(node.ask.show) ? node.ask.show : []]) check(value, label, RUN_FIELDS, earlier, forEach)
    }
    check(node.plan, label, RUN_FIELDS, earlier, forEach)
    for (const value of [node.startPrompt, node.test_paths, node.design]) check(value, label, RUN_FIELDS, earlier, forEach)
    for (const value of Object.values((node.env ?? {}) as Raw)) check(value, label, RUN_FIELDS, earlier, forEach, isFailureVisible)
  }
  check(doc.base, '"base"', ['id'], new Set())
  check(doc.run_branch, '"run_branch"', ['id', 'base'], new Set())
  for (const file of isMap(doc.defaults) && Array.isArray(doc.defaults.locked_files) ? doc.defaults.locked_files : []) check(file, '"defaults"', RUN_FIELDS, new Set())
  const earlier = new Set<string>()
  /** The nodes that run together with the one being checked: none of them can refer to another. */
  let group: { name: unknown, ids: string[] } | undefined
  for (const node of doc.nodes as Raw[]) {
    if (group !== undefined && group.name !== node.together) {
      for (const id of group.ids) earlier.add(id)
      group = undefined
    }
    if ('nodes' in node) {
      const label = `node "${node.id}"`
      addCaller(node, earlier)
      // A catch-up runs inside the for-each, before any node of the body is sure to have run again.
      if (Array.isArray(node.catch_up_on_failure)) {
        for (const id of node.catch_up_on_failure) {
          callers.set(id, [...callers.get(id) ?? [], { caller: node.id as string, earlier: new Set(earlier), forEach: node.id as string }])
        }
      }
      check(node.when, label, RUN_FIELDS, earlier)
      check(node.for_each, label, RUN_FIELDS, earlier)
      // A list read again comes from running its node once more, which a for-each can't do.
      const source = typeof node.for_each === 'string' ? (doc.nodes as Raw[]).find((other) => other.id === readReferences(node.for_each as string)[0]?.[0]) : undefined
      if (node.reread === true && source !== undefined && 'nodes' in source) errors.push(`${label}: reread needs for_each to name a node's output, not a for-each's`)
      check(node.list_version, label, RUN_FIELDS, earlier)
      check(node.item_branch, label, RUN_FIELDS, earlier, node.id as string)
      const inner = new Set(earlier)
      for (const child of flattenLockBlocks(node.nodes as Raw[])) {
        if ('nodes' in child) continue
        checkNodeTemplates(child, `node "${child.id}"`, inner, node.id as string)
        addCaller(child, inner, node.id as string)
        inner.add(child.id as string)
      }
    } else {
      checkNodeTemplates(node, `node "${node.id}"`, earlier)
      if (node.kind === 'changes' && typeof node.gaps === 'string' && !(earlier.has(node.gaps) && gapAsks.has(node.gaps))) {
        errors.push(`node "${node.id}": gaps "${node.gaps}" must name an earlier top-level ask with kind gaps`)
      }
      addCaller(node, earlier)
      if (node.together === undefined) earlier.add(node.id as string)
      else (group ??= { name: node.together, ids: [] }).ids.push(node.id as string)
    }
  }
  for (const id of group?.ids ?? []) earlier.add(id)
  // A handler runs in its caller's context, so its templates must resolve there, for every caller.
  // A handler no node calls yet is checked as if the last top-level node called it.
  for (const handler of (doc.handlers ?? []) as Raw[]) {
    const label = `node "${handler.id}"`
    const places = callers.get(handler.id) ?? [{ caller: undefined, earlier, forEach: undefined }]
    for (const { caller, earlier, forEach } of places) {
      checkNodeTemplates(handler, caller === undefined ? label : `${label} (on_failure of "${caller}")`, earlier, forEach, true)
    }
  }
}

const DURATION_PATTERN = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/

/** A duration like `45m`, `90s` or `1h30m`, in milliseconds; null if it isn't one. */
export function parseDuration(text: string): number | null {
  const m = DURATION_PATTERN.exec(text)
  if (!m || text === '') return null
  const [h, min, s] = m.slice(1).map((v) => Number(v ?? 0))
  return ((h * 60 + min) * 60 + s) * 1000
}

function checkDuration(value: unknown, label: string, errors: string[]): void {
  if (value === undefined) return
  if (typeof value !== 'string' || parseDuration(value) === null) {
    errors.push(`${label}: timeout must be a duration like 30s, 45m or 2h, got "${value}"`)
  }
}

/**
 * A gate as it runs in this worktree: with the repo's own checks where it has the gate's `checks_file`,
 * read there each time, and otherwise with those of the flow.
 */
export function readGate(name: string, gate: Gate, worktree: string): { ok: true, gate: Gate } | { ok: false, error: string } {
  const path = gate.checks_file === undefined ? undefined : resolve(worktree, gate.checks_file)
  if (path === undefined || !existsSync(path)) return { ok: true, gate }
  const refuse = (error: string): { ok: false, error: string } => ({ ok: false, error: `${gate.checks_file}: ${error}` })
  let file: { checks?: unknown }
  try {
    file = JSON.parse(readFileSync(path, 'utf8')) as typeof file
  } catch (err) {
    return refuse(`not valid JSON: ${(err as Error).message}`)
  }
  if (!Array.isArray(file?.checks) || !file.checks.length) return refuse('needs a list of "checks"')
  const own = { ...gate, checks: file.checks as CheckOrGroup[] }
  // The rules of a gate in a flow file hold for one in a repo's file too.
  const checked = parseFlow(JSON.stringify({ gates: { [name]: own }, nodes: [] }), path)
  return checked.ok ? { ok: true, gate: own } : refuse(checked.errors.join('; '))
}
