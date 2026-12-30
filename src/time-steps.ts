// The timed steps of one run of a node: a gate's checks, what the tester did, or the kinds of work of an AI
// session. The first two are recorded as they happen; the last is worked out from the session's commands.
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { lengthOf, type NodeRun } from './run-times.ts'
import { buildLogFolderPath } from './store.ts'

export interface TimedStep {
  label: string
  kind: 'agent' | 'checks' | 'test' | 'turn'
  ms: number
  /** How many times it ran. */
  count: number
  hasFailed: boolean
  isRunning: boolean
}

type Recorded = Omit<TimedStep, 'kind'>

/** `unit_tests` as `Unit tests`. */
const readId = (id: string): string => (id[0].toUpperCase() + id.slice(1)).replaceAll(/[_-]+/g, ' ')

const endOf = (run: NodeRun): number => run.segments.at(-1)?.to ?? run.events.at(-1)!.at.getTime()

/** Steps that began and whose end isn't told: they still run while their node does, and otherwise ended with it, unnoticed. */
const listOpen = (run: NodeRun, open: Map<string, { label: string, from: number }>): Recorded[] => !run.isOpen ? []
  : [...open.values()].map(({ label, from }) => ({ label, ms: endOf(run) - from, count: 1, hasFailed: false, isRunning: true }))

/** A gate's checks; none for a run from before they were timed. */
function listChecks(run: NodeRun): Recorded[] {
  const open = new Map<string, { label: string, from: number }>()
  const ended = run.events.flatMap((e): Recorded[] => {
    const began = e.mark === 'start' ? /^check (\S+)$/.exec(e.text) : null
    if (began !== null) open.set(began[1], { label: readId(began[1]), from: e.at.getTime() })
    const end = /^check (\S+) · (passed|failed|stopped)( · ran twice)? · ([\d.]+) s$/.exec(e.text)
    if (end === null) return []
    open.delete(end[1])
    return [{ label: readId(end[1]), ms: Number(end[4]) * 1000, count: end[3] === undefined ? 1 : 2, hasFailed: end[2] === 'failed', isRunning: false }]
  })
  return [...ended, ...listOpen(run, open)]
}

const TESTER_PARTS: Record<string, string> = {
  'simulator start': 'Start the simulator', build: 'Build the app', 'test data': 'Prepare the test data', install: 'Install the app',
}

/** What the tester got ready, and each test path it walked, by its title. */
function listTesterParts(run: NodeRun): Recorded[] {
  /** The path each lane is at. */
  const open = new Map<string, { label: string, from: number, number: string }>()
  const walked = new Map<string, Recorded>()
  const steps: Recorded[] = []
  for (const e of run.events) {
    if (e.mark === 'tool') continue
    const [, lane = '1', text] = /^(?:lane (\d+) · )?(.*)$/.exec(e.text)!
    const began = /^test path (\d+) of \d+ · (.+)$/.exec(text)
    if (began !== null && e.mark === 'start') open.set(lane, { label: began[2], from: e.at.getTime(), number: began[1] })
    const result = /^test path (\d+) · .+ · (passed|mismatch|not-tested)$/.exec(text)
    const told = result === null ? undefined : walked.get(result[1])
    if (told !== undefined) told.hasFailed = result![2] !== 'passed'
    const part = /^time · (?:lane (\d+) · )?(.+) · ([\d.]+) s$/.exec(e.text)
    if (part === null) continue
    const step: Recorded = { label: TESTER_PARTS[part[2]] ?? part[2], ms: Number(part[3]) * 1000, count: 1, hasFailed: false, isRunning: false }
    if (part[2].startsWith('walk ')) {
      const path = open.get(part[1] ?? '1')
      step.label = path?.label ?? part[2].slice('walk '.length)
      if (path !== undefined) walked.set(path.number, step)
      open.delete(part[1] ?? '1')
    }
    steps.push(step)
  }
  return [...steps, ...listOpen(run, open)]
}

const THINKING = 'Reading and thinking'

/** What a command was for, by the first of these it matches. */
const COMMANDS: [RegExp, string][] = [
  [/\b(simctl|xcrun|xcodebuild|agent-device|maestro|playwright|axe|idb)\b|expo (run|start)|screenshot/, 'Trying it in the app'],
  [/\b(vitest|jest|tsc|eslint|stryker|pytest|mypy|ruff)\b|\b(npm|pnpm|yarn|bun) (run )?(test|gate|lint|type|check)|(node --|go |cargo |dotnet |swift )test\b/, 'Running tests and checks'],
  [/\b(npm|pnpm|yarn|bun|pip3?|brew) (i|install|ci|add)\b|expo install|pod install|dotnet restore/, 'Installing packages'],
  [/\bgit (commit|add|merge|rebase)\b/, 'Saving the work'],
  [/cat\s*>|<<|\btee\b|sed -i|perl -\S*i|apply_patch/, 'Writing files'],
]

function sortToolCall({ name, command }: ToolCall): string {
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name)) return 'Writing files'
  if (['WebFetch', 'WebSearch'].includes(name)) return 'Looking things up online'
  if (['Agent', 'Task'].includes(name)) return 'Working with helper agents'
  return name === 'Bash' ? COMMANDS.find(([pattern]) => pattern.test(command))?.[1] ?? THINKING : THINKING
}

interface ToolCall { name: string, command: string }

/** The tool calls read from each transcript so far, and up to where: one can hold many megabytes and grows while its session works. */
const readTranscripts = new Map<string, { size: number, rest: Buffer, calls: ToolCall[] }>()

function readToolCalls(path: string): ToolCall[] {
  const { size } = statSync(path)
  let read = readTranscripts.get(path)
  if (read === undefined || read.size > size) readTranscripts.set(path, read = { size: 0, rest: Buffer.alloc(0), calls: [] })
  if (read.size === size) return read.calls
  const added = Buffer.alloc(size - read.size)
  const file = openSync(path, 'r')
  try {
    readSync(file, added, 0, added.length, read.size)
  } finally {
    closeSync(file)
  }
  const unread = Buffer.concat([read.rest, added])
  const end = unread.lastIndexOf(10) + 1
  // A copy: a slice would keep all of what was read in memory.
  Object.assign(read, { size, rest: Buffer.from(unread.subarray(end)) })
  for (let from = 0; from < end;) {
    const to = unread.indexOf(10, from)
    const line = unread.subarray(from, to)
    from = to + 1
    // Most of a transcript is what the tools gave back, pictures too.
    if (!line.includes('"tool_use"')) continue
    try {
      const event = JSON.parse(line.toString('utf8')) as { type?: string, message?: { content?: unknown } }
      for (const block of event.type === 'assistant' && Array.isArray(event.message?.content) ? event.message.content : []) {
        if (block?.type === 'tool_use') read.calls.push({ name: String(block.name), command: typeof block.input?.command === 'string' ? block.input.command : '' })
      }
    } catch {
      // Not JSON: the event log still names the call.
    }
  }
  return read.calls
}

/** Every tool call of the sessions of one run of a node, in order: its first session's, then those of its rounds and corrections. */
function listToolCalls(folder: string): ToolCall[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((path) => path.endsWith('transcript.jsonl')).map((path) => join(folder, path))
    .map((path) => ({ path, at: statSync(path).mtimeMs })).sort((a, b) => a.at - b.at).flatMap(({ path }) => readToolCalls(path))
}

/** The kinds of work of an AI session: what a command was for is taken to last until the next one. */
function listSessionWork(run: NodeRun, runHome: string): Recorded[] {
  const told = run.events.filter((e) => e.mark === 'tool')
  if (!told.length) return []
  // The event log cuts long commands; the transcripts have them whole.
  const calls = listToolCalls(buildLogFolderPath(runHome, run.item, run.node, run.n))
  let next = 0
  const marks = told.map((e) => {
    const name = e.text.split(' ')[0]
    const found = calls.findIndex((c, k) => k >= next && c.name === name)
    if (found >= 0) next = found + 1
    return { at: e.at.getTime(), work: sortToolCall(found >= 0 ? calls[found] : { name, command: e.text }) }
  })
  return run.segments.filter((s) => s.kind === 'work').flatMap(({ from, to }) => {
    const own = [{ at: from, work: THINKING }, ...marks.filter((m) => m.at >= from && m.at < to)]
    return own.map((m, k): Recorded => ({ label: m.work, ms: (own[k + 1]?.at ?? to) - m.at, count: 1, hasFailed: false, isRunning: false }))
  })
}

/** Steps of the same name as one. */
function addUp(steps: Recorded[], kind: TimedStep['kind']): TimedStep[] {
  const byLabel = new Map<string, TimedStep>()
  for (const step of steps) {
    const sum = byLabel.get(step.label)
    if (sum === undefined) byLabel.set(step.label, { ...step, kind })
    else Object.assign(sum, { ms: sum.ms + step.ms, count: sum.count + step.count, hasFailed: sum.hasFailed || step.hasFailed, isRunning: sum.isRunning || step.isRunning })
  }
  return [...byLabel.values()]
}

/** The timed steps of one run of a node, in the order they came. `isTester`: its sessions only walk the test paths. */
export function listTimedSteps(run: NodeRun, runHome: string, isTester: boolean): TimedStep[] {
  const checks = addUp(listChecks(run), 'checks')
  const done = checks.length ? checks : isTester ? addUp(listTesterParts(run), 'test')
    : addUp(listSessionWork(run, runHome), 'agent').map((s) => ({ ...s, count: 1 }))
  const turn = run.segments.filter((s) => s.kind === 'turn').reduce((sum, s) => sum + lengthOf(s), 0)
  return turn > 0 ? [...done, { label: 'Waiting for its turn', kind: 'turn', ms: turn, count: 1, hasFailed: false, isRunning: false }] : done
}
