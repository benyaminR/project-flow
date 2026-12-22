// Helper: the process beside the app. It reads every run home and tells the app about them, one
// JSON message per line on stdout, and takes the app's messages one per line on stdin.
import { execFile, spawn } from 'node:child_process'
import { accessSync, closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { buildSessionEnv } from './agent.ts'
import { loadFlow, type Input, type InputType, type InputValue } from './flow.ts'
import { readRepoRoot } from './git.ts'
import { NAMES } from './names.ts'
import { buildRunId, buildRunsRoot, listAllRuns, listRuns, type StoredRun } from './orchestrator.ts'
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

/** One input of a flow, as a field on the start screen. */
export interface FlowField { name: string, type: InputType, description: string | null, default: InputValue | null }

/** A flow the start screen offers: its inputs, or the flow errors that keep it from starting. */
export interface FlowChoice { name: string, inputs: FlowField[], errors: string[] }

/** The flows in a repo's flows folder, by name: the `.yaml` files, as `start <flow>` finds them. */
function listFlows(repo: string): FlowChoice[] {
  const folder = join(repo, NAMES.flowsFolder)
  const files = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith('.yaml')).sort() : []
  return files.map((file) => {
    const loaded = loadFlow(join(folder, file))
    if (!loaded.ok) return { name: basename(file, '.yaml'), inputs: [], errors: loaded.errors }
    const inputs = loaded.flow.inputs.map((i) => ({ name: i.name, type: i.type, description: i.description ?? null, default: i.default ?? null }))
    return { name: loaded.flow.name, inputs, errors: [] }
  })
}

/** The debug command, which runs every orchestrator the helper starts. */
const DEBUG_COMMAND = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'project-flow.js')

/** How long the developer's shell may take to say what its environment is. */
const SHELL_TIMEOUT_MS = 10_000

/** The developer's login shell. */
const SHELL = process.env.SHELL || '/bin/zsh'

const ENV_BEGIN = '__PROJECT_FLOW_ENV_BEGIN__'
const ENV_END = '__PROJECT_FLOW_ENV_END__'

/**
 * The environment of the developer's login, interactive shell, read as a terminal would start it, so
 * that a run gets their own tools and logins. Its rc files may print terminal codes and greetings, so
 * only what is between the markers counts. Null if the shell didn't answer in time.
 */
function readShellEnvironment(): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    const child = spawn(SHELL, ['-ilc', `printf '\\n${ENV_BEGIN}\\n'; /usr/bin/env -0; printf '\\n${ENV_END}\\n'`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    let output = ''
    const finish = (env: Record<string, string> | null): void => {
      clearTimeout(timer)
      resolve(env)
    }
    const timer = setTimeout(() => {
      try { process.kill(-child.pid!, 'SIGKILL') } catch { /* already gone */ }
      finish(null)
    }, SHELL_TIMEOUT_MS)
    child.on('error', () => finish(null))
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      output += d
      const begin = output.indexOf(`\n${ENV_BEGIN}\n`)
      const end = begin === -1 ? -1 : output.indexOf(`\n${ENV_END}\n`, begin)
      // The end marker is enough: something the rc files started in the background may keep the pipe open.
      if (end === -1) return
      const env: Record<string, string> = {}
      for (const pair of output.slice(begin + ENV_BEGIN.length + 2, end).split('\0')) {
        const eq = pair.indexOf('=')
        if (eq > 0) env[pair.slice(0, eq)] = pair.slice(eq + 1)
      }
      finish(env)
    })
  })
}

/** A file, not a folder, that may be run. */
function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** The first executable called `name` on the PATH of `env`. */
function findTool(name: string, env: Record<string, string>): string | null {
  for (const dir of (env.PATH ?? '').split(':')) {
    if (dir && isExecutable(join(dir, name))) return join(dir, name)
  }
  return null
}

/**
 * The start screen's fields as the flow's inputs: an empty field takes the input's default, and a
 * number or a boolean may come as text.
 */
function readInputs(declared: Input[], fields: Record<string, unknown>): { ok: true, values: Record<string, InputValue> } | { ok: false, errors: string[] } {
  const errors: string[] = []
  const values: Record<string, InputValue> = {}
  for (const input of declared) {
    const field = fields[input.name]
    if (field === undefined || field === null || field === '') {
      if (input.default === undefined) errors.push(`"${input.name}" is required.`)
      else values[input.name] = input.default
      continue
    }
    const value = readInputValue(input.type, field)
    if (value === undefined) errors.push(`"${input.name}" must be a ${input.type}, not ${JSON.stringify(field)}.`)
    else values[input.name] = value
  }
  for (const name of Object.keys(fields)) {
    if (!declared.some((i) => i.name === name)) errors.push(`"${name}" is not an input of this flow.`)
  }
  return errors.length ? { ok: false, errors } : { ok: true, values }
}

function readInputValue(type: InputType, field: unknown): InputValue | undefined {
  if (typeof field === type) return field as InputValue
  if (typeof field !== 'string') return undefined
  if (type === 'number') return /^-?\d+(?:\.\d+)?$/.test(field.trim()) ? Number(field) : undefined
  if (type === 'boolean') return field === 'true' ? true : field === 'false' ? false : undefined
  return field
}

/** Why new work can't start: a tool, in one sentence, and the command that fixes it. */
export interface ToolProblem { sentence: string, command: string | null }

/** Runs a tool in the shell's environment; resolves with its exit code and stdout, never rejects. */
function runTool(path: string, args: string[], env: Record<string, string>): Promise<{ code: number, stdout: string }> {
  return new Promise((resolve) => {
    execFile(path, args, { env, timeout: 30_000, encoding: 'utf8' }, (err, stdout) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout })
    })
  })
}

/** The first of `node`, `git`, `gh` and `claude` that is missing or logged out in the shell's environment. */
async function checkTools(env: Record<string, string>): Promise<ToolProblem | null> {
  if (!findTool('node', env)) return { sentence: 'Node isn\'t installed in your shell.', command: 'brew install node' }
  if (!findTool('git', env)) return { sentence: 'git isn\'t installed in your shell.', command: 'xcode-select --install' }
  const gh = findTool('gh', env)
  if (!gh) return { sentence: 'The GitHub CLI, gh, isn\'t installed in your shell.', command: 'brew install gh' }
  if ((await runTool(gh, ['auth', 'status'], env)).code !== 0) return { sentence: 'The GitHub CLI, gh, isn\'t logged in.', command: 'gh auth login' }
  const claude = findTool('claude', env)
  if (!claude) return { sentence: 'Claude Code isn\'t installed in your shell.', command: 'npm install -g @anthropic-ai/claude-code' }
  const status = await runTool(claude, ['auth', 'status'], buildSessionEnv(env))
  let isLoggedIn = false
  try {
    isLoggedIn = (JSON.parse(status.stdout) as { loggedIn?: unknown }).loggedIn === true
  } catch {
    // not JSON: not logged in as far as we can tell
  }
  if (status.code !== 0 || !isLoggedIn) return { sentence: 'Claude Code isn\'t logged in.', command: 'claude auth login' }
  return null
}

/** The shell's environment, or null when a tool problem keeps new runs from starting. Either way the
 * app is sent the tool problem, or none, so that a problem fixed since it was shown goes away. */
async function readCheckedEnvironment(): Promise<Record<string, string> | null> {
  const env = await readShellEnvironment()
  const problem = env ? await checkTools(env) : { sentence: `Your shell ${SHELL} didn't answer within ${SHELL_TIMEOUT_MS / 1000} seconds.`, command: null }
  send({ type: 'tools', problem })
  return problem ? null : env
}

/** A flow's inputs as the debug command's flags. */
function buildInputFlags(inputs: Record<string, InputValue>): string[] {
  return Object.entries(inputs).map(([name, value]) => typeof value === 'boolean' ? (value ? `--${name}` : `--no-${name}`) : `--${name}=${value}`)
}

/**
 * Starts a run as its own process: detached, so that it goes on when the helper and the app end, and
 * writing nothing to the helper's pipes. The run opens once its run home is there.
 */
async function startFlow(repo: string, flowName: string, fields: Record<string, unknown>): Promise<void> {
  const refuse = (errors: string[]): void => send({ type: 'start-refused', errors })
  const path = join(repo, NAMES.flowsFolder, `${flowName}.yaml`)
  // A flow is a file of the flows folder, never a path that could lead out of it.
  if (basename(flowName) !== flowName || !existsSync(path)) return refuse([`There is no flow "${flowName}" in ${repo}.`])
  const loaded = loadFlow(path)
  if (!loaded.ok) return refuse(loaded.errors)
  const readInputsResult = readInputs(loaded.flow.inputs, fields)
  if (!readInputsResult.ok) return refuse(readInputsResult.errors)
  const inputs = readInputsResult.values
  const runId = buildRunId(loaded.flow, inputs)
  if (!runId.ok) return refuse(runId.errors.map((e) => e.replace(`${NAMES.cli}: `, '')))
  // Something that already has a run opens it, whatever its state: nothing is built twice.
  if (listRuns(repo).some((r) => r.state.id === runId.runId)) return send({ type: 'opened', repo, run: runId.runId })
  const env = await readCheckedEnvironment()
  if (!env) return
  const node = findTool('node', env)!
  const runHome = join(buildRunsRoot(repo), runId.runId)
  const errorsFolder = mkdtempSync(join(tmpdir(), 'pf-start-'))
  const errorsPath = join(errorsFolder, 'stderr.txt')
  const stderr = openSync(errorsPath, 'w')
  const child = spawn(node, ['--no-warnings', DEBUG_COMMAND, 'start', flowName, '--plain', ...buildInputFlags(inputs)], {
    cwd: repo, env, detached: true, stdio: ['ignore', 'ignore', stderr],
  })
  closeSync(stderr)
  let exitCode: number | null = null
  child.on('exit', (code) => { exitCode = code ?? 1 })
  // A run that could not be spawned at all says why on the start screen, and the helper goes on.
  let spawnError: string | null = null
  child.on('error', (error) => { spawnError = error.message; exitCode = 1 })
  child.unref()
  while (!existsSync(join(runHome, 'state.json')) && exitCode === null) await new Promise((r) => setTimeout(r, 50))
  if (existsSync(join(runHome, 'state.json'))) send({ type: 'opened', repo, run: runId.runId })
  else refuse([...(spawnError ? [spawnError] : []), ...readFileSync(errorsPath, 'utf8').split('\n').filter(Boolean)])
  rmSync(errorsFolder, { recursive: true, force: true })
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
  let message: { type?: unknown, path?: unknown, repo?: unknown, run?: unknown, flow?: unknown, inputs?: unknown } | null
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
  if (message?.type === 'start' && typeof message.repo === 'string' && typeof message.flow === 'string') {
    void startFlow(message.repo, message.flow, (message.inputs ?? {}) as Record<string, unknown>)
  }
  if (message?.type === 'check-tools') void readCheckedEnvironment()
  if (message?.type === 'list-flows' && typeof message.repo === 'string') send({ type: 'flows', repo: message.repo, flows: listFlows(message.repo) })
}

sendRuns()
setInterval(sendRuns, POLL_MS)
// The helper ends with the app; the runs it started go on without it.
createInterface({ input: process.stdin }).on('line', receive).on('close', () => process.exit(0))
