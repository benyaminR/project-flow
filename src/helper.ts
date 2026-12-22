// Helper: the process beside the app. It reads every run home and tells the app about them, one
// JSON message per line on stdout, and takes the app's messages one per line on stdin.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import { readRepoRoot } from './git.ts'
import { NAMES } from './names.ts'
import { listAllRuns, type StoredRun } from './orchestrator.ts'
import { buildRunView } from './run-view.ts'
import type { RunState } from './store.ts'

/** One run in the sidebar: its state and one line on what is happening. */
export interface RunRow { id: string, status: RunState['status'], reason: string | null, needsYou: boolean, line: string }

/** The runs of one repo; `path` is null for an older run that doesn't say which repo it is from. */
export interface RepoGroup { path: string | null, name: string, runs: RunRow[] }

/** The run the app shows, by the repo group it is listed under and its id; null when none is selected. */
let shown: { repo: string, run: string } | null = null

function buildRunRow({ state }: StoredRun): RunRow {
  return { id: state.id, status: state.status, reason: state.reason ?? null, needsYou: isNeedingYou(state), line: describeRun(state) }
}

/** A run that waits because something broke, or that stopped unexpectedly: only the user can move it on.
 * This is the one place that decides it. */
function isNeedingYou(state: RunState): boolean {
  return (state.status === 'waiting' && state.reason === 'needs-you') || (state.status === 'stopped' && state.reason === 'crashed')
}

/** One line on what the run is doing, or why it isn't. */
function describeRun(state: RunState): string {
  if (state.status === 'running') {
    const running = Object.entries(state.nodes).find(([, node]) => node.status === 'running')
    return running ? `Working on ${running[0]}` : 'Working'
  }
  if (state.status === 'waiting') {
    const failed = Object.entries(state.nodes).filter(([, node]) => node.status === 'failed').map(([id]) => `${id} failed`)
    const gaveUp = Object.values(state.nodes).flatMap((node) => Object.entries(node.items ?? {}))
      .filter(([, item]) => item.status === 'quarantined').map(([id]) => `${id} gave up`)
    return `Needs you: ${[...failed, ...gaveUp].join(', ') || 'the run is waiting'}`
  }
  if (state.status === 'stopped' && state.reason === 'crashed') return 'Stopped unexpectedly'
  if (state.status === 'stopped' && state.reason === 'user') return 'Stopped by you'
  if (state.status === 'stopped' && state.reason === 'usage-limit') {
    if (state.resetsAt === undefined) return 'Usage limit'
    const at = new Date(state.resetsAt)
    return `Usage limit, resets at ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  }
  return 'Finished'
}

/** The repos the user added in the app, by their full path, kept beside the run homes. */
function buildReposPath(): string {
  return join(homedir(), NAMES.homeFolder, 'repos.json')
}

function readAddedRepos(): string[] {
  const path = buildReposPath()
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as string[] : []
}

function writeAddedRepos(repos: string[]): void {
  const path = buildReposPath()
  mkdirSync(join(path, '..'), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(repos, null, 2) + '\n')
  renameSync(tmp, path)
}

/** Adds the repo a chosen folder belongs to; a folder outside any repo is refused. */
function addRepo(folder: string): void {
  let repo: string
  try {
    repo = readRepoRoot(folder)
  } catch {
    send({ type: 'error', text: `${folder} is not in a git repo.` })
    return
  }
  const repos = readAddedRepos()
  if (!repos.includes(repo)) writeAddedRepos([...repos, repo])
}

function buildRepoGroups(runs: (StoredRun & { repoKey: string })[]): RepoGroup[] {
  const groups = new Map<string, RepoGroup>()
  for (const repo of readAddedRepos()) groups.set(repo, { path: repo, name: basename(repo), runs: [] })
  for (const run of runs) {
    const key = run.state.repo ?? run.repoKey
    let group = groups.get(key)
    if (!group) {
      group = { path: run.state.repo ?? null, name: run.state.repo ? basename(run.state.repo) : run.repoKey, runs: [] }
      groups.set(key, group)
    }
    group.runs.push(buildRunRow(run))
  }
  return [...groups.values()]
}

function send(message: unknown): void {
  process.stdout.write(JSON.stringify(message) + '\n')
}

/** How often the run homes are read again, so that the app is live for every run. */
const POLL_MS = 300

let lastSent = ''
let lastSentView = ''

/** The runs that needed you when the run homes were last read, by repo and id; null before the first read. */
let neededYou: Set<string> | null = null

/** Sends one `needs-you` message for each run that started to need you since the last read. Runs that
 * already needed you when the helper opened send none: the app counts them, but they are not news. */
function sendNeedsYou(groups: RepoGroup[]): void {
  const now = new Set<string>()
  for (const group of groups) {
    for (const run of group.runs.filter((r) => r.needsYou)) {
      const key = JSON.stringify([group.path ?? group.name, run.id])
      now.add(key)
      if (neededYou && !neededYou.has(key)) send({ type: 'needs-you', repo: group.path, id: run.id, line: run.line })
    }
  }
  neededYou = now
}

/** Sends the run list, and the view of the run the app shows, each when it changed since it was last sent. */
function sendRuns(): void {
  const runs = listAllRuns()
  const groups = buildRepoGroups(runs)
  sendNeedsYou(groups)
  const message = JSON.stringify({ type: 'runs', repos: groups })
  if (message !== lastSent) {
    lastSent = message
    process.stdout.write(message + '\n')
  }
  const run = shown === null ? undefined : runs.find((r) => (r.state.repo ?? r.repoKey) === shown!.repo && r.state.id === shown!.run)
  if (run === undefined) return
  const view = JSON.stringify(buildRunView(shown!.repo, run, isNeedingYou(run.state)))
  if (view === lastSentView) return
  lastSentView = view
  process.stdout.write(view + '\n')
}

function receive(line: string): void {
  let message: { type?: unknown, path?: unknown, repo?: unknown, run?: unknown } | null
  try {
    message = JSON.parse(line) as typeof message
  } catch {
    send({ type: 'error', text: 'The helper got a message that is not JSON.' })
    return
  }
  if (message?.type === 'add-repo' && typeof message.path === 'string' && message.path) {
    addRepo(message.path)
    sendRuns()
  }
  if (message?.type === 'show-run') {
    shown = typeof message.repo === 'string' && typeof message.run === 'string' ? { repo: message.repo, run: message.run } : null
    lastSentView = ''
    sendRuns()
  }
}

sendRuns()
setInterval(sendRuns, POLL_MS)
// The helper ends with the app; the runs it started go on without it.
createInterface({ input: process.stdin }).on('line', receive).on('close', () => process.exit(0))
