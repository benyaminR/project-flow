// Run store: owns the run home `~/.project-flow/<repo key>/<run-id>/` and its versioned state.json.
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { InputValue } from './flow.ts'

export type RunStatus = 'running' | 'waiting' | 'stopped' | 'finished'
export type RunReason = 'question' | 'needs-you' | 'user' | 'crashed' | 'usage-limit'
/** `asking`: an ask node whose question is open, until its answer is in the run home. */
export type NodeStatus = 'pending' | 'running' | 'asking' | 'done' | 'failed' | 'skipped' | 'interrupted'

/** One agent session: the `run`th run of its node. */
export interface SessionRecord { run: number, turns: number | null, durationMs: number }

export interface NodeState {
  status: NodeStatus
  runs: number
  /** Runs that don't count against the budget: interrupted ones, and all of a quarantined item's before a resume. */
  unchargedRuns?: number
  /** When the node's latest run started and ended, as ISO times. */
  startedAt?: string
  endedAt?: string
  output?: string
  /** A dry run stubbed it: templates see its output as a stub. */
  isStubbed?: boolean
  failure?: string
  /** As a retry target: the failure that last sent the work back to it, for `{{last_failure}}`. */
  lastFailure?: string
  sessions?: SessionRecord[]
  /** An agent node's latest session, which an approval's No continues. */
  sessionId?: string
  /** An agent node sent back by an approval's No: the comment its next run gets, which costs no budget. */
  sentBack?: { question: string, comment: string }
  /** Every No an approval sent back to this agent node, for a fresh session when its own is gone. */
  earlierAnswers?: { question: string, comment: string }[]
  /** A merge's run branch before it merged, and its merge commit ("" until it passes). */
  preSha?: string
  mergedSha?: string
  /** A for-each's items, by id. */
  items?: Record<string, ItemState>
}

export type ItemStatus = 'pending' | 'running' | 'done' | 'quarantined'

/** One item of a for-each: its own item branch and worktree, and its own run of the body. */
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
  /** The lock this item holds while inside a locked section. */
  heldLock?: string
  /** The retry target this item is catching up for, while the catch-up runs: a stopped catch-up is done again on resume. */
  catchUpTarget?: string
  /** The lock the item is waiting for, until another item lets go of it. */
  awaitedLock?: string
  nodes: Record<string, NodeState>
}

/** The version of `state.json` this project-flow writes; a state without one is from before versions. */
export const STATE_VERSION = 1

export interface RunState {
  /** The `state.json` version it was written with; missing before versions. */
  version?: number
  id: string
  flowName: string
  /** The flow file the run was started from, for resume. */
  flowPath?: string
  /** The repo the run was started in; older runs don't say. */
  repo?: string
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

export type EventMark = 'start' | 'ok' | 'fail' | 'wait' | 'skip' | 'stop' | 'tool'

export interface RunEvent { item: string, node?: string, n?: number, mark: EventMark, text: string }

/** `UTC  item  node#n  mark  text`, in fixed columns so the log greps well. */
export function formatEvent(e: RunEvent, at = new Date()): string {
  const utc = at.toISOString().replace(/\.\d+Z$/, 'Z')
  const node = e.node ? `${e.node}#${e.n}` : '-'
  return `${utc}  ${e.item.padEnd(6)}  ${node.padEnd(20)}  ${e.mark.padEnd(5)}  ${e.text}`
}

/** An `events.log` line read back: `node` is `node#n`, or `-` for a run-level event. */
export interface ParsedRunEvent { at: Date, item: string, node: string, mark: EventMark, text: string }

const MARKS: readonly string[] = ['start', 'ok', 'fail', 'wait', 'skip', 'stop', 'tool'] satisfies EventMark[]

/** Reads one `events.log` line back; null if it isn't one. */
export function parseEvent(line: string): ParsedRunEvent | null {
  const m = /^(\S+) {2}(\S+) +(\S+) +(\S+) +(.*)$/.exec(line)
  if (!m || !MARKS.includes(m[4])) return null
  return { at: new Date(m[1]), item: m[2], node: m[3], mark: m[4] as EventMark, text: m[5] }
}

/** One log folder each time a node runs: `logs/<item>/<node>-<n>/`. */
export function buildLogFolderPath(runHome: string, item: string, node: string, n: number): string {
  return join(runHome, 'logs', item, `${node}-${n}`)
}

/** What the orchestrator records a run through: the run home, or nothing at all in a dry run. */
export interface Store {
  snapshotFlow(source: string): void
  appendEvent(e: RunEvent): void
  makeLogFolder(item: string, node: string, n: number): string
  writeState(state: RunState): void
}

/**
 * A dry run's store: writes nothing. Skips and failures go to the trace; everything else the
 * dry run prints itself.
 */
export class DryRunStore implements Store {
  private readonly onTraced: (e: RunEvent) => void

  constructor(onTraced: (e: RunEvent) => void) {
    this.onTraced = onTraced
  }

  snapshotFlow(): void {}

  appendEvent(e: RunEvent): void {
    if (e.mark === 'skip' || e.mark === 'fail') this.onTraced(e)
  }

  makeLogFolder(): string {
    throw new Error('a dry run has no log folders')
  }

  writeState(): void {}
}

export class RunStore implements Store {
  readonly runHome: string
  private readonly onEventLogged: (line: string) => void

  constructor(runHome: string, onEventLogged: (line: string) => void = () => {}) {
    this.runHome = runHome
    this.onEventLogged = onEventLogged
    mkdirSync(runHome, { recursive: true })
  }

  snapshotFlow(source: string): void {
    writeFileSync(join(this.runHome, 'flow.yaml'), source)
  }

  appendEvent(e: RunEvent): void {
    const line = formatEvent(e)
    appendFileSync(join(this.runHome, 'events.log'), line + '\n')
    this.onEventLogged(line)
  }

  /** Creates the log folder for the `n`th time a node runs. */
  makeLogFolder(item: string, node: string, n: number): string {
    const dir = buildLogFolderPath(this.runHome, item, node, n)
    mkdirSync(dir, { recursive: true })
    return dir
  }

  /** One snapshot, written atomically via a temp file and a rename. */
  writeState(state: RunState): void {
    const path = join(this.runHome, 'state.json')
    const tmp = `${path}.${process.pid}.tmp`
    state.version = STATE_VERSION
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n')
    renameSync(tmp, path)
  }
}
