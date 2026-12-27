// The tester: walks the approved test paths in the real app on an iOS simulator, on video, and only
// reports. The orchestrator owns the simulator: it makes it, gives each session its device and state
// folder, and cleans up after every session, also a killed one.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentResult } from './agent.ts'
import { listBlockedCommands } from './blocked-commands.ts'
import { runGit } from './git.ts'
import { NAMES } from './names.ts'
import type { Caller, RunContext } from './orchestrator.ts'
import { readLastLines } from './shell.ts'
import { claimFile, releaseClaim, type CommandResult } from './supervisor.ts'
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
  /** What the user already decided, by the number of its gap, such as a difference from the design to keep. */
  decided?: { number: number | string, text: string }[]
}

export type StepResult = 'passed' | 'mismatch' | 'not-tested'

/** One step as the report has it: its result, whether it needed a second try, and the second of the video at which it starts. */
export interface StepReport {
  step: number, do: string, see: string, result: StepResult, retried: boolean, not_tested_because?: string, video_at?: number
  /** The design of the screen the step leads to: the session's picture of it, or its page. */
  design?: string
}

/** What the session saw that differs from the test path or its design. */
export interface Mismatch {
  step: number, kind: 'does-not-work' | 'differs-from-design' | 'broken-on-the-way', expected: string, seen: string
  /** The screenshot of the app, and the design it was compared with, if any. */
  screenshot?: string, design?: string
  /** The session's picture of that design, at the iPhone's size. */
  design_screenshot?: string
  /** Where the difference is, as a box in each picture. */
  where?: { app?: Box, design?: Box }
  /** The number of the decided gap it goes against: the app is still not as the user decided. */
  gap?: string
}

export interface Box { x: number, y: number, width: number, height: number }

/** One test path as the tester walked it; it passes only if every step passed and it has no mismatch. */
export interface PathReport {
  id: string, title: string, result: StepResult, not_tested_because?: string, video?: string
  /** The video's copy for the pull request, made by the video command; the original stays in `video`. */
  pr_video?: string
  steps: StepReport[], mismatches: Mismatch[], tool_failures: string[]
}

export interface TestReport { paths: PathReport[] }

/** A test path the tester hasn't finished yet. */
export interface TestPathToCome { id: string, title: string }

/** The report the tester keeps in the run home while it works: the test paths it finished, and those still to come. */
export type TestReportSoFar = TestReport & { to_come?: TestPathToCome[] }

/** What the start session read from the test setup: how to get the app and its backend going. */
interface StartApp {
  copy?: string[], backend?: string | null, ready?: string | null, seed?: string | null
  build: string, app: string, bundle: string, missing?: string | null
  /** What some test paths need and this build doesn't have, though the app starts. */
  limits?: string | null
}

/** How long the backend may take to answer its `ready` command. */
const BACKEND_READY_MS = 120_000

/** How long one try of the backend's `ready` command may take. */
const READY_CHECK_MS = 10_000

const TEST_DIR_ENV = `${NAMES.envPrefix}TEST_DIR`

/** The command, built with the app, that makes a video's copy for the pull request: `<original> <copy> <seconds>`. */
const VIDEO_COMMAND = `${NAMES.product}-video`

/** Where the video command is found: first on PATH, else where the app's install builds it in this clone. */
const VIDEO_PATH = `${process.env.PATH ?? ''}:${fileURLToPath(new URL('../app/build', import.meta.url))}`

/** How long the video command may take; a copy takes seconds, so a stuck one must not hold up the run. */
const VIDEO_COPY_MS = 300_000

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
  "missing": "what the test setup lacks to start the app, in one sentence, or null",
  "limits": "what only some test paths need and this build doesn't have, in one sentence, or null"
}

\`missing\` is only for what keeps the app from starting at all: **with it, no test path is tested**. When the app
starts and only some paths can't be finished, such as those that need a microphone, say so in \`limits\`.

The commands run from the repo root in this order: \`build\`, \`backend\`, \`ready\`, \`seed\`. So \`build\`
installs the dependencies for all of them, and test data that has to be there before the backend starts
is filled in at the start of the \`backend\` command, with \`seed\` null.

Every test path starts from the same test data: before each one, the backend is stopped, and \`backend\`,
\`ready\` and \`seed\` run again. So together they put the test data back as the test setup describes it,
whatever the path before changed or deleted, such as with a command that empties the database first.

Never turn code signing off in the build command, such as with \`CODE_SIGNING_ALLOWED=NO\`: a build for
the simulator needs no certificate, and without its signature the app is refused the keychain.`

/** How often a command of the simulator or `agent-device` is tried: one that fails often works a moment later. */
const DEVICE_TRIES = 3
const DEVICE_PAUSE_MS = 2_000
/** How long one try may take before it is killed; long enough for a slow Mac, so that only one that hangs is. */
const SIMULATOR_MS = 60_000
const BOOT_MS = 300_000
const INSTALL_MS = 180_000
const AGENT_DEVICE_MS = 180_000

/** Build settings that leave the app unsigned, and so without its entitlements: iOS then refuses it the keychain. */
const SIGNING_OFF = /\s+CODE_SIGN(?:ING_ALLOWED|ING_REQUIRED)=(["']?)NO\1(?=\s|$)|\s+CODE_SIGN_IDENTITY=(?:""|'')?(?=\s|$)/g

/** Told to each test path's session after its own prompt: its device, its path and its report. */
function buildWalkFacts(path: TestPath, dir: string, udid: string, { bundle, limits }: StartApp, designs: string[]): string {
  return `## Your device and your test path

The app ${bundle} is open on the booted simulator ${udid}, and the video is recording. Drive it with
\`agent-device\`; your own state folder is set in $AGENT_DEVICE_STATE_DIR, so you need no device
selection. Do not close the app, stop the recording or stop the daemon: the orchestrator does.

Test path "${path.title}". It needs: ${path.needs}

The app is freshly installed, and the test data is as the test setup describes it: nothing an earlier test
path did is left. Bring the app to what the path needs first, such as by logging in, then begin step 1.

${path.steps.map((step, i) => `${i + 1}. ${step.do}. You see: ${step.see}`).join('\n')}

${limits?.trim() ? `This build has a limit: ${limits.trim()}
Walk every step you can. A step that can't be done because of this limit is "not-tested", with the limit as the
reason, and no mismatch.\n\n` : ''}${path.decided?.length ? `The user already decided this, on gaps with these numbers. Where the app is as they decided, it is right,
whatever the design or a step says, and it is not a mismatch. Where it is not as they decided, it is one,
and names the gap's number as its \`gap\`:\n${path.decided.map((d) => `- ${d.number}: ${d.text}`).join('\n')}\n\n` : ''}${designs.length ? `The designs to compare the screens with, by layout and words:\n${designs.map((d) => `- ${d}`).join('\n')}` : 'There is no design: check only whether things work.'}

Save every screenshot in ${dir}. When you are done, write ${dir}/report.json (also in $${TEST_DIR_ENV}):

{
  "steps": [{ "step": 1, "result": "passed" | "mismatch" | "not-tested", "retried": false,
              "not_tested_because": "only for not-tested", "started_at": <unix seconds, from \`date +%s\`, when you began the step>,
              "design": "the design of the screen the step leads to, if it has one: your picture of it in ${dir}, else the design file" }],
  "mismatches": [{ "step": 1, "kind": "does-not-work" | "differs-from-design" | "broken-on-the-way",
                   "expected": "", "seen": "", "gap": "the number of the decided gap it goes against, if any",
                   "screenshot": "the file in ${dir}", "design": "the design file, if any",
                   "design_screenshot": "your picture of that design, in ${dir}, if any",
                   "where": { "app": { "x": 0, "y": 0, "width": 0, "height": 0 }, "design": { "x": 0, "y": 0, "width": 0, "height": 0 } } }],
  "tool_failures": ["anything that failed because of agent-device or the simulator, not the app"],
  "app_did_not_open": "only when the app itself does not open: what you saw instead, in one sentence"
}

If the app shows nothing to use when you begin, such as a blank screen, a splash screen that stays or a
crash, wait 30 seconds, open it again once and wait 30 seconds more. If there is still nothing, stop
there: report the first step as a mismatch, the others as not-tested, and say so in
\`app_did_not_open\`. The other test paths are then not walked. Leave it out in every other case, also
when a screen opens and does not work.`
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

  // Rendered before anything starts, so that a prompt that can't be rendered fails the node at once.
  const walkRendered = render(node.prompt, scope)
  if (!walkRendered.ok) return fail(`not rendered · ${walkRendered.error}`, walkRendered.error)
  const startRendered = render(node.startPrompt, scope)
  if (!startRendered.ok) return fail(`not rendered · ${startRendered.error}`, startRendered.error)
  const [walkPrompt, startPrompt] = [walkRendered.text, startRendered.text]

  const dir = join(run.runHome, 'tests', `${node.id}-${n}`)
  // Two runs testing at once would start their backends on the same port.
  if (!await takeTesterClaim(run.stopSignal, () => event('wait', 'another run is testing on this Mac · waiting until it is done'))) return interrupt()
  try {
    return await walkPaths()
  } finally {
    releaseClaim(testerClaimPath())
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
  /**
   * Tries `once`, a step on the simulator that is safe to repeat, until it works, at most `DEVICE_TRIES`
   * times with a pause between them; `once` says why it didn't work, else null. Returns the last reason.
   */
  async function keepTrying(what: string, once: (attempt: number) => Promise<string | null>): Promise<string | null> {
    for (let attempt = 1; ; attempt++) {
      const problem = await once(attempt)
      if (problem === null || attempt === DEVICE_TRIES || run.stopSignal.aborted) return problem
      event('wait', `${what} failed · trying again, ${attempt + 1} of ${DEVICE_TRIES} · ${readLastLines(problem, 1)}`)
      await new Promise((r) => setTimeout(r, DEVICE_PAUSE_MS))
      if (run.stopSignal.aborted) return problem
    }
  }
  /** Runs one command of the simulator or `agent-device` once; says why it didn't work, else null. */
  const tryDevice = async (file: string, args: string[], timeoutMs: number, env?: Record<string, string>): Promise<string | null> => {
    const result = await tool(file, args, { env, timeoutMs })
    if (result.hasTimedOut) return `no answer after ${timeoutMs / 1000} s`
    return result.exitCode === 0 ? null : readLastLines(result.combined, 5) || `exit code ${result.exitCode}`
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
      blockedCommands: listBlockedCommands(run.flow.defaults, node),
      onCommandRefused: (text) => store.appendEvent({ item, node: node.id, n, mark: 'skip', text }),
      onToolCalled: (summary) => store.appendEvent({ item, node: node.id, n, mark: 'tool', text: summary }),
    })
  }

  /**
   * Boots the simulator, waits until it has booted, and sets it to light mode; says why when it can't,
   * else null. The three are tried again together: a simulator that went off right after it booted fails
   * only at the light mode, and only a new boot helps.
   */
  function startSimulator(id: string): Promise<string | null> {
    return keepTrying('starting the simulator', async (attempt) => {
      if (attempt > 1) await tool('xcrun', ['simctl', 'shutdown', id], { timeoutMs: SIMULATOR_MS })
      const notBooted = await tryDevice('xcrun', ['simctl', 'boot', id], SIMULATOR_MS)
        ?? await tryDevice('xcrun', ['simctl', 'bootstatus', id], BOOT_MS)
      if (notBooted !== null) return `the simulator did not boot: ${notBooted}`
      const notLight = await tryDevice('xcrun', ['simctl', 'ui', id, 'appearance', 'light'], SIMULATOR_MS)
      return notLight === null ? null : `the simulator could not be set to light mode: ${notLight}`
    })
  }

  /** Opens the app in the session of `env`; says why when it can't, else null. */
  const openApp = (id: string, bundle: string, env: Record<string, string>): Promise<string | null> =>
    keepTrying('opening the app', () => tryDevice('agent-device', ['open', bundle, '--platform', 'ios', '--udid', id], AGENT_DEVICE_MS, env))

  /** Installs the app on the simulator; says why when it can't, else null. */
  const installApp = (id: string, file: string): Promise<string | null> =>
    keepTrying('installing the app', () => tryDevice('xcrun', ['simctl', 'install', id, file], INSTALL_MS))

  /** The UDIDs of the simulators with this name, from `simctl list devices -j`. */
  async function listSimulators(name: string): Promise<string[]> {
    const listed = await tool('xcrun', ['simctl', 'list', 'devices', '-j'], { cwd: dir, timeoutMs: SIMULATOR_MS })
    try {
      const { devices } = JSON.parse(listed.stdout) as { devices: Record<string, { name: string, udid: string }[]> }
      return Object.values(devices).flat().filter((d) => d.name === name).map((d) => d.udid)
    } catch {
      return []
    }
  }

  /** Deletes the run's simulators, also one that a killed command or orchestrator left behind. */
  async function deleteSimulators(): Promise<void> {
    for (const left of await listSimulators(simulatorName)) {
      cleanUp('xcrun', ['simctl', 'shutdown', left])
      cleanUp('xcrun', ['simctl', 'delete', left])
    }
  }

  /** Closes the app and stops `agent-device`'s daemon for one state folder. */
  function closeAgentDevice(env: Record<string, string>): void {
    cleanUp('agent-device', ['close'], env)
    cleanUp('agent-device', ['daemon', 'stop', '--clean'], env)
  }

  /** Starts the backend, waits until it is ready, and fills in the test data; says why when it can't, else null. */
  async function fillTestData(app: StartApp): Promise<string | null> {
    if (app.backend) {
      // It runs until the test path is walked, in its own process group.
      event('start', `backend · $ ${app.backend}`)
      const stop = new AbortController()
      const started = tool('sh', ['-c', app.backend], { signal: stop.signal })
      backend = { run: started, stop }
      let hasEnded = false
      void started.then(() => { hasEnded = true })
      const deadline = Date.now() + BACKEND_READY_MS
      for (;;) {
        if (run.stopSignal.aborted) return 'the run was stopped'
        if (hasEnded) return `the backend stopped before it was ready: ${readLastLines((await started).combined, 5)}`
        if (!app.ready || (await tool('sh', ['-c', app.ready], { timeoutMs: READY_CHECK_MS })).exitCode === 0) break
        if (Date.now() > deadline) return `the backend was not ready after ${BACKEND_READY_MS / 1000} s`
        await new Promise((r) => setTimeout(r, 500))
      }
    }
    if (!app.seed) return null
    const seeded = await tool('sh', ['-c', app.seed], { timeoutMs: sessionTimeoutMs() })
    return seeded.exitCode === 0 ? null : `filling in the test data failed: ${readLastLines(seeded.combined, 5)}`
  }

  async function stopBackend(): Promise<void> {
    backend?.stop.abort()
    await backend?.run
    backend = undefined
  }

  /** Puts the test data back and installs the app anew, for the next test path; says why when it can't, else null. */
  async function resetForNextPath(app: StartApp, file: string, id: string): Promise<string | null> {
    await stopBackend()
    const filled = await fillTestData(app)
    if (filled !== null || run.stopSignal.aborted) return filled
    await tool('xcrun', ['simctl', 'uninstall', id, app.bundle], { timeoutMs: SIMULATOR_MS })
    const notInstalled = await installApp(id, file)
    return notInstalled === null ? null : `the app could not be installed again: ${notInstalled}`
  }

  // A worktree of the run branch as it is, so that what the build makes never reaches the run branch.
  const appDir = join(dir, 'app')
  const simulatorName = `${NAMES.product} ${state.id}`
  let udid: string | undefined
  let backend: { run: Promise<CommandResult>, stop: AbortController } | undefined
  const reports: PathReport[] = []
  try {
    // What an earlier attempt killed with the orchestrator left behind: its worktree and its simulator.
    cleanUp('git', ['-C', state.worktree, 'worktree', 'remove', '--force', appDir])
    cleanUp('git', ['-C', state.worktree, 'worktree', 'prune'])
    await deleteSimulators()
    try {
      runGit(state.worktree, 'worktree', 'add', '-q', '--detach', appDir, 'HEAD')
    } catch (err) {
      return finish(notTestedAll(paths, `no worktree of the run branch could be made for the build: ${(err as Error).message}`))
    }

    // ---- The simulator: one iPhone on the newest installed iOS, in light mode.
    const picked: { runtime: string, type: string }[] = []
    const noDevice = await keepTrying('listing the simulators', async () => {
      const device = pickDevice((await tool('xcrun', ['simctl', 'list', 'runtimes', '-j'], { timeoutMs: SIMULATOR_MS })).stdout)
      if (device !== null) picked.push(device)
      return device === null ? 'no iOS simulator runtime with an iPhone is installed' : null
    })
    if (run.stopSignal.aborted) return interrupt()
    if (noDevice !== null) return finish(notTestedAll(paths, noDevice))
    const [device] = picked
    const notMade = await keepTrying('making the simulator', async (attempt) => {
      if (attempt > 1) await deleteSimulators()
      const created = await tool('xcrun', ['simctl', 'create', simulatorName, device.type, device.runtime], { timeoutMs: SIMULATOR_MS })
      if (created.exitCode !== 0 || !created.stdout.trim()) return created.hasTimedOut ? `no answer after ${SIMULATOR_MS / 1000} s` : readLastLines(created.combined, 5)
      udid = created.stdout.trim()
      return null
    })
    if (run.stopSignal.aborted) return interrupt()
    if (notMade !== null || udid === undefined) return finish(notTestedAll(paths, `the simulator could not be made: ${notMade}`))
    const notStarted = await startSimulator(udid)
    if (run.stopSignal.aborted) return interrupt()
    if (notStarted !== null) return finish(notTestedAll(paths, notStarted))
    event('start', `simulator ${udid} · ${device.type.split('.').at(-1)} · ${device.runtime.split('.').at(-1)}`)

    // ---- The app: the start session reads the test setup; the orchestrator builds and starts it.
    const startSession = await launch(`${startPrompt}\n\n${START_APP_FORMAT(dir, run.repo)}`, appDir, { [TEST_DIR_ENV]: dir }, join(logFolder, 'start'))
    if (run.stopSignal.aborted) return interrupt()
    if (startSession.outcome !== 'success') return finish(notTestedAll(paths, `the session that reads the test setup ended with ${startSession.outcome}`))
    const start = readStartApp(join(dir, 'start.json'))
    if (!start.ok) return finish(notTestedAll(paths, start.error))
    for (const name of start.app.copy ?? []) {
      if (isAbsolute(name) || normalize(name).startsWith('..')) return finish(notTestedAll(paths, `the git-ignored file ${name} the test setup names is not inside the repo`))
      const from = join(run.repo, name)
      if (!existsSync(from)) return finish(notTestedAll(paths, `the git-ignored file ${name} the test setup names is not in ${run.repo}`))
      cpSync(from, join(appDir, name), { recursive: true })
    }
    // The build comes first: it installs the dependencies, which the backend and the test data need too.
    const build = start.app.build.replace(SIGNING_OFF, '')
    if (build !== start.app.build) event('start', 'the build command turned code signing off · left on')
    const built = await tool('sh', ['-c', build], { timeoutMs: sessionTimeoutMs() })
    if (run.stopSignal.aborted) return interrupt()
    if (built.exitCode !== 0) return finish(notTestedAll(paths, `the Release build failed: ${readLastLines(built.combined, 5)}`))
    const filled = await fillTestData(start.app)
    if (run.stopSignal.aborted) return interrupt()
    if (filled !== null) return finish(notTestedAll(paths, filled))
    const app = isAbsolute(start.app.app) ? start.app.app : join(appDir, start.app.app)
    const notInstalled = await installApp(udid, app)
    if (run.stopSignal.aborted) return interrupt()
    if (notInstalled !== null) return finish(notTestedAll(paths, `the app could not be installed on the simulator: ${notInstalled}`))
    event('start', `${start.app.bundle} installed`)

    // ---- A tap must arrive before the first path; a simulator that ignores touches is restarted once.
    /** Opens the app and taps the status bar, where a tap changes nothing on the path. */
    const tapsArrive = async (attempt: number): Promise<boolean> => {
      const env = agentDeviceEnv(join(dir, `tap-check-${attempt}`))
      try {
        if (await openApp(udid!, start.app.bundle, env) !== null) return false
        const tapped = await tool('agent-device', ['press', '10', '10'], { env, timeoutMs: AGENT_DEVICE_MS })
        // The simulator from the trial that ignored touches said so: "no usable touchscreen HID service".
        return tapped.exitCode === 0 && !/touchscreen/i.test(tapped.combined)
      } finally {
        closeAgentDevice(env)
      }
    }
    if (!await tapsArrive(1)) {
      if (run.stopSignal.aborted) return interrupt()
      event('wait', 'a tap did not arrive · restarting the simulator')
      await tool('xcrun', ['simctl', 'shutdown', udid], { timeoutMs: SIMULATOR_MS })
      if (await startSimulator(udid) !== null || !await tapsArrive(2)) {
        if (run.stopSignal.aborted) return interrupt()
        return finish(notTestedAll(paths, 'taps don\'t arrive on the simulator, also after a restart'))
      }
    }

    // ---- The test paths, one session each, never beyond its path.
    const designs = readDesigns(node, scope)
    let isWalked = false
    for (const [i, path] of paths.entries()) {
      if (run.stopSignal.aborted) return interrupt()
      // The paths walked so far can be watched while the rest are walked.
      writeReport({ paths: reports, to_come: paths.slice(i).map(({ id, title }) => ({ id, title })) })
      if (path.missing?.length) {
        reports.push(notTested(path, `it needs ${path.missing.join(', ')}, which the test setup doesn't have`))
        event('fail', `test path ${i + 1} · ${path.title} · not tested`)
        continue
      }
      // What the path before changed, in the test data and on the phone, never reaches this one.
      const notReset = isWalked ? await resetForNextPath(start.app, app, udid) : null
      if (run.stopSignal.aborted) return interrupt()
      isWalked = true
      if (notReset !== null) {
        reports.push(notTested(path, `the test data could not be put back: ${notReset}`))
        event('fail', `test path ${i + 1} · ${path.title} · not tested`)
        continue
      }
      const pathDir = join(dir, `path-${i + 1}`)
      const stateDir = join(pathDir, 'agent-device')
      mkdirSync(stateDir, { recursive: true })
      const env = { ...agentDeviceEnv(stateDir), [TEST_DIR_ENV]: pathDir }
      const video = join(pathDir, 'video.mp4')
      event('start', `test path ${i + 1} of ${paths.length} · ${path.title}`)
      let session: AgentResult | undefined
      let notStarted: string | undefined
      // The second the recording began; a step's `started_at` is counted from it.
      let recordStart = 0
      try {
        const notOpen = await openApp(udid, start.app.bundle, env)
        if (notOpen !== null) notStarted = `the app did not open: ${notOpen}`
        else {
          const notRecording = await keepTrying('starting the video', async (attempt) => {
            // A try that was killed may have begun a recording, which refuses the next one.
            if (attempt > 1) cleanUp('agent-device', ['record', 'stop'], env)
            const beforeRecord = Date.now() / 1000
            const problem = await tryDevice('agent-device', ['record', 'start', video], AGENT_DEVICE_MS, env)
            // The recording begins somewhere while `record start` runs: take the middle.
            recordStart = (beforeRecord + Date.now() / 1000) / 2
            return problem
          })
          if (run.stopSignal.aborted) return interrupt()
          if (notRecording !== null) notStarted = `the video could not be started: ${notRecording}`
          else session = await launch(`${walkPrompt}\n\n${buildWalkFacts(path, pathDir, udid, start.app, designs)}`, appDir, env, join(logFolder, `path-${i + 1}`))
        }
      } finally {
        // Also after a killed session: the video is finished, and nothing of the tool keeps running.
        cleanUp('agent-device', ['record', 'stop'], env)
        closeAgentDevice(env)
      }
      // The recorder writes nothing while the screen is still, so the file alone may end early.
      const recordLength = recordStart > 0 ? Math.round((Date.now() / 1000 - recordStart) * 10) / 10 : 0
      if (run.stopSignal.aborted) return interrupt()
      const report = notStarted === undefined ? readPathReport(path, pathDir, session, recordStart) : notTested(path, notStarted)
      // A video that was never written can't be played, so the report names none.
      if (existsSync(video)) {
        report.video = video
        const prVideo = join(pathDir, 'video-pr.mp4')
        const copied = await tool(VIDEO_COMMAND, [video, prVideo, String(recordLength)], { env: { PATH: VIDEO_PATH }, timeoutMs: VIDEO_COPY_MS })
        if (copied.exitCode === 0 && existsSync(prVideo)) report.pr_video = prVideo
        else report.tool_failures.push(`the video could not be copied for the pull request: ${readLastLines(copied.combined, 5)}`)
      } else if (notStarted === undefined) report.tool_failures.push('the video was not written')
      reports.push(report)
      event(report.result === 'passed' ? 'ok' : 'fail', `test path ${i + 1} · ${path.title} · ${report.result}`)
      // An app that doesn't open fails every test path the same way: the rest are not walked. Once a
      // step has passed the app does open, so what this session saw is about its own path.
      const notOpened = readAppDidNotOpen(pathDir)
      if (notOpened !== undefined && !reports.some((p) => p.steps.some((s) => s.result === 'passed'))) {
        const rest = paths.slice(i + 1)
        event('fail', `the app does not open · ${rest.length} test path${rest.length === 1 ? '' : 's'} not walked`)
        return finish([...reports, ...notTestedAll(rest, `the app does not open: ${notOpened}`)])
      }
    }
    return finish(reports)
  } finally {
    await stopBackend()
    if (udid !== undefined) {
      cleanUp('xcrun', ['simctl', 'shutdown', udid])
      cleanUp('xcrun', ['simctl', 'delete', udid])
    }
    cleanUp('git', ['-C', state.worktree, 'worktree', 'remove', '--force', appDir])
  }
  }

  /** Writes the report to the run home; while the tester works, with the paths still to come. */
  function writeReport(report: TestReportSoFar): void {
    writeFileSync(`${join(dir, 'report.json')}.tmp`, JSON.stringify(report, null, 2) + '\n')
    renameSync(`${join(dir, 'report.json')}.tmp`, join(dir, 'report.json'))
  }

  /** Writes the report to the run home and makes it the node's output. */
  function finish(report: PathReport[]): 'done' | 'failed' {
    const full: TestReport = { paths: report }
    writeReport(full)
    caller.nodes[node.id].output = JSON.stringify(full)
    const passed = report.filter((p) => p.result === 'passed').length
    return pass(`${passed} of ${report.length} test paths passed`)
  }
}

const TESTER_CLAIM_POLL_MS = 1_000

const testerClaimPath = (): string => join(homedir(), NAMES.homeFolder, 'tester-claim')

/**
 * Claims the Mac's tester for this process, waiting while another live run holds it; a claim whose
 * process is dead is taken over. False if the run stopped while it waited.
 */
async function takeTesterClaim(stop: AbortSignal, onWait: () => void): Promise<boolean> {
  let hasWaited = false
  for (;;) {
    if (claimFile(testerClaimPath()).ok) return true
    if (!hasWaited) onWait()
    hasWaited = true
    if (stop.aborted) return false
    await new Promise((r) => setTimeout(r, TESTER_CLAIM_POLL_MS))
  }
}

/** The environment of one `agent-device` state folder. */
const agentDeviceEnv = (stateDir: string): Record<string, string> => ({ AGENT_DEVICE_STATE_DIR: stateDir, AGENT_DEVICE_NO_UPDATE_NOTIFIER: '1' })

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

/** What start.json must say, and how to name it when it doesn't. */
const START_APP_REQUIRED = { build: 'how to build the app', app: 'where the build puts the app', bundle: 'the app\'s bundle id' }

function readStartApp(file: string): { ok: true, app: StartApp } | { ok: false, error: string } {
  if (!existsSync(file)) return { ok: false, error: 'the session that reads the test setup wrote no start.json' }
  let app: StartApp
  try {
    app = JSON.parse(readFileSync(file, 'utf8')) as StartApp
  } catch (err) {
    return { ok: false, error: `start.json is not JSON: ${(err as Error).message}` }
  }
  if (typeof app.missing === 'string' && app.missing.trim()) return { ok: false, error: `the test setup is missing something: ${app.missing}` }
  for (const [key, what] of Object.entries(START_APP_REQUIRED) as [keyof typeof START_APP_REQUIRED, string][]) {
    if (typeof app[key] !== 'string' || !app[key].trim()) return { ok: false, error: `the test setup doesn't say ${what}` }
  }
  return { ok: true, app }
}

/** Every test path "not tested", for the same reason. */
function notTestedAll(paths: TestPath[], reason: string): PathReport[] {
  return paths.map((path) => notTested(path, reason))
}

function notTested(path: TestPath, reason: string): PathReport {
  return {
    id: path.id, title: path.title, result: 'not-tested', not_tested_because: reason, mismatches: [], tool_failures: [],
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
const MISMATCH_KINDS: Mismatch['kind'][] = ['does-not-work', 'differs-from-design', 'broken-on-the-way']

/**
 * The session's report on one test path, in `pathDir`, checked against the path: a step it doesn't
 * report is not tested, and the path passes only if every step passed and nothing was seen broken.
 */
function readPathReport(path: TestPath, pathDir: string, session: AgentResult | undefined, recordStart: number): PathReport {
  const file = join(pathDir, 'report.json')
  if (session?.outcome !== 'success' && !existsSync(file)) return notTested(path, `the session ended with ${session?.outcome ?? 'no session'} before it wrote its report`)
  let raw: { steps?: Record<string, unknown>[], mismatches?: Record<string, unknown>[], tool_failures?: unknown[] }
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as typeof raw
  } catch {
    return notTested(path, 'the session wrote no readable report')
  }
  const inPathDir = (file: unknown): string | undefined => typeof file === 'string' && file ? (isAbsolute(file) ? file : join(pathDir, file)) : undefined
  const steps: StepReport[] = path.steps.map((step, i) => {
    const reported = (raw.steps ?? []).find((s) => Number(s.step) === i + 1)
    if (reported === undefined) return { step: i + 1, do: step.do, see: step.see, result: 'not-tested', retried: false, not_tested_because: 'the session did not report this step' }
    const result = STEP_RESULTS.includes(reported.result as StepResult) ? reported.result as StepResult : 'not-tested'
    const startedAt = Number(reported.started_at)
    const design = inPathDir(reported.design)
    return {
      step: i + 1, do: step.do, see: step.see, result, retried: reported.retried === true,
      ...result === 'not-tested' && { not_tested_because: typeof reported.not_tested_because === 'string' ? reported.not_tested_because : 'the session gave no reason' },
      ...Number.isFinite(startedAt) && startedAt > 0 && { video_at: Math.max(0, Math.round((startedAt - recordStart) * 10) / 10) },
      ...design !== undefined && existsSync(design) && { design },
    }
  })
  const mismatches = (raw.mismatches ?? []).map((m): Mismatch => {
    const screenshot = inPathDir(m.screenshot)
    const designScreenshot = inPathDir(m.design_screenshot)
    const where = (m.where ?? {}) as { app?: unknown, design?: unknown }
    return {
      step: Number(m.step), kind: MISMATCH_KINDS.includes(m.kind as Mismatch['kind']) ? m.kind as Mismatch['kind'] : 'does-not-work',
      expected: String(m.expected ?? ''), seen: String(m.seen ?? ''),
      ...path.decided?.some((d) => String(d.number) === String(m.gap)) && { gap: String(m.gap) },
      ...screenshot !== undefined && existsSync(screenshot) && { screenshot },
      ...typeof m.design === 'string' && m.design && { design: m.design },
      ...designScreenshot !== undefined && existsSync(designScreenshot) && { design_screenshot: designScreenshot },
      ...(isBox(where.app) || isBox(where.design)) && { where: { ...isBox(where.app) && { app: where.app }, ...isBox(where.design) && { design: where.design } } },
    }
  })
  const result: StepResult = steps.some((s) => s.result === 'mismatch') || mismatches.length ? 'mismatch'
    : steps.every((s) => s.result === 'passed') ? 'passed' : 'not-tested'
  return {
    id: path.id, title: path.title, result, steps, mismatches,
    tool_failures: (raw.tool_failures ?? []).map(String),
    ...result === 'not-tested' && { not_tested_because: steps.find((s) => s.not_tested_because)?.not_tested_because },
  }
}

/** What the session saw instead of the app, when it reports that the app itself did not open. */
function readAppDidNotOpen(pathDir: string): string | undefined {
  try {
    const { app_did_not_open: seen } = JSON.parse(readFileSync(join(pathDir, 'report.json'), 'utf8')) as { app_did_not_open?: unknown }
    return typeof seen === 'string' && seen.trim() ? seen.trim() : undefined
  } catch {
    return undefined
  }
}

function isBox(value: unknown): value is Box {
  const box = value as Box | null
  return typeof box === 'object' && box !== null && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(box[key as keyof Box]))
}
