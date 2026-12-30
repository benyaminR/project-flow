// Helper: the process beside the app. It reads every run home and tells the app about them, one
// JSON message per line on stdout, and takes the app's messages one per line on stdin.
import { execFile, execFileSync, spawn } from 'node:child_process'
import { accessSync, closeSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { buildSessionEnv } from './agent.ts'
import { buildChecklistGaps, keepChecklist, listUnwrittenChecklists, writeChecklist, buildPrTarget, type ChecklistGap } from './checklist.ts'
import { loadFlow, type Input, type InputType, type InputValue } from './flow.ts'
import { readRepoRoot } from './git.ts'
import { NAMES } from './names.ts'
import { buildRunId, buildRunsRoot, buildTemplateScope, listAllRuns, listRuns, readLiveOrchestratorPid, type StoredRun } from './orchestrator.ts'
import { createRepo, listOwners, makeProjectFolder, readProjectState, startHistory, type NewRepo } from './projects.ts'
import { findFlowPath, GUIDED_NAME, isShipped } from './shipped.ts'
import { buildRunView, describeGivenUp, describeWork, describeOpenQuestions, findWaitingList, listGivenUp, readQuestionProgress } from './run-view.ts'
import { buildTimeView } from './time-view.ts'
import { EXIT_CODES, formatLocalDateTime } from './views.ts'
import { render } from './template.ts'
import { buildAnswerPath, buildDraftPath, buildListVersionPath, readOpenQuestions, type ListVersion, type RunState } from './store.ts'

/** One run in the sidebar: its state and one line on what is happening. */
export interface RunRow { id: string, status: RunState['status'], reason: string | null, needsYou: boolean, line: string }

/** The runs of one repo; `path` is null for an older run that doesn't say which repo it is from. */
export interface RepoGroup { path: string | null, name: string, runs: RunRow[] }

interface ShownRun { repo: string, run: string }

/** The run the app shows, by the repo group it is listed under and its id; null when none is selected. */
let shown: ShownRun | null = null

/** The run whose times the app shows, named the same way; null while no Time screen is open. */
let timed: ShownRun | null = null

function buildRunRow(run: StoredRun): RunRow {
  const { state } = run
  return { id: state.id, status: state.status, reason: state.reason ?? null, needsYou: isNeedingYou(run), line: describeRun(run) }
}

/** A run with an open question or an item that gave up, also while the rest of it still works; one that
 * waits because something broke, or that stopped unexpectedly: only the user can move it on. This is the one place that decides it. */
function isNeedingYou(run: StoredRun): boolean {
  const { state } = run
  const { questions, takingUp } = readQuestionProgress(run, readContinueFailure(run))
  if (takingUp.problem !== null) return true
  if ((state.status === 'running' || state.status === 'waiting') && questions.length) return true
  if (state.status === 'running' && listGivenUp(state).length) return true
  return (state.status === 'waiting' && state.reason === 'needs-you') || (state.status === 'stopped' && state.reason === 'crashed')
}

/** One line on what the run is doing, or why it isn't. */
function describeRun(run: StoredRun): string {
  const { state } = run
  const { questions: open, takingUp } = readQuestionProgress(run, readContinueFailure(run))
  if (takingUp.problem !== null) return 'Needs you: the run couldn\'t go on with your answer'
  const questions = state.status === 'running' || state.status === 'waiting' ? open : []
  if (questions.length) return describeOpenQuestions(questions)
  const givenUp = listGivenUp(state)
  if (state.status === 'running') return givenUp.length ? describeGivenUp(state, givenUp) : describeWork(run)
  if (state.status === 'waiting' && state.reason === 'question' && takingUp.nodes.size) return 'Continuing with your answer'
  if (state.status === 'waiting') {
    // A for-each failed because its items did: naming them says it.
    const failed = Object.entries(state.nodes).filter(([id, node]) => node.status === 'failed' && !givenUp.some((g) => g.key.startsWith(`${id}/`))).map(([id]) => `${id} failed`)
    const gaveUp = givenUp.map((g) => `${g.title} gave up`)
    return `Needs you: ${[...failed, ...gaveUp].join(', ') || 'the run is waiting'}`
  }
  if (state.status === 'stopped' && state.reason === 'crashed') return 'Stopped unexpectedly'
  if (state.status === 'stopped' && state.reason === 'user') return 'Stopped by you'
  if (state.status === 'stopped' && state.reason === 'pr-closed') return 'Stopped: the pull request was closed on GitHub'
  // The reset time is said once, under the runs: see `buildUsageLimit`.
  if (isStoppedByUsageLimit(state)) return 'Usage limit'
  return 'Finished'
}

/** The usage limit, said once under the runs: when it resets, and whether its runs continue by themselves then. */
export interface UsageLimit { line: string, resetsAt: string | null, isContinuedAfterReset: boolean }

/** Every run a usage limit stopped waits for the same subscription, so the latest reset time is the one to say. */
function buildUsageLimit(runs: StoredRun[]): UsageLimit | null {
  const limited = runs.filter((r) => isStoppedByUsageLimit(r.state))
  if (!limited.length) return null
  const resetsAt = limited.map((r) => r.state.resetsAt).filter((t) => t !== undefined).sort().at(-1) ?? null
  const line = resetsAt === null ? 'Usage limit, reset time unknown' : `Usage limit, resets ${formatResetTime(new Date(resetsAt))}`
  return { line, resetsAt, isContinuedAfterReset: readSettings().isContinuedAfterReset }
}

/** A reset later today is said by its time alone; a later one, such as a weekly limit's, with its date too. */
function formatResetTime(at: Date): string {
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  return at.toDateString() === new Date().toDateString() ? `at ${time}` : formatLocalDateTime(at)
}

function isStoppedByUsageLimit(state: RunState): boolean {
  return state.status === 'stopped' && state.reason === 'usage-limit'
}

/** The app's settings, kept beside the run homes. */
interface Settings {
  isContinuedAfterReset: boolean
  /** The folder new projects go into, once the user picked it. */
  projectsFolder?: string
}

function buildSettingsPath(): string {
  return join(homedir(), NAMES.homeFolder, 'settings.json')
}

function readSettings(): Settings {
  const path = buildSettingsPath()
  const saved = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Partial<Settings> : {}
  return { ...saved, isContinuedAfterReset: saved.isContinuedAfterReset !== false }
}

function writeSettings(settings: Settings): void {
  writeFileAtomically(buildSettingsPath(), JSON.stringify(settings, null, 2) + '\n')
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
  writeFileAtomically(buildReposPath(), JSON.stringify(repos, null, 2) + '\n')
}

/** Adds a chosen folder: the repo it belongs to, or the folder itself, whose repo can then be made from the app. */
function addRepo(folder: string): void {
  if (!existsSync(folder) || !statSync(folder).isDirectory()) return send({ type: 'error', text: `There is no folder ${folder}.` })
  let repo: string
  try {
    repo = readRepoRoot(folder)
  } catch {
    // As git will name it once it is a repo, so that it stays one entry.
    repo = realpathSync(folder)
  }
  const repos = readAddedRepos()
  if (!repos.includes(repo)) writeAddedRepos([...repos, repo])
  send({ type: 'repo-added', repo })
}

/** The folders a GitHub repo is being made for, so that a second click makes no second one. */
const creating = new Set<string>()

/** Makes the GitHub repo of a folder, or of a new project in the folder projects go into, and adds it. */
async function createProject(target: { folder: string } | { parent: string }, repo: NewRepo): Promise<void> {
  const key = 'folder' in target ? target.folder : join(target.parent, repo.name)
  if (creating.has(key)) return
  creating.add(key)
  try {
    const folder = realpathSync('folder' in target ? target.folder : makeProjectFolder(target.parent, repo.name))
    if ('parent' in target) writeSettings({ ...readSettings(), projectsFolder: target.parent })
    await createRepo(folder, repo, await readGhEnvironment())
    addRepo(folder)
    sendRuns()
    sendFlows(readRepoRoot(folder))
    send({ type: 'repo-created', repo: readRepoRoot(folder) })
  } catch (err) {
    send({ type: 'create-refused', errors: [(err as Error).message] })
  } finally {
    creating.delete(key)
  }
}

/** What the start screen needs to know about a project: its flows, and whether it is ready for runs. */
function sendFlows(repo: string): void {
  send({ type: 'flows', repo, flows: listFlows(repo), project: readProjectState(repo) })
}

/** Who a new repo can belong to, and the folder new projects go into. */
async function sendOwners(): Promise<void> {
  const projectsFolder = readSettings().projectsFolder ?? null
  try {
    send({ type: 'owners', owners: await listOwners(homedir(), await readGhEnvironment()), projectsFolder })
  } catch {
    // The repo then goes to whoever gh is logged in as; if nobody is, making it says so.
    send({ type: 'owners', owners: [], projectsFolder })
  }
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

/**
 * The flows of a repo, by name: the guided flow first, the default, which comes with project-flow, then
 * the `.yaml` files of the repo's flows folder, as `start <flow>` finds them.
 */
function listFlows(repo: string): FlowChoice[] {
  const folder = join(repo, NAMES.flowsFolder)
  const files = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith('.yaml')).sort() : []
  const names = [GUIDED_NAME, ...files.map((file) => basename(file, '.yaml')).filter((name) => name !== GUIDED_NAME)]
  return names.map((name) => {
    const loaded = loadFlow(findFlowPath(repo, name))
    if (!loaded.ok) return { name, inputs: [], errors: loaded.errors }
    const inputs = loaded.flow.inputs.map((i) => ({ name: i.name, type: i.type, description: i.description ?? null, default: i.default ?? null }))
    return { name, inputs, errors: [] }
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
    if (value === undefined) errors.push(input.type === 'files' ? `"${input.name}" must be files that are there, or links.` : `"${input.name}" must be a ${input.type}, not ${JSON.stringify(field)}.`)
    else values[input.name] = value
  }
  for (const name of Object.keys(fields)) {
    if (!declared.some((i) => i.name === name)) errors.push(`"${name}" is not an input of this flow.`)
  }
  return errors.length ? { ok: false, errors } : { ok: true, values }
}

function readInputValue(type: InputType, field: unknown): InputValue | undefined {
  // A link to a GitHub issue, such as a spec issue, is its number, also in a text field such as the
  // guided flow's, so that its link and its number start the same run.
  const link = typeof field === 'string' ? readGitHubLink(field) : null
  if (type === 'number' && link?.kind === 'issues') return link.number
  if (type === 'string' && link?.kind === 'issues') return String(link.number)
  if (type === 'files') return readFilesValue(field)
  if (typeof field === type) return field as InputValue
  if (typeof field !== 'string') return undefined
  if (type === 'number') return /^-?\d+(?:\.\d+)?$/.test(field.trim()) ? Number(field) : undefined
  if (type === 'boolean') return field === 'true' ? true : field === 'false' ? false : undefined
  return field
}

/** Files and links as one per line: each a link, or the full path of a file that is there. */
function readFilesValue(field: unknown): string | undefined {
  const entries = (Array.isArray(field) ? field : String(field).split('\n')).map((e) => String(e).trim()).filter(Boolean)
  const isEntry = (e: string): boolean => /^https?:\/\/\S+$/.test(e) || (isAbsolute(e) && existsSync(e) && statSync(e).isFile())
  return entries.every(isEntry) ? entries.join('\n') : undefined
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

/** The oldest `gh` that uploads files with `--attach`, as the pull request's test videos need. */
const GH_MIN_VERSION = [2, 99]

/** The first of `node`, `git`, `gh` and `claude` that is missing, too old or logged out in the shell's environment. */
async function checkTools(env: Record<string, string>): Promise<ToolProblem | null> {
  if (!findTool('node', env)) return { sentence: 'Node isn\'t installed in your shell.', command: 'brew install node' }
  if (!findTool('git', env)) return { sentence: 'git isn\'t installed in your shell.', command: 'xcode-select --install' }
  const gh = findTool('gh', env)
  if (!gh) return { sentence: 'The GitHub CLI, gh, isn\'t installed in your shell.', command: 'brew install gh' }
  const version = (await runTool(gh, ['--version'], env)).stdout.match(/gh version (\d+)\.(\d+)(?:\.\d+)?/)
  if (!version || Number(version[1]) * 1000 + Number(version[2]) < GH_MIN_VERSION[0] * 1000 + GH_MIN_VERSION[1]) {
    const named = version ? `is ${version[0].slice('gh version '.length)}` : 'doesn\'t say its version'
    return { sentence: `The GitHub CLI, gh, ${named}: it needs ${GH_MIN_VERSION.join('.')} or newer to upload test videos.`, command: 'brew upgrade gh' }
  }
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
  const checked = await checkEnvironment()
  return 'env' in checked ? checked.env : null
}

async function checkEnvironment(): Promise<{ env: Record<string, string> } | { problem: ToolProblem }> {
  const env = await readShellEnvironment()
  if (env) ghEnvironment = Promise.resolve(env)
  const problem = env ? await checkTools(env) : { sentence: `Your shell ${SHELL} didn't answer within ${SHELL_TIMEOUT_MS / 1000} seconds.`, command: null }
  send({ type: 'tools', problem })
  return problem || !env ? { problem: problem! } : { env }
}

/**
 * The environment a run goes on in with an answer: the shell's as it was last read, so that the session
 * starts within a moment and nothing asks GitHub first; `resume` itself checks the Claude login. Only when
 * a tool is missing in it is the shell read again and everything checked, as for a Continue.
 */
async function readAnswerEnvironment(): Promise<{ env: Record<string, string> } | { problem: ToolProblem }> {
  ghEnvironment ??= readShellEnvironment()
  const env = await ghEnvironment
  return env && ['node', 'git', 'gh', 'claude'].every((tool) => findTool(tool, env)) ? { env } : checkEnvironment()
}

/** A flow's inputs as the debug command's flags. */
function buildInputFlags(inputs: Record<string, InputValue>): string[] {
  return Object.entries(inputs).map(([name, value]) => typeof value === 'boolean' ? (value ? `--${name}` : `--no-${name}`) : `--${name}=${value}`)
}

/** The names of a flow's inputs that take files and links; none when the flow doesn't load. */
function readFileInputs(path: string): string[] {
  const loaded = existsSync(path) ? loadFlow(path) : null
  return loaded?.ok ? loaded.flow.inputs.filter((i) => i.type === 'files').map((i) => i.name) : []
}

/**
 * Starts a run as its own process: detached, so that it goes on when the helper and the app end, and
 * writing nothing to the helper's pipes. The run opens once its run home is there.
 */
async function startFlow(repo: string, flowName: string, fields: Record<string, unknown>): Promise<void> {
  const refuse = (errors: string[]): void => send({ type: 'start-refused', errors })
  if (readProjectState(repo) === 'no-repo') return refuse([`${basename(repo)} has no repo yet. Create it first.`])
  // A link to another repo's issue or pull request would silently build this repo's one of that number.
  const origin = readOriginRepo(repo)
  // What a file input attaches is only read, wherever it is.
  const path = findFlowPath(repo, flowName)
  const attached = new Set(readFileInputs(path))
  const links = Object.entries(fields).filter(([name, f]) => typeof f === 'string' && !attached.has(name)).map(([, f]) => f as string).map(readGitHubLink).filter((l) => l !== null)
  const foreign = links.find((l) => origin !== null && l.repo.toLowerCase() !== origin.toLowerCase())
  if (foreign !== undefined) return refuse([`This link is to ${foreign.repo}, but this repo is ${origin}. Paste a link of ${origin}, or choose its repo.`])
  // In the guided flow, a pull request is a starting point only when a run opened it: then that run opens.
  const prLink = links.find((l) => l.kind === 'pull')
  if (flowName === GUIDED_NAME && prLink !== undefined) {
    const found = await findRunOfPr(repo, prLink.url)
    return found.ok ? send({ type: 'opened', repo, run: found.run }) : refuse([found.error])
  }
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
  if (readProjectState(repo) === 'ready') {
    try {
      await startHistory(repo, env)
    } catch (err) {
      return refuse([`This repo has no commit yet, and making the first one failed: ${(err as Error).message}`])
    }
  }
  const runHome = join(buildRunsRoot(repo), runId.runId)
  const spawned = await spawnOrchestrator(repo, env, ['start', flowName, ...buildInputFlags(inputs)], () => existsSync(join(runHome, 'state.json')))
  if (spawned.ok) send({ type: 'opened', repo, run: runId.runId })
  else refuse(spawned.errors)
}

/** A link to an issue or a pull request on GitHub: its repo as `owner/name`, which of the two, and its number. */
interface GitHubLink { url: string, repo: string, kind: 'issues' | 'pull', number: number }

function readGitHubLink(field: string): GitHubLink | null {
  const url = field.trim()
  const match = url.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+)\/?(?:[?#].*)?$/)
  return match ? { url, repo: match[1], kind: match[2] as GitHubLink['kind'], number: Number(match[3]) } : null
}

/** The GitHub repo of a repo's `origin`, as `owner/name`, or null when its `origin` is not on GitHub. */
function readOriginRepo(repo: string): string | null {
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return url.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/)?.[1] ?? null
  } catch {
    return null
  }
}

/** The run that opened a pull request, by the branch it was opened from: a run's own branch. */
async function findRunOfPr(repo: string, link: string): Promise<{ ok: true, run: string } | { ok: false, error: string }> {
  const env = await readGhEnvironment()
  const pr = await new Promise<{ headRefName?: string, state?: string } | string>((resolve) => {
    execFile('gh', ['pr', 'view', link, '--json', 'headRefName,state'], { cwd: repo, env, timeout: 30_000, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) return resolve(stderr.trim() || err.message)
      try {
        resolve(JSON.parse(stdout) as { headRefName?: string, state?: string })
      } catch {
        resolve(`gh printed no pull request: ${stdout.trim()}`)
      }
    })
  })
  if (typeof pr === 'string') return { ok: false, error: `GitHub couldn't say which pull request this is: ${pr}` }
  const run = listRuns(repo).find((r) => r.state.branch === pr.headRefName)
  if (run === undefined) return { ok: false, error: `This pull request wasn't opened by a run of ${NAMES.product}, so there is nothing to continue. Start from its spec issue instead.` }
  if (pr.state !== 'OPEN') return { ok: false, error: 'This pull request is no longer open. Start from a spec issue instead.' }
  return { ok: true, run: run.state.id }
}

/**
 * Runs the debug command as an orchestrator of its own: detached, so that it goes on when the helper
 * and the app end, and writing nothing to the helper's pipes. Resolves once `isUnderway` holds, or the
 * run ended by itself; with what the debug command said if it was refused or crashed before that.
 */
async function spawnOrchestrator(repo: string, env: Record<string, string>, args: string[], isUnderway: () => boolean): Promise<{ ok: true } | { ok: false, errors: string[] }> {
  const node = findTool('node', env)!
  const errorsFolder = mkdtempSync(join(tmpdir(), 'pf-start-'))
  const errorsPath = join(errorsFolder, 'stderr.txt')
  const stderr = openSync(errorsPath, 'w')
  const child = spawn(node, ['--no-warnings', DEBUG_COMMAND, ...args], {
    cwd: repo, env, detached: true, stdio: ['ignore', 'ignore', stderr],
  })
  closeSync(stderr)
  let exitCode: number | null = null
  child.on('exit', (code) => { exitCode = code ?? 1 })
  // A run that could not be spawned at all says why, and the helper goes on.
  let spawnError: string | null = null
  child.on('error', (error) => { spawnError = error.message; exitCode = 1 })
  child.unref()
  while (!isUnderway() && exitCode === null) await new Promise((r) => setTimeout(r, 50))
  const result: { ok: true } | { ok: false, errors: string[] } = isUnderway() || (spawnError === null && exitCode !== EXIT_CODES.refused && exitCode !== EXIT_CODES.crashed)
    ? { ok: true }
    : { ok: false, errors: [...(spawnError ? [spawnError] : []), ...readFileSync(errorsPath, 'utf8').split('\n').filter(Boolean)] }
  rmSync(errorsFolder, { recursive: true, force: true })
  return result
}

/** A run of the list, by the repo group it is listed under and its id. */
function findRun(repo: string, id: string): (StoredRun & { repoKey: string }) | undefined {
  return listAllRuns().find((r) => (r.state.repo ?? r.repoKey) === repo && r.state.id === id)
}

/** Stop: asks the run's orchestrator to stop, as `stop` does; the run list shows it once it has. */
function stopRun(repo: string, id: string): void {
  const run = findRun(repo, id)
  const pid = run ? readLiveOrchestratorPid(run.runHome, run.state) : null
  if (pid === null) return send({ type: 'error', text: `The run ${id} is not running.` })
  try { process.kill(pid, 'SIGTERM') } catch { /* it ended on its own meanwhile */ }
}

/** Whether the run's flow file is no longer the flow snapshot it started with; a flow file that is gone
 * is left for `resume` to refuse. */
function isFlowChanged(repo: string, { runHome, state }: StoredRun): boolean {
  const flowPath = state.flowPath ?? join(repo, NAMES.flowsFolder, `${state.flowName}.yaml`)
  // A run of the flow that comes with project-flow goes on with the installed version of it.
  if (isShipped(flowPath)) return false
  const snapshotPath = join(runHome, 'flow.yaml')
  return existsSync(flowPath) && existsSync(snapshotPath) && readFileSync(flowPath, 'utf8') !== readFileSync(snapshotPath, 'utf8')
}

/** Why each run couldn't be continued with an answer it has, by its run home, until it is continued again. */
const continueFailures = new Map<string, string>()

function readContinueFailure({ runHome }: StoredRun): string | null {
  return continueFailures.get(runHome) ?? null
}

/** The runs a Continue is under way for, by repo and id, so that a second click starts nothing. */
const continuing = new Set<string>()

/**
 * Continue: resumes the run as `resume` does, with the shell's environment read again and the tools
 * checked. A run that is live already, or being continued, is left as it is. A flow file that changed
 * since the run started is said first, and Continue goes on with it only once told to.
 */
async function continueRun(repo: string, id: string, isFlowChangeAccepted: boolean, isWithAnswer = false): Promise<void> {
  const key = JSON.stringify([repo, id])
  if (continuing.has(key)) return
  const run = findRun(repo, id)
  if (!run) return send({ type: 'error', text: `There is no run ${id}.` })
  if (readLiveOrchestratorPid(run.runHome, run.state) !== null) return
  // Where an answer waits to be taken up, why the run couldn't go on is said at that answer, which stays saved.
  const isAnswerWaiting = readQuestionProgress(run, null).takingUp.nodes.size > 0
  const refuse = (errors: string[]): void => {
    if (isAnswerWaiting) continueFailures.set(run.runHome, errors.join(' '))
    if (!isWithAnswer) send({ type: 'continue-refused', repo, run: id, errors })
  }
  const path = run.state.repo
  if (!path) return refuse(['This run doesn\'t say which repo it is from; continue it with resume in the terminal.'])
  if (!isFlowChangeAccepted && isFlowChanged(path, run)) {
    if (isAnswerWaiting) continueFailures.set(run.runHome, 'The flow changed since this run started.')
    return send({ type: 'flow-changed', repo, run: id })
  }
  continuing.add(key)
  continueFailures.delete(run.runHome)
  try {
    const checked = isWithAnswer ? await readAnswerEnvironment() : await checkEnvironment()
    if ('problem' in checked) {
      // The app shows a tool problem of a Continue by itself; an answer that waits says it too.
      if (isAnswerWaiting) continueFailures.set(run.runHome, `${checked.problem.sentence}${checked.problem.command ? ` Run: ${checked.problem.command}` : ''}`)
      return
    }
    // Under way once `resume` wrote the run as running: its claim alone comes before its refusals.
    const isUnderway = (): boolean => findRun(repo, id)?.state.status === 'running'
    const spawned = await spawnOrchestrator(path, checked.env, ['resume', id, ...(isFlowChangeAccepted ? ['--accept-flow-changes'] : [])], isUnderway)
    if (!spawned.ok) refuse(spawned.errors.map((e) => e.replace(`${NAMES.cli}: `, '')))
  } catch (err) {
    refuse([(err as Error).message])
  } finally {
    continuing.delete(key)
  }
}

/** One question's answer: the user's own words, or the options they picked. */
const isAnswer = (a: unknown): boolean => (typeof a === 'string' && a.trim() !== '') || (Array.isArray(a) && a.length > 0 && a.every((p) => typeof p === 'string'))

/**
 * An answer from the app: saved in the run home, where a live run picks it up; a run that waits is
 * continued. `answer-saved` says so once it is saved, before the run goes on. A question that isn't
 * open, or an answer that doesn't fit it, is refused and saves nothing.
 */
async function saveAnswer(
  repo: string, id: string, questionId: string,
  { answers, comment, decided, attachments, decisions, test_paths: testPaths, changed }: { answers?: unknown, comment?: unknown, decided?: unknown, attachments?: unknown, decisions?: unknown, test_paths?: unknown, changed?: unknown },
): Promise<void> {
  const refuse = (error: string): void => send({ type: 'answer-refused', repo, run: id, question: questionId, errors: [error] })
  const run = findRun(repo, id)
  if (!run) return refuse(`There is no run ${id}.`)
  const open = readOpenQuestions(run.runHome, run.state).find((q) => q.id === questionId)
  if (!open) return refuse('This question is no longer open.')
  if (!Array.isArray(answers) || answers.length !== open.questions.length || !answers.every((a) => a === null || isAnswer(a))) return refuse(`Answer each of the ${open.questions.length} questions.`)
  // A skipped question has no answer: only one that can be skipped.
  const unskippable = open.questions.find((q, i) => answers[i] === null && q.can_skip !== true)
  if (unskippable) return refuse(`Decide "${String(unskippable.title)}": it can't be skipped.`)
  if (comment !== undefined && typeof comment !== 'string') return refuse('A comment must be text.')
  // At the merge approval, a gap decided there or a decision changed is a No of its own.
  if (decisions !== undefined) {
    if (open.kind !== 'changes' || answers[0] !== 'No') return refuse('Decisions can be changed only by sending the changes back at their merge approval.')
    const gaps = ((open.questions[0].changes ?? {}) as { gaps?: Record<string, unknown>[] }).gaps ?? []
    if (!Array.isArray(decisions) || decisions.length !== gaps.length || !decisions.every((d) => d === null || isAnswer(d))) return refuse(`Give a decision, or null, for each of the ${gaps.length} gaps.`)
    const unskippable = gaps.find((g, i) => decisions[i] === null && g.can_skip !== true)
    if (unskippable) return refuse(`Decide "${String(unskippable.title)}": it can't be skipped.`)
  }
  // The test paths as they were changed, added or removed on the plan screen, approved with the plan.
  if (testPaths !== undefined) {
    if (open.kind !== 'plan' || (answers[0] !== 'Yes' && answers[0] !== 'Later')) return refuse('Test paths are changed only by approving them with their plan.')
    const isStep = (step: Record<string, unknown>): boolean => typeof step === 'object' && step !== null && isAnswer(step.do) && isAnswer(step.see)
    const isPath = (path: Record<string, unknown>): boolean => typeof path === 'object' && path !== null && typeof path.id === 'string' && isAnswer(path.title) && typeof path.needs === 'string'
    if (!Array.isArray(testPaths) || !testPaths.every(isPath)) return refuse('Give each test path a title and what it needs to start.')
    if (!testPaths.every((path) => Array.isArray(path.steps) && path.steps.length > 0 && path.steps.every(isStep))) return refuse('Give each test path its steps, each with what to do and what you should see.')
  }
  // An earlier answer of the planning, or a small thing decided there, changed in a round or at the plan approval.
  if (changed !== undefined) {
    if (open.isRound !== true && (open.kind !== 'plan' || answers[0] !== 'No')) return refuse('Earlier answers can be changed only in an agent\'s round, or by sending the plan back at its approval.')
    const isChange = (c: unknown): boolean => typeof c === 'object' && c !== null && typeof (c as { title?: unknown }).title === 'string' && isAnswer((c as { answer?: unknown }).answer)
    if (!Array.isArray(changed) || !changed.every(isChange)) return refuse('Give each changed answer its "title" and its new "answer".')
  }
  const hasChanges = Array.isArray(changed) && changed.length > 0
  const merge = (open.questions[0].merge ?? null) as { offBecause?: string | null } | null
  if (answers[0] === 'Yes' && merge?.offBecause) return refuse(`Merge is off while the gates are red: ${merge.offBecause}.`)
  if (open.isApproval && answers[0] === 'No' && decisions === undefined && !hasChanges && (typeof comment !== 'string' || comment.trim() === '')) return refuse('Say what to change: a No needs a comment.')
  const decidedCount = open.decided?.length ?? 0
  if (decided !== undefined && (!Array.isArray(decided) || decided.length !== decidedCount || !decided.every((d) => typeof d === 'string' && d.trim() !== ''))) return refuse(`Keep or change each of the ${decidedCount} things decided for you.`)
  if (attachments !== undefined && open.isRound !== true) return refuse('Files can be attached only to an agent\'s round of questions.')
  if (attachments !== undefined && (!Array.isArray(attachments) || !attachments.every((a) => typeof a === 'string'))) return refuse('Attach files by their paths.')
  const files = (attachments ?? []) as string[]
  const missing = files.find((file) => !isAbsolute(file) || !existsSync(file) || !statSync(file).isFile())
  if (missing !== undefined) return refuse(`There is no file ${missing} to attach.`)
  // Copied into the run home, where the session can read them however long the answer waits.
  const folder = join(run.runHome, 'attachments', questionId)
  const copies = files.map((file, i) => join(folder, files.findIndex((f) => basename(f) === basename(file)) === i ? basename(file) : `${i + 1}-${basename(file)}`))
  const body = { answers, ...typeof comment === 'string' && { comment }, ...decided !== undefined && { decided }, ...copies.length && { attachments: copies }, ...decisions !== undefined && { decisions }, ...testPaths !== undefined && { test_paths: testPaths }, ...hasChanges && { changed } }
  try {
    if (files.length) mkdirSync(folder, { recursive: true })
    files.forEach((file, i) => copyFileSync(file, copies[i]))
    writeFileAtomically(buildAnswerPath(run.runHome, questionId), JSON.stringify(body, null, 2) + '\n')
  } catch (err) {
    return refuse(`Your answer couldn't be saved: ${(err as Error).message}`)
  }
  send({ type: 'answer-saved', repo, run: id, question: questionId })
  continueAnswered(repo, run, true)
  sendRuns()
}

/**
 * Half-made answers from the app, kept in the run home so that they survive quitting the app: one entry
 * per question, null where nothing is decided yet. Saving them sends nothing on to the run.
 */
function saveDraft(repo: string, id: string, questionId: string, draft: unknown): void {
  const refuse = (error: string): void => send({ type: 'draft-refused', repo, run: id, question: questionId, errors: [error] })
  const run = findRun(repo, id)
  if (!run) return refuse(`There is no run ${id}.`)
  const open = readOpenQuestions(run.runHome, run.state).find((q) => q.id === questionId)
  if (!open) return refuse('This question is no longer open.')
  // An entry is null until the question is reached, then an answer or skipped.
  const isEntry = (e: unknown): boolean => e === null || (typeof e === 'object' && !Array.isArray(e) && (
    (e as { skipped?: unknown }).skipped === true || isAnswer((e as { answer?: unknown }).answer)))
  if (!Array.isArray(draft) || draft.length !== open.questions.length || !draft.every(isEntry)) return refuse(`A draft has one entry for each of the ${open.questions.length} questions: null, an answer or skipped.`)
  writeFileAtomically(buildDraftPath(run.runHome, questionId), JSON.stringify({ draft }, null, 2) + '\n')
  sendRuns()
  if (open.prChecklist) {
    const decisions = (draft as ({ answer?: string | string[], skipped?: true } | null)[]).map((e) => e?.answer ?? null)
    void keepChecklistOf(run, questionId, buildChecklistGaps(open.questions, decisions)).catch(() => { /* written later, when the next refresh finds it unwritten */ })
  }
}

/** The shell's environment for the calls to GitHub, read once; read again while the shell doesn't answer. */
let ghEnvironment: Promise<Record<string, string> | null> | null = null

/** The environment `gh` runs in: the shell's, so that it finds the developer's login. */
async function readGhEnvironment(): Promise<NodeJS.ProcessEnv> {
  ghEnvironment ??= readShellEnvironment()
  const env = await ghEnvironment
  if (env === null) ghEnvironment = null
  return env ?? process.env
}

/** Writes a question's decisions to the run branch's PR checklist; one GitHub doesn't take yet is written later. */
async function keepChecklistOf({ runHome, state }: StoredRun, questionId: string, gaps: ChecklistGap[]): Promise<void> {
  keepChecklist(runHome, questionId, buildPrTarget(state), gaps, await readGhEnvironment())
}

/** How often a checklist GitHub didn't take is tried again. */
const CHECKLIST_RETRY_MS = 5_000

/** When each unwritten checklist was last tried, by run home and question id. */
const checklistTried = new Map<string, number>()

/** Writes each checklist GitHub didn't take yet, of a run or of an orchestrator that couldn't reach it. */
function writeUnwrittenChecklists(runs: StoredRun[]): void {
  for (const { runHome } of runs) {
    for (const id of listUnwrittenChecklists(runHome)) {
      const key = JSON.stringify([runHome, id])
      if (Date.now() - (checklistTried.get(key) ?? 0) < CHECKLIST_RETRY_MS) continue
      checklistTried.set(key, Date.now())
      void readGhEnvironment().then((env) => writeChecklist(runHome, id, env)).catch(() => { /* tried again on a later refresh */ })
    }
  }
}

/** How often the pull request of a run that waits at its merge is looked at on GitHub. */
const PR_CHECK_MS = 30_000

/** When each waiting merge's pull request was last looked at, by run home and question id. */
const prChecked = new Map<string, number>()

/**
 * While a run waits at a merge approval that merges, its pull request is looked at on GitHub: merged
 * there finishes the run, closed there stops it. Either is saved as the answer, and the run continued.
 */
function watchMergingPrs(runs: (StoredRun & { repoKey: string })[]): void {
  for (const run of runs) {
    const { runHome, state } = run
    if (state.status !== 'waiting' || state.reason !== 'question') continue
    for (const open of readOpenQuestions(runHome, state)) {
      if (open.kind !== 'changes' || open.questions[0]?.merge === undefined || existsSync(buildAnswerPath(runHome, open.id))) continue
      const key = JSON.stringify([runHome, open.id])
      if (Date.now() - (prChecked.get(key) ?? 0) < PR_CHECK_MS) continue
      prChecked.set(key, Date.now())
      void readPrState(buildPrTarget(state).repo, state.branch).then((prState) => {
        if (prState !== 'MERGED' && prState !== 'CLOSED') return
        // Answered meanwhile: the user's own answer wins.
        if (existsSync(buildAnswerPath(runHome, open.id))) return
        const body = prState === 'MERGED'
          ? { answers: ['Yes'], onGitHub: 'merged' }
          : { answers: ['No'], comment: 'The pull request was closed on GitHub.', onGitHub: 'closed' }
        writeFileAtomically(buildAnswerPath(runHome, open.id), JSON.stringify(body, null, 2) + '\n')
        continueAnswered(state.repo ?? run.repoKey, run, true)
      }).catch(() => { /* looked at again later */ })
    }
  }
}

/** The state of a branch's pull request on GitHub (OPEN, MERGED or CLOSED), or null when GitHub can't say. */
async function readPrState(repo: string, branch: string): Promise<string | null> {
  const env = await readGhEnvironment()
  return new Promise((resolve) => {
    execFile('gh', ['pr', 'view', branch, '--json', 'state', '--jq', '.state'], { cwd: repo, env, timeout: 30_000, encoding: 'utf8' }, (err, stdout) => {
      resolve(err ? null : stdout.trim() || null)
    })
  })
}

/** How often the list of the run the app shows is looked at while the run waits for you in it. */
const LIST_CHECK_MS = 60_000

/** Each list looked at, by its run home: in which wait, when last, and whether a look is under way. */
const listChecks = new Map<string, { wait: string, at: number, isUnderway: boolean }>()

/** The version to compare a list with in this wait: from the run's last read of it, or noted by a helper in the same wait. */
function readListVersion(runHome: string, wait: string): ListVersion | null {
  try {
    const noted = JSON.parse(readFileSync(buildListVersionPath(runHome), 'utf8')) as ListVersion
    return noted.wait === undefined || noted.wait === wait ? noted : null
  } catch {
    return null
  }
}

/** The wait a run is in, by when its orchestrator let go of it: a run continued since waits anew. */
const readWait = ({ state }: StoredRun): string => state.endedAt ?? ''

/**
 * While a run waits for you inside a growing list, such as a map whose tickets change on GitHub, the
 * list's own cheap command says whether it changed, and only then is the run continued, which reads it
 * again. It is compared with the version from the run's last read; when the run couldn't note one, the
 * first look of a wait only notes it, for every waiting run. The other looks are for the run the app shows.
 */
function watchWaitingLists(runs: (StoredRun & { repoKey: string })[]): void {
  for (const run of runs) {
    const repo = run.state.repo ?? run.repoKey
    const block = findWaitingList(run)
    if (block === null || readLiveOrchestratorPid(run.runHome, run.state) !== null) continue
    const wait = readWait(run)
    const last = listChecks.get(run.runHome)
    const isNoted = readListVersion(run.runHome, wait) !== null
    const isShown = shown?.repo === repo && shown.run === run.state.id
    if (last?.isUnderway || (isNoted && !isShown) || (last?.wait === wait && Date.now() - last.at < LIST_CHECK_MS)) continue
    listChecks.set(run.runHome, { wait, at: Date.now(), isUnderway: true })
    void checkList(repo, run, block.list_version).catch(() => { /* looked at again later */ }).finally(() => {
      listChecks.set(run.runHome, { wait, at: Date.now(), isUnderway: false })
    })
  }
}

/** Looks at a list once: continues the run when it has another version than before. A version that can't be read changes nothing. */
async function checkList(repo: string, run: StoredRun, command: string): Promise<void> {
  const rendered = render(command, buildTemplateScope(run.state, run.runHome))
  if (!rendered.ok) return
  const version = await readCommandOutput(rendered.text, run.state.worktree)
  const wait = readWait(run)
  // Answered or continued meanwhile: the run reads the list itself.
  const now = findRun(repo, run.state.id)
  if (version === null || now?.state.status !== 'waiting' || readWait(now) !== wait) return
  const before = readListVersion(run.runHome, wait)
  if (before?.version === version) return
  // Noted first, so that a change continues the run once, also when it can't be continued.
  writeFileAtomically(buildListVersionPath(run.runHome), JSON.stringify({ wait, version } satisfies ListVersion) + '\n')
  if (before !== null) await continueRun(repo, run.state.id, false)
}

/** What a flow's command prints, run as the run's shell nodes are; null when it fails or prints nothing. */
async function readCommandOutput(command: string, cwd: string): Promise<string | null> {
  const env = await readGhEnvironment()
  return new Promise((resolve) => {
    execFile('sh', ['-c', command], { cwd, env, timeout: 30_000, encoding: 'utf8' }, (err, stdout) => resolve(err ? null : stdout.trim() || null))
  })
}

/** Writes a file whole, as it is read at any moment. */
function writeFileAtomically(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, path)
}

/** The answers each waiting run was already continued with, by repo, id and answered questions, so
 * that a Continue the helper tries by itself is tried once. */
const continuedWithAnswers = new Set<string>()

/** A run that waits for answers it now has is continued; a live run picks its answers up by itself. */
function continueAnswered(repo: string, { runHome, state }: StoredRun, isAsked = false): void {
  if (state.status !== 'waiting' || state.reason !== 'question' || readLiveOrchestratorPid(runHome, state) !== null) return
  const answered = readOpenQuestions(runHome, state).filter((q) => existsSync(buildAnswerPath(runHome, q.id))).map((q) => q.id)
  if (!answered.length || continuing.has(JSON.stringify([repo, state.id]))) return
  const key = JSON.stringify([repo, state.id, answered])
  if (continuedWithAnswers.has(key) && !isAsked) {
    // It was continued with them, and waits again: said once, so that it never shows as continuing for ever.
    if (!continueFailures.has(runHome)) continueFailures.set(runHome, 'The run waits again without having taken your answer up.')
    return
  }
  continuedWithAnswers.add(key)
  void continueRun(repo, state.id, false, true)
}

function send(message: unknown): void {
  process.stdout.write(JSON.stringify(message) + '\n')
}

/** How often the run homes are read again, so that the app is live for every run. */
const POLL_MS = 300

let lastSent = ''
let lastSentView = ''
let lastSentTime = ''

/** Why each run that needed you did when the run homes were last read, by repo and id; null before the first read. */
let neededYou: Map<string, Set<string>> | null = null

/** What a run needs you for, one entry per thing you are told about: its questions, each item that gave
 * up, each node that failed, an answer it couldn't go on with, or that it stopped. */
function listNeeds(run: StoredRun): Set<string> {
  const { state } = run
  if (!isNeedingYou(run)) return new Set()
  const { questions, takingUp } = readQuestionProgress(run, readContinueFailure(run))
  if (state.status === 'stopped') return new Set(['stopped'])
  const needs = listGivenUp(state).map((g) => `item ${g.key}`)
  needs.push(...questions.map((q) => `question ${q.id}`))
  if (takingUp.problem !== null) needs.push('answer')
  if (state.reason === 'needs-you') needs.push(...Object.entries(state.nodes).filter(([, n]) => n.status === 'failed' && n.items === undefined).map(([id]) => `node ${id}`))
  return new Set(needs.length ? needs : ['waiting'])
}

/** Sends a `needs-you` message for each run that needs you for something it didn't at the last read: once
 * when an item gives up, though the run is live, and not again when the run then waits because of it. Runs
 * that already needed you when the helper opened send none: the app counts them, but they are not news. */
function sendNeedsYou(runs: (StoredRun & { repoKey: string })[]): void {
  const now = new Map<string, Set<string>>()
  for (const run of runs) {
    const { state, repoKey } = run
    const needs = listNeeds(run)
    if (!needs.size) continue
    const key = JSON.stringify([state.repo ?? repoKey, state.id])
    now.set(key, needs)
    if (neededYou === null) continue
    const fresh = [...needs].filter((need) => !neededYou!.get(key)?.has(need))
    const tell = (line: string): void => send({ type: 'needs-you', repo: state.repo ?? null, id: state.id, line })
    const freshItems = state.status === 'running' ? listGivenUp(state).filter((g) => fresh.includes(`item ${g.key}`)) : []
    if (freshItems.length) tell(describeGivenUp(state, freshItems))
    if (fresh.length > freshItems.length) tell(describeRun(run))
  }
  neededYou = now
}

/** The usage limits already continued after their reset, by repo, id and reset time, so that each is
 * continued once; a run that hits the limit again has a new reset time. */
const continuedAfterReset = new Set<string>()

/** Continues each run a usage limit stopped once its reset time has passed, unless that is turned off.
 * A run whose reset time is unknown is left for the user. */
function continueAfterReset(runs: (StoredRun & { repoKey: string })[]): void {
  if (!readSettings().isContinuedAfterReset) return
  for (const { state, repoKey } of runs) {
    if (!isStoppedByUsageLimit(state) || state.resetsAt === undefined || Date.parse(state.resetsAt) > Date.now()) continue
    const repo = state.repo ?? repoKey
    const key = JSON.stringify([repo, state.id, state.resetsAt])
    if (continuedAfterReset.has(key)) continue
    continuedAfterReset.add(key)
    void continueRun(repo, state.id, false)
  }
}

/** Sends the run list, the view of the run the app shows, and its times while they are shown, each when it changed since it was last sent. */
function sendRuns(): void {
  const runs = listAllRuns()
  continueAfterReset(runs)
  writeUnwrittenChecklists(runs)
  watchMergingPrs(runs)
  watchWaitingLists(runs)
  // An answer saved just as its run decided to wait is not lost: the run is continued with it.
  for (const run of runs) continueAnswered(run.state.repo ?? run.repoKey, run)
  const groups = buildRepoGroups(runs)
  sendNeedsYou(runs)
  const message = JSON.stringify({ type: 'runs', repos: groups, usageLimit: buildUsageLimit(runs) })
  if (message !== lastSent) {
    lastSent = message
    process.stdout.write(message + '\n')
  }
  const find = (named: ShownRun | null): StoredRun | undefined => named === null ? undefined : runs.find((r) => (r.state.repo ?? r.repoKey) === named.repo && r.state.id === named.run)
  const run = find(shown)
  if (shown !== null && run !== undefined) {
    const view = JSON.stringify(buildRunView(shown.repo, run, isNeedingYou(run), readContinueFailure(run)))
    if (view !== lastSentView) process.stdout.write(view + '\n')
    lastSentView = view
  }
  const timedRun = find(timed)
  if (timed !== null && timedRun !== undefined) {
    const time = JSON.stringify(buildTimeView(timed.repo, timedRun))
    if (time !== lastSentTime) process.stdout.write(time + '\n')
    lastSentTime = time
  }
}

function receive(line: string): void {
  let message: {
    type?: unknown, acceptFlowChanges?: unknown, isOn?: unknown, path?: unknown, repo?: unknown, run?: unknown, flow?: unknown, inputs?: unknown
    name?: unknown, owner?: unknown, isPrivate?: unknown, parent?: unknown
    question?: unknown, answers?: unknown, comment?: unknown, draft?: unknown, decided?: unknown, attachments?: unknown
  } | null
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
    // Read ahead, so that an answer sent from here goes on without waiting for the shell.
    if (shown) void readGhEnvironment()
    sendRuns()
  }
  if (message?.type === 'show-time') {
    timed = typeof message.repo === 'string' && typeof message.run === 'string' ? { repo: message.repo, run: message.run } : null
    lastSentTime = ''
    sendRuns()
  }
  if (message?.type === 'start' && typeof message.repo === 'string' && typeof message.flow === 'string') {
    void startFlow(message.repo, message.flow, (message.inputs ?? {}) as Record<string, unknown>)
  }
  if (message?.type === 'stop' && typeof message.repo === 'string' && typeof message.run === 'string') stopRun(message.repo, message.run)
  if (message?.type === 'continue' && typeof message.repo === 'string' && typeof message.run === 'string') void continueRun(message.repo, message.run, message.acceptFlowChanges === true)
  if (message?.type === 'set-continue-after-reset' && typeof message.isOn === 'boolean') {
    writeSettings({ ...readSettings(), isContinuedAfterReset: message.isOn })
    sendRuns()
  }
  if (message?.type === 'check-tools') void readCheckedEnvironment()
  if (message?.type === 'answer' && typeof message.repo === 'string' && typeof message.run === 'string' && typeof message.question === 'string') {
    void saveAnswer(message.repo, message.run, message.question, message)
  }
  if (message?.type === 'draft' && typeof message.repo === 'string' && typeof message.run === 'string' && typeof message.question === 'string') {
    saveDraft(message.repo, message.run, message.question, message.draft)
  }
  if (message?.type === 'list-flows' && typeof message.repo === 'string') sendFlows(message.repo)
  if (message?.type === 'list-owners') void sendOwners()
  if (message?.type === 'create-repo' && typeof message.name === 'string' && (typeof message.path === 'string' || typeof message.parent === 'string')) {
    // Private unless the message says otherwise in so many words.
    const repo = { name: message.name.trim(), owner: typeof message.owner === 'string' ? message.owner : '', isPrivate: message.isPrivate !== false }
    void createProject(typeof message.path === 'string' ? { folder: message.path } : { parent: String(message.parent) }, repo)
  }
}

sendRuns()
setInterval(sendRuns, POLL_MS)
// The helper ends with the app; the runs it started go on without it.
createInterface({ input: process.stdin }).on('line', receive).on('close', () => process.exit(0))
