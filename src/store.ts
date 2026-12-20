// Run store: owns the run home `<run home>/<repo>/<run-id>/` and its state.json.
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { InputValue } from './flow.ts'

export type RunStatus = 'running' | 'waiting' | 'stopped' | 'finished'
export type RunReason = 'needs-you' | 'user' | 'crashed' | 'usage-limit'
export type NodeStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'interrupted'

/** One agent session: the `n`th run of its node. */
export interface SessionRecord { n: number, turns: number | null, durationMs: number }

export interface NodeState {
  status: NodeStatus
  runs: number
  /** When the node's latest run started and ended, as ISO times. */
  startedAt?: string
  endedAt?: string
  output?: string
  failure?: string
  /** As a retry target: the failure that last sent the work back to it, for `{{last_failure}}`. */
  lastFailure?: string
  sessions?: SessionRecord[]
  /** A merge's run branch before it merged, and its merge commit ("" until it passes). */
  preSha?: string
  mergedSha?: string
  /** A for-each's items, by id. */
  items?: Record<string, ItemState>
}

export type ItemStatus = 'pending' | 'running' | 'done' | 'quarantined'

/** One item of a for-each: its own item branch and worktree, and its own execution of the body. */
export interface ItemState {
  status: ItemStatus
  reason?: string
  /** The item as the list gave it, for `{{item.*}}`. */
  fields: Record<string, unknown>
  dependsOn: string[]
  branch: string
  worktree: string
  startSha?: string
  /** When the item started in its worktree, and when it ended done or quarantined, as ISO times. */
  startedAt?: string
  endedAt?: string
  failure?: string
  /** The lock the item is waiting for, until another item lets go of it. */
  waitingFor?: string
  nodes: Record<string, NodeState>
}

export interface RunState {
  id: string
  flow: string
  status: RunStatus
  reason?: RunReason
  /** When a usage limit that stopped the run resets, as an ISO time. */
  resetsAt?: string
  inputs: Record<string, InputValue>
  base: string
  branch: string
  worktree: string
  lastGreen: string
  /** Each held lock, by name: the item holding it. */
  locks?: Record<string, string>
  nodes: Record<string, NodeState>
  startedAt: string
  /** When the orchestrator last let go of the run. */
  endedAt?: string
}

/** The `item` of top-level nodes, in `events.log` and under `logs/`. */
export const RUN_ITEM = 'run'

export type Mark = 'start' | 'ok' | 'fail' | 'wait' | 'skip' | 'stop' | 'tool'

export interface RunEvent { item: string, node?: string, n?: number, mark: Mark, text: string }

/** `UTC  item  node#n  mark  text`, in fixed columns so the log greps well. */
export function formatEvent(e: RunEvent, at = new Date()): string {
  const utc = at.toISOString().replace(/\.\d+Z$/, 'Z')
  const node = e.node ? `${e.node}#${e.n}` : '-'
  return `${utc}  ${e.item.padEnd(6)}  ${node.padEnd(20)}  ${e.mark.padEnd(5)}  ${e.text}`
}

/** An `events.log` line read back: `node` is `node#n`, or `-` for a run-level event. */
export interface LoggedEvent { at: Date, item: string, node: string, mark: Mark, text: string }

const MARKS: readonly string[] = ['start', 'ok', 'fail', 'wait', 'skip', 'stop', 'tool'] satisfies Mark[]

/** Reads one `events.log` line back; null if it isn't one. */
export function parseEvent(line: string): LoggedEvent | null {
  const m = /^(\S+) {2}(\S+) +(\S+) +(\S+) +(.*)$/.exec(line)
  if (!m || !MARKS.includes(m[4])) return null
  return { at: new Date(m[1]), item: m[2], node: m[3], mark: m[4] as Mark, text: m[5] }
}

/** One log folder each time a node runs: `logs/<item>/<node>-<n>/`. */
export function logFolder(runHome: string, item: string, node: string, n: number): string {
  return join(runHome, 'logs', item, `${node}-${n}`)
}

export class RunStore {
  readonly dir: string
  private readonly onEvent: (line: string) => void

  constructor(dir: string, onEvent: (line: string) => void = () => {}) {
    this.dir = dir
    this.onEvent = onEvent
    mkdirSync(dir, { recursive: true })
  }

  snapshotFlow(source: string): void {
    writeFileSync(join(this.dir, 'flow.yaml'), source)
  }

  event(e: RunEvent): void {
    const line = formatEvent(e)
    appendFileSync(join(this.dir, 'events.log'), line + '\n')
    this.onEvent(line)
  }

  /** Creates the log folder for the `n`th time a node runs. */
  makeLogFolder(item: string, node: string, n: number): string {
    const dir = logFolder(this.dir, item, node, n)
    mkdirSync(dir, { recursive: true })
    return dir
  }

  /** One snapshot, written atomically via a temp file and a rename. */
  writeState(state: RunState): void {
    const path = join(this.dir, 'state.json')
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n')
    renameSync(tmp, path)
  }
}
