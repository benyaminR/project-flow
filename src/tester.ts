// The tester: walks the approved test paths in the real app on an iOS simulator, on video, and only
// reports. The orchestrator owns the simulator: it makes it, gives each session its device and state
// folder, and cleans up after every session, also a killed one. Several lanes walk paths at the same time.
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, normalize, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentResult } from './agent.ts'
import { listBlockedCommands } from './blocked-commands.ts'
import { runGit } from './git.ts'
import { NAMES } from './names.ts'
import type { Caller, RunContext } from './orchestrator.ts'
import { readLastLines } from './shell.ts'
import { RUN_ITEM } from './store.ts'
import { claimFile, releaseClaim, type CommandResult } from './supervisor.ts'
import { DEFAULT_LANES, MAX_LANES, parseDuration, type TestNode } from './flow.ts'
import { render } from './template.ts'
import { LANE_ENV, PathQueue, pickLanePorts } from './tester-lanes.ts'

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
  /** The issue it is walked with, before that issue is merged; without one it is walked only once everything is built. */
  issue?: number | string | null
  /** It plays or listens to a sound: all lanes share the Mac's speakers and microphone, so no two such paths are walked at once. */
  uses_sound?: boolean
  /** Whether the app may use the microphone when the path begins; without it, the app still has to ask. */
  microphone?: 'allowed' | 'refused'
  /** On a walk before everything is built: the issue it is walked with, and those whose work may not be there yet. */
  built_with?: { number: string, title: string, body: string, later: { number: string, title: string }[] }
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

export interface TestReport {
  paths: PathReport[]
  /** Why the app could not be built, which left every path not tested. */
  build_failed?: string
}

/** A test path the tester hasn't finished yet, its place among all of them, from 0, and whether a lane walks it now. */
export interface TestPathToCome { id: string, title: string, place?: number, is_walking?: boolean }

/** The report the tester keeps in the run home while it works: the test paths it finished, and those still to come. */
export type TestReportSoFar = TestReport & { to_come?: TestPathToCome[] }

/** What the start session read from the test setup: how to get the app and its backend going. */
interface StartApp {
  copy?: string[], backend?: string | null, ready?: string | null, seed?: string | null
  build: string, app: string, bundle: string, missing?: string | null
  /** What some test paths need and this build doesn't have, though the app starts. */
  limits?: string | null
  /** What the app is opened with, to find its lane's backend. */
  launch_args?: string[] | null
  /** Why the test paths can only be walked one after another. */
  one_lane?: string | null
}

/** One lane: its own simulator, backend, test data and `agent-device` state. */
interface Lane {
  number: number
  /** Named after the run and the lane, so that one a killed attempt left behind is found again. */
  simulatorName: string
  udid?: string
  /** Its simulator being made and booted: why that failed, else null. */
  simulator?: Promise<string | null>
  backend?: { run: Promise<CommandResult>, stop: AbortController }
  /** Tells its backend, `ready` and `seed` commands the lane's own port, database and folder. */
  env: Record<string, string>
  /** What the app is opened with, the lane's own values filled in. */
  launchArgs: string[]
}

/** How long one part of the testing took. */
interface Timing { part: string, lane?: number, path?: string, seconds: number }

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
const START_APP_FORMAT = (dir: string, repo: string, lanes: number): string => `## What you hand over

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
  "limits": "what only some test paths need and this build doesn't have, in one sentence, or null",
  "launch_args": ["the launch arguments that tell the app its backend's address, one word each"] or null,
  "one_lane": "why the test paths can only be walked one after another, in one sentence, or null"
}

\`missing\` is only for what keeps the app from starting at all: **with it, no test path is tested**. When the app
starts and only some paths can't be finished, such as those that need a camera, say so in \`limits\`.
A sound the Mac plays for the app's microphone, as the test setup says, is no limit.

The commands run from the repo root in this order: \`build\`, \`backend\`, \`ready\`, \`seed\`. So \`build\`
installs the dependencies for all of them, and test data that has to be there before the backend starts
is filled in at the start of the \`backend\` command, with \`seed\` null.

Every test path starts from the same test data: before each one, the backend is stopped, and \`backend\`,
\`ready\` and \`seed\` run again. So together they put the test data back as the test setup describes it,
whatever the path before changed or deleted, such as with a command that empties the database first.

### Lanes

Up to ${lanes} test paths are walked at the same time, each in a lane with its own simulator, backend and test data. The
app is built once, for all of them. In each lane, \`backend\`, \`ready\` and \`seed\` get these, with other values:

- \`$${LANE_ENV.port}\`: a free port, for the lane's backend.
- \`$${LANE_ENV.database}\`: a name for the lane's database on a database server.
- \`$${LANE_ENV.folder}\`: the lane's own folder, for a database file and whatever else the backend writes.

Read the code of the backend and the app for how each takes its settings, and use these variables so that two lanes share
nothing: such as \`PORT=$${LANE_ENV.port} DATABASE_FILE=$${LANE_ENV.folder}/app.db npm start -w apps/api\` as
\`backend\`, and \`curl -sf http://localhost:$${LANE_ENV.port}/health\` as \`ready\`. Write the variables in the commands
themselves, also when a script reads them.

The app gets its lane's backend address as launch arguments when it opens, never from the build and never from the
environment. For an app that reads \`apiUrl\` from its launch arguments (\`UserDefaults\`, or \`Settings\` in React
Native), \`launch_args\` is \`["-apiUrl", "http://localhost:$${LANE_ENV.port}"]\`.

When the app takes the address only at build time, or the backend can't change its port or its data, write the commands
as the test setup has them, with \`launch_args\` null, and say why in \`one_lane\`: the test paths are then walked one
after another. An app without a backend needs neither: both are null.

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

/** Told to the session of a path that is walked before everything is built: what is right although it differs. */
const describeBuiltSoFar = ({ number, title, body, later }: NonNullable<TestPath['built_with']>): string => `### Only part of the app is built

You test the app with issue #${number}, "${title}", before it joins the rest; every test path is walked again once
everything is built. ${later.length ? `These may not be in it yet:\n\n${later.map((l) => `- #${l.number}: ${l.title}`).join('\n')}\n\n` : ''}These are right, and no mismatch:

- what the issue below asks for, also where a step or a design says otherwise;
- a part of a design that is missing because one of those issues builds it. When its title doesn't say so, read it with
  \`gh issue view\`.

Everything else that doesn't work, looks broken or differs from the design is a mismatch, whichever issue built it.

<issue>
${body.trim()}
</issue>

`

/** Told to each test path's session after its own prompt: its device, its path and its report. */
function buildWalkFacts(path: TestPath, dir: string, udid: string, launchArgs: string[], { bundle, limits }: StartApp, designs: string[]): string {
  const sound = path.uses_sound !== true ? '' : `This test path uses sound. The simulator's microphone is this Mac's, and it hears what the Mac's speakers play. Where a
step needs a sound, play the file the test setup (\`.project-flow/test-setup.md\`) names from this Mac with
\`afplay\`, while the app listens. No other test path that uses sound is walked meanwhile. If the app hears nothing at
all, macOS may not let the simulator use the microphone: the steps that need it are then "not-tested", with that as the
reason, and no mismatch.\n\n`
  const microphone = path.microphone === undefined ? '' : `The app is already ${path.microphone} the microphone${path.microphone === 'allowed' ? '' : ', as if the user had said no'}: it does not ask.\n\n`
  return `## Your device and your test path

The app ${bundle} is open on the booted simulator ${udid}, and the video is recording. Drive it with
\`agent-device\`; your own state folder is set in $AGENT_DEVICE_STATE_DIR, so you need no device
selection. Do not close the app, stop the recording or stop the daemon: the orchestrator does. Other sessions
test on this Mac at the same time: use only this simulator.

Whenever the app has to be opened again, also when a step says so, do it with this command and not from the
home screen${launchArgs.length ? ', or the app does not find its backend' : ''}:

    agent-device ${buildOpenArgs(udid, bundle, launchArgs).join(' ')} --relaunch

Test path "${path.title}". It needs: ${path.needs}

The app is freshly installed, with no login saved on the phone, and the test data is as the test setup describes it:
nothing an earlier test path did is left. Bring the app to what the path needs first, such as by logging in, then begin step 1.

${path.steps.map((step, i) => `${i + 1}. ${step.do}. You see: ${step.see}`).join('\n')}

${path.built_with === undefined ? '' : describeBuiltSoFar(path.built_with)}${sound}${microphone}${limits?.trim() ? `This build has a limit: ${limits.trim()}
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
  const { item, worktree } = caller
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

  const dir = join(run.runHome, 'tests', ...item === RUN_ITEM ? [] : ['items', item], `${node.id}-${n}`)
  /** Fires when the user stops the run, when any session hits the usage limit, and when the item's for-each runs past its timeout. */
  const stopping = caller.deadline === undefined ? run.sessionStop.signal : AbortSignal.any([run.sessionStop.signal, caller.deadline])
  const interruptTester = (): 'interrupted' => run.usageLimit === undefined ? interrupt() : interrupt('stopped · usage limit')
  // Two testers at once, of two runs or two items of one, would take each other's ports and this Mac's strength.
  if (!await takeTesterClaim(stopping, (isThisRun) => event('wait', `${isThisRun ? 'another part of this run' : 'another run'} is testing on this Mac · waiting until it is done`))) return interruptTester()
  try {
    return await walkPaths()
  } finally {
    releaseClaim(testerClaimPath())
  }

  async function walkPaths(): Promise<'done' | 'failed' | 'interrupted'> {
  const logFolder = store.makeLogFolder(item, node.id, n)
  mkdirSync(dir, { recursive: true })
  const toolLog = join(logFolder, 'tools.log')
  /** Fires once every path has its result: a lane that is still starting then stops. */
  const finished = new AbortController()
  const ending = AbortSignal.any([stopping, finished.signal])
  /** Runs one command of the setup, killed like any child of the run on a stop. */
  const tool = async (file: string, args: string[], opts: { cwd?: string, env?: Record<string, string>, timeoutMs?: number, signal?: AbortSignal } = {}): Promise<CommandResult> => {
    const result = await supervisor.spawn(file, args, { cwd: opts.cwd ?? appDir, item, node: node.id, env: { ...process.env, ...opts.env }, timeoutMs: opts.timeoutMs, signal: opts.signal ?? ending })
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
      if (problem === null || attempt === DEVICE_TRIES || ending.aborted) return problem
      event('wait', `${what} failed · trying again, ${attempt + 1} of ${DEVICE_TRIES} · ${readLastLines(problem, 1)}`)
      await new Promise((r) => setTimeout(r, DEVICE_PAUSE_MS))
      if (ending.aborted) return problem
    }
  }
  /** Runs one command of the simulator or `agent-device` once; says why it didn't work, else null. */
  const tryDevice = async (file: string, args: string[], timeoutMs: number, env?: Record<string, string>): Promise<string | null> => {
    const result = await tool(file, args, { env, timeoutMs })
    if (result.hasTimedOut) return `no answer after ${timeoutMs / 1000} s`
    return result.exitCode === 0 ? null : readLastLines(result.combined, 5) || `exit code ${result.exitCode}`
  }
  /** Runs one command of the cleanup, which must run also while the run stops, and never holds up the other lanes; returns its stdout. */
  const cleanUp = async (file: string, args: string[], env: Record<string, string> = {}): Promise<string> => {
    const { stdout, combined } = await runCleanup(file, args, dir, env)
    writeFileSync(toolLog, `$ ${file} ${args.join(' ')}\n${combined}`, { flag: 'a' })
    return stdout
  }
  const sessionTimeoutMs = (): number | undefined => {
    const timeout = node.timeout ?? run.flow.defaults.timeout
    return timeout === undefined ? undefined : parseDuration(timeout) ?? undefined
  }
  const launch = async (prompt: string, cwd: string, env: Record<string, string>, folder: string): Promise<AgentResult> => {
    mkdirSync(folder, { recursive: true })
    const session = await sessionLauncher.run({
      prompt, cwd, env, logFolder: folder, timeoutMs: sessionTimeoutMs(), supervisor, item, node: node.id, signal: ending,
      blockedCommands: listBlockedCommands(run.flow.defaults, node),
      onCommandRefused: (text) => store.appendEvent({ item, node: node.id, n, mark: 'skip', text }),
      onToolCalled: (summary) => store.appendEvent({ item, node: node.id, n, mark: 'tool', text: summary }),
    })
    // The run stops, as on any session's usage limit, and tests again once it is resumed.
    if (session.outcome === 'usage-limit') {
      run.usageLimit ??= { resetsAt: session.resetsAt }
      run.sessionStop.abort()
    }
    return session
  }

  const timings: Timing[] = []
  /** Runs one part of the testing and records how long it took, in the event log and in `timings.json`. */
  async function timed<T>(part: string, { lane, path }: { lane?: Lane, path?: string }, once: () => Promise<T>): Promise<T> {
    const started = Date.now()
    try {
      return await once()
    } finally {
      const seconds = Math.round((Date.now() - started) / 100) / 10
      timings.push({ part, ...lane !== undefined && { lane: lane.number }, ...path !== undefined && { path }, seconds })
      writeFileSync(join(dir, 'timings.json'), JSON.stringify({ parts: timings }, null, 2) + '\n')
      event('ok', `time · ${lane === undefined ? '' : `lane ${lane.number} · `}${part}${path === undefined ? '' : ` ${path}`} · ${seconds} s`)
    }
  }

  // ---- One lane's simulator, app and backend.
  /** Whether more than one lane may work, so that an event says which lane it is about. */
  let hasLanes = false
  const inLane = (lane: Lane): string => hasLanes ? `lane ${lane.number} · ` : ''

  /** Begins making and booting the lane's simulator: why it can't, else null, comes in `lane.simulator`. */
  function beginSimulator(lane: Lane, device: { runtime: string, type: string }): Promise<string | null> {
    lane.simulator = startSimulator(lane, device)
    // Who awaits it, possibly much later, sees the error; until then it must not end the process.
    lane.simulator.catch(() => {})
    return lane.simulator
  }

  const startSimulator = (lane: Lane, device: { runtime: string, type: string }): Promise<string | null> => timed('simulator start', { lane }, async () => {
    const notMade = await keepTrying(`${inLane(lane)}making the simulator`, async (attempt) => {
      if (attempt > 1) await deleteSimulators((name) => name === lane.simulatorName)
      const created = await tool('xcrun', ['simctl', 'create', lane.simulatorName, device.type, device.runtime], { timeoutMs: SIMULATOR_MS })
      if (created.exitCode !== 0 || !created.stdout.trim()) return created.hasTimedOut ? `no answer after ${SIMULATOR_MS / 1000} s` : readLastLines(created.combined, 5)
      lane.udid = created.stdout.trim()
      return null
    })
    if (notMade !== null) return `the simulator could not be made: ${notMade}`
    const notBooted = await bootSimulator(lane)
    if (notBooted === null) event('start', `${inLane(lane)}simulator ${lane.udid} · ${device.type.split('.').at(-1)} · ${device.runtime.split('.').at(-1)}`)
    return notBooted
  })

  /**
   * Boots the simulator, waits until it has booted, and sets it to light mode; says why when it can't,
   * else null. The three are tried again together: a simulator that went off right after it booted fails
   * only at the light mode, and only a new boot helps.
   */
  function bootSimulator(lane: Lane): Promise<string | null> {
    const id = lane.udid!
    return keepTrying(`${inLane(lane)}starting the simulator`, async (attempt) => {
      if (attempt > 1) await tool('xcrun', ['simctl', 'shutdown', id], { timeoutMs: SIMULATOR_MS })
      const notBooted = await tryDevice('xcrun', ['simctl', 'boot', id], SIMULATOR_MS)
        ?? await tryDevice('xcrun', ['simctl', 'bootstatus', id], BOOT_MS)
      if (notBooted !== null) return `the simulator did not boot: ${notBooted}`
      const notLight = await tryDevice('xcrun', ['simctl', 'ui', id, 'appearance', 'light'], SIMULATOR_MS)
      return notLight === null ? null : `the simulator could not be set to light mode: ${notLight}`
    })
  }

  /** Opens the app in the session of `env`; says why when it can't, else null. */
  const openApp = (lane: Lane, bundle: string, env: Record<string, string>): Promise<string | null> =>
    keepTrying(`${inLane(lane)}opening the app`, () => tryDevice('agent-device', buildOpenArgs(lane.udid!, bundle, lane.launchArgs), AGENT_DEVICE_MS, env))

  /** Installs the app on the simulator; says why when it can't, else null. */
  const installApp = (lane: Lane, file: string): Promise<string | null> =>
    timed('install', { lane }, () => keepTrying(`${inLane(lane)}installing the app`, () => tryDevice('xcrun', ['simctl', 'install', lane.udid!, file], INSTALL_MS)))

  /** Deletes a simulator by its UDID. */
  async function deleteSimulator(udid: string): Promise<void> {
    await cleanUp('xcrun', ['simctl', 'shutdown', udid])
    await cleanUp('xcrun', ['simctl', 'delete', udid])
  }

  /** Deletes the simulators whose name matches, also one that a killed command or orchestrator left behind. */
  async function deleteSimulators(matches: (name: string) => boolean): Promise<void> {
    let left: string[] = []
    try {
      const { devices } = JSON.parse(await cleanUp('xcrun', ['simctl', 'list', 'devices', '-j'])) as { devices: Record<string, { name: string, udid: string }[]> }
      left = Object.values(devices).flat().filter((d) => matches(d.name)).map((d) => d.udid)
    } catch {
      // nothing readable is listed: nothing to delete by name
    }
    await Promise.all(left.map(deleteSimulator))
  }

  /** `agent-device` for one state folder, kept on record until `closeAgentDevice`, so that a later attempt can stop what a killed one left. */
  function openAgentDevice(stateDir: string): Record<string, string> {
    mkdirSync(daemonsDir, { recursive: true })
    writeFileSync(daemonRecord(stateDir), stateDir)
    return agentDeviceEnv(stateDir)
  }

  /** Closes the app and stops `agent-device`'s daemon for one state folder. */
  async function closeAgentDevice(stateDir: string): Promise<void> {
    await cleanUp('agent-device', ['close'], agentDeviceEnv(stateDir))
    await cleanUp('agent-device', ['daemon', 'stop', '--clean'], agentDeviceEnv(stateDir))
    rmSync(daemonRecord(stateDir), { force: true })
  }

  /** Starts the lane's backend, waits until it is ready, and fills in its test data; says why when it can't, else null. */
  const fillTestData = (lane: Lane, app: StartApp): Promise<string | null> => timed('test data', { lane }, async () => {
    if (app.backend) {
      // It runs until the test path is walked, in its own process group.
      event('start', `${inLane(lane)}backend · $ ${app.backend}`)
      const stop = new AbortController()
      const started = tool('sh', ['-c', app.backend], { signal: AbortSignal.any([stop.signal, ending]), env: lane.env })
      lane.backend = { run: started, stop }
      let hasEnded = false
      void started.then(() => { hasEnded = true })
      const deadline = Date.now() + BACKEND_READY_MS
      for (;;) {
        if (ending.aborted) return 'the run was stopped'
        if (hasEnded) return `the backend stopped before it was ready: ${readLastLines((await started).combined, 5)}`
        if (!app.ready || (await tool('sh', ['-c', app.ready], { timeoutMs: READY_CHECK_MS, env: lane.env })).exitCode === 0) break
        if (Date.now() > deadline) return `the backend was not ready after ${BACKEND_READY_MS / 1000} s`
        await new Promise((r) => setTimeout(r, 500))
      }
    }
    if (!app.seed) return null
    const seeded = await tool('sh', ['-c', app.seed], { timeoutMs: sessionTimeoutMs(), env: lane.env })
    return seeded.exitCode === 0 ? null : `filling in the test data failed: ${readLastLines(seeded.combined, 5)}`
  })

  async function stopBackend(lane: Lane): Promise<void> {
    lane.backend?.stop.abort()
    await lane.backend?.run
    lane.backend = undefined
  }

  /** Puts the test data back and installs the app anew, for the lane's next test path; says why when it can't, else null. */
  async function resetForNextPath(lane: Lane, app: StartApp, file: string): Promise<string | null> {
    await stopBackend(lane)
    const filled = await fillTestData(lane, app)
    if (filled !== null || ending.aborted) return filled
    await tool('xcrun', ['simctl', 'uninstall', lane.udid!, app.bundle], { timeoutMs: SIMULATOR_MS })
    // iOS keeps what an app saved in the keychain, such as its login, when the app is deleted.
    const notCleared = await keepTrying(`${inLane(lane)}clearing the saved logins`, () => tryDevice('xcrun', ['simctl', 'keychain', lane.udid!, 'reset'], SIMULATOR_MS))
    if (notCleared !== null) return `the saved logins could not be cleared: ${notCleared}`
    const notInstalled = await installApp(lane, file)
    return notInstalled === null ? null : `the app could not be installed again: ${notInstalled}`
  }

  /** Opens the app and taps the status bar, where a tap changes nothing on the path. */
  async function doTapsArrive(lane: Lane, bundle: string, attempt: number): Promise<boolean> {
    const stateDir = join(dir, `lane-${lane.number}`, `tap-check-${attempt}`)
    const env = openAgentDevice(stateDir)
    try {
      if (await openApp(lane, bundle, env) !== null) return false
      const tapped = await tool('agent-device', ['press', '10', '10'], { env, timeoutMs: AGENT_DEVICE_MS })
      // The simulator from the trial that ignored touches said so: "no usable touchscreen HID service".
      return tapped.exitCode === 0 && !/touchscreen/i.test(tapped.combined)
    } finally {
      await closeAgentDevice(stateDir)
    }
  }

  /** Makes the lane ready for its first path: simulator, test data, app, and a tap that arrives; says why when it can't, else null. */
  async function prepareLane(lane: Lane, app: StartApp, file: string): Promise<string | null> {
    const notReady = await lane.simulator! ?? await fillTestData(lane, app)
    if (notReady !== null || ending.aborted) return notReady
    const notInstalled = await installApp(lane, file)
    if (notInstalled !== null) return `the app could not be installed on the simulator: ${notInstalled}`
    event('start', `${inLane(lane)}${app.bundle} installed`)
    // A tap must arrive before the first path; a simulator that ignores touches is restarted once.
    if (ending.aborted || await doTapsArrive(lane, app.bundle, 1) || ending.aborted) return null
    event('wait', `${inLane(lane)}a tap did not arrive · restarting the simulator`)
    await tool('xcrun', ['simctl', 'shutdown', lane.udid!], { timeoutMs: SIMULATOR_MS })
    return await bootSimulator(lane) === null && await doTapsArrive(lane, app.bundle, 2) ? null : 'taps don\'t arrive on the simulator, also after a restart'
  }

  /** Walks one path in the lane. Its report, or why the path could not even begin there; undefined when the run stops. */
  async function walkPath(lane: Lane, i: number, app: StartApp, designs: string[]): Promise<PathReport | string | undefined> {
    const path = paths[i]
    const pathDir = join(dir, `path-${i + 1}`)
    const stateDir = join(dir, `lane-${lane.number}`, `path-${i + 1}`)
    mkdirSync(pathDir, { recursive: true })
    mkdirSync(stateDir, { recursive: true })
    const env = { ...openAgentDevice(stateDir), [TEST_DIR_ENV]: pathDir }
    const video = join(pathDir, 'video.mp4')
    // Another lane may have begun one before it gave the path back.
    rmSync(video, { force: true })
    event('start', `${inLane(lane)}test path ${i + 1} of ${paths.length} · ${path.title}`)
    let session: AgentResult | undefined
    // The second the recording began; a step's `started_at` is counted from it.
    let recordStart = 0
    try {
      const { microphone } = path
      const notSet = microphone === undefined ? null : await keepTrying(`${inLane(lane)}setting the microphone access`,
        () => tryDevice('xcrun', ['simctl', 'privacy', lane.udid!, microphone === 'allowed' ? 'grant' : 'revoke', 'microphone', app.bundle], SIMULATOR_MS))
      if (notSet !== null) return `the microphone access could not be set: ${notSet}`
      const notOpen = await openApp(lane, app.bundle, env)
      if (notOpen !== null) return `the app did not open: ${notOpen}`
      const notRecording = await keepTrying(`${inLane(lane)}starting the video`, async (attempt) => {
        // A try that was killed may have begun a recording, which refuses the next one.
        if (attempt > 1) await cleanUp('agent-device', ['record', 'stop'], env)
        const beforeRecord = Date.now() / 1000
        const problem = await tryDevice('agent-device', ['record', 'start', video], AGENT_DEVICE_MS, env)
        // The recording begins somewhere while `record start` runs: take the middle.
        recordStart = (beforeRecord + Date.now() / 1000) / 2
        return problem
      })
      if (ending.aborted) return undefined
      if (notRecording !== null) return `the video could not be started: ${notRecording}`
      session = await launch(`${walkPrompt}\n\n${buildWalkFacts(path, pathDir, lane.udid!, lane.launchArgs, app, designs)}`, appDir, env, join(logFolder, `path-${i + 1}`))
    } finally {
      // Also after a killed session: the video is finished, and nothing of the tool keeps running.
      await cleanUp('agent-device', ['record', 'stop'], env)
      await closeAgentDevice(stateDir)
    }
    // The recorder writes nothing while the screen is still, so the file alone may end early.
    const recordLength = Math.round((Date.now() / 1000 - recordStart) * 10) / 10
    if (ending.aborted) return undefined
    const report = readPathReport(path, pathDir, session, recordStart)
    // A video that was never written can't be played, so the report names none.
    if (existsSync(video)) {
      report.video = video
      const prVideo = join(pathDir, 'video-pr.mp4')
      const copied = await tool(VIDEO_COMMAND, [video, prVideo, String(recordLength)], { env: { PATH: VIDEO_PATH }, timeoutMs: VIDEO_COPY_MS })
      if (copied.exitCode === 0 && existsSync(prVideo)) report.pr_video = prVideo
      else report.tool_failures.push(`the video could not be copied for the pull request: ${readLastLines(copied.combined, 5)}`)
    } else report.tool_failures.push('the video was not written')
    return report
  }

  /** Takes paths until none is left, one session each, never beyond its path. */
  async function runLane(lane: Lane, queue: PathQueue, app: StartApp, file: string, designs: string[]): Promise<void> {
    const notReady = await prepareLane(lane, app, file)
    if (ending.aborted) return
    if (notReady !== null) {
      if (hasLanes) event('wait', `${inLane(lane)}can't test, the other lanes take its paths · ${readLastLines(notReady, 1)}`)
      queue.dropLane(lane.number, notReady)
      await stopBackend(lane)
      return
    }
    for (let isWalked = false; ; isWalked = true) {
      const i = await queue.take(lane.number, ending)
      if (i === undefined) return
      // The paths walked so far can be watched while the rest are walked.
      writeProgress(queue)
      // What the path before changed, in the test data and on the phone, never reaches this one.
      const notReset = isWalked ? await resetForNextPath(lane, app, file) : null
      if (ending.aborted) return
      const walked = notReset === null ? await timed('walk', { lane, path: paths[i].id }, () => walkPath(lane, i, app, designs)) : `the simulator could not be put back as it was: ${notReset}`
      if (ending.aborted || walked === undefined) return
      if (typeof walked === 'string') {
        if (hasLanes) event('wait', `${inLane(lane)}test path ${i + 1} could not begin · ${readLastLines(walked, 1)}`)
        queue.handBack(i, lane.number, walked)
      } else {
        reports[i] = walked
        event(walked.result === 'passed' ? 'ok' : 'fail', `${inLane(lane)}test path ${i + 1} · ${walked.title} · ${walked.result}`)
        queue.finish(i, { hasPassed: walked.steps.some((s) => s.result === 'passed'), notOpened: readAppDidNotOpen(join(dir, `path-${i + 1}`)) })
      }
      writeProgress(queue)
    }
  }

  /** The report so far, in the approved order, with the paths still to come. */
  function writeProgress(queue: PathQueue): void {
    writeReport({
      paths: reports.filter((report) => report !== undefined),
      to_come: paths.flatMap(({ id, title }, i) => reports[i] !== undefined ? [] : [{ id, title, place: i, ...queue.isWalking(i) && { is_walking: true } }]),
    })
  }

  /** Every path without a report "not tested", for the same reason. */
  const finishNotTested = (reason: string, buildFailed?: string): 'done' | 'failed' => finish(paths.map((path) => notTested(path, reason)), buildFailed)

  // A worktree of the branch as it is, so that what the build makes never reaches it.
  const appDir = join(dir, 'app')
  const daemonsDir = join(run.runHome, 'tests', 'daemons')
  const daemonRecord = (stateDir: string): string => join(daemonsDir, relative(join(run.runHome, 'tests'), stateDir).replaceAll('/', '~'))
  const simulatorPrefix = `${NAMES.product} ${state.id}`
  const isOfThisRun = (name: string): boolean => name === simulatorPrefix || name.startsWith(`${simulatorPrefix} lane `)
  /** By the path's place among the approved ones, whatever finishes first. */
  const reports: (PathReport | undefined)[] = paths.map(() => undefined)
  const walkable = paths.flatMap((path, i) => path.missing?.length ? [] : [i])
  const allLanes = Array.from({ length: Math.max(1, Math.min(readLanes(), walkable.length)) }, (_, k): Lane => ({
    number: k + 1, simulatorName: `${simulatorPrefix} lane ${k + 1}`, env: {}, launchArgs: [],
  }))
  hasLanes = allLanes.length > 1
  try {
    // What an earlier attempt killed with the orchestrator left behind: its worktree, daemons and simulators.
    // Its backends were killed when the run was picked up again, as every child it had on record.
    await cleanUp('git', ['-C', state.worktree, 'worktree', 'remove', '--force', appDir])
    await cleanUp('git', ['-C', state.worktree, 'worktree', 'prune'])
    if (existsSync(daemonsDir)) await Promise.all(readdirSync(daemonsDir).map((record) => closeAgentDevice(readFileSync(join(daemonsDir, record), 'utf8'))))
    await deleteSimulators(isOfThisRun)
    try {
      runGit(state.worktree, 'worktree', 'add', '-q', '--detach', appDir, runGit(worktree, 'rev-parse', 'HEAD'))
    } catch (err) {
      return finishNotTested(`no worktree of the branch could be made for the build: ${(err as Error).message}`)
    }

    // ---- The first simulator: an iPhone on the newest installed iOS, in light mode. The others wait until
    // it is known that the app can use them, unless the first one fails.
    const picked: { runtime: string, type: string }[] = []
    const noDevice = await keepTrying('listing the simulators', async () => {
      const device = pickDevice((await tool('xcrun', ['simctl', 'list', 'runtimes', '-j'], { timeoutMs: SIMULATOR_MS })).stdout)
      if (device !== null) picked.push(device)
      return device === null ? 'no iOS simulator runtime with an iPhone is installed' : null
    })
    if (ending.aborted) return interruptTester()
    if (noDevice !== null) return finishNotTested(noDevice)
    const [device] = picked
    const firstProblem = await beginSimulator(allLanes[0], device)
    let first: Lane | undefined = firstProblem === null ? allLanes[0] : undefined
    if (firstProblem !== null && !ending.aborted) {
      const rest = allLanes.slice(1)
      const problems = await Promise.all(rest.map((lane) => beginSimulator(lane, device)))
      first = rest.find((_, k) => problems[k] === null)
    }
    if (ending.aborted) return interruptTester()
    if (first === undefined) return finishNotTested(firstProblem!)

    // ---- The app: the start session reads the test setup; the orchestrator builds and starts it.
    const startSession = await launch(`${startPrompt}\n\n${START_APP_FORMAT(dir, run.repo, allLanes.length)}`, appDir, { [TEST_DIR_ENV]: dir }, join(logFolder, 'start'))
    if (ending.aborted) return interruptTester()
    if (startSession.outcome !== 'success') return finishNotTested(`the session that reads the test setup ended with ${startSession.outcome}`)
    const start = readStartApp(join(dir, 'start.json'))
    if (!start.ok) return finishNotTested(start.error)
    for (const name of start.app.copy ?? []) {
      if (isAbsolute(name) || normalize(name).startsWith('..')) return finishNotTested(`the git-ignored file ${name} the test setup names is not inside the repo`)
      const from = join(run.repo, name)
      if (!existsSync(from)) return finishNotTested(`the git-ignored file ${name} the test setup names is not in ${run.repo}`)
      cpSync(from, join(appDir, name), { recursive: true })
    }

    // ---- The lanes: the others' simulators start while the app is built.
    const oneLaneReason = hasLanes ? findOneLaneReason(start.app) : null
    if (oneLaneReason !== null) event('start', `one lane · ${oneLaneReason}`)
    const lanes = oneLaneReason === null ? allLanes : [first]
    hasLanes = lanes.length > 1
    if (hasLanes) event('start', `${lanes.length} lanes`)
    await Promise.all(allLanes.filter((lane) => !lanes.includes(lane) && lane.udid !== undefined).map((lane) => deleteSimulator(lane.udid!)))
    const ports = await pickLanePorts(lanes.length)
    for (const [k, lane] of lanes.entries()) {
      const folder = join(dir, `lane-${lane.number}`, 'data')
      rmSync(folder, { recursive: true, force: true })
      mkdirSync(folder, { recursive: true })
      lane.env = { [LANE_ENV.port]: String(ports[k]), [LANE_ENV.database]: `${NAMES.product.replaceAll('-', '_')}_lane_${lane.number}`, [LANE_ENV.folder]: folder }
      lane.launchArgs = buildLaunchArgs(start.app, lane.env)
      if (lane.simulator === undefined) void beginSimulator(lane, device)
    }

    // The build comes first: it installs the dependencies, which the backend and the test data need too.
    const build = start.app.build.replace(SIGNING_OFF, '')
    if (build !== start.app.build) event('start', 'the build command turned code signing off · left on')
    const built = await timed('build', {}, () => tool('sh', ['-c', build], { timeoutMs: sessionTimeoutMs() }))
    if (ending.aborted) return interruptTester()
    if (built.exitCode !== 0) return finishNotTested(`the Release build failed: ${readLastLines(built.combined, 5)}`, readLastLines(built.combined))
    const app = isAbsolute(start.app.app) ? start.app.app : join(appDir, start.app.app)

    // ---- The test paths: a free lane takes the next one.
    /** A path no lane can walk, or that lacks something. */
    const giveUp = (i: number, reason: string): void => {
      reports[i] = notTested(paths[i], reason)
      event('fail', `test path ${i + 1} · ${paths[i].title} · not tested`)
    }
    for (const [i, path] of paths.entries()) if (path.missing?.length) giveUp(i, `it needs ${path.missing.join(', ')}, which the test setup doesn't have`)
    const queue = new PathQueue(walkable, lanes.map((lane) => lane.number), giveUp, walkable.filter((i) => paths[i].uses_sound === true))
    writeProgress(queue)
    const designs = readDesigns(node, scope)
    const ends = await Promise.allSettled(lanes.map(async (lane) => {
      try {
        await runLane(lane, queue, start.app, app, designs)
      } catch (err) {
        // A command that can't even be started, such as a missing tool, ends every lane.
        finished.abort()
        throw err
      }
      if (queue.isDone) finished.abort()
    }))
    if (stopping.aborted) return interruptTester()
    for (const end of ends) if (end.status === 'rejected') throw end.reason
    const unopened = reports.filter((report) => report?.not_tested_because?.startsWith('the app does not open: ')).length
    if (unopened) event('fail', `the app does not open · ${unopened} test path${unopened === 1 ? '' : 's'} not walked`)
    return finish(reports.filter((report) => report !== undefined))
  } finally {
    // Every lane is cleaned, also one that was still starting.
    finished.abort()
    await Promise.allSettled(allLanes.map(async (lane) => {
      await lane.simulator?.catch(() => {})
      await stopBackend(lane)
      if (lane.udid !== undefined) await deleteSimulator(lane.udid)
    }))
    // One whose making was cut off gave no UDID.
    await deleteSimulators(isOfThisRun)
    await cleanUp('git', ['-C', state.worktree, 'worktree', 'remove', '--force', appDir])
  }
  }

  /** How many lanes the flow, or the user at the start, asks for. */
  function readLanes(): number {
    const { lanes = DEFAULT_LANES } = node
    const rendered = typeof lanes === 'string' ? render(lanes, scope) : undefined
    // A run from before its flow had the input has no value for it.
    if (rendered !== undefined && !rendered.ok) return DEFAULT_LANES
    const asked = Number(rendered?.text ?? lanes)
    const taken = Math.min(MAX_LANES, Math.max(1, Math.round(asked)))
    if (taken !== asked) event('wait', `${asked} lanes asked for · ${taken} taken, as 1 to ${MAX_LANES} are possible`)
    return taken
  }

  /** Writes the report to the run home; while the tester works, with the paths still to come. */
  function writeReport(report: TestReportSoFar): void {
    writeFileSync(`${join(dir, 'report.json')}.tmp`, JSON.stringify(report, null, 2) + '\n')
    renameSync(`${join(dir, 'report.json')}.tmp`, join(dir, 'report.json'))
  }

  /** Writes the report to the run home and makes it the node's output. */
  function finish(report: PathReport[], buildFailed?: string): 'done' | 'failed' {
    const full: TestReport = { paths: report, ...buildFailed !== undefined && { build_failed: buildFailed } }
    writeReport(full)
    caller.nodes[node.id].output = JSON.stringify(full)
    const passed = report.filter((p) => p.result === 'passed').length
    return pass(`${passed} of ${report.length} test paths passed`)
  }
}

const CLEANUP_MS = 60_000

/** Runs one command of the cleanup in a process group of its own, outside the supervisor, which kills what starts while the run stops. */
function runCleanup(file: string, args: string[], cwd: string, env: Record<string, string>): Promise<{ stdout: string, combined: string }> {
  return new Promise((resolve) => {
    let stdout = ''
    let combined = ''
    const child = spawn(file, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    const end = (): void => {
      clearTimeout(timer)
      child.stdout.destroy()
      child.stderr.destroy()
      resolve({ stdout, combined })
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // it has just ended
      }
      end()
    }, CLEANUP_MS)
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; combined += d })
    child.stderr.setEncoding('utf8').on('data', (d: string) => { combined += d })
    child.on('error', (err) => { combined += `${err.message}\n`; end() })
    child.on('close', end)
  })
}

const TESTER_CLAIM_POLL_MS = 1_000

const testerClaimPath = (): string => join(homedir(), NAMES.homeFolder, 'tester-claim')

/**
 * Claims the Mac's tester for this process, waiting while another live run, or another item of this one, holds it;
 * a claim whose process is dead is taken over. False if the run stopped while it waited.
 */
async function takeTesterClaim(stop: AbortSignal, onWait: (isThisRun: boolean) => void): Promise<boolean> {
  let hasWaited = false
  for (;;) {
    const claim = claimFile(testerClaimPath())
    if (claim.ok) return true
    if (!hasWaited) onWait(claim.pid === process.pid)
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
  if (app.launch_args != null && !(Array.isArray(app.launch_args) && app.launch_args.every((arg) => typeof arg === 'string'))) return { ok: false, error: 'launch_args in start.json is not a list of words' }
  return { ok: true, app }
}

/** Why the paths can't be walked in several lanes, or null: two backends must never share a port or their test data. */
function findOneLaneReason({ backend, ready, seed, launch_args, one_lane }: StartApp): string | null {
  if (one_lane?.trim()) return one_lane.trim()
  if (!backend && !seed) return null
  const names = (text: string, variables: string[]): boolean => variables.some((variable) => text.includes(variable))
  if (!launch_args?.some((arg) => names(arg, [LANE_ENV.port]))) return 'the app doesn\'t take the address of its backend when it opens'
  if (backend && !names(backend, [LANE_ENV.port])) return `the backend's command doesn't take its port from $${LANE_ENV.port}`
  if (ready && !names(ready, [LANE_ENV.port])) return `the command that checks the backend doesn't use $${LANE_ENV.port}`
  if (seed && !names(seed, Object.values(LANE_ENV))) return 'the command that fills in the test data doesn\'t say in which lane'
  return null
}

/** What the app is opened with in one lane. Without a backend on the lane's port, the app must keep its built-in address. */
function buildLaunchArgs({ backend, launch_args }: StartApp, env: Record<string, string>): string[] {
  const args = launch_args ?? []
  if (backend && !backend.includes(LANE_ENV.port) && args.some((arg) => arg.includes(LANE_ENV.port))) return []
  return args.map((arg) => arg.replace(/\$\{?(\w+)\}?/g, (written, name: string) => env[name] ?? written))
}

/** The arguments with which `agent-device` opens the app on one simulator. */
const buildOpenArgs = (udid: string, bundle: string, launchArgs: string[]): string[] =>
  ['open', bundle, '--platform', 'ios', '--udid', udid, ...launchArgs.map((arg) => `--launch-args=${arg}`)]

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
