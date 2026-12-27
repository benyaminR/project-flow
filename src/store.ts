// Run store: owns the run home `~/.project-flow/<repo key>/<run-id>/` and its versioned state.json.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { InputValue } from './flow.ts'

export type RunStatus = 'running' | 'waiting' | 'stopped' | 'finished'
export type RunReason = 'question' | 'needs-you' | 'user' | 'crashed' | 'usage-limit' | 'pr-closed'
/** `asking`: an ask node whose question is open, until its answer is in the run home. */
export type NodeStatus = 'pending' | 'running' | 'asking' | 'done' | 'failed' | 'skipped' | 'interrupted'

/** An approval's No: the question asked and the user's comment, which go back to its retry_from node. */
export interface SentBack { question: string, comment: string }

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
  sentBack?: SentBack
  /** Every No an approval sent back to this agent node, for a fresh session when its own is gone. */
  earlierAnswers?: SentBack[]
  /** A can_ask agent's open round of questions, numbered from 1 over all its runs. */
  round?: number
  /** Every round of questions a can_ask agent asked, with the user's answers; they stay with the agent. */
  rounds?: AgentRound[]
  /** An ask of gaps: the gaps whose decision needs work, as JSON, and whether there is work for the changes. */
  work?: string
  needsWork?: boolean
  /** An ask of gaps: the decision on each gap, as it stands now; null for one skipped. */
  decisions?: (string | string[] | null)[]
  /** A merge's run branch before it merged, and its merge commit ("" until it passes). */
  preSha?: string
  mergedSha?: string
  /** A for-each's items, by id. */
  items?: Record<string, ItemState>
}

/** One round of questions a can_ask agent asked, and the user's answers, one per question: null for one skipped. */
export interface AgentRound {
  questions: (Record<string, unknown> & { title: string, question: string })[]
  answers: (string | string[] | null)[]
  /** The small things the agent decided by itself, each with what the user kept or changed it to. */
  decided?: { decided: string, answer: string }[]
  /** The files the user attached to the answers, copied into the run home. */
  attachments?: string[]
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

/** Where an ask node writes the question `id` (`<item>/<node>-<n>`): `questions/<id>.json`. */
export function buildQuestionPath(runHome: string, id: string): string {
  return join(runHome, 'questions', `${id}.json`)
}

/**
 * The version a growing list had when the run last read it, kept in the run home for the helper. With `wait`,
 * the helper noted it itself, in that wait: as news it continued the run for, or as no version was noted before.
 */
export interface ListVersion { version: string, wait?: string }

export const buildListVersionPath = (runHome: string): string => join(runHome, 'list-version.json')

/** Where the answer to the question `id` is saved: `answers/<id>.json`. */
export function buildAnswerPath(runHome: string, id: string): string {
  return join(runHome, 'answers', `${id}.json`)
}

/** Where the app keeps half-made answers to the question `id` until they are sent: `drafts/<id>.json`. */
export function buildDraftPath(runHome: string, id: string): string {
  return join(runHome, 'drafts', `${id}.json`)
}

/** A can_ask agent's round in a question id: `<node>-<n>.<round>`. */
const roundSuffix = (node: NodeState): string => node.round === undefined ? '' : `.${node.round}`

/** Every open question of the run, by its id: `<item>/<node>-<n>`, as under `questions/` and `answers/` in the run home. */
export function listOpenQuestions(state: RunState): string[] {
  const open: string[] = []
  for (const [id, node] of Object.entries(state.nodes)) {
    if (node.status === 'asking' && node.items === undefined) open.push(`${RUN_ITEM}/${id}-${node.runs}${roundSuffix(node)}`)
    for (const [itemId, item] of Object.entries(node.items ?? {})) {
      for (const [nodeId, inner] of Object.entries(item.nodes)) if (inner.status === 'asking') open.push(`${itemId}/${nodeId}-${inner.runs}${roundSuffix(inner)}`)
    }
  }
  return open
}

/** An open question, as the ask node wrote it to the run home: the app shows it and sends back its answer by `id`. */
export interface OpenQuestion {
  id: string, item: string, node: string, label: string
  /** A yes or no question about the work: a No needs a comment, and sends all of the work back. */
  isApproval: boolean
  /** What kind of questions they are, so that the app picks the screen for them: gaps, the merge approval of the changes, or the plan. */
  kind?: 'gaps' | 'changes' | 'plan'
  /** Its gaps are the PR checklist: each decision is written to the run branch's pull request right away. */
  prChecklist?: true
  questions: Record<string, unknown>[]
  /** The app's half-made answers, as it last saved them; a new ask of the question removes them. */
  draft?: unknown
  /** A can_ask agent's round: its answer may change what the agent decided, and carry attached files. */
  isRound?: boolean
  /** The small things a can_ask agent decided by itself in this round, which the user may change. */
  decided?: string[]
  /** A later round: the agent's earlier questions with their answers, and what it decided, which the user may change with this answer (`changed`). */
  earlier?: { answers: { title: string, question: string, answer: string | string[] | null }[], decided: string[] }
}

/** The run's open questions, read from its run home; one that isn't written yet, or can't be read, is left out. */
export function readOpenQuestions(runHome: string, state: RunState): OpenQuestion[] {
  return listOpenQuestions(state).flatMap((id) => {
    const path = buildQuestionPath(runHome, id)
    if (!existsSync(path)) return []
    try {
      const { item, node, label, isApproval, isRound, kind, prChecklist, questions, decided } = JSON.parse(readFileSync(path, 'utf8')) as OpenQuestion
      const draft = readDraft(runHome, id)
      return [{ id, item, node, label, isApproval, ...isRound === true && { isRound }, ...kind && { kind }, ...prChecklist && { prChecklist }, questions, ...decided !== undefined && { decided }, ...draft !== undefined && { draft } }]
    } catch {
      return []
    }
  })
}

/** The draft saved for the question `id`, or undefined when there is none or it can't be read. */
function readDraft(runHome: string, id: string): unknown {
  try {
    return (JSON.parse(readFileSync(buildDraftPath(runHome, id), 'utf8')) as { draft?: unknown }).draft
  } catch {
    return undefined
  }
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
