// The tester: a `test` node walks the approved test paths in the real app on an iOS simulator, on video,
// and only reports. The simulator tools are fakes first on PATH: `xcrun` and `agent-device`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RunState } from '../src/store.ts'
import type { TestReport, TestReportSoFar } from '../src/tester.ts'
import { isAlive, TestRepo, waitFor } from './test-repo.ts'

const readState = (repo: TestRepo, runId: string): RunState => JSON.parse(repo.runFile(runId, 'state.json'))

/** The test report, the test node's output. */
const readTestReport = (repo: TestRepo): TestReport => JSON.parse(readState(repo, 'tests').nodes.test.output!)

/** A flow whose `test` node walks `testPaths`, which its first node keeps in the run home, one after another unless `lanes` says otherwise. */
function writeTesterFlow(repo: TestRepo, testPaths: unknown, extra = '', lanes: number | string = 1): void {
  repo.write('test-paths.json', JSON.stringify(testPaths))
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'test paths')
  repo.writeFlow('tests', `
run_branch: pf/tests
nodes:
  - id: paths
    shell: "cp test-paths.json {{run.home}}/test-paths.json"
  - id: test
    label: Test
    test: Walk the test path.
    start_app: Read the test setup.
    test_paths: "{{run.home}}/test-paths.json"
    lanes: ${lanes}
${extra}`)
}

/** A repo with a git-ignored `.env` in the developer's checkout, and the simulator fakes. */
function newTesterRepo(): TestRepo {
  const repo = new TestRepo()
  repo.write('.gitignore', '.env\n')
  repo.write('.env', 'API=http://localhost:3000\n')
  repo.fakeSimulator()
  return repo
}

/** The start session's answer: how to build the app, and which git-ignored files to copy in. The build keeps the `.env` it saw in `built-env`. */
const startApp = (repo: TestRepo): string => JSON.stringify({
  copy: ['.env'], build: `mkdir -p build/Shop.app && cat .env > ${join(repo.claudeDir, 'built-env')}`, app: 'build/Shop.app', bundle: 'com.example.shop',
})

/** A fake session that writes `content` to `file` in the folder the tester gave it. */
const writesInTestFolder = (file: string, content: string): { run: string } => ({
  run: `printf '%s' '${content}' > "$PROJECT_FLOW_TEST_DIR/${file}"`,
})

const EXPORT_PATH = {
  id: 'export-orders', title: 'Export your orders', needs: 'Signed in as the test customer.',
  steps: [{ do: 'Open Orders', see: 'Your two orders' }, { do: 'Tap Export', see: 'A CSV file with two rows' }],
}

test('a test path is walked in a Release build on the newest iOS, on one iPhone in light mode, and reported', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', startApp(repo)),
    { run: `started=$(cat '${join(repo.claudeDir, 'record-started')}'); printf '{"steps":[{"step":1,"result":"passed","retried":false,"started_at":%s,"design":"gone.png"},{"step":2,"result":"passed","retried":true,"started_at":%s,"design":"orders-design.png"}],"mismatches":[]}' "$((started + 3))" "$((started + 12))" > "$PROJECT_FLOW_TEST_DIR/report.json"; echo design > "$PROJECT_FLOW_TEST_DIR/orders-design.png"` },
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const xcrun = repo.simulatorCalls('xcrun')
  assert.ok(xcrun.some((c) => /^simctl create .+ com\.apple\.CoreSimulator\.SimDeviceType\.iPhone-17 com\.apple\.CoreSimulator\.SimRuntime\.iOS-27-3$/.test(c)), xcrun.join('\n'))
  assert.ok(xcrun.includes('simctl boot FAKE-UDID'))
  assert.ok(xcrun.includes('simctl ui FAKE-UDID appearance light'))
  // A Release build of the run branch, with the git-ignored file the test setup names copied in.
  const install = xcrun.find((c) => c.startsWith('simctl install FAKE-UDID '))!
  assert.ok(install, xcrun.join('\n'))
  assert.match(install, /\/build\/Shop\.app$/)
  assert.equal(readFileSync(join(repo.claudeDir, 'built-env'), 'utf8'), 'API=http://localhost:3000\n')

  const [start, walk] = repo.claudeSessions()
  assert.match(start.prompt, /Read the test setup\./)
  assert.match(walk.prompt, /Walk the test path\./)
  assert.match(walk.prompt, /Export your orders/)
  assert.match(walk.prompt, /FAKE-UDID/)
  const report = readTestReport(repo)
  const [path] = report.paths
  assert.equal(path.id, 'export-orders')
  assert.equal(path.result, 'passed')
  assert.deepEqual(path.steps.map((s: { result: string, retried: boolean }) => [s.result, s.retried]), [['passed', false], ['passed', true]])
  // The session's picture of the design each step leads to; one it never saved is left out.
  assert.equal(path.steps[0].design, undefined)
  assert.equal(readFileSync(path.steps[1].design!, 'utf8'), 'design\n')
  const videoAt = path.steps[1].video_at ?? -1
  assert.ok(videoAt >= 11 && videoAt <= 12, String(videoAt))
  assert.equal(readFileSync(path.video!, 'utf8'), 'video\n')
  // The session's own state folder, and the recording stopped once it ended.
  const device = repo.simulatorCalls('agent-device').filter((c) => c.startsWith(walk.env.AGENT_DEVICE_STATE_DIR + ' '))
  assert.ok(walk.env.AGENT_DEVICE_STATE_DIR)
  assert.deepEqual(device.map((c) => c.split(' ').slice(1, 3).join(' ')).slice(-3), ['record stop', 'close', 'daemon stop'])
  // Nothing is left: the simulator is gone.
  assert.ok(xcrun.includes('simctl delete FAKE-UDID'))
})

/** A walk session that reports each of its `steps` steps passed. */
const passesEveryStep = (steps: number): { run: string } => writesInTestFolder('report.json', JSON.stringify({
  steps: Array.from({ length: steps }, (_, i) => ({ step: i + 1, result: 'passed', retried: false })), mismatches: [],
}))

/** Makes calls of the fake `xcrun` or `agent-device` that match `call` fail with `says`, the first `times` of them. */
function failsAtFirst(repo: TestRepo, tool: 'xcrun' | 'agent-device', call: string, times: number, says: string): void {
  const file = join(repo.claudeDir, 'bin', tool)
  const count = join(repo.claudeDir, `${tool}-failed`)
  const lines = readFileSync(file, 'utf8').split('\n')
  // After the line that logs the call.
  lines.splice(2, 0, `case "$*" in ${call}) echo x >> '${count}'; if [ "$(wc -l < '${count}')" -le ${times} ]; then echo '${says}' >&2; exit 1; fi ;; esac`)
  writeFileSync(file, lines.join('\n'))
}

test('a simulator that goes off right after it booted is started again, and the path is walked', () => {
  const repo = newTesterRepo()
  failsAtFirst(repo, 'xcrun', '"simctl ui "*', 1, 'Software caused connection abort')
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(2)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const calls = repo.simulatorCalls('xcrun').filter((c) => /^simctl (boot|bootstatus|ui|shutdown) FAKE-UDID/.test(c)).map((c) => c.split(' ')[1])
  assert.deepEqual(calls.slice(0, 7), ['boot', 'bootstatus', 'ui', 'shutdown', 'boot', 'bootstatus', 'ui'])
  assert.match(repo.runFile('tests', 'events.log'), /starting the simulator failed · trying again, 2 of 3 · .*Software caused connection abort/)
  assert.equal(readTestReport(repo).paths[0].result, 'passed')
})

test('installing the app is tried again when it fails, and the path is walked', () => {
  const repo = newTesterRepo()
  failsAtFirst(repo, 'xcrun', '"simctl install "*', 2, 'Connection interrupted')
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(2)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.simulatorCalls('xcrun').filter((c) => c.startsWith('simctl install ')).length, 3)
  assert.equal(readTestReport(repo).paths[0].result, 'passed')
})

test('a video that does not start is tried again, after stopping what the failed try may have begun', () => {
  const repo = newTesterRepo()
  failsAtFirst(repo, 'agent-device', '"record start "*', 1, 'recorder busy')
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(2)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const records = repo.simulatorCalls('agent-device').filter((c) => / record /.test(c)).map((c) => c.split(' ')[2])
  assert.deepEqual(records, ['start', 'stop', 'start', 'stop'])
  assert.equal(readTestReport(repo).paths[0].result, 'passed')
})

test('a simulator that never starts is given up after three tries, with the reason', () => {
  const repo = newTesterRepo()
  failsAtFirst(repo, 'xcrun', '"simctl boot "*', 9, 'Unable to boot')
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.simulatorCalls('xcrun').filter((c) => c.startsWith('simctl boot ')).length, 3)
  assert.match(readTestReport(repo).paths[0].not_tested_because!, /the simulator did not boot: Unable to boot/)
})

test('before the first path a tap is shown to arrive; if not, the simulator is restarted and tried again', () => {
  const repo = newTesterRepo()
  // The first tap is lost; the restart makes taps arrive again.
  writeFileSync(join(repo.claudeDir, 'taps-lost'), '')
  const xcrun = join(repo.claudeDir, 'bin', 'xcrun')
  writeFileSync(xcrun, readFileSync(xcrun, 'utf8').replace('exit 0\n', `[ "$1 $2" = "simctl shutdown" ] && rm -f '${join(repo.claudeDir, 'taps-lost')}'\nexit 0\n`))
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(2)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const calls = repo.simulatorCalls('xcrun')
  const restart = calls.indexOf('simctl shutdown FAKE-UDID')
  assert.ok(restart > 0 && calls[restart + 1] === 'simctl boot FAKE-UDID', calls.join('\n'))
  const presses = repo.simulatorCalls('agent-device').filter((c) => / press /.test(c))
  assert.equal(presses.length, 2)
  assert.match(repo.runFile('tests', 'events.log'), /a tap did not arrive · restarting the simulator/)
  const report = readTestReport(repo)
  assert.equal(report.paths[0].result, 'passed')
})

test('when taps still don\'t arrive after the restart, every path is not tested, with the reason', () => {
  const repo = newTesterRepo()
  writeFileSync(join(repo.claudeDir, 'taps-lost'), '')
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo))] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.claudeSessions().length, 1)
  const report = readTestReport(repo)
  assert.equal(report.paths[0].result, 'not-tested')
  assert.match(report.paths[0].not_tested_because!, /taps don't arrive on the simulator, also after a restart/)
})

test('a path that can\'t be finished is not tested, with the reason, and the next one goes on', () => {
  const repo = newTesterRepo()
  const signIn = { id: 'sign-in', title: 'Sign in as an admin', needs: 'An admin login.', missing: ['an admin login'], steps: [{ do: 'Sign in', see: 'The admin page' }] }
  const search = { id: 'search', title: 'Search orders', needs: 'Two orders.', steps: [{ do: 'Type 42', see: 'Order 42' }] }
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH, signIn, search] })
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', startApp(repo)),
    { result: 'failure', text: 'the session crashed' },
    passesEveryStep(1),
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const report = readTestReport(repo)
  assert.deepEqual(report.paths.map((p: { id: string, result: string }) => [p.id, p.result]), [['export-orders', 'not-tested'], ['sign-in', 'not-tested'], ['search', 'passed']])
  assert.match(report.paths[0].not_tested_because!, /the session ended with failure/)
  assert.match(report.paths[1].not_tested_because!, /needs an admin login, which the test setup doesn't have/)
  // The path that needs what is missing gets no session; the one whose session failed still had its video finished.
  assert.equal(repo.claudeSessions().length, 3)
  const first = repo.claudeSessions()[1].env.AGENT_DEVICE_STATE_DIR
  assert.ok(repo.simulatorCalls('agent-device').includes(`${first} record stop`))
})

test('a limit of the build that only some paths meet is told to each path\'s session, and every path is walked', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  const start = { ...JSON.parse(startApp(repo)), missing: null, limits: 'No guitar can be heard in a Release build.' }
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify(start)), passesEveryStep(2)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readTestReport(repo).paths[0].result, 'passed')
  assert.match(repo.claudeSessions()[1].prompt, /This build has a limit: No guitar can be heard in a Release build\./)
})

test('the tester\'s sessions are refused the flow\'s blocked commands and the node\'s own', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] }, `    blocked_commands:
      - { id: device_reset, commands: ["xcrun simctl erase"], instead: "Go on with the next step." }
defaults:
  blocked_commands:
    - { id: kill_by_name, commands: [pkill], never: true, instead: "Use the process id." }
`)
  const tools = ['pkill Simulator', 'xcrun simctl erase all'].map((command) => ({ name: 'Bash', input: { command } }))
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), { ...passesEveryStep(2), tools }] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(repo.runFile('tests', 'events.log'), /test#1 +skip +refused · kill_by_name · pkill Simulator\n[^]*test#1 +skip +refused · device_reset · xcrun simctl erase all\n/)
})

test('the backend the test setup names runs while the paths are walked, with its test data, and nothing is left running after', () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  const start = { ...JSON.parse(startApp(repo)), backend: `echo $$ > ${d}/backend.pid; exec sleep 600`, ready: `test -s ${d}/backend.pid`, seed: `echo seeded > ${d}/seeded` }
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', JSON.stringify(start)),
    { run: `kill -0 "$(cat ${d}/backend.pid)" && cat ${d}/seeded > "$PROJECT_FLOW_TEST_DIR/seen" && printf '{"steps":[{"step":1,"result":"passed"},{"step":2,"result":"passed"}]}' > "$PROJECT_FLOW_TEST_DIR/report.json"` },
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const report = readTestReport(repo)
  assert.equal(report.paths[0].result, 'passed')
  assert.equal(isAlive(Number(readFileSync(join(d, 'backend.pid'), 'utf8'))), false)
})

test('every test path starts from the same test data and a fresh app: what the path before changed is gone', () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  const search = { id: 'search', title: 'Search orders', needs: 'Two orders.', steps: [{ do: 'Type 42', see: 'Order 42' }] }
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH, search] })
  // The backend's own command fills in the data it starts with; the seed adds to it once it is ready.
  const start = { ...JSON.parse(startApp(repo)), backend: `echo orders > ${d}/data; echo $$ >> ${d}/backends; exec sleep 600`, ready: `test -s ${d}/data`, seed: `echo customer >> ${d}/data` }
  const walks = (steps: number, name: string): { run: string } => ({ run: `cat ${d}/data > ${d}/seen-${name}; rm ${d}/data; ${passesEveryStep(steps).run}` })
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify(start)), walks(2, 'export'), walks(1, 'search')] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readTestReport(repo).paths.map((p) => p.result), ['passed', 'passed'])
  assert.equal(readFileSync(join(d, 'seen-export'), 'utf8'), 'orders\ncustomer\n')
  assert.equal(readFileSync(join(d, 'seen-search'), 'utf8'), 'orders\ncustomer\n')
  // One backend at a time, each stopped before the next, and none left.
  const backends = readFileSync(join(d, 'backends'), 'utf8').trim().split('\n').map(Number)
  assert.equal(backends.length, 2)
  assert.deepEqual(backends.map(isAlive), [false, false])
  const calls = repo.simulatorCalls('xcrun')
  // Deleting the app leaves its login in the keychain, so that is cleared before the app is installed again.
  const again = calls.slice(calls.indexOf('simctl uninstall FAKE-UDID com.example.shop'))
  assert.equal(again[1], 'simctl keychain FAKE-UDID reset')
  assert.match(again[2], /^simctl install FAKE-UDID /)
  assert.equal(calls.filter((c) => c === 'simctl uninstall FAKE-UDID com.example.shop').length, 1)
  assert.equal(calls.filter((c) => c.startsWith('simctl install FAKE-UDID ')).length, 2)
})

test('test data that can\'t be put back leaves only that path not tested, with the reason, and the next one is tried', () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  const path = (id: string): unknown => ({ id, title: id, needs: 'Nothing.', steps: [{ do: 'Look', see: 'It' }] })
  writeTesterFlow(repo, { test_paths: [path('one'), path('two'), path('three')] })
  // The second time it fills in the data, it fails.
  const start = { ...JSON.parse(startApp(repo)), seed: `echo x >> ${d}/seeds; [ "$(wc -l < ${d}/seeds)" -ne 2 ] || { echo database-is-locked >&2; exit 1; }` }
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify(start)), passesEveryStep(1)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const report = readTestReport(repo)
  assert.deepEqual(report.paths.map((p) => p.result), ['passed', 'not-tested', 'passed'])
  assert.match(report.paths[1].not_tested_because!, /the simulator could not be put back as it was: filling in the test data failed: database-is-locked/)
})

test('what the user already decided about a path\'s screens reaches its session, and a mismatch names the decided gap it goes against', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: [{ ...EXPORT_PATH, decided: [{ number: 13, text: 'The tab bar disappears on inner screens: Leave it as it is' }] }] })
  const still = { step: 1, kind: 'differs-from-design', expected: 'Rings', seen: 'Bars' }
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), writesInTestFolder('report.json', JSON.stringify({ steps: [{ step: 1, result: 'passed' }, { step: 2, result: 'passed' }], mismatches: [{ ...still, gap: 13 }, { ...still, gap: 99 }] }))] })

  assert.equal(repo.cli('start', 'tests').code, 0)

  assert.match(repo.claudeSessions()[1].prompt, /The user already decided this,[^]*- 13: The tab bar disappears on inner screens: Leave it as it is/)
  assert.deepEqual(readTestReport(repo).paths[0].mismatches.map((m) => m.gap), ['13', undefined], 'only a gap the user decided is named')
})

test('only one run tests at a time on a Mac: the next one waits until the tester is free', async () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(2)] })
  // Another run, alive, is testing on this Mac.
  const claim = join(repo.home, '.project-flow', 'tester-claim')
  mkdirSync(join(repo.home, '.project-flow'), { recursive: true })
  writeFileSync(claim, String(process.pid))

  const live = repo.spawnCli('start', 'tests')
  await waitFor('the run to wait for the tester', () => repo.runFileExists('tests', 'events.log') && /test#1 +wait +another run is testing on this Mac/.test(repo.runFile('tests', 'events.log')))
  assert.equal(repo.simulatorCalls('xcrun').length, 0)
  rmSync(claim)
  const r = await live.done

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readTestReport(repo).paths[0].result, 'passed')
  // The tester is free again once the run is done.
  assert.equal(existsSync(claim), false)
})

test('a run stopped while a path is walked leaves nothing running: the video is finished, the backend stopped and the simulator gone', { timeout: 60_000 }, async () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  const start = { ...JSON.parse(startApp(repo)), backend: `echo $$ > ${d}/backend.pid; exec sleep 600` }
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify(start)), { isHanging: true }] })

  const live = repo.spawnCli('start', 'tests')
  await waitFor('the walk session to hang', () => existsSync(join(d, 'hang-1.pid')))
  live.child.kill('SIGINT')
  const r = await live.done

  assert.equal(r.code, 130, r.stderr + r.stdout)
  assert.equal(JSON.parse(repo.runFile('tests', 'state.json')).nodes.test.status, 'interrupted')
  const walk = repo.claudeSessions()[1].env.AGENT_DEVICE_STATE_DIR
  const device = repo.simulatorCalls('agent-device')
  for (const call of ['record stop', 'close', 'daemon stop --clean']) assert.ok(device.includes(`${walk} ${call}`), device.join('\n'))
  assert.ok(repo.simulatorCalls('xcrun').includes('simctl delete FAKE-UDID'))
  assert.equal(isAlive(Number(readFileSync(join(d, 'backend.pid'), 'utf8'))), false)
  assert.equal(isAlive(Number(readFileSync(join(d, 'hang-1.pid'), 'utf8'))), false)
  assert.equal(existsSync(join(repo.home, '.project-flow', 'tester-claim')), false)
})

test('screens are compared with their design; without a design, only whether things work is checked', () => {
  const repo = newTesterRepo()
  const design = join(repo.home, 'orders.html')
  writeFileSync(design, '<h1>Orders</h1>')
  writeFileSync(join(repo.home, 'design.json'), JSON.stringify({ screens: [{ id: 'orders', title: 'Orders', file: design, from: 'picked' }, { id: 'cart', title: 'Cart', file: null, from: 'agents' }] }))
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] }, `    design: "${join(repo.home, 'design.json')}"\n`)
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(2)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const walk = repo.claudeSessions()[1].prompt
  assert.ok(walk.includes(`Orders: ${design}`), walk)
  assert.match(walk, /Cart: no design; check only whether it works/)

  const plain = newTesterRepo()
  writeTesterFlow(plain, { test_paths: [EXPORT_PATH] })
  plain.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(plain)), passesEveryStep(2)] })
  assert.equal(plain.cli('start', 'tests').code, 0)
  assert.match(plain.claudeSessions()[1].prompt, /There is no design: check only whether things work\./)
})

test('a dry run prints the tester and touches no simulator', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })

  const r = repo.cli('start', 'tests', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /STUBBED .*test .*tester: walk the test paths in .*test-paths\.json/)
  assert.deepEqual(repo.simulatorCalls('xcrun'), [])
  assert.deepEqual(repo.claudeSessions(), [])
})

test('a mismatch is reported with its kind, what was expected and seen, its screenshot and where the difference is in both pictures', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  const where = { app: { x: 10, y: 120, width: 370, height: 44 }, design: { x: 12, y: 118, width: 366, height: 44 } }
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', startApp(repo)),
    { run: `touch "$PROJECT_FLOW_TEST_DIR/step-1.png" && ${writesInTestFolder('report.json', JSON.stringify({
      steps: [{ step: 1, result: 'mismatch', retried: true }, { step: 2, result: 'not-tested', not_tested_because: 'Export is missing, as step 1 showed' }],
      mismatches: [{ step: 1, kind: 'differs-from-design', expected: 'The heading "Your orders"', seen: 'The heading "Orders"', screenshot: 'step-1.png', design: '/designs/orders.html', where }],
    })).run}` },
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const [path] = readTestReport(repo).paths
  assert.equal(path.result, 'mismatch')
  assert.deepEqual(path.steps.map((s: { result: string, retried: boolean, not_tested_because?: string }) => [s.result, s.retried, s.not_tested_because]), [['mismatch', true, undefined], ['not-tested', false, 'Export is missing, as step 1 showed']])
  const [mismatch] = path.mismatches
  assert.equal(mismatch.kind, 'differs-from-design')
  assert.equal(mismatch.expected, 'The heading "Your orders"')
  assert.equal(mismatch.seen, 'The heading "Orders"')
  assert.equal(mismatch.screenshot, join(repo.runHome('tests'), 'tests', 'test-1', 'path-1', 'step-1.png'))
  assert.deepEqual(mismatch.where, where)
  // The report is kept in the run home too.
  assert.deepEqual(JSON.parse(repo.runFile('tests', 'tests/test-1/report.json')).paths[0].mismatches, path.mismatches)
})

test('with nothing to test, the tester is skipped and says why', () => {
  const repo = new TestRepo()
  writeTesterFlow(repo, { test_paths: [], no_test_paths: 'This plan changes no screen.' })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readState(repo, 'tests').nodes.test.status, 'skipped')
  assert.match(repo.runFile('tests', 'events.log'), /test#1 +skip +nothing to test · This plan changes no screen\./)
  assert.deepEqual(repo.claudeSessions(), [])
})

test('a path whose steps all passed but where something was seen broken on the way is a mismatch, not passed', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', startApp(repo)),
    writesInTestFolder('report.json', JSON.stringify({
      steps: [{ step: 1, result: 'passed' }, { step: 2, result: 'passed' }],
      mismatches: [{ step: 2, kind: 'broken-on-the-way', expected: 'The whole total', seen: 'The total cut off' }],
    })),
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const [path] = readTestReport(repo).paths
  assert.equal(path.result, 'mismatch')
  assert.equal(path.mismatches[0].kind, 'broken-on-the-way')
})

test('a simulator that can\'t be made leaves every path not tested, with the reason, and no session starts', () => {
  const repo = newTesterRepo()
  const xcrun = join(repo.claudeDir, 'bin', 'xcrun')
  writeFileSync(xcrun, readFileSync(xcrun, 'utf8').replace('"simctl create "*)', '"simctl create "*) echo "Invalid runtime" >&2; exit 1 ;; unused)'))
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const [path] = readTestReport(repo).paths
  assert.equal(path.result, 'not-tested')
  assert.match(path.not_tested_because!, /the simulator could not be made: Invalid runtime/)
  assert.deepEqual(repo.claudeSessions(), [])
  assert.equal(repo.simulatorCalls('xcrun').some((c) => c.startsWith('simctl boot')), false)
})

test('a simulator an earlier attempt left behind, when its orchestrator was killed, is deleted before a new one is made', () => {
  const repo = newTesterRepo()
  const xcrun = join(repo.claudeDir, 'bin', 'xcrun')
  const left = JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-27-3': [{ name: 'project-flow tests', udid: 'LEFT-UDID' }, { name: 'Mine', udid: 'OTHER-UDID' }] } })
  writeFileSync(xcrun, readFileSync(xcrun, 'utf8').replace('case "$1 $2 $3" in', `case "$1 $2 $3" in\n  "simctl list devices") echo '${left}' ;;`))
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(2)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const calls = repo.simulatorCalls('xcrun')
  const deleted = calls.indexOf('simctl delete LEFT-UDID')
  assert.ok(deleted >= 0 && deleted < calls.findIndex((c) => c.startsWith('simctl create')), calls.join('\n'))
  assert.equal(calls.includes('simctl delete OTHER-UDID'), false)
})

test('each video gets a copy for the pull request, made by the video command at the recording\'s full length, and the original stays in the run home', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  // The session takes a second; the recorder may have stopped writing long before, when nothing moved.
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), { run: `sleep 1 && ${passesEveryStep(2).run}` }] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const [path] = readTestReport(repo).paths
  const pathDir = join(repo.runHome('tests'), 'tests', 'test-1', 'path-1')
  assert.equal(path.video, join(pathDir, 'video.mp4'))
  assert.equal(readFileSync(path.video!, 'utf8'), 'video\n', 'the original stays as it was recorded')
  assert.equal(path.pr_video, join(pathDir, 'video-pr.mp4'))
  assert.equal(readFileSync(path.pr_video!, 'utf8'), `copy of ${path.video}\n`)
  const [call] = repo.videoCalls()
  const [original, copy, length] = call.split(' ')
  assert.deepEqual([original, copy], [path.video, path.pr_video])
  assert.ok(Number(length) >= 1, `the copy keeps the recording's full length: ${call}`)
})

test('a video the video command can\'t copy stays only in the run home, and the test path\'s result is unchanged', () => {
  const repo = newTesterRepo()
  writeFileSync(join(repo.claudeDir, 'video-fails'), '')
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(2)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const [path] = readTestReport(repo).paths
  assert.equal(path.result, 'passed')
  assert.ok(existsSync(path.video!))
  assert.equal(path.pr_video, undefined)
  assert.match(path.tool_failures.join('\n'), /the video could not be copied for the pull request: Cannot decode/)
})

test('a mismatch with its design keeps the session\'s picture of the design beside the app\'s screenshot', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', startApp(repo)),
    { run: `touch "$PROJECT_FLOW_TEST_DIR/step-1.png" "$PROJECT_FLOW_TEST_DIR/design-1.png" && ${writesInTestFolder('report.json', JSON.stringify({
      steps: [{ step: 1, result: 'mismatch', retried: true }, { step: 2, result: 'passed' }],
      mismatches: [{ step: 1, kind: 'differs-from-design', expected: 'The heading "Your orders"', seen: 'The heading "Orders"', screenshot: 'step-1.png', design: '/designs/orders.html', design_screenshot: 'design-1.png' }],
    })).run}` },
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const [mismatch] = readTestReport(repo).paths[0].mismatches
  assert.equal(mismatch.design_screenshot, join(repo.runHome('tests'), 'tests', 'test-1', 'path-1', 'design-1.png'))
  assert.match(repo.claudeSessions()[1].prompt, /"design_screenshot"/, 'the session is told to hand in its picture of the design')
})

test('while the tester works, the report in the run home already has every finished path, and names the paths still to come', () => {
  const repo = newTesterRepo()
  const search = { id: 'search', title: 'Search orders', needs: 'Two orders.', steps: [{ do: 'Type 42', see: 'Order 42' }] }
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH, search] })
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', startApp(repo)),
    passesEveryStep(2),
    // The second path's session keeps what the run home said while it walked.
    { run: `cp "$PROJECT_FLOW_TEST_DIR/../report.json" '${join(repo.claudeDir, 'while-walking.json')}' && ${passesEveryStep(1).run}` },
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const whileWalking = JSON.parse(readFileSync(join(repo.claudeDir, 'while-walking.json'), 'utf8')) as TestReport & { to_come: unknown[] }
  assert.deepEqual(whileWalking.paths.map((p) => [p.id, p.result]), [['export-orders', 'passed']])
  assert.deepEqual(whileWalking.to_come, [{ id: 'search', title: 'Search orders', place: 1, is_walking: true }])
  // Once it is done, the report has every path and nothing still to come.
  const done = JSON.parse(repo.runFile('tests', 'tests/test-1/report.json')) as TestReport & { to_come?: unknown }
  assert.deepEqual(done.paths.map((p) => p.result), ['passed', 'passed'])
  assert.equal(done.to_come, undefined)
})

test('the app is built with code signing on: the start session is told so, and a build command that turns it off has that taken out', () => {
  const repo = newTesterRepo()
  const args = join(repo.claudeDir, 'build-args')
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  // The build keeps the arguments it was given.
  repo.write('build.sh', `printf '%s\\n' "$@" > '${args}'; mkdir -p build/Shop.app\n`)
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'build')
  const start = { ...JSON.parse(startApp(repo)), build: 'sh build.sh -configuration Release CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED="NO" CODE_SIGN_IDENTITY="" -derivedDataPath build && echo built' }
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify(start)), passesEveryStep(2)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(repo.claudeSessions()[0].prompt, /Never turn code signing off/)
  assert.deepEqual(readFileSync(args, 'utf8').trim().split('\n'), ['-configuration', 'Release', '-derivedDataPath', 'build'])
  assert.match(repo.runFile('tests', 'events.log'), /the build command turned code signing off · left on/)
  assert.equal(readTestReport(repo).paths[0].result, 'passed')
})

const SEARCH_PATH = { id: 'search', title: 'Search orders', needs: 'Two orders.', steps: [{ do: 'Type 42', see: 'Order 42' }] }

test('when the app does not open, the first test path reports it and the others are not walked, with the reason', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH, SEARCH_PATH] })
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', startApp(repo)),
    writesInTestFolder('report.json', JSON.stringify({
      steps: [{ step: 1, result: 'mismatch', retried: true }, { step: 2, result: 'not-tested', not_tested_because: 'The app is blank.' }],
      mismatches: [{ step: 1, kind: 'does-not-work', expected: 'Your two orders', seen: 'A blank white screen' }],
      app_did_not_open: 'It shows a blank white screen, also after a relaunch.',
    })),
    passesEveryStep(1),
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.claudeSessions().length, 2, 'no session walks the second path')
  assert.match(repo.claudeSessions()[1].prompt, /app_did_not_open/)
  const { paths } = readTestReport(repo)
  assert.deepEqual(paths.map((p) => [p.id, p.result, p.mismatches.length]), [['export-orders', 'mismatch', 1], ['search', 'not-tested', 0]])
  assert.match(paths[1].not_tested_because!, /the app does not open: It shows a blank white screen, also after a relaunch\./)
  assert.match(repo.runFile('tests', 'events.log'), /the app does not open · 1 test path not walked/)
  assert.ok(repo.simulatorCalls('xcrun').includes('simctl delete FAKE-UDID'))
})

test('once a step has passed, a session that says the app did not open does not end the testing', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: [SEARCH_PATH, EXPORT_PATH, { ...SEARCH_PATH, id: 'search-again' }] })
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', startApp(repo)),
    passesEveryStep(1),
    writesInTestFolder('report.json', JSON.stringify({ steps: [{ step: 1, result: 'mismatch' }], mismatches: [], app_did_not_open: 'It is blank.' })),
    passesEveryStep(1),
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readTestReport(repo).paths.map((p) => p.result), ['passed', 'mismatch', 'passed'])
})

test('the app is built before its backend starts, as the build installs what the backend runs with, and the start session is told the order', () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  writeTesterFlow(repo, { test_paths: [EXPORT_PATH] })
  const start = {
    ...JSON.parse(startApp(repo)),
    build: 'mkdir -p build/Shop.app installed', backend: `test -d installed || exit 1; echo up > ${d}/backend-up; exec sleep 600`, ready: `test -s ${d}/backend-up`,
  }
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify(start)), passesEveryStep(2)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(repo.claudeSessions()[0].prompt, /in this order: `build`, `backend`, `ready`, `seed`/)
  assert.equal(readTestReport(repo).paths[0].result, 'passed')
})

/** `ids` as test paths of one step each. */
const onePerId = (...ids: string[]): (typeof EXPORT_PATH)[] => ids.map((id) => ({ id, title: `Path ${id}`, needs: 'Nothing.', steps: [{ do: 'Look', see: 'It' }] }))

/** In a session's or a tool's script: waits, at most 20 s, until `check` holds, so that a test needs no timing. */
const waitUntil = (check: string): string => `i=0; until ${check}; do i=$((i+1)); [ $i -lt 400 ] || { echo 'nobody came' >&2; exit 1; }; sleep 0.05; done`

/** Which test path a walk session has, in its script, as `$path`. */
const WHICH_PATH = `path=$(printf '%s' "$FAKE_CLAUDE_PROMPT" | sed -n 's/^Test path "Path \\([^"]*\\)".*/\\1/p')`

test('three lanes walk three test paths at the same time, each on its own simulator, with the app built once', () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b', 'c') }, '', 3)
  // No walk ends before all three have begun: one after another, the first would wait in vain.
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', JSON.stringify({ ...JSON.parse(startApp(repo)), build: `mkdir -p build/Shop.app; echo built >> ${d}/builds` })),
    { run: `${WHICH_PATH}; touch "${d}/walks-$path"; ${waitUntil(`[ "$(ls ${d} | grep -c '^walks-')" -eq 3 ]`)}; ${passesEveryStep(1).run}` },
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readTestReport(repo).paths.map((p) => [p.id, p.result]), [['a', 'passed'], ['b', 'passed'], ['c', 'passed']])
  assert.equal(readFileSync(join(d, 'builds'), 'utf8'), 'built\n')
  const calls = repo.simulatorCalls('xcrun')
  for (const udid of ['FAKE-UDID', 'FAKE-UDID-2', 'FAKE-UDID-3']) {
    assert.equal(calls.filter((c) => c.startsWith(`simctl install ${udid} `)).length, 1, udid)
    assert.ok(calls.includes(`simctl delete ${udid}`), udid)
  }
  const walks = repo.claudeSessions().slice(1)
  assert.equal(new Set(walks.map((w) => w.env.AGENT_DEVICE_STATE_DIR)).size, 3)
  assert.deepEqual(walks.map((w) => /simulator (FAKE-UDID\S*),/.exec(w.prompt)?.[1]).sort(), ['FAKE-UDID', 'FAKE-UDID-2', 'FAKE-UDID-3'])
})

/** The start session's answer for an app that takes its backend's address when it opens; each backend keeps its pid and lane in `backend-<port>`. */
const startAppInLanes = (repo: TestRepo): Record<string, unknown> => ({
  ...JSON.parse(startApp(repo)),
  backend: `echo "$$ $PROJECT_FLOW_LANE_DATABASE" > ${repo.claudeDir}/backend-$PROJECT_FLOW_LANE_PORT; exec sleep 600`,
  ready: `test -s ${repo.claudeDir}/backend-$PROJECT_FLOW_LANE_PORT`,
  seed: 'echo seeded >> $PROJECT_FLOW_LANE_FOLDER/data',
  launch_args: ['-apiUrl', 'http://localhost:$PROJECT_FLOW_LANE_PORT'],
})

/** Each backend that was started: its port, pid and database. */
const backends = (repo: TestRepo): { port: string, pid: number, database: string }[] =>
  readdirSync(repo.claudeDir).filter((f) => f.startsWith('backend-')).sort().map((f) => {
    const [pid, database] = readFileSync(join(repo.claudeDir, f), 'utf8').trim().split(' ')
    return { port: f.slice('backend-'.length), pid: Number(pid), database }
  })

test('each lane has its own backend and test data, and opens the app with its backend\'s address', () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b') }, '', 2)
  // Both walks see both backends alive.
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', JSON.stringify(startAppInLanes(repo)).replaceAll("'", `'\\''`)),
    { run: `${WHICH_PATH}; touch "${d}/walks-$path"; ${waitUntil(`[ "$(ls ${d} | grep -c '^walks-')" -eq 2 ]`)}; for b in ${d}/backend-*; do kill -0 "$(cut -d' ' -f1 "$b")" || exit 1; done; ${passesEveryStep(1).run}` },
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readTestReport(repo).paths.map((p) => p.result), ['passed', 'passed'])
  const started = backends(repo)
  assert.equal(new Set(started.map((b) => b.port)).size, 2)
  assert.deepEqual(started.map((b) => b.database), ['project_flow_lane_1', 'project_flow_lane_2'])
  assert.deepEqual(started.map((b) => isAlive(b.pid)), [false, false])
  for (const lane of [1, 2]) assert.equal(repo.runFile('tests', `tests/test-1/lane-${lane}/data/data`), 'seeded\n')
  const opens = repo.simulatorCalls('agent-device').filter((c) => / open /.test(c))
  for (const [k, udid] of ['FAKE-UDID', 'FAKE-UDID-2'].entries()) {
    const open = `open com.example.shop --platform ios --udid ${udid} --launch-args=-apiUrl --launch-args=http://localhost:${started[k].port}`
    assert.ok(opens.some((c) => c.endsWith(` ${open}`)), opens.join('\n'))
    // A session that opens the app again reaches the same backend.
    assert.ok(repo.claudeSessions().some((s) => s.prompt.includes(`agent-device ${open} --relaunch`)))
  }
})

test('an app whose backend address is fixed is tested in one lane, and the event log says why', () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b') }, '', 3)
  const start = { ...JSON.parse(startApp(repo)), backend: `[ ! -e ${d}/up ] || exit 1; touch ${d}/up; trap 'rm ${d}/up; exit' TERM; sleep 600 & wait`, ready: `test -e ${d}/up`, launch_args: null }
  repo.scriptClaude({ sessions: [{ run: `cat > "$PROJECT_FLOW_TEST_DIR/start.json" <<'EOF'\n${JSON.stringify(start)}\nEOF` }, passesEveryStep(1)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readTestReport(repo).paths.map((p) => p.result), ['passed', 'passed'])
  assert.match(repo.runFile('tests', 'events.log'), /one lane · the app doesn't take the address of its backend when it opens/)
  assert.equal(repo.simulatorCalls('xcrun').filter((c) => c.startsWith('simctl create ')).length, 1)
})

test('the start session can say itself why only one lane is possible', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b') }, '', 2)
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify({ ...startAppInLanes(repo), one_lane: 'All lanes would share one database.' })), passesEveryStep(1)] })

  assert.equal(repo.cli('start', 'tests').code, 0)

  assert.match(repo.runFile('tests', 'events.log'), /one lane · All lanes would share one database\./)
  assert.equal(repo.simulatorCalls('xcrun').filter((c) => c.startsWith('simctl create ')).length, 1)
})

test('a lane whose simulator or backend can\'t start loses no path: the other lanes take them', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b', 'c', 'd') }, '', 3)
  // Lane 2 never boots; in lane 3 the backend never starts.
  failsAtFirst(repo, 'xcrun', '"simctl boot FAKE-UDID-2"', 9, 'Unable to boot')
  const start = startAppInLanes(repo)
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', JSON.stringify({ ...start, backend: `[ $PROJECT_FLOW_LANE_DATABASE != project_flow_lane_3 ] || { echo no-database; exit 1; }; ${String(start.backend)}` })),
    passesEveryStep(1),
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readTestReport(repo).paths.map((p) => [p.id, p.result]), ['a', 'b', 'c', 'd'].map((id) => [id, 'passed']))
  const events = repo.runFile('tests', 'events.log')
  assert.match(events, /lane 3 · can't test, the other lanes take its paths · .*no-database/)
  for (const udid of ['FAKE-UDID', 'FAKE-UDID-2', 'FAKE-UDID-3']) assert.ok(repo.simulatorCalls('xcrun').includes(`simctl delete ${udid}`), udid)
})

test('when the first lane\'s simulator can\'t start, another lane begins; when none can, every path is not tested, with the reason', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b') }, '', 2)
  failsAtFirst(repo, 'xcrun', '"simctl boot FAKE-UDID"', 9, 'Unable to boot')
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(1)] })
  assert.equal(repo.cli('start', 'tests').code, 0)
  assert.deepEqual(readTestReport(repo).paths.map((p) => p.result), ['passed', 'passed'])

  const none = newTesterRepo()
  writeTesterFlow(none, { test_paths: onePerId('a', 'b') }, '', 2)
  none.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify({ ...startAppInLanes(none), seed: 'echo no-disk $PROJECT_FLOW_LANE_PORT; exit 1' }))] })
  assert.equal(none.cli('start', 'tests').code, 0)
  for (const path of readTestReport(none).paths) assert.match(path.not_tested_because!, /^filling in the test data failed: no-disk/)
  assert.equal(none.claudeSessions().length, 1)
})

test('a path a lane can\'t begin goes to another lane', () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b') }, '', 2)
  // Lane 2 never gets a video going; lane 1 is still busy when it gives its path back.
  const agentDevice = join(d, 'bin', 'agent-device')
  writeFileSync(agentDevice, readFileSync(agentDevice, 'utf8').replace('case "$1 $2" in', `case "$*" in "open "*FAKE-UDID-2) echo "$AGENT_DEVICE_STATE_DIR" >> '${d}/lane-2' ;; "record start"*) if grep -qxF "$AGENT_DEVICE_STATE_DIR" '${d}/lane-2' 2>/dev/null; then echo 'recorder busy' >&2; exit 1; fi ;; esac\ncase "$1 $2" in`))
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', startApp(repo)),
    { run: `${waitUntil(`grep -q 'could not begin' "$PROJECT_FLOW_TEST_DIR/../../../events.log"`)}; ${passesEveryStep(1).run}` },
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(repo.runFile('tests', 'events.log'), /lane 2 · test path \d could not begin · the video could not be started: recorder busy/)
  assert.deepEqual(readTestReport(repo).paths.map((p) => p.result), ['passed', 'passed'])
})

test('the report keeps the approved order whatever finishes first, also while the tester works', () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b', 'c') }, '', 2)
  const soFar = '"$PROJECT_FLOW_TEST_DIR/../report.json"'
  // The first path ends only once the other two have their results, each one of its own and one of its step.
  repo.scriptClaude({ sessions: [
    writesInTestFolder('start.json', startApp(repo)),
    { run: `${WHICH_PATH}; if [ "$path" = a ]; then ${waitUntil(`[ "$(grep -c '"result": "passed",' ${soFar})" -ge 4 ]`)}; cp ${soFar} ${d}/so-far.json; fi; ${passesEveryStep(1).run}` },
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const report = JSON.parse(readFileSync(join(d, 'so-far.json'), 'utf8')) as TestReportSoFar
  assert.deepEqual([report.paths.map((p) => p.id), report.to_come], [['b', 'c'], [{ id: 'a', title: 'Path a', place: 0, is_walking: true }]])
  assert.deepEqual(readTestReport(repo).paths.map((p) => p.id), ['a', 'b', 'c'])
})

test('when one lane sees no app, no further path begins until another lane shows that it opens', () => {
  const repo = newTesterRepo()
  const events = '"$PROJECT_FLOW_TEST_DIR/../../../events.log"'
  const noApp = writesInTestFolder('report.json', JSON.stringify({ steps: [{ step: 1, result: 'mismatch' }], app_did_not_open: 'It is blank.' })).run
  /** Path a sees no app; path b, which ends after it, does what `second` says. */
  const walk = (second: string): { run: string } => ({ run: `${WHICH_PATH}; case "$path" in a) ${noApp} ;; b) ${waitUntil(`grep -q 'test path 1 .*mismatch' ${events}`)}; ${second} ;; *) ${passesEveryStep(1).run} ;; esac` })
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b', 'c') }, '', 2)
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), walk(passesEveryStep(1).run)] })
  assert.equal(repo.cli('start', 'tests').code, 0)
  assert.deepEqual(readTestReport(repo).paths.map((p) => p.result), ['mismatch', 'passed', 'passed'])

  const blank = newTesterRepo()
  writeTesterFlow(blank, { test_paths: onePerId('a', 'b', 'c') }, '', 2)
  blank.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(blank)), walk(noApp)] })
  assert.equal(blank.cli('start', 'tests').code, 0)
  assert.deepEqual(readTestReport(blank).paths.map((p) => p.result), ['mismatch', 'mismatch', 'not-tested'])
  assert.match(blank.runFile('tests', 'events.log'), /the app does not open · 1 test path not walked/)
})

test('a stop cleans every lane: its session, backend, daemon and simulator', { timeout: 60_000 }, async () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b') }, '', 2)
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify(startAppInLanes(repo))), { run: `echo $$ >> ${d}/walk-pids; exec sleep 600` }] })
  const live = repo.spawnCli('start', 'tests')
  const pids = (): number[] => existsSync(join(d, 'walk-pids')) ? readFileSync(join(d, 'walk-pids'), 'utf8').trim().split('\n').map(Number) : []
  await waitFor('both lanes to walk', () => pids().length === 2)

  live.child.kill('SIGINT')
  const r = await live.done

  assert.equal(r.code, 130, r.stderr + r.stdout)
  assertLanesClean(repo, 2)
  assert.deepEqual(pids().map(isAlive), [false, false])
})

/** Nothing of `count` lanes is left: every backend is stopped, every daemon and simulator gone. */
function assertLanesClean(repo: TestRepo, count: number): void {
  assert.equal(backends(repo).length, count)
  assert.deepEqual(backends(repo).map((b) => isAlive(b.pid)), backends(repo).map(() => false))
  const device = repo.simulatorCalls('agent-device')
  for (const folder of new Set(device.map((c) => c.split(' ')[0]))) assert.ok(device.includes(`${folder} daemon stop --clean`), folder)
  for (let lane = 1; lane <= count; lane++) assert.ok(repo.simulatorCalls('xcrun').includes(`simctl delete FAKE-UDID${lane === 1 ? '' : `-${lane}`}`))
  assert.deepEqual(readdirSync(join(repo.runHome('tests'), 'tests', 'daemons')), [])
}

test('a walk session at its usage limit stops the run, with every lane cleaned, to test again once it is resumed', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b') }, '', 2)
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify(startAppInLanes(repo))), { usageLimit: { resetsAt: 1893456000 } }] })

  const r = repo.cli('start', 'tests')

  assert.equal(readState(repo, 'tests').reason, 'usage-limit', r.stderr + r.stdout)
  assert.equal(readState(repo, 'tests').nodes.test.status, 'interrupted')
  assertLanesClean(repo, backends(repo).length)
})

test('what the lanes of a killed attempt left behind is cleaned when the run is resumed', { timeout: 60_000 }, async () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b') }, '', 2)
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify(startAppInLanes(repo))), { run: `echo $$ >> ${d}/walk-pids; exec sleep 600` }] })
  const live = repo.spawnCli('start', 'tests')
  await waitFor('both lanes to walk', () => existsSync(join(d, 'walk-pids')) && readFileSync(join(d, 'walk-pids'), 'utf8').trim().split('\n').length === 2)
  live.child.kill('SIGKILL')
  await live.done
  const left = backends(repo)
  const folders = readdirSync(join(repo.runHome('tests'), 'tests', 'daemons')).map((f) => readFileSync(join(repo.runHome('tests'), 'tests', 'daemons', f), 'utf8'))
  assert.equal(folders.length, 2)
  const before = repo.simulatorCalls('agent-device').length
  const xcrun = join(d, 'bin', 'xcrun')
  const listed = JSON.stringify({ devices: { ios: [{ name: 'project-flow tests lane 1', udid: 'LEFT-1' }, { name: 'project-flow tests lane 2', udid: 'LEFT-2' }, { name: 'project-flow tests-2 lane 1', udid: 'OTHER' }] } })
  writeFileSync(xcrun, readFileSync(xcrun, 'utf8').replace('case "$1 $2 $3" in', `case "$1 $2 $3" in\n  "simctl list devices") echo '${listed}' ;;`))
  const start = JSON.stringify(startAppInLanes(repo))
  repo.scriptClaude({ sessions: [{}, {}, {}, writesInTestFolder('start.json', start), passesEveryStep(1)] })

  const r = repo.cli('resume', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readTestReport(repo).paths.map((p) => p.result), ['passed', 'passed'])
  assert.deepEqual(left.map((b) => isAlive(b.pid)), [false, false])
  const cleaned = repo.simulatorCalls('agent-device').slice(before, before + 4)
  for (const folder of folders) assert.ok(cleaned.includes(`${folder} daemon stop --clean`), cleaned.join('\n'))
  const calls = repo.simulatorCalls('xcrun')
  assert.ok(calls.includes('simctl delete LEFT-1') && calls.includes('simctl delete LEFT-2'))
  assert.equal(calls.includes('simctl delete OTHER'), false)
})

test('how long each part took is recorded per lane, in the event log and in the test\'s folder', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b') }, '', 2)
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify(startAppInLanes(repo))), passesEveryStep(1)] })

  assert.equal(repo.cli('start', 'tests').code, 0)

  const { parts } = JSON.parse(repo.runFile('tests', 'tests/test-1/timings.json')) as { parts: { part: string, lane?: number, path?: string, seconds: number }[] }
  assert.ok(parts.every((p) => p.seconds >= 0))
  assert.equal(parts.filter((p) => p.part === 'build' && p.lane === undefined).length, 1)
  assert.ok([1, 2].every((lane) => parts.some((p) => p.part === 'simulator start' && p.lane === lane)))
  assert.ok(['test data', 'install'].every((part) => parts.some((p) => p.part === part && p.lane === 1)))
  assert.deepEqual(parts.filter((p) => p.part === 'walk').map((p) => p.path).sort(), ['a', 'b'])
  assert.match(repo.runFile('tests', 'events.log'), /time · lane \d · walk a · [\d.]+ s/)
})

test('the lanes chosen at the start are taken up to five, and never more than there are test paths', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b') }, '', '"{{inputs.lanes}}"')
  const flow = join('.project-flow', 'flows', 'tests.yaml')
  repo.write(flow, `inputs:\n  lanes: { type: number, default: 3 }\n${repo.read(flow)}`)
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(1)] })

  const r = repo.cli('start', 'tests', '--lanes', '9')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(repo.runFile('tests', 'events.log'), /9 lanes asked for · 5 taken/)
  assert.equal(repo.simulatorCalls('xcrun').filter((c) => c.startsWith('simctl create ')).length, 2)
})

test('saved logins that can\'t be cleared leave the next path not tested, with the reason, never walked with an old login', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: onePerId('a', 'b') })
  failsAtFirst(repo, 'xcrun', '"simctl keychain "*', 3, 'keychain is locked')
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(1)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const [a, b] = readTestReport(repo).paths
  assert.equal(a.result, 'passed')
  assert.equal(b.result, 'not-tested')
  assert.match(b.not_tested_because!, /the saved logins could not be cleared: keychain is locked/)
})

test('a path begins with the microphone allowed or refused as it says', () => {
  const repo = newTesterRepo()
  const [tuner, refused, plain] = onePerId('a', 'b', 'c')
  writeTesterFlow(repo, { test_paths: [{ ...tuner, microphone: 'allowed' }, { ...refused, microphone: 'refused' }, plain] })
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(1)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(repo.simulatorCalls('xcrun').filter((c) => c.startsWith('simctl privacy ')), [
    'simctl privacy FAKE-UDID grant microphone com.example.shop', 'simctl privacy FAKE-UDID revoke microphone com.example.shop',
  ])
  const [first, second, third] = repo.claudeSessions().slice(1).map((s) => s.prompt)
  assert.match(first, /already allowed the microphone/)
  assert.match(second, /already refused the microphone, as if the user had said no/)
  assert.doesNotMatch(third, /microphone/)
})

test('only a path with a mic file opens the app with it', () => {
  const repo = newTesterRepo()
  const [tuner, plain] = onePerId('a', 'b')
  writeTesterFlow(repo, { test_paths: [{ ...tuner, mic_file: 'sounds/e4.wav' }, plain] })
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', startApp(repo)), passesEveryStep(1)] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const withFile = /--launch-args=-testMicFile --launch-args=\/\S*\/sounds\/e4\.wav/
  assert.equal(repo.simulatorCalls('agent-device').filter((c) => withFile.test(c)).length, 1)
  const [first, second] = repo.claudeSessions().slice(1).map((s) => s.prompt)
  assert.match(first, withFile, 'the session opens it again the same way')
  assert.match(first, /test mic/)
  assert.doesNotMatch(second, /test mic|testMicFile/)
})

/** A flow that tests each of two items in the app, each on its own branch, after writing its name there. */
function writeItemsFlow(repo: TestRepo): void {
  repo.write('test-paths.json', JSON.stringify({ test_paths: onePerId('a') }))
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'test paths')
  repo.writeFlow('tests', `
run_branch: pf/tests
nodes:
  - id: list
    shell: "cp test-paths.json {{run.home}}/test-paths.json; echo '[{\\"id\\":\\"one\\"},{\\"id\\":\\"two\\"}]'"
  - id: each
    for_each: "{{list.output}}"
    concurrency: 2
    item_branch: "pf/tests-{{item.id}}"
    nodes:
      - { id: write, shell: "echo {{item.id}} > item.txt" }
      - id: test
        test: Walk the test path.
        start_app: Read the test setup.
        test_paths: "{{run.home}}/test-paths.json"
`)
}

test('inside a for-each the tester builds the item\'s own branch, one item at a time, and keeps each report apart', () => {
  const repo = newTesterRepo()
  const d = repo.claudeDir
  writeItemsFlow(repo)
  repo.scriptClaude({ sessions: [
    // The start session and the walk of either item: the first one writes how to build, the second walks.
    { run: `case "$FAKE_CLAUDE_PROMPT" in Read*) printf '%s' '${JSON.stringify({ ...JSON.parse(startApp(repo)), build: `mkdir build && mkdir build/Shop.app; cat item.txt >> ${d}/built` })}' > "$PROJECT_FLOW_TEST_DIR/start.json" ;; *) ${passesEveryStep(1).run} ;; esac` },
  ] })

  const r = repo.cli('start', 'tests')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readFileSync(join(d, 'built'), 'utf8').trim().split('\n').sort(), ['one', 'two'])
  for (const item of ['one', 'two']) assert.equal(JSON.parse(repo.runFile('tests', `tests/items/${item}/test-1/report.json`)).paths[0].result, 'passed')
  // The second simulator is made only after the first is gone.
  const calls = repo.simulatorCalls('xcrun').filter((c) => /^simctl (create|delete) /.test(c)).map((c) => c.split(' ')[1])
  assert.deepEqual(calls, ['create', 'delete', 'create', 'delete'])
  assert.match(repo.runFile('tests', 'events.log'), /another part of this run is testing on this Mac/)
})

test('an app that can\'t be built says so in the report, with every path not tested', () => {
  const repo = newTesterRepo()
  writeTesterFlow(repo, { test_paths: onePerId('a') })
  repo.scriptClaude({ sessions: [writesInTestFolder('start.json', JSON.stringify({ ...JSON.parse(startApp(repo)), build: 'echo no such module >&2; exit 1' }))] })

  assert.equal(repo.cli('start', 'tests').code, 0)

  const report = readTestReport(repo)
  assert.equal(report.build_failed, 'no such module')
  assert.equal(report.paths[0].result, 'not-tested')
})
