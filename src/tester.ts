// The tester: walks the approved test paths in the real app on an iOS simulator, on video, and only
// reports. The orchestrator owns the simulator: it makes it, gives each session its device and state
// folder, and cleans up after every session, also a killed one.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { AgentResult } from './agent.ts'
import { runGit } from './git.ts'
import { NAMES } from './names.ts'
import type { Caller, RunContext } from './orchestrator.ts'
import { readLastLines } from './shell.ts'
import { isAlive, type CommandResult } from './supervisor.ts'
import { parseDuration, type TestNode } from './flow.ts'
import { render } from './template.ts'

/** How a test node's run ends, as `runNode` records it. */
export interface TesterOutcomes {
  pass: (text: string) => 'done' | 'failed'
  fail: (text: string, failure: string) => 'failed'
  skip: (text: string) => 'skipped'
  interrupt: (text?: string) => 'interrupted'
}

/** One approved test path, as the plan has it. */
export interface TestPath {
  id: string, title: string, needs: string, steps: { do: string, see: string }[], missing?: string[], changed?: boolean
}

export type StepResult = 'passed' | 'mismatch' | 'not-tested'

/** One step as the report has it: its result, whether it needed a second try, and the second of the video at which it starts. */
export interface StepReport {
  step: number, do: string, see: string, result: StepResult, retried: boolean, not_tested_because?: string, video_at?: number
}

/** What the session saw that differs from the test path or its design. */
export interface Mismatch {
  step: number, kind: 'does-not-work' | 'differs-from-design' | 'broken-on-the-way', expected: string, seen: string
  /** The screenshot of the app, and the design it was compared with, if any. */
  screenshot?: string, design?: string
  /** Where the difference is, as a box in each picture. */
  where?: { app?: Box, design?: Box }
}

export interface Box { x: number, y: number, width: number, height: number }

/** One test path as the tester walked it; it passes only if every step passed. */
export interface PathReport {
  id: string, title: string, result: StepResult, not_tested_because?: string, video?: string
  steps: StepReport[], mismatches: Mismatch[], tool_problems: string[]
}

export interface TestReport { paths: PathReport[] }

/** What the start session read from the test setup: how to get the app and its backend going. */
interface StartApp {
  copy?: string[], backend?: string | null, ready?: string | null, seed?: string | null
  build: string, app: string, bundle: string, missing?: string | null
}

/** How long the backend may take to answer its `ready` command. */
const BACKEND_READY_MS = 120_000

const TEST_DIR_ENV = `${NAMES.envPrefix}TEST_DIR`

/** Told to the start session after its own prompt: what to write, and where. */
const START_APP_FORMAT = (dir: string, repo: string): string => `## What you hand over

Run nothing that starts the app or its backend, and build nothing: the orchestrator does that with
the commands you write down. The developer's own checkout, which has the git-ignored files, is
${repo}. Write ${dir}/start.json (also in $${TEST_DIR_ENV}), as JSON:

{
  "copy": ["git-ignored files the test setup names, such as .env, relative to the repo root"],
  "backend": "the command that runs the backend on this Mac in the foreground, or null",
  "ready": "a command that succeeds once the backend answers, or null",
  "seed": "the command that fills in the test data, or null",
  "build": "the command that makes a Release build of the app for the iOS simulator",
  "app": "where the build puts the .app, relative to the repo root",
  "bundle": "the app's bundle id",
  "missing": "what the test setup lacks to start the app, in one sentence, or null"
}`

/** Told to each test path's session after its own prompt: its device, its path and its report. */
function buildWalkFacts(path: TestPath, dir: string, udid: string, bundle: string, designs: string[]): string {
  return `## Your device and your test path

The app ${bundle} is open on the booted simulator ${udid}, and the video is recording. Drive it with
\`agent-device\`; your own state folder is set in $AGENT_DEVICE_STATE_DIR, so you need no device
selection. Do not close the app, stop the recording or stop the daemon: the orchestrator does.

Test path "${path.title}". It needs: ${path.needs}

${path.steps.map((step, i) => `${i + 1}. ${step.do}. You see: ${step.see}`).join('\n')}

${designs.length ? `The designs to compare the screens with, by layout and words:\n${designs.map((d) => `- ${d}`).join('\n')}` : 'There is no design: check only whether things work.'}

Save every screenshot in ${dir}. When you are done, write ${dir}/report.json (also in $${TEST_DIR_ENV}):

{
  "steps": [{ "step": 1, "result": "passed" | "mismatch" | "not-tested", "retried": false,
              "not_tested_because": "only for not-tested", "started_at": <unix seconds, from \`date +%s\`, when you began the step> }],
  "mismatches": [{ "step": 1, "kind": "does-not-work" | "differs-from-design" | "broken-on-the-way",
                   "expected": "", "seen": "", "screenshot": "the file in ${dir}", "design": "the design file, if any",
                   "where": { "app": { "x": 0, "y": 0, "width": 0, "height": 0 }, "design": { "x": 0, "y": 0, "width": 0, "height": 0 } } }],
  "tool_problems": ["anything that was the tool's fault and not the app's"]
}`
}

export async function runTester(
  run: RunContext, node: TestNode, caller: Caller, n: number, scope: Record<string, unknown>, { pass, fail, skip, interrupt }: TesterOutcomes,
): Promise<'done' | 'failed' | 'skipped' | 'interrupted'> {
  const { store, state, supervisor, sessionLauncher } = run
  const { item } = caller
  const event = (mark: 'start' | 'ok' | 'fail' | 'wait', text: string): void => store.appendEvent({ item, node: node.id, n, mark, text })
  event('start', 'tester')
  const file = render(node.test_paths, scope)
  if (!file.ok) return fail(`not rendered · ${file.error}`, file.error)
  const kept = existsSync(file.text) ? JSON.parse(readFileSync(file.text, 'utf8')) as { test_paths?: TestPath[], no_test_paths?: string } : {}
  const paths = kept.test_paths ?? []
  if (!paths.length) return skip(`nothing to test · ${kept.no_test_paths ?? 'no test paths were approved'}`)

  const dir = join(run.runHome, 'tests', `${node.id}-${n}`)
  // Two runs testing at once would start their backends on the same port.
  if (!await takeTesterLock(run.stopSignal, () => event('wait', 'another run is testing on this Mac · waiting until it is done'))) return interrupt()
  try {
    return await walkPaths()
  } finally {
    releaseTesterLock()
  }

  async function walkPaths(): Promise<'done' | 'failed' | 'interrupted'> {
  const logFolder = store.makeLogFolder(item, node.id, n)
  mkdirSync(dir, { recursive: true })
  const toolLog = join(logFolder, 'tools.log')
  /** Runs one command of the setup, killed like any child of the run on a stop. */
  const tool = async (file: string, args: string[], opts: { cwd?: string, env?: Record<string, string>, timeoutMs?: number, signal?: AbortSignal } = {}): Promise<CommandResult> => {
    const result = await supervisor.spawn(file, args, { cwd: opts.cwd ?? appDir, item, node: node.id, env: { ...process.env, ...opts.env }, timeoutMs: opts.timeoutMs, signal: opts.signal })
    writeFileSync(toolLog, `$ ${file} ${args.join(' ')}\n${result.combined}`, { flag: 'a' })
    return result
  }
  /** Runs one command of the cleanup, which must run also while the run stops. */
  const cleanUp = (file: string, args: string[], env: Record<string, string> = {}): void => {
    const result = spawnSync(file, args, { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60_000 })
    writeFileSync(toolLog, `$ ${file} ${args.join(' ')}\n${result.stdout ?? ''}${result.stderr ?? ''}`, { flag: 'a' })
  }
  const sessionTimeoutMs = (): number | undefined => {
    const timeout = node.timeout ?? run.flow.defaults.timeout
    return timeout === undefined ? undefined : parseDuration(timeout) ?? undefined
  }
  const launch = (prompt: string, cwd: string, env: Record<string, string>, folder: string): Promise<AgentResult> => {
    mkdirSync(folder, { recursive: true })
    return sessionLauncher.run({
      prompt, cwd, env, logFolder: folder, timeoutMs: sessionTimeoutMs(), supervisor, item, node: node.id, signal: run.sessionStop.signal,
      onToolCalled: (summary) => store.appendEvent({ item, node: node.id, n, mark: 'tool', text: summary }),
    })
  }

  // A worktree of the run branch as it is, so that what the build makes never reaches the run branch.
  const appDir = join(dir, 'app')
  runGit(state.worktree, 'worktree', 'add', '-q', '--detach', appDir, 'HEAD')
  let udid: string | undefined
  let backendRun: Promise<CommandResult> | undefined
  const backendStop = new AbortController()
  const reports: PathReport[] = []
  try {
    // ---- The simulator: one iPhone on the newest installed iOS, in light mode.
    const runtimes = await tool('xcrun', ['simctl', 'list', 'runtimes', '-j'])
    const device = pickDevice(runtimes.stdout)
    if (device === null) return finish(notTestedAll(paths, 'no iOS simulator runtime with an iPhone is installed'))
    const created = await tool('xcrun', ['simctl', 'create', `${NAMES.product} ${state.id}`, device.type, device.runtime])
    udid = created.stdout.trim()
    await tool('xcrun', ['simctl', 'boot', udid])
    await tool('xcrun', ['simctl', 'bootstatus', udid])
    await tool('xcrun', ['simctl', 'ui', udid, 'appearance', 'light'])
    event('start', `simulator ${udid} · ${device.type.split('.').at(-1)} · ${device.runtime.split('.').at(-1)}`)

    // ---- The app: the start session reads the test setup; the orchestrator builds and starts it.
    const startPrompt = render(node.startPrompt, scope)
    if (!startPrompt.ok) return fail(`not rendered · ${startPrompt.error}`, startPrompt.error)
    const startSession = await launch(`${startPrompt.text}\n\n${START_APP_FORMAT(dir, run.repo)}`, appDir, { [TEST_DIR_ENV]: dir }, join(logFolder, 'start'))
    if (run.stopSignal.aborted) return interrupt()
    if (startSession.outcome !== 'success') return finish(notTestedAll(paths, `the session that reads the test setup ended with ${startSession.outcome}`))
    const start = readStartApp(join(dir, 'start.json'))
    if (!start.ok) return finish(notTestedAll(paths, start.error))
    for (const name of start.app.copy ?? []) {
      const from = join(run.repo, name)
      if (!existsSync(from)) return finish(notTestedAll(paths, `the git-ignored file ${name} the test setup names is not in ${run.repo}`))
      cpSync(from, join(appDir, name), { recursive: true })
    }
    if (start.app.backend) {
      // It runs until the last path is walked, in its own process group, and is stopped with it.
      const backend = start.app.backend
      event('start', `backend · $ ${backend}`)
      backendRun = tool('sh', ['-c', backend], { signal: backendStop.signal })
      let hasEnded = false
      void backendRun.then(() => { hasEnded = true })
      const deadline = Date.now() + BACKEND_READY_MS
      for (;;) {
        if (run.stopSignal.aborted) return interrupt()
        if (hasEnded) return finish(notTestedAll(paths, `the backend stopped before it was ready: ${readLastLines((await backendRun).combined, 5)}`))
        if (!start.app.ready || (await tool('sh', ['-c', start.app.ready])).exitCode === 0) break
        if (Date.now() > deadline) return finish(notTestedAll(paths, `the backend was not ready after ${BACKEND_READY_MS / 1000} s`))
        await new Promise((r) => setTimeout(r, 500))
      }
    }
    if (start.app.seed) {
      const seeded = await tool('sh', ['-c', start.app.seed], { timeoutMs: sessionTimeoutMs() })
      if (run.stopSignal.aborted) return interrupt()
      if (seeded.exitCode !== 0) return finish(notTestedAll(paths, `filling in the test data failed: ${readLastLines(seeded.combined, 5)}`))
    }
    const built = await tool('sh', ['-c', start.app.build], { timeoutMs: sessionTimeoutMs() })
    if (run.stopSignal.aborted) return interrupt()
    if (built.exitCode !== 0) return finish(notTestedAll(paths, `the Release build failed: ${readLastLines(built.combined, 5)}`))
    const app = isAbsolute(start.app.app) ? start.app.app : join(appDir, start.app.app)
    await tool('xcrun', ['simctl', 'install', udid, app])
    event('start', `${start.app.bundle} installed`)

    // ---- A tap must arrive before the first path; a simulator that ignores touches is restarted once.
    /** Opens the app and taps the status bar, where a tap changes nothing on the path. */
    const tapsArrive = async (attempt: number): Promise<boolean> => {
      const env = { AGENT_DEVICE_STATE_DIR: join(dir, `tap-check-${attempt}`), AGENT_DEVICE_NO_UPDATE_NOTIFIER: '1' }
      try {
        await tool('agent-device', ['open', start.app.bundle, '--platform', 'ios', '--udid', udid!], { env })
        const tapped = await tool('agent-device', ['press', '10', '10'], { env })
        return tapped.exitCode === 0
      } finally {
        cleanUp('agent-device', ['close'], env)
        cleanUp('agent-device', ['daemon', 'stop', '--clean'], env)
      }
    }
    if (!await tapsArrive(1)) {
      if (run.stopSignal.aborted) return interrupt()
      event('wait', 'a tap did not arrive · restarting the simulator')
      await tool('xcrun', ['simctl', 'shutdown', udid])
      await tool('xcrun', ['simctl', 'boot', udid])
      await tool('xcrun', ['simctl', 'bootstatus', udid])
      if (!await tapsArrive(2)) return finish(notTestedAll(paths, 'taps don\'t arrive on the simulator, also after a restart'))
    }

    // ---- The test paths, one session each, never beyond its path.
    const designs = readDesigns(node, scope)
    for (const [i, path] of paths.entries()) {
      if (run.stopSignal.aborted) return interrupt()
      if (path.missing?.length) {
        reports.push(notTested(path, `it needs ${path.missing.join(', ')}, which the test setup doesn't have`))
        event('fail', `test path ${i + 1} · ${path.title} · not tested`)
        continue
      }
      const pathDir = join(dir, `path-${i + 1}`)
      const stateDir = join(pathDir, 'agent-device')
      mkdirSync(stateDir, { recursive: true })
      const env = { AGENT_DEVICE_STATE_DIR: stateDir, AGENT_DEVICE_NO_UPDATE_NOTIFIER: '1', [TEST_DIR_ENV]: pathDir }
      const video = join(pathDir, 'video.mp4')
      event('start', `test path ${i + 1} of ${paths.length} · ${path.title}`)
      let session: AgentResult | undefined
      let recordStart = 0
      try {
        await tool('agent-device', ['open', start.app.bundle, '--platform', 'ios', '--udid', udid], { env })
        await tool('agent-device', ['record', 'start', video], { env })
        recordStart = Date.now() / 1000
        const prompt = render(node.prompt, scope)
        if (!prompt.ok) return fail(`not rendered · ${prompt.error}`, prompt.error)
        session = await launch(`${prompt.text}\n\n${buildWalkFacts(path, pathDir, udid, start.app.bundle, designs)}`, appDir, env, join(logFolder, `path-${i + 1}`))
      } finally {
        // Also after a killed session: the video is finished, and nothing of the tool keeps running.
        cleanUp('agent-device', ['record', 'stop'], env)
        cleanUp('agent-device', ['close'], env)
        cleanUp('agent-device', ['daemon', 'stop', '--clean'], env)
      }
      if (run.stopSignal.aborted) return interrupt()
      const report = readPathReport(path, join(pathDir, 'report.json'), session, recordStart, pathDir)
      reports.push({ ...report, video })
      event(report.result === 'passed' ? 'ok' : 'fail', `test path ${i + 1} · ${path.title} · ${report.result}`)
    }
    return finish(reports)
  } finally {
    backendStop.abort()
    await backendRun
    if (udid !== undefined) {
      cleanUp('xcrun', ['simctl', 'shutdown', udid])
      cleanUp('xcrun', ['simctl', 'delete', udid])
    }
    cleanUp('git', ['-C', state.worktree, 'worktree', 'remove', '--force', appDir])
  }
  }

  /** Writes the report to the run home and makes it the node's output. */
  function finish(report: PathReport[]): 'done' | 'failed' {
    const full: TestReport = { paths: report }
    writeFileSync(`${join(dir, 'report.json')}.tmp`, JSON.stringify(full, null, 2) + '\n')
    renameSync(`${join(dir, 'report.json')}.tmp`, join(dir, 'report.json'))
    caller.nodes[node.id].output = JSON.stringify(full)
    const passed = report.filter((p) => p.result === 'passed').length
    return pass(`${passed} of ${report.length} test paths passed`)
  }
}

const TESTER_LOCK_POLL_MS = 1_000

const testerLockPath = (): string => join(homedir(), NAMES.homeFolder, 'tester.lock')

/**
 * Takes the Mac's tester for this process, waiting while another live run holds it; a lock whose
 * process is dead is taken over. False if the run stopped while it waited.
 */
async function takeTesterLock(stop: AbortSignal, onWait: () => void): Promise<boolean> {
  const path = testerLockPath()
  mkdirSync(dirname(path), { recursive: true })
  let hasWaited = false
  for (;;) {
    try {
      writeFileSync(path, String(process.pid), { flag: 'wx' })
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
    const holder = Number(readFileSync(path, 'utf8').trim())
    if (!(Number.isInteger(holder) && holder > 0 && isAlive(holder))) {
      rmSync(path, { force: true })
      continue
    }
    if (!hasWaited) onWait()
    hasWaited = true
    if (stop.aborted) return false
    await new Promise((r) => setTimeout(r, TESTER_LOCK_POLL_MS))
  }
}

function releaseTesterLock(): void {
  const path = testerLockPath()
  try {
    if (Number(readFileSync(path, 'utf8').trim()) === process.pid) rmSync(path)
  } catch {
    // already gone
  }
}

/** One iPhone on the newest installed iOS runtime, from `simctl list runtimes -j`; null if there is none. */
function pickDevice(listed: string): { runtime: string, type: string } | null {
  let runtimes: { identifier: string, platform?: string, version: string, isAvailable?: boolean, supportedDeviceTypes?: { identifier: string, productFamily?: string }[] }[]
  try {
    runtimes = (JSON.parse(listed) as { runtimes: typeof runtimes }).runtimes
  } catch {
    return null
  }
  const version = (v: string): number[] => v.split('.').map(Number)
  const newerFirst = (a: string, b: string): number => {
    const [x, y] = [version(a), version(b)]
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0)
    return 0
  }
  const ios = runtimes.filter((r) => r.platform === 'iOS' && r.isAvailable !== false).sort((a, b) => newerFirst(a.version, b.version))
  for (const runtime of ios) {
    const iphone = (runtime.supportedDeviceTypes ?? []).filter((t) => t.productFamily === 'iPhone').at(-1)
    if (iphone !== undefined) return { runtime: runtime.identifier, type: iphone.identifier }
  }
  return null
}

function readStartApp(file: string): { ok: true, app: StartApp } | { ok: false, error: string } {
  if (!existsSync(file)) return { ok: false, error: 'the session that reads the test setup wrote no start.json' }
  let app: StartApp
  try {
    app = JSON.parse(readFileSync(file, 'utf8')) as StartApp
  } catch (err) {
    return { ok: false, error: `start.json is not JSON: ${(err as Error).message}` }
  }
  if (typeof app.missing === 'string' && app.missing.trim()) return { ok: false, error: `the test setup is missing something: ${app.missing}` }
  for (const key of ['build', 'app', 'bundle'] as const) {
    if (typeof app[key] !== 'string' || !app[key].trim()) return { ok: false, error: `the test setup doesn't say ${key === 'build' ? 'how to build the app' : key === 'app' ? 'where the build puts the app' : 'the app\'s bundle id'}` }
  }
  return { ok: true, app }
}

/** Every test path "not tested", for the same reason. */
function notTestedAll(paths: TestPath[], reason: string): PathReport[] {
  return paths.map((path) => notTested(path, reason))
}

function notTested(path: TestPath, reason: string): PathReport {
  return {
    id: path.id, title: path.title, result: 'not-tested', not_tested_because: reason, mismatches: [], tool_problems: [],
    steps: path.steps.map((step, i) => ({ step: i + 1, do: step.do, see: step.see, result: 'not-tested', retried: false, not_tested_because: reason })),
  }
}

/** Each screen of the design as one line for the walk session: its title and its page, or that it has none. */
function readDesigns(node: TestNode, scope: Record<string, unknown>): string[] {
  if (node.design === undefined) return []
  const file = render(node.design, scope)
  if (!file.ok || !existsSync(file.text)) return []
  const { screens = [] } = JSON.parse(readFileSync(file.text, 'utf8')) as { screens?: { title: string, file?: string | null }[] }
  return screens.map((screen) => screen.file ? `${screen.title}: ${screen.file}` : `${screen.title}: no design; check only whether it works`)
}

const STEP_RESULTS: StepResult[] = ['passed', 'mismatch', 'not-tested']

/** The session's report on one test path, checked against the path: a step it doesn't report is not tested. */
function readPathReport(path: TestPath, file: string, session: AgentResult | undefined, recordStart: number, pathDir: string): PathReport {
  if (session?.outcome !== 'success' && !existsSync(file)) return notTested(path, `the session ended with ${session?.outcome ?? 'no session'} before it wrote its report`)
  let raw: { steps?: Record<string, unknown>[], mismatches?: Record<string, unknown>[], tool_problems?: unknown[] }
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as typeof raw
  } catch {
    return notTested(path, 'the session wrote no readable report')
  }
  const steps: StepReport[] = path.steps.map((step, i) => {
    const reported = (raw.steps ?? []).find((s) => Number(s.step) === i + 1)
    if (reported === undefined) return { step: i + 1, do: step.do, see: step.see, result: 'not-tested', retried: false, not_tested_because: 'the session did not report this step' }
    const result = STEP_RESULTS.includes(reported.result as StepResult) ? reported.result as StepResult : 'not-tested'
    const startedAt = Number(reported.started_at)
    return {
      step: i + 1, do: step.do, see: step.see, result, retried: reported.retried === true,
      ...result === 'not-tested' && { not_tested_because: typeof reported.not_tested_because === 'string' ? reported.not_tested_because : 'the session gave no reason' },
      ...Number.isFinite(startedAt) && startedAt > 0 && { video_at: Math.max(0, Math.round((startedAt - recordStart) * 10) / 10) },
    }
  })
  const mismatches = (raw.mismatches ?? []).map((m) => ({
    ...m,
    ...typeof m.screenshot === 'string' && m.screenshot && { screenshot: isAbsolute(m.screenshot) ? m.screenshot : join(pathDir, m.screenshot) },
  }) as unknown as Mismatch)
  const result: StepResult = steps.every((s) => s.result === 'passed') ? 'passed' : steps.some((s) => s.result === 'mismatch') ? 'mismatch' : 'not-tested'
  return {
    id: path.id, title: path.title, result, steps, mismatches,
    tool_problems: (raw.tool_problems ?? []).map(String),
    ...result === 'not-tested' && { not_tested_because: steps.find((s) => s.not_tested_because)?.not_tested_because },
  }
}
