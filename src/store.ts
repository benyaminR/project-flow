// Run store: owns the run home `<run home>/<repo>/<run-id>/` and its state.json.
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { InputValue } from './flow.ts'

export type RunStatus = 'running' | 'waiting' | 'stopped' | 'finished'
export type RunReason = 'needs-you' | 'user' | 'usage-limit' | 'crashed'
export type NodeStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'interrupted'
export type ItemStatus = 'pending' | 'running' | 'done' | 'skipped' | 'quarantined'

export interface NodeState {
  status: NodeStatus
  runs: number
  output?: string
  failure?: string
}

/** One for-each item: its status, and the worktree and branch its work is kept in. */
export interface ItemState {
  status: ItemStatus
  worktree?: string
  branch?: string
}

export interface RunState {
  id: string
  flow: string
  status: RunStatus
  reason?: RunReason
  /** When a usage limit resets, for a run stopped by one. */
  resetsAt?: string
  inputs: Record<string, InputValue>
  base: string
  branch: string
  worktree: string
  lastGreen: string
  nodes: Record<string, NodeState>
  /** For-each items by id; absent until a for-each has run. */
  items?: Record<string, ItemState>
  startedAt: string
  /** When the orchestrator last let go of the run. */
  endedAt?: string
}

/** The `item` of top-level nodes, in `events.log` and under `logs/`. */
export const RUN_ITEM = 'run'

export type Mark = 'start' | 'ok' | 'fail' | 'wait' | 'skip' | 'stop'

export interface RunEvent { item: string, node?: string, n?: number, mark: Mark, text: string }

/** `UTC  item  node#n  mark  text`, in fixed columns so the log greps well. */
export function formatEvent(e: RunEvent, at = new Date()): string {
  const utc = at.toISOString().replace(/\.\d+Z$/, 'Z')
  const node = e.node ? `${e.node}#${e.n}` : '-'
  return `${utc}  ${e.item.padEnd(6)}  ${node.padEnd(20)}  ${e.mark.padEnd(5)}  ${e.text}`
}

/** An `events.log` line read back: `node` is `node#n`, or `-` for a run-level event. */
export interface LoggedEvent { at: Date, item: string, node: string, mark: Mark, text: string }

const MARKS: readonly string[] = ['start', 'ok', 'fail', 'wait', 'skip', 'stop'] satisfies Mark[]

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
