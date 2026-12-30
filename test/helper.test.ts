// The helper as a real process: what it tells the app over stdout, and what it does with the app's messages on stdin.
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { NAMES } from '../src/names.ts'
import { isAlive, TestRepo, waitFor, type LiveHelper } from './test-repo.ts'

const FLOW = `
run_branch: pf/hello
nodes:
  - id: first
    shell: echo one
`

const HANGING = `
run_branch: pf/hello
nodes:
  - id: hang
    shell: 'touch "$HOME/ready"; sleep 300'
`

interface RunRow { id: string, status: string, reason: string | null, needsYou: boolean, line: string }
interface RepoGroup { path: string | null, name: string, runs: RunRow[] }

function readGroups(message: Record<string, unknown>): RepoGroup[] {
  return message.repos as RepoGroup[]
}

function findGroup(message: Record<string, unknown>, path: string): RepoGroup | undefined {
  return readGroups(message).find((g) => g.path === path)
}

const started: LiveHelper[] = []

/** Starts the helper; one a failing test left alive is killed after it, so that it can't keep the suite from ending. */
function startHelper(repo: TestRepo, env: NodeJS.ProcessEnv = {}): LiveHelper {
  const helper = repo.spawnHelper(env)
  started.push(helper)
  return helper
}

afterEach(() => {
  for (const helper of started.splice(0)) if (helper.child.exitCode === null) helper.child.kill('SIGKILL')
})

async function endHelper(helper: LiveHelper): Promise<void> {
  helper.child.stdin!.end()
  await helper.exited
}

test('the helper sends the runs of every repo, grouped by repo, each with its state and a line on what is happening', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', FLOW)
  assert.equal(repo.cli('start', 'hello').code, 0)

  const helper = startHelper(repo)
  const runs = await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  const group = findGroup(runs, repo.dir)
  assert.ok(group, `no group for the repo in ${JSON.stringify(runs)}`)
  assert.equal(group.name, repo.name)
  assert.deepEqual(group.runs, [{ id: 'hello', status: 'finished', reason: null, needsYou: false, line: 'Finished' }])
  await endHelper(helper)
})

test('a repo added by its folder is listed, without runs, and is still listed by the next helper', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.write('src/app.txt', 'x\n')

  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')
  helper.send({ type: 'add-repo', path: `${repo.dir}/src` })
  const added = await helper.waitForMessage('the added repo', (m) => m.type === 'runs' && findGroup(m, repo.dir) !== undefined)
  await endHelper(helper)
  const next = startHelper(repo)
  const listed = await next.waitForMessage('the run list', (m) => m.type === 'runs')

  assert.deepEqual(findGroup(added, repo.dir), { path: repo.dir, name: repo.name, runs: [] })
  assert.deepEqual(findGroup(listed, repo.dir), { path: repo.dir, name: repo.name, runs: [] })
  await endHelper(next)
})

test('a run started in the terminal while the helper is open appears by itself', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', FLOW)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  assert.equal((await repo.spawnCli('start', 'hello').done).code, 0)
  // A poll while the run was still going may already have listed it as running: only a later list counts.
  const before = new Set(helper.messages())
  const runs = await helper.waitForMessage('the new run', (m) => !before.has(m) && m.type === 'runs' && findGroup(m, repo.dir) !== undefined)

  assert.deepEqual(findGroup(runs, repo.dir)!.runs.map((r) => [r.id, r.status]), [['hello', 'finished']])
  await endHelper(helper)
})

test('the helper ends with the app: when its stdin closes', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.child.stdin!.end()

  assert.equal(await helper.exited, 0)
})

test('a live run is running, and its line says which node it works on', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', HANGING)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  const helper = startHelper(repo)

  try {
    const runs = await helper.waitForMessage('the running run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'running')
    assert.deepEqual(findGroup(runs, repo.dir)!.runs, [{ id: 'hello', status: 'running', reason: null, needsYou: false, line: 'Working on hang' }])
  } finally {
    live.child.kill('SIGINT')
    await live.done
    await endHelper(helper)
  }
})

test('a run whose orchestrator died stopped unexpectedly, and needs you', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', HANGING)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  live.child.kill('SIGKILL')
  await live.done

  const helper = startHelper(repo)
  const runs = await helper.waitForMessage('the crashed run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'stopped')

  assert.deepEqual(findGroup(runs, repo.dir)!.runs, [{ id: 'hello', status: 'stopped', reason: 'crashed', needsYou: true, line: 'Stopped unexpectedly' }])
  await endHelper(helper)
})

test('a run stopped by the user says so, and does not need you', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', HANGING)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  live.child.kill('SIGINT')
  await live.done

  const helper = startHelper(repo)
  const runs = await helper.waitForMessage('the stopped run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'stopped')

  assert.deepEqual(findGroup(runs, repo.dir)!.runs, [{ id: 'hello', status: 'stopped', reason: 'user', needsYou: false, line: 'Stopped by you' }])
  await endHelper(helper)
})

test('a run whose node failed is waiting, needs you, and names the node', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: broken
    shell: exit 1
`)
  assert.equal(repo.cli('start', 'hello').code, 4)

  const helper = startHelper(repo)
  const runs = await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  assert.deepEqual(findGroup(runs, repo.dir)!.runs, [{ id: 'hello', status: 'waiting', reason: 'needs-you', needsYou: true, line: 'Needs you: broken failed' }])
  await endHelper(helper)
})

test('a usage limit is said once, under the runs, with its reset time in local time, and its runs do not need you', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  // 2100-01-01 00:00 UTC, long after any test runs, so that nothing continues it
  repo.scriptClaude({ sessions: [{ usageLimit: { resetsAt: 4_102_444_800 } }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: build
    agent: Build it.
`)
  assert.equal(repo.cli('start', 'hello').code, 75)

  const helper = startHelper(repo, { TZ: 'Europe/Berlin' })
  const runs = await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  assert.deepEqual(findGroup(runs, repo.dir)!.runs, [{ id: 'hello', status: 'stopped', reason: 'usage-limit', needsYou: false, line: 'Usage limit' }])
  assert.deepEqual(runs.usageLimit, { line: 'Usage limit, resets 2100-01-01 01:00', resetsAt: '2100-01-01T00:00:00.000Z', isContinuedAfterReset: true })
  await endHelper(helper)
})

test('without a usage limit, the run list says none', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', FLOW)
  assert.equal(repo.cli('start', 'hello').code, 0)

  const helper = startHelper(repo)
  const runs = await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  assert.equal(runs.usageLimit, null)
  await endHelper(helper)
})

test('a chosen folder without a repo is added all the same, says so, and starts nothing until it has one', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const folder = join(repo.home, 'recipes')
  mkdirSync(folder)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'add-repo', path: folder })
  const { repo: added } = await helper.waitForMessage('the added folder', (m) => m.type === 'repo-added')
  await helper.waitForMessage('the folder in the list', (m) => m.type === 'runs' && findGroup(m, String(added))?.name === 'recipes')
  helper.send({ type: 'list-flows', repo: added })
  const flows = await helper.waitForMessage('its flows', (m) => m.type === 'flows')
  helper.send({ type: 'start', repo: added, flow: 'guided', inputs: { start: 'Track what I eat' } })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'start-refused')

  assert.equal(flows.project, 'no-repo')
  assert.deepEqual(refused.errors, ['recipes has no repo yet. Create it first.'])
  await endHelper(helper)
})

test('a message that is not JSON is refused in one sentence, and the helper goes on', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.child.stdin!.write('not json\n')
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'error')
  helper.send({ type: 'add-repo', path: repo.dir })
  const added = await helper.waitForMessage('the added repo', (m) => m.type === 'runs' && findGroup(m, repo.dir) !== undefined)

  assert.equal(refused.text, 'The helper got a message that is not JSON.')
  assert.ok(findGroup(added, repo.dir))
  await endHelper(helper)
})

interface FlowField { name: string, type: string, description: string | null, default: string | number | boolean | null }
interface FlowChoice { name: string, inputs: FlowField[], errors: string[] }

test('the start screen gets the flows of the chosen repo, each with its inputs as fields, and a flow with errors with its errors, but no file start can\'t find', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('build', `
inputs:
  spec:
    type: number
    description: The spec issue to build
  model:
    type: string
    default: opus
  draft:
    type: boolean
    default: true
    description: Open the PR as a draft
nodes:
  - id: first
    shell: echo one
`)
  repo.writeFlow('broken', `
nodes:
  - id: first
    shel: echo one
`)
  writeFileSync(join(repo.dir, NAMES.flowsFolder, 'other.yml'), FLOW)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'list-flows', repo: repo.dir })
  const listed = await helper.waitForMessage('the flows', (m) => m.type === 'flows')

  assert.equal(listed.repo, repo.dir)
  const flows = listed.flows as FlowChoice[]
  assert.deepEqual(flows.map((f) => f.name), ['guided', 'broken', 'build'])
  assert.deepEqual(flows[2], { name: 'build', errors: [], inputs: [
    { name: 'spec', type: 'number', description: 'The spec issue to build', default: null },
    { name: 'model', type: 'string', description: null, default: 'opus' },
    { name: 'draft', type: 'boolean', description: 'Open the PR as a draft', default: true },
  ] })
  assert.deepEqual(flows[1].inputs, [])
  assert.ok(flows[1].errors.length > 0, `no flow errors in ${JSON.stringify(flows[1])}`)
  await endHelper(helper)
})

test('the guided flow is offered first, as the default, and is project-flow\'s own, also in a repo that has an old copy of it', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('guided', FLOW)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'list-flows', repo: repo.dir })
  const listed = await helper.waitForMessage('the flows', (m) => m.type === 'flows')

  assert.deepEqual(listed.flows, [{ name: 'guided', errors: [], inputs: [
    { name: 'start', type: 'string', description: 'What do you want to build? An idea in your own words, a file, a link, or a map or spec issue: its link or its number', default: null },
    { name: 'design', type: 'files', description: 'How it should look: pictures, PDFs, web pages or links, one per line', default: '' },
    { name: 'lanes', type: 'number', description: 'How many test paths are walked in the app at the same time, each on its own simulator: 1 to 5. Choose 4 or 5 only when the Mac is otherwise idle', default: 3 },
  ] }])
  await endHelper(helper)
})

/** Starts the guided flow in the app and returns what the helper answers. */
async function startGuided(repo: TestRepo, inputs: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')
  helper.send({ type: 'start', repo: repo.dir, flow: 'guided', inputs: { start: 'Track what I eat', ...inputs } })
  const answer = await helper.waitForMessage('the answer', (m) => m.type === 'opened' || m.type === 'start-refused')
  if (answer.type === 'opened') await waitFor('the run to stop', () => JSON.parse(repo.runFile(String(answer.run), 'state.json')).status !== 'running')
  await endHelper(helper)
  return answer
}

test('Start of the guided flow puts nothing into the repo, and asks nothing about checks when it has no code or the gate command', { timeout: 60_000 }, async () => {
  for (const hasGate of [false, true]) {
    const repo = new TestRepo()
    if (hasGate) {
      repo.write('package.json', '{"scripts":{"gate":"true"}}\n')
      repo.write('package-lock.json', '{}\n')
      repo.git('add', '-A')
      repo.git('commit', '-q', '-m', 'an app')
    }
    const before = repo.git('rev-parse', 'HEAD')

    const answer = await startGuided(repo)

    assert.equal(answer.type, 'opened', JSON.stringify(answer))
    assert.equal(repo.git('rev-parse', 'HEAD'), before)
    assert.equal(repo.git('status', '--porcelain'), '')
    const { nodes } = JSON.parse(repo.runFile(String(answer.run), 'state.json'))
    assert.deepEqual([nodes.read_start.status, nodes.needs_checks.output, nodes.find_checks.status], ['done', 'false', 'skipped'])
  }
})

test('a design attached at the start is copied into the run home, and a link is kept as it is', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  for (const folder of ['a', 'b']) {
    mkdirSync(join(repo.home, folder))
    writeFileSync(join(repo.home, folder, 'home.png'), `picture ${folder}`)
  }

  const answer = await startGuided(repo, { design: [join(repo.home, 'a', 'home.png'), join(repo.home, 'b', 'home.png'), 'https://example.com/design'] })

  assert.equal(answer.type, 'opened', JSON.stringify(answer))
  const run = String(answer.run)
  const kept = join(repo.runHome(run), 'designs', 'attached')
  assert.deepEqual(JSON.parse(JSON.parse(repo.runFile(run, 'state.json')).nodes.keep_design.output), [{ file: join(kept, 'home.png') }, { file: join(kept, '2-home.png') }, { link: 'https://example.com/design' }])
  assert.equal(readFileSync(join(kept, '2-home.png'), 'utf8'), 'picture b')
})

test('a design that is not there is refused at the start', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()

  const answer = await startGuided(repo, { design: [join(repo.home, 'gone.png')] })

  assert.deepEqual(answer, { type: 'start-refused', errors: ['"design" must be files that are there, or links.'] })
})

test('Start starts the chosen flow with its inputs as a run of its own, and opens it', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  name:
    type: string
  greeting:
    type: string
    default: hi
run_branch: pf/hello
nodes:
  - id: greet
    shell: echo "{{inputs.greeting}} {{inputs.name}}" > "$HOME/greeted"
`)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'start', repo: repo.dir, flow: 'hello', inputs: { name: 'ada' } })
  const opened = await helper.waitForMessage('the run to open', (m) => m.type === 'opened')
  const runs = await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')

  assert.deepEqual(opened, { type: 'opened', repo: repo.dir, run: 'hello-ada' })
  assert.deepEqual(findGroup(runs, repo.dir)!.runs.map((r) => r.id), ['hello-ada'])
  assert.equal(readFileSync(join(repo.home, 'greeted'), 'utf8'), 'hi ada\n')
  await endHelper(helper)
})

test('the start screen recognises a link to a spec issue as its number', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  spec:
    type: number
run_branch: pf/hello
nodes:
  - id: greet
    shell: echo "{{inputs.spec}}" > "$HOME/spec"
`)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'start', repo: repo.dir, flow: 'hello', inputs: { spec: ' https://github.com/example/project/issues/78 ' } })
  const opened = await helper.waitForMessage('the run to open', (m) => m.type === 'opened')

  assert.deepEqual(opened, { type: 'opened', repo: repo.dir, run: 'hello-78' })
  await waitFor('the run to finish', () => existsSync(join(repo.home, 'spec')))
  assert.equal(readFileSync(join(repo.home, 'spec'), 'utf8'), '78\n')
  await endHelper(helper)
})

test('the start field takes an idea, which starts a run under a short readable run id, and a spec issue by its link, which opens the run its number started', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.git('remote', 'add', 'origin', 'git@github.com:example/project.git')
  repo.writeFlow('plan', `
inputs:
  start:
    type: string
nodes:
  - id: show
    shell: printf '%s' "$START" > "$HOME/started"
    env:
      START: "{{inputs.start}}"
`)
  assert.equal(repo.cli('start', 'plan', '--start', '78').code, 0)
  const events = repo.runFile('plan-78', 'events.log')
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'start', repo: repo.dir, flow: 'plan', inputs: { start: 'https://github.com/example/project/issues/78' } })
  const byLink = await helper.waitForMessage('the run to open', (m) => m.type === 'opened')
  helper.send({ type: 'start', repo: repo.dir, flow: 'plan', inputs: { start: 'Customers can export their orders as a CSV file' } })
  const byIdea = await helper.waitForMessage('the new run to open', (m) => m.type === 'opened' && m !== byLink)

  assert.deepEqual(byLink, { type: 'opened', repo: repo.dir, run: 'plan-78' })
  assert.equal(repo.runFile('plan-78', 'events.log'), events, 'the run of #78 is opened, not started again')
  assert.match(String(byIdea.run), /^plan-customers-can-export-their-orders-as-a-[0-9a-f]{6}$/)
  await waitFor('the idea\'s run to finish', () => existsSync(join(repo.home, 'started')) && readFileSync(join(repo.home, 'started'), 'utf8').startsWith('Customers'))
  assert.equal(readFileSync(join(repo.home, 'started'), 'utf8'), 'Customers can export their orders as a CSV file')
  await endHelper(helper)
})

test('an idea of several lines, also one that ends in line breaks, starts a run with every line', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('plan', `
inputs:
  start:
    type: string
nodes:
  - id: show
    shell: printf '%s' "$START" > "$HOME/started"
    env:
      START: "{{inputs.start}}"
`)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')
  const idea = 'Track my calories.\n--with macros=yes\n\nI have no designs.\n\n'

  helper.send({ type: 'start', repo: repo.dir, flow: 'plan', inputs: { start: idea } })
  const answer = await helper.waitForMessage('the answer', (m) => m.type === 'opened' || m.type === 'start-refused')

  assert.equal(answer.type, 'opened', JSON.stringify(answer))
  await waitFor('the run to finish', () => JSON.parse(repo.runFile(String(answer.run), 'state.json')).status === 'finished')
  assert.equal(readFileSync(join(repo.home, 'started'), 'utf8'), idea)
  await endHelper(helper)
})

test('a link to an issue or a PR of another repo is refused in one sentence, and starts nothing', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.git('remote', 'add', 'origin', 'git@github.com:example/project.git')
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'start', repo: repo.dir, flow: 'guided', inputs: { start: 'https://github.com/someone/else/issues/78' } })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'start-refused')

  assert.deepEqual(refused.errors, ['This link is to someone/else, but this repo is example/project. Paste a link of example/project, or choose its repo.'])
  assert.equal(helper.messages().some((m) => m.type === 'opened' || m.type === 'flow-copied'), false)
  await endHelper(helper)
})

test('a link to an open PR that a run opened opens that run, and starts nothing',{ timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', FLOW)
  assert.equal(repo.cli('start', 'hello').code, 0)
  const events = repo.runFile('hello', 'events.log')
  repo.setPrHead('pf/hello')
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'start', repo: repo.dir, flow: 'guided', inputs: { start: 'https://github.com/example/project/pull/7' } })
  const opened = await helper.waitForMessage('the run to open', (m) => m.type === 'opened')

  assert.deepEqual(opened, { type: 'opened', repo: repo.dir, run: 'hello' })
  assert.equal(repo.runFile('hello', 'events.log'), events)
  await endHelper(helper)
})

test('a link to a PR no run opened, or to one that is no longer open, is refused in one sentence', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', FLOW)
  assert.equal(repo.cli('start', 'hello').code, 0)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  repo.setPrHead('someone/else')
  helper.send({ type: 'start', repo: repo.dir, flow: 'guided', inputs: { start: 'https://github.com/example/project/pull/7' } })
  const other = await helper.waitForMessage('the refusal', (m) => m.type === 'start-refused')

  assert.deepEqual(other.errors, ['This pull request wasn\'t opened by a run of project-flow, so there is nothing to continue. Start from its spec issue instead.'])

  repo.setPrHead('pf/hello')
  repo.setPrState('MERGED')
  helper.send({ type: 'start', repo: repo.dir, flow: 'guided', inputs: { start: 'https://github.com/example/project/pull/7' } })
  const closed = await helper.waitForMessage('the second refusal', (m) => m.type === 'start-refused' && m !== other)

  assert.deepEqual(closed.errors, ['This pull request is no longer open. Start from a spec issue instead.'])
  assert.equal(helper.messages().some((m) => m.type === 'opened' || m.type === 'flow-copied'), false)
  await endHelper(helper)
})

test('a run started in the app goes on when the helper ends, and never wrote to its pipe', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: hang
    shell: 'echo working; echo trouble >&2; touch "$HOME/ready"; sleep 300'
`)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')
  helper.send({ type: 'start', repo: repo.dir, flow: 'hello', inputs: {} })
  await helper.waitForMessage('the run to open', (m) => m.type === 'opened')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))

  await endHelper(helper)

  try {
    const pid = (JSON.parse(repo.runFile('hello', 'run.json')) as { pid: number }).pid
    assert.ok(isAlive(pid), 'the orchestrator ended with the helper')
    assert.equal((JSON.parse(repo.runFile('hello', 'state.json')) as { status: string }).status, 'running')
    assert.equal(helper.stderr(), '')
    assert.ok(helper.messages().every((m) => typeof m.type === 'string'))
  } finally {
    assert.equal(repo.cli('stop', 'hello').code, 0)
  }
})

test('wrong inputs, flow errors and a flow outside the flows folder are shown before anything starts', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  name:
    type: string
  count:
    type: number
    default: 1
nodes:
  - id: greet
    shell: touch "$HOME/started"
`)
  repo.writeFlow('broken', `
nodes:
  - id: greet
    shel: echo one
`)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'start', repo: repo.dir, flow: 'hello', inputs: { name: '', count: 'many', colour: 'red' } })
  const wrongInputs = await helper.waitForMessage('the refusal', (m) => m.type === 'start-refused')
  helper.send({ type: 'start', repo: repo.dir, flow: 'broken', inputs: {} })
  const flowErrors = await helper.waitForMessage('the second refusal', (m) => m.type === 'start-refused' && m !== wrongInputs)
  helper.send({ type: 'start', repo: repo.dir, flow: '../flows/hello', inputs: { name: 'x' } })
  const outside = await helper.waitForMessage('the third refusal', (m) => m.type === 'start-refused' && m !== wrongInputs && m !== flowErrors)

  assert.deepEqual(wrongInputs.errors, ['"name" is required.', '"count" must be a number, not "many".', '"colour" is not an input of this flow.'])
  assert.deepEqual(flowErrors.errors, ['node "greet": needs exactly one of agent, shell, gate, merge, ask, test'])
  assert.deepEqual(outside.errors, [`There is no flow "../flows/hello" in ${repo.dir}.`])
  assert.equal(existsSync(join(repo.home, 'started')), false)
  assert.equal(existsSync(join(repo.home, '.project-flow')), false)
  await endHelper(helper)
})

test('a run gets the environment of the developer\'s shell, asked again at every start, without ANTHROPIC_API_KEY for Claude sessions only', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  n:
    type: string
run_branch: pf/hello-{{inputs.n}}
nodes:
  - id: look
    shell: echo "$PF_FROM_SHELL $ANTHROPIC_API_KEY" > "$HOME/env-{{inputs.n}}"
  - id: build
    agent: Build it.
`)
  repo.writeShellRc(`printf '\\033]0;title\\007Welcome back\\n'\nexport PF_FROM_SHELL=first\nexport ANTHROPIC_API_KEY=sk-test`)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'start', repo: repo.dir, flow: 'hello', inputs: { n: '1' } })
  await helper.waitForMessage('the first run to finish', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs.some((r) => r.id === 'hello-1' && r.status === 'finished') === true)
  repo.writeShellRc('export PF_FROM_SHELL=second\nexport ANTHROPIC_API_KEY=sk-test')
  helper.send({ type: 'start', repo: repo.dir, flow: 'hello', inputs: { n: '2' } })
  await helper.waitForMessage('the second run to finish', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs.some((r) => r.id === 'hello-2' && r.status === 'finished') === true)

  assert.equal(readFileSync(join(repo.home, 'env-1'), 'utf8'), 'first sk-test\n')
  assert.equal(readFileSync(join(repo.home, 'env-2'), 'utf8'), 'second sk-test\n')
  assert.deepEqual(repo.claudeSessions().map((s) => [s.env.PF_FROM_SHELL, s.env.ANTHROPIC_API_KEY]), [['first', undefined], ['second', undefined]])
  await endHelper(helper)
})

test('a missing tool is named in one sentence with a command to copy, nothing starts, and existing runs are still listed', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', FLOW)
  repo.writeFlow('other', FLOW)
  assert.equal(repo.cli('start', 'hello').code, 0)
  repo.removeShellTool('gh')
  const helper = startHelper(repo)
  const runs = await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'check-tools' })
  const checked = await helper.waitForMessage('the tool check', (m) => m.type === 'tools')
  helper.send({ type: 'start', repo: repo.dir, flow: 'other', inputs: {} })
  const refused = await helper.waitForMessage('the refused start', (m) => m.type === 'tools' && m !== checked)

  const problem = { sentence: 'The GitHub CLI, gh, isn\'t installed in your shell.', command: 'brew install gh' }
  assert.deepEqual(checked.problem, problem)
  assert.deepEqual(refused.problem, problem)
  assert.deepEqual(findGroup(runs, repo.dir)!.runs.map((r) => r.id), ['hello'])
  assert.equal(helper.messages().some((m) => m.type === 'opened'), false)
  assert.equal(repo.runFileExists('other', 'state.json'), false)
  await endHelper(helper)
})

test('a logged-out tool is named with the command that logs in, and Check again finds it fixed', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ isLoggedOut: true })
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'check-tools' })
  const loggedOut = await helper.waitForMessage('the tool check', (m) => m.type === 'tools')
  repo.scriptClaude({})
  repo.logOutOfGh()
  helper.send({ type: 'check-tools' })
  const ghLoggedOut = await helper.waitForMessage('the second check', (m) => m.type === 'tools' && m !== loggedOut)

  assert.deepEqual(loggedOut.problem, { sentence: 'Claude Code isn\'t logged in.', command: 'claude auth login' })
  assert.deepEqual(ghLoggedOut.problem, { sentence: 'The GitHub CLI, gh, isn\'t logged in.', command: 'gh auth login' })
  await endHelper(helper)
})

test('a start that finds a tool problem fixed says so, so the problem goes away without Check again', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', FLOW)
  repo.scriptClaude({ isLoggedOut: true })
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'start', repo: repo.dir, flow: 'hello', inputs: {} })
  const refused = await helper.waitForMessage('the refused start', (m) => m.type === 'tools')
  repo.scriptClaude({})
  helper.send({ type: 'start', repo: repo.dir, flow: 'hello', inputs: {} })
  const fixed = await helper.waitForMessage('the passed tool check', (m) => m.type === 'tools' && m !== refused)
  await helper.waitForMessage('the run to open', (m) => m.type === 'opened')

  assert.deepEqual(refused.problem, { sentence: 'Claude Code isn\'t logged in.', command: 'claude auth login' })
  assert.deepEqual(fixed, { type: 'tools', problem: null })
  await endHelper(helper)
})

test('a gh older than 2.99, which can\'t upload test videos, is named with the command that updates it', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.setGhVersion('2.98.1')
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'check-tools' })
  const old = await helper.waitForMessage('the tool check', (m) => m.type === 'tools')
  repo.setGhVersion('2.99.0')
  helper.send({ type: 'check-tools' })
  const updated = await helper.waitForMessage('the second check', (m) => m.type === 'tools' && m !== old)

  assert.deepEqual(old.problem, { sentence: 'The GitHub CLI, gh, is 2.98.1: it needs 2.99 or newer to upload test videos.', command: 'brew upgrade gh' })
  assert.deepEqual(updated, { type: 'tools', problem: null })
  await endHelper(helper)
})

test('with every tool there and logged in, Check again finds no problem', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'check-tools' })
  const checked = await helper.waitForMessage('the tool check', (m) => m.type === 'tools')

  assert.deepEqual(checked, { type: 'tools', problem: null })
  await endHelper(helper)
})

test('starting something that already has a run opens that run, and starts nothing, even with a tool missing', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  spec:
    type: number
run_branch: pf/hello
nodes:
  - id: first
    shell: echo one
`)
  assert.equal(repo.cli('start', 'hello', '--spec', '78').code, 0)
  const events = repo.runFile('hello-78', 'events.log')
  repo.removeShellTool('gh')
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'start', repo: repo.dir, flow: 'hello', inputs: { spec: '78' } })
  const opened = await helper.waitForMessage('the run to open', (m) => m.type === 'opened')

  assert.deepEqual(opened, { type: 'opened', repo: repo.dir, run: 'hello-78' })
  assert.equal(repo.runFile('hello-78', 'events.log'), events)
  assert.equal(helper.messages().some((m) => m.type === 'start-refused' || m.type === 'tools'), false)
  await endHelper(helper)
})

test('a run that starts to need you while the helper is open sends one needs-you message that names it', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: broken
    shell: 'touch "$HOME/ready"; while [ ! -f "$HOME/go" ]; do sleep 0.05; done; exit 1'
`)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  const helper = startHelper(repo)
  await helper.waitForMessage('the running run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'running')

  repo.write('../home/go', '')
  await live.done
  await helper.waitForMessage('the waiting run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'waiting')
  // A later run list shows that the helper went on reading after the run started to need you.
  repo.writeFlow('later', FLOW.replace('pf/hello', 'pf/later'))
  assert.equal(repo.cli('start', 'later').code, 0)
  await helper.waitForMessage('the later run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs.length === 2)

  assert.deepEqual(helper.messages().filter((m) => m.type === 'needs-you'), [{ type: 'needs-you', repo: repo.dir, id: 'hello', line: 'Needs you: broken failed' }])
  await endHelper(helper)
})

test('a live run needs you as soon as an item gives up: one message per item that failed, which names it and says the rest is still being built', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a","title":"Sign up"},{"id":"b","title":"Sign in","depends_on":["a"]},{"id":"c","title":"Export"},{"id":"d","title":"Import"}]'
  - id: build
    for_each: "{{discover.output}}"
    concurrency: 3
    nodes:
      - id: work
        shell: 'while [ ! -f "$HOME/go-{{item.id}}" ]; do sleep 0.05; done; [ {{item.id}} = d ]'
`)
  const live = repo.spawnCli('start', 'hello')
  const helper = startHelper(repo)
  const news = (): unknown[] => helper.messages().filter((m) => m.type === 'needs-you').map((m) => m.line)
  const rowSays = (text: string) => (m: Record<string, unknown>): boolean => m.type === 'runs' && (findGroup(m, repo.dir)?.runs[0]?.line.includes(text) ?? false)

  try {
    await helper.waitForMessage('the running run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'running')
    repo.write('../home/go-a', '')
    const first = await helper.waitForMessage('the first failure', rowSays('Sign up gave up'))
    assert.deepEqual(findGroup(first, repo.dir)!.runs, [{ id: 'hello', status: 'running', reason: null, needsYou: true, line: 'Needs you: Sign up gave up, other parts are still being built' }])
    const view = await showRun(helper, repo, 'hello', 'the live view')
    assert.equal(view.needsYou, true)
    assert.equal(view.sentence, 'Needs you: Sign up gave up.')
    assert.equal(view.detail, '0 of 4 done. 1 more is held back by it. The rest is still being built. Once the run waits, Continue tries again.')

    repo.write('../home/go-c', '')
    await helper.waitForMessage('the second failure', rowSays('Export gave up'))
    repo.write('../home/go-d', '')
    await live.done
    await helper.waitForMessage('the waiting run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'waiting')

    assert.deepEqual(news(), [
      'Needs you: Sign up gave up, other parts are still being built',
      'Needs you: Export gave up, other parts are still being built',
    ])
  } finally {
    for (const id of ['a', 'c', 'd']) writeFileSync(join(repo.home, `go-${id}`), '')
    await live.done
    await endHelper(helper)
  }
})

test('each question that opens is told, also while an earlier one is still open', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ run: 'case "$FAKE_CLAUDE_PROMPT" in b) while [ ! -f "$HOME/go" ]; do sleep 0.05; done ;; esac; printf \'<questions>\\n[{"title": "Who", "question": "Who?"}]\\n</questions>\\n\'' }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: tickets
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - { id: session, agent: "{{item.id}}", can_ask: true }
`)
  const helper = startHelper(repo)
  await helper.waitForMessage('the empty run list', (m) => m.type === 'runs')
  const live = repo.spawnCli('start', 'hello')
  const news = (): unknown[] => helper.messages().filter((m) => m.type === 'needs-you').map((m) => m.line)

  await waitFor('the first question', () => news().length === 1)
  writeFileSync(join(repo.home, 'go'), '')
  await live.done
  await waitFor('the second question', () => news().length === 2)

  assert.deepEqual(news(), ['Needs you: a question, session', 'Needs you: 2 questions, session, session'])
  await endHelper(helper)
})

test('a run that already needed you when the helper opens is flagged, but sends no needs-you message', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: broken
    shell: exit 1
`)
  assert.equal(repo.cli('start', 'hello').code, 4)

  const helper = startHelper(repo)
  const runs = await helper.waitForMessage('the run list', (m) => m.type === 'runs')
  helper.send({ type: 'add-repo', path: '/nowhere' })
  await helper.waitForMessage('the refusal', (m) => m.type === 'error')

  assert.equal(findGroup(runs, repo.dir)!.runs[0]!.needsYou, true)
  assert.deepEqual(helper.messages().filter((m) => m.type === 'needs-you'), [])
  await endHelper(helper)
})

interface ViewNode { id: string, label: string, status: string, output: string | null, runs: number, time: string, logs: string[], items: { done: number, total: number } | null }

/** Asks the helper for one run's view, as the app does when the run is selected, and waits for the view that `check` accepts. */
async function showRun(helper: LiveHelper, repo: TestRepo, run: string, what: string, check: (m: Record<string, unknown>) => boolean = () => true): Promise<Record<string, unknown>> {
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')
  helper.send({ type: 'show-run', repo: repo.dir, run })
  return helper.waitForMessage(what, (m) => m.type === 'run' && m.id === run && check(m))
}

test('a run without a for-each is a chain of its top-level nodes, each by its label or else its id', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - { id: read_repo, shell: echo read, label: Read the repo }
  - { id: write_spec, shell: echo written }
`)
  assert.equal(repo.cli('start', 'hello').code, 0)

  const helper = startHelper(repo)
  const view = await showRun(helper, repo, 'hello', 'the run view')

  assert.equal(view.sentence, 'Finished.')
  assert.equal(view.detail, 'Nothing needs you.')
  assert.equal(view.needsYou, false)
  const [chain, ...others] = view.phases as ViewPhase[]
  assert.deepEqual([others, chain.name, chain.status, chain.items], [[], '', 'done', []])
  assert.deepEqual(chain.nodes, [{ id: 'read_repo', x: 0, y: 0 }, { id: 'write_spec', x: 234, y: 0 }])
  assert.deepEqual(chain.edges, [{ from: 'read_repo', to: 'write_spec', x1: 182, y1: 24, x2: 234, y2: 24, gaveUp: false }])
  assert.deepEqual((view.nodes as ViewNode[]).map((n) => [n.id, n.label, n.status]), [['read_repo', 'Read the repo', 'done'], ['write_spec', 'write_spec', 'done']])
  await endHelper(helper)
})

interface ViewItem { id: string, title: string, status: string, now: string, kind: string | null, decided: string | null, x: number, y: number, waitsFor: string[], then: string[], nodes: ViewNode[] }
interface ViewGraph { width: number, height: number, items: ViewItem[], edges: { from: string, to: string, x1: number, y1: number, x2: number, y2: number, gaveUp: boolean }[] }
interface ViewPhase extends ViewGraph { name: string, status: string, done: number, total: number, nodes: { id: string, x: number, y: number }[], items: (ViewItem & { block: string })[], focus: { x: number, y: number, width: number, height: number } | null }

/** The one graph of a flow that names no phases. */
const graphOf = (view: Record<string, unknown>): ViewPhase => (view.phases as ViewPhase[])[0]

const DIAMOND = `
run_branch: pf/hello
nodes:
  - id: discover
    label: Find the work
    shell: echo '[{"id":"a","title":"Sign up"},{"id":"b","title":"Recipes","depends_on":["a"]},{"id":"c","title":"Friends","depends_on":["a"]},{"id":"d","title":"Potluck","depends_on":["b","c"]}]'
  - id: build
    label: Build
    for_each: "{{discover.output}}"
    nodes:
      - { id: work, shell: "true", label: Do the work }
  - { id: open_pr, shell: echo opened }
`

test('a for-each is one node of the strip that counts its items, and its items are a graph of named boxes, left to right', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', DIAMOND)
  assert.equal(repo.cli('start', 'hello').code, 0)

  const helper = startHelper(repo)
  const view = await showRun(helper, repo, 'hello', 'the run view')

  assert.deepEqual((view.nodes as ViewNode[]).map((n) => [n.label, n.status, n.items]),
    [['Find the work', 'done', null], ['Build', 'done', { done: 4, total: 4 }], ['open_pr', 'done', null]])
  assert.equal(view.sentence, 'Finished.')
  assert.equal(view.detail, 'All 4 items are done. Nothing needs you.')
  const graph = graphOf(view)
  // Boxes 182 × 48, columns 52 apart, rows 12 apart; each column centred on the tallest. The items stand
  // where their for-each is, between the node before it and the one after it.
  assert.deepEqual(graph.nodes, [{ id: 'discover', x: 0, y: 30 }, { id: 'open_pr', x: 936, y: 30 }])
  assert.deepEqual(graph.items.map((i) => [i.block, i.id, i.title, i.status, i.x, i.y]),
    [['build', 'a', 'Sign up', 'done', 234, 30], ['build', 'b', 'Recipes', 'done', 468, 0], ['build', 'c', 'Friends', 'done', 468, 60], ['build', 'd', 'Potluck', 'done', 702, 30]])
  assert.equal(graph.width, 1118)
  assert.equal(graph.height, 108)
  assert.deepEqual(graph.edges.find((e) => e.from === 'build/a' && e.to === 'build/c'), { from: 'build/a', to: 'build/c', x1: 416, y1: 54, x2: 468, y2: 84, gaveUp: false })
  assert.deepEqual(graph.edges.map((e) => [e.from, e.to]).filter(([from, to]) => from === 'discover' || to === 'open_pr'), [['discover', 'build/a'], ['build/d', 'open_pr']])
  assert.equal(graph.edges.length, 6)
  assert.deepEqual([graph.done, graph.total, graph.focus], [6, 6, null])
  await endHelper(helper)
})

test('an item that gave up needs you: the sentence names it, what it holds back is dashed, the graph opens on it, and its panel lists its nodes and logs', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a","title":"Sign up"},{"id":"b","title":"Recipes","depends_on":["a"]},{"id":"c","title":"Friends"}]'
  - id: build
    for_each: "{{discover.output}}"
    nodes:
      - { id: prepare, shell: "true", label: Prepare }
      - { id: work, shell: 'test "{{item.id}}" != a', label: Do the work }
`)
  assert.equal(repo.cli('start', 'hello').code, 4)

  const helper = startHelper(repo)
  const view = await showRun(helper, repo, 'hello', 'the run view')

  assert.equal(view.sentence, 'Needs you: Sign up gave up.')
  assert.equal(view.detail, '1 of 3 done. 1 more is held back by it. Nothing else can run.')
  assert.equal(view.needsYou, true)
  const graph = graphOf(view)
  assert.deepEqual(graph.items.map((i) => [i.id, i.status, i.now]), [['a', 'gaveUp', 'gave up at Do the work'], ['b', 'held', 'held back by Sign up'], ['c', 'done', '']])
  assert.equal(graph.edges.find((e) => e.from === 'build/a')?.gaveUp, true)
  assert.deepEqual(graph.focus, { x: 234, y: 0, width: 182, height: 48 })
  const a = graph.items.find((i) => i.id === 'a')!
  assert.deepEqual(a.nodes.map((n) => [n.id, n.label, n.status, n.runs, n.logs]), [
    ['prepare', 'Prepare', 'done', 1, [join(repo.runHome('hello'), 'logs', 'a', 'prepare-1')]],
    ['work', 'Do the work', 'gaveUp', 1, [join(repo.runHome('hello'), 'logs', 'a', 'work-1')]],
  ])
  assert.match(a.nodes[0].time, /^\d+s$/)
  assert.deepEqual([a.waitsFor, a.then], [[], ['Recipes']])
  const b = graph.items.find((i) => i.id === 'b')!
  assert.deepEqual([b.waitsFor, b.then], [['Sign up'], []])
  assert.deepEqual(b.nodes.map((n) => [n.id, n.status, n.runs, n.time, n.logs]), [['prepare', 'pending', 0, '', []], ['work', 'pending', 0, '', []]])
  await endHelper(helper)
})

test('a running item shows only the node it is at, and the graph opens on it', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a","title":"Sign up"},{"id":"b","title":"Recipes","depends_on":["a"]}]'
  - id: build
    for_each: "{{discover.output}}"
    nodes:
      - { id: prepare, shell: "true", label: Prepare }
      - { id: work, shell: 'touch "$HOME/ready"; sleep 300', label: Do the work }
`)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  const helper = startHelper(repo)

  try {
    const view = await showRun(helper, repo, 'hello', 'the running view', (m) => graphOf(m).items[0]?.status === 'running')
    assert.equal(view.sentence, '1 item in progress.')
    assert.equal(view.detail, '0 of 2 done. Nothing needs you.')
    assert.equal(view.needsYou, false)
    const graph = graphOf(view)
    assert.deepEqual(graph.items.map((i) => [i.id, i.status, i.now]), [['a', 'running', 'Do the work'], ['b', 'pending', '']])
    assert.deepEqual(graph.items[0].nodes.map((n) => [n.id, n.status]), [['prepare', 'done'], ['work', 'running']])
    assert.deepEqual(graph.focus, { x: 234, y: 0, width: 182, height: 48 })
  } finally {
    live.child.kill('SIGINT')
    await live.done
    await endHelper(helper)
  }
})

test('a top-level node that ran shows what came out of it, how often and how long it ran, and its log folders', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', DIAMOND)
  assert.equal(repo.cli('start', 'hello').code, 0)

  const helper = startHelper(repo)
  const view = await showRun(helper, repo, 'hello', 'the run view')

  const [discover, build, openPr] = view.nodes as ViewNode[]
  assert.equal(openPr.output, 'opened')
  assert.equal(openPr.runs, 1)
  assert.match(openPr.time, /^\d+s$/)
  assert.deepEqual(openPr.logs, [join(repo.runHome('hello'), 'logs', 'run', 'open_pr-1')])
  assert.match(discover.output!, /"title":"Sign up"/)
  assert.equal(build.output, null)
  await endHelper(helper)
})

test('a run at work on a top-level node says which, by its label, and that nothing needs you', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - { id: research, shell: echo done, label: Research }
  - { id: hang, shell: 'touch "$HOME/ready"; sleep 300', label: Write the spec }
`)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  const helper = startHelper(repo)

  try {
    const view = await showRun(helper, repo, 'hello', 'the running view', (m) => (m.nodes as ViewNode[])[1]?.status === 'running')
    assert.equal(view.sentence, 'Working on Write the spec.')
    assert.equal(view.detail, 'Nothing needs you.')
    assert.deepEqual((view.nodes as ViewNode[]).map((n) => [n.label, n.status]), [['Research', 'done'], ['Write the spec', 'running']])
  } finally {
    live.child.kill('SIGINT')
    await live.done
    await endHelper(helper)
  }
})

test('items in a dependency cycle are still drawn, as items that gave up', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a","depends_on":["b"]},{"id":"b","depends_on":["a"]}]'
  - id: build
    for_each: "{{discover.output}}"
    nodes:
      - { id: work, shell: "true" }
`)
  repo.cli('start', 'hello')

  const helper = startHelper(repo)
  const view = await showRun(helper, repo, 'hello', 'the run view')

  assert.deepEqual(graphOf(view).items.map((i) => [i.id, i.status]), [['a', 'gaveUp'], ['b', 'gaveUp']])
  await endHelper(helper)
})

test('Stop in the app stops a live run, as stop does', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', HANGING)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  const helper = startHelper(repo)
  await helper.waitForMessage('the running run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'running')

  try {
    helper.send({ type: 'stop', repo: repo.dir, run: 'hello' })
    const runs = await helper.waitForMessage('the stopped run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'stopped')

    assert.deepEqual(findGroup(runs, repo.dir)!.runs, [{ id: 'hello', status: 'stopped', reason: 'user', needsYou: false, line: 'Stopped by you' }])
    assert.equal((await live.done).code, 130)
  } finally {
    live.child.kill('SIGINT')
    await live.done
    await endHelper(helper)
  }
})

/** Hangs until `$HOME/go` exists, so that a test can stop the run and let it finish on Continue. */
const HANGS_UNTIL_GO = `
run_branch: pf/hello
nodes:
  - id: wait
    shell: 'test -f "$HOME/go" || { touch "$HOME/ready"; sleep 300; }'
`

/** Starts the flow in the terminal and stops it while its node works, as Ctrl-C would. */
async function startAndStop(repo: TestRepo): Promise<void> {
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  live.child.kill('SIGINT')
  await live.done
}

test('Continue in the app continues a stopped run, as resume does', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', HANGS_UNTIL_GO)
  await startAndStop(repo)
  writeFileSync(join(repo.home, 'go'), '')
  const helper = startHelper(repo)
  await helper.waitForMessage('the stopped run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'stopped')

  helper.send({ type: 'continue', repo: repo.dir, run: 'hello' })
  const runs = await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')

  assert.deepEqual(findGroup(runs, repo.dir)!.runs, [{ id: 'hello', status: 'finished', reason: null, needsYou: false, line: 'Finished' }])
  await endHelper(helper)
})

test('a Continue that resume refuses says why, and the run stays stopped', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', HANGS_UNTIL_GO)
  await startAndStop(repo)
  const { worktree } = JSON.parse(repo.runFile('hello', 'state.json')) as { worktree: string }
  rmSync(worktree, { recursive: true, force: true })
  const helper = startHelper(repo)
  await helper.waitForMessage('the stopped run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'stopped')

  helper.send({ type: 'continue', repo: repo.dir, run: 'hello' })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'continue-refused')

  assert.match((refused.errors as string[]).join('\n'), /worktree .* is gone/)
  assert.equal((JSON.parse(repo.runFile('hello', 'state.json')) as { status: string }).status, 'stopped')
  await endHelper(helper)
})

test('Continue on a flow that changed since the start says so, and goes on with the changed flow when told to', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', HANGS_UNTIL_GO)
  await startAndStop(repo)
  repo.writeFlow('hello', HANGS_UNTIL_GO.replace('test -f', 'echo changed > "$HOME/changed"; test -f'))
  writeFileSync(join(repo.home, 'go'), '')
  const helper = startHelper(repo)
  await helper.waitForMessage('the stopped run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'stopped')

  helper.send({ type: 'continue', repo: repo.dir, run: 'hello' })
  const changed = await helper.waitForMessage('the flow change', (m) => m.type === 'flow-changed')
  assert.deepEqual(changed, { type: 'flow-changed', repo: repo.dir, run: 'hello' })
  assert.equal((JSON.parse(repo.runFile('hello', 'state.json')) as { status: string }).status, 'stopped')

  helper.send({ type: 'continue', repo: repo.dir, run: 'hello', acceptFlowChanges: true })
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')
  assert.equal(readFileSync(join(repo.home, 'changed'), 'utf8'), 'changed\n')
  await endHelper(helper)
})

test('Continue reads the shell\'s environment again, and a tool problem keeps the run from continuing', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: wait
    shell: 'test -f "$HOME/go" || { touch "$HOME/ready"; sleep 300; }; echo "$GREETING" > "$HOME/greeted"'
`)
  await startAndStop(repo)
  writeFileSync(join(repo.home, 'go'), '')
  const helper = startHelper(repo)
  await helper.waitForMessage('the stopped run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'stopped')

  repo.logOutOfGh()
  helper.send({ type: 'continue', repo: repo.dir, run: 'hello' })
  const tools = await helper.waitForMessage('the tool problem', (m) => m.type === 'tools' && m.problem !== null)
  assert.deepEqual(tools.problem, { sentence: 'The GitHub CLI, gh, isn\'t logged in.', command: 'gh auth login' })
  assert.equal((JSON.parse(repo.runFile('hello', 'state.json')) as { status: string }).status, 'stopped')

  rmSync(join(repo.claudeDir, 'gh-logged-out'))
  repo.writeShellRc('export GREETING=hello')
  helper.send({ type: 'continue', repo: repo.dir, run: 'hello' })
  await helper.waitForMessage('no tool problem', (m) => m.type === 'tools' && m.problem === null)
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')
  assert.equal(readFileSync(join(repo.home, 'greeted'), 'utf8'), 'hello\n')
  await endHelper(helper)
})

test('two quick clicks on Continue start one orchestrator, and say nothing about the second', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: hang
    shell: 'echo ran >> "$HOME/ran"; sleep 300'
`)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to run', () => existsSync(join(repo.home, 'ran')))
  live.child.kill('SIGINT')
  await live.done
  const helper = startHelper(repo)
  await helper.waitForMessage('the stopped run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'stopped')

  try {
    helper.send({ type: 'continue', repo: repo.dir, run: 'hello' })
    helper.send({ type: 'continue', repo: repo.dir, run: 'hello' })
    await helper.waitForMessage('the running run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'running')
    await waitFor('the node to run again', () => readFileSync(join(repo.home, 'ran'), 'utf8') === 'ran\nran\n')
    // A third, on the live run; Check again after it shows that the helper has read it.
    helper.send({ type: 'continue', repo: repo.dir, run: 'hello' })
    helper.send({ type: 'check-tools' })
    await waitFor('the answer to Check again', () => helper.messages().filter((m) => m.type === 'tools').length >= 2)

    assert.equal(readFileSync(join(repo.home, 'ran'), 'utf8'), 'ran\nran\n')
    assert.deepEqual(helper.messages().filter((m) => m.type === 'continue-refused' || m.type === 'error'), [])
  } finally {
    repo.cli('stop', 'hello')
    await endHelper(helper)
  }
})

const BUILD = `
run_branch: pf/hello
nodes:
  - id: build
    agent: Build it.
`

test('a run stopped by a usage limit continues by itself after the reset, while the helper is open', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', BUILD)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')
  repo.scriptClaude({ sessions: [{ usageLimit: { resetsAt: Math.ceil(Date.now() / 1000) + 3 } }, { result: 'success' }] })

  assert.equal(repo.cli('start', 'hello').code, 75)
  await helper.waitForMessage('the usage limit', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.reason === 'usage-limit')
  const runs = await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')

  assert.equal(runs.usageLimit, null)
  assert.equal(repo.claudeSessions().length, 2)
  await endHelper(helper)
})

test('a run whose usage limit reset while the app was closed continues when the helper opens', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', BUILD)
  repo.scriptClaude({ sessions: [{ usageLimit: { resetsAt: 1_000_000_000 } }, { result: 'success' }] })
  assert.equal(repo.cli('start', 'hello').code, 75)

  const helper = startHelper(repo)
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')

  assert.equal(repo.claudeSessions().length, 2)
  await endHelper(helper)
})

test('with continuing after the reset turned off, a run stopped by a usage limit stays stopped, also for the next helper', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const first = startHelper(repo)
  await first.waitForMessage('the run list', (m) => m.type === 'runs')
  first.send({ type: 'set-continue-after-reset', isOn: false })
  await endHelper(first)
  repo.writeFlow('hello', BUILD)
  repo.scriptClaude({ sessions: [{ usageLimit: { resetsAt: 1_000_000_000 } }, { result: 'success' }] })
  assert.equal(repo.cli('start', 'hello').code, 75)

  const helper = startHelper(repo)
  const runs = await helper.waitForMessage('the usage limit', (m) => m.type === 'runs' && m.usageLimit !== null)
  assert.equal((runs.usageLimit as { isContinuedAfterReset: boolean }).isContinuedAfterReset, false)
  // A continue after the reset would have started at the helper's first read, before Check again.
  helper.send({ type: 'check-tools' })
  await helper.waitForMessage('the answer to Check again', (m) => m.type === 'tools')

  assert.equal(helper.messages().filter((m) => m.type === 'tools').length, 1)
  assert.equal((JSON.parse(repo.runFile('hello', 'state.json')) as { status: string }).status, 'stopped')
  assert.equal(repo.claudeSessions().length, 1)

  helper.send({ type: 'set-continue-after-reset', isOn: true })
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')
  await endHelper(helper)
})

test('a run whose orchestrator died does not continue by itself, and Continue continues it', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', HANGS_UNTIL_GO)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  live.child.kill('SIGKILL')
  await live.done
  writeFileSync(join(repo.home, 'go'), '')

  const helper = startHelper(repo)
  await helper.waitForMessage('the crashed run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.reason === 'crashed')
  helper.send({ type: 'check-tools' })
  await helper.waitForMessage('the answer to Check again', (m) => m.type === 'tools')
  assert.equal(helper.messages().filter((m) => m.type === 'tools').length, 1)
  assert.equal((JSON.parse(repo.runFile('hello', 'state.json')) as { reason: string }).reason, 'crashed')

  helper.send({ type: 'continue', repo: repo.dir, run: 'hello' })
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')
  await endHelper(helper)
})

const ASKS = `
run_branch: pf/asks
nodes:
  - id: database
    label: Pick a database
    ask:
      question: Which database?
      options:
        - label: SQLite
          explanation: One file.
      show: [README.md]
  - id: after
    shell: "printf '%s' '{{database.output}}' > answer.txt"
`

test('a run waiting on a question needs you, its view shows the question, and an answer sent from the app is saved in the run home and resumes it', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('asks', ASKS)
  assert.equal(repo.cli('start', 'asks').code, 4)
  const helper = startHelper(repo)
  const runs = await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  assert.deepEqual(findGroup(runs, repo.dir)!.runs, [{ id: 'asks', status: 'waiting', reason: 'question', needsYou: true, line: 'Needs you: a question, Pick a database' }])
  helper.send({ type: 'show-run', repo: repo.dir, run: 'asks' })
  const view = await helper.waitForMessage('the run view', (m) => m.type === 'run')
  assert.equal(view.sentence, 'Needs you: a question, Pick a database.')
  const worktree = JSON.parse(repo.runFile('asks', 'state.json')).worktree
  assert.deepEqual(view.questions, [{
    id: 'run/database-1', item: 'run', node: 'database', label: 'Pick a database', isApproval: false,
    questions: [{ title: 'Pick a database', question: 'Which database?', options: [{ label: 'SQLite', explanation: 'One file.' }], attachments: [join(worktree, 'README.md')] }],
  }])

  helper.send({ type: 'answer', repo: repo.dir, run: 'asks', question: 'run/database-1', answers: ['Postgres'] })
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')

  assert.deepEqual(JSON.parse(repo.runFile('asks', 'answers/run/database-1.json')), { answers: ['Postgres'] })
  assert.equal(repo.git('show', 'pf/asks:answer.txt'), 'Postgres')
  await endHelper(helper)
})

test('a run with an open question needs you while the rest of it is still working', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('items', `
run_branch: pf/items
nodes:
  - id: discover
    shell: echo '[{"id":"a","asks":true},{"id":"c","asks":false}]'
  - id: build
    for_each: "{{discover.output}}"
    nodes:
      - id: choose
        label: Choose a look
        when: "{{item.asks}}"
        ask:
          question: How should {{item.id}} look?
      - id: work
        shell: 'while [ {{item.id}} = c ] && [ ! -f "$HOME/go" ]; do sleep 0.05; done'
`)
  const live = repo.spawnCli('start', 'items')
  const helper = startHelper(repo)

  try {
    const runs = await helper.waitForMessage('the asking run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.needsYou === true)
    assert.deepEqual(findGroup(runs, repo.dir)!.runs, [{ id: 'items', status: 'running', reason: null, needsYou: true, line: 'Needs you: a question, Choose a look' }])
  } finally {
    writeFileSync(join(repo.home, 'go'), '')
    await live.done
    await endHelper(helper)
  }
})

test('an answer saved while no app was open continues its waiting run when the helper opens', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('asks', ASKS)
  assert.equal(repo.cli('start', 'asks').code, 4)
  const answers = join(repo.runHome('asks'), 'answers', 'run')
  mkdirSync(answers, { recursive: true })
  writeFileSync(join(answers, 'database-1.json'), JSON.stringify({ answers: ['SQLite'] }))

  const helper = startHelper(repo)
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')

  assert.equal(repo.git('show', 'pf/asks:answer.txt'), 'SQLite')
  await endHelper(helper)
})

test('a No to an approval without a comment is refused, and nothing is saved', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('approve', `
run_branch: pf/approve
nodes:
  - id: plan
    shell: echo plan > plan.md
  - id: approve_plan
    ask:
      question: Build this plan?
    retry_from: plan
`)
  assert.equal(repo.cli('start', 'approve').code, 4)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'answer', repo: repo.dir, run: 'approve', question: 'run/approve_plan-1', answers: ['No'] })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'answer-refused')

  assert.deepEqual(refused.errors, ['Say what to change: a No needs a comment.'])
  assert.equal(repo.runFileExists('approve', 'answers/run/approve_plan-1.json'), false)
  await endHelper(helper)
})

/** A gap as the checking session writes it, in the question format. */
const GAP = {
  title: 'A crash leaves Claude running',
  question: '**Today:** Claude keeps working after a crash.',
  label: 'fix before merging',
  can_skip: true,
  diagram: ['project-flow crashes', 'Claude keeps working'],
  explain_more: 'Like leaving the oven on. **What was agreed:** nothing.',
  options: [
    { label: 'Only warn me', explanation: 'You stop it yourself.', diagram: ['A warning', 'You stop Claude'] },
    { label: 'Stop Claude after a crash', explanation: 'Leftovers are stopped first.', diagram: ['You open the run', 'Claude is stopped'] },
  ],
  recommended: 'Stop Claude after a crash',
  why: 'Nothing keeps running behind your back.',
}

const GAPS = `
run_branch: pf/gaps
nodes:
  - id: check_findings
    agent: Write the gaps as questions.
    writes_questions: true
  - id: decide
    label: Gaps
    kind: gaps
    ask: "{{check_findings.output}}"
`

/** A run waiting on its gaps: the first can be skipped, the second can't. */
function startGaps(repo: TestRepo): void {
  repo.scriptClaude({ sessions: [{ text: `<questions>\n${JSON.stringify([GAP, { ...GAP, title: 'Names are hard to change', can_skip: false }])}\n</questions>` }] })
  repo.writeFlow('gaps', GAPS)
  assert.equal(repo.cli('start', 'gaps').code, 4)
}

test('Make these changes sends every decision together, a skipped gap as null, and a gap that can\'t be skipped must be decided', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  startGaps(repo)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'answer', repo: repo.dir, run: 'gaps', question: 'run/decide-1', answers: ['Stop Claude after a crash', null] })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'answer-refused')
  assert.deepEqual(refused.errors, ['Decide "Names are hard to change": it can\'t be skipped.'])
  assert.equal(repo.runFileExists('gaps', 'answers/run/decide-1.json'), false)

  helper.send({ type: 'answer', repo: repo.dir, run: 'gaps', question: 'run/decide-1', answers: [null, 'Leave it as it is'] })
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')

  assert.deepEqual(JSON.parse(repo.runFile('gaps', 'answers/run/decide-1.json')), { answers: [null, 'Leave it as it is'] })
  await endHelper(helper)
})

test('half-made decisions are kept in the run home, and the next helper shows them again', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  startGaps(repo)
  const helper = startHelper(repo)
  helper.send({ type: 'show-run', repo: repo.dir, run: 'gaps' })
  await helper.waitForMessage('the run view', (m) => m.type === 'run')

  helper.send({ type: 'draft', repo: repo.dir, run: 'gaps', question: 'run/decide-1', draft: [{ answer: 7 }, null] })
  const refused = await helper.waitForMessage('the refused draft', (m) => m.type === 'draft-refused')
  assert.deepEqual(refused.errors, ['A draft has one entry for each of the 2 questions: null, an answer or skipped.'])
  assert.equal(repo.runFileExists('gaps', 'drafts/run/decide-1.json'), false)

  const draft = [{ answer: 'Stop Claude after a crash' }, null]
  helper.send({ type: 'draft', repo: repo.dir, run: 'gaps', question: 'run/decide-1', draft })
  const shown = await helper.waitForMessage('the view with the draft', (m) => m.type === 'run' && (m.questions as { draft?: unknown }[])[0]?.draft !== undefined)
  await endHelper(helper)
  const next = startHelper(repo)
  next.send({ type: 'show-run', repo: repo.dir, run: 'gaps' })
  const reopened = await next.waitForMessage('the run view', (m) => m.type === 'run')

  assert.deepEqual((shown.questions as { draft?: unknown }[])[0].draft, draft)
  assert.deepEqual((reopened.questions as { draft?: unknown }[])[0].draft, draft)
  assert.deepEqual(JSON.parse(repo.runFile('gaps', 'drafts/run/decide-1.json')), { draft })
  assert.equal(repo.runFileExists('gaps', 'answers/run/decide-1.json'), false)
  await endHelper(next)
})

test('the strip\'s count and the graph follow a list that grows while the run works', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a","title":"Sign up"}]')
  repo.writeFlow('grow', `
run_branch: pf/grow
nodes:
  - id: discover
    shell: cat ${list}
  - id: build
    label: Build
    for_each: "{{discover.output}}"
    reread: true
    nodes:
      - id: work
        shell: |
          while [ ! -f "$HOME/go-{{item.id}}" ]; do sleep 0.05; done
          [ {{item.id}} = a ] && echo '[{"id":"a","title":"Sign up"},{"id":"b","title":"Recipes","depends_on":["a"]}]' > ${list}
          true
`)
  const live = repo.spawnCli('start', 'grow')
  const helper = startHelper(repo)
  const count = (m: Record<string, unknown>): unknown => (m.nodes as ViewNode[]).find((n) => n.id === 'build')?.items

  try {
    await showRun(helper, repo, 'grow', 'one item at work', (m) => JSON.stringify(count(m)) === JSON.stringify({ done: 0, total: 1 }))
    writeFileSync(join(repo.home, 'go-a'), '')
    const grown = await helper.waitForMessage('the grown list', (m) => m.type === 'run' && JSON.stringify(count(m)) === JSON.stringify({ done: 1, total: 2 }))
    const graph = graphOf(grown)
    assert.deepEqual(graph.items.map((i) => [i.id, i.title]), [['a', 'Sign up'], ['b', 'Recipes']])
    assert.deepEqual(graph.edges.map((e) => [e.from, e.to]), [['discover', 'build/a'], ['build/a', 'build/b']])
  } finally {
    writeFileSync(join(repo.home, 'go-a'), '')
    writeFileSync(join(repo.home, 'go-b'), '')
    await live.done
    await endHelper(helper)
  }
})

test('a box of the graph says what kind of item it is, as its list says, and once it is done what was decided', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('map', `
run_branch: pf/map
nodes:
  - id: read_map
    shell: echo '[{"id":"a","title":"Who can join?","kind":"grilling","done":true,"decided":"Anyone with the link"},{"id":"b","title":"Which format?","kind":"research","depends_on":["a"]},{"id":"c","title":"Plain"}]'
  - id: tickets
    for_each: "{{read_map.output}}"
    nodes:
      - { id: session, shell: "true" }
`)
  assert.equal(repo.cli('start', 'map').code, 0)

  const helper = startHelper(repo)
  const view = await showRun(helper, repo, 'map', 'the run view')

  const graph = graphOf(view)
  assert.deepEqual(graph.items.map((i) => [i.id, i.status, i.kind, i.decided]), [['a', 'done', 'grilling', 'Anyone with the link'], ['b', 'done', 'research', null], ['c', 'done', null, null]])
  await endHelper(helper)
})

/** A map in small: two tickets whose sessions ask at the same time, each in a round of its own. */
const TICKETS = (list: string, extra = ''): string => `
run_branch: pf/map
nodes:
  - id: read_map
    shell: cat ${list}
  - id: tickets
    label: Map tickets
    for_each: "{{read_map.output}}"
    concurrency: 2
    reread: true${extra}
    nodes:
      - { id: session, label: Settle the ticket, agent: "Settle {{item.id}}.", can_ask: true }
`

interface Ticket { id: string, title: string, state: string, line: string, questions: string[] }
const ticketsOf = (view: Record<string, unknown>): Ticket[] => view.tickets as Ticket[]

/** A run of \`TICKETS\` that waits with a question open for each of its two tickets; a third waits for the first. */
function startTickets(repo: TestRepo, extra = ''): string {
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a","title":"Who can join?"},{"id":"b","title":"Which format?"},{"id":"c","title":"Name it","depends_on":["a"]}]')
  repo.scriptClaude({ sessions: [
    { text: '<questions>\n[{"title": "One", "question": "First?"}]\n</questions>' },
    { text: '<questions>\n[{"title": "One", "question": "First?"}]\n</questions>' },
    { run: 'while [ ! -f "$HOME/go" ]; do sleep 0.05; done; echo "<finished/>"' },
  ] })
  repo.writeFlow('map', TICKETS(list, extra))
  const started = repo.cli('start', 'map')
  assert.equal(started.code, 4, started.stderr + started.stdout)
  return list
}

test('a ticket is answered on its own: the helper says once its answer is saved, the ticket is continuing until its session works again, and the others stay ready for you', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  startTickets(repo)
  const helper = startHelper(repo)
  const before = await showRun(helper, repo, 'map', 'the map')
  assert.deepEqual(ticketsOf(before).map((t) => [t.id, t.state, t.line, t.questions]), [
    ['a', 'ready', 'Ready for you · 1 question', ['a/session-1.1']], ['b', 'ready', 'Ready for you · 1 question', ['b/session-1.1']], ['c', 'waiting', 'Waits for Who can join?', []],
  ])

  helper.send({ type: 'answer', repo: repo.dir, run: 'map', question: 'a/session-1.1', answers: ['Everyone'] })
  assert.deepEqual(await helper.waitForMessage('the confirmation', (m) => m.type === 'answer-saved'), { type: 'answer-saved', repo: repo.dir, run: 'map', question: 'a/session-1.1' })
  assert.deepEqual(JSON.parse(repo.runFile('map', 'answers/a/session-1.1.json')), { answers: ['Everyone'] })
  const continuing = await helper.waitForMessage('the continuing ticket', (m) => m.type === 'run' && ticketsOf(m)[0].line === 'Continuing…')
  assert.deepEqual(ticketsOf(continuing).map((t) => t.state), ['working', 'ready', 'waiting'])
  assert.deepEqual((continuing.questions as { id: string }[]).map((q) => q.id), ['b/session-1.1'])
  assert.equal(continuing.needsYou, true)
  await helper.waitForMessage('the working ticket', (m) => m.type === 'run' && ticketsOf(m)[0].line === 'Working')

  writeFileSync(join(repo.home, 'go'), '')
  await helper.waitForMessage('the settled ticket', (m) => m.type === 'run' && ticketsOf(m)[0]?.state === 'done')
  await waitFor('the run to wait again', () => JSON.parse(repo.runFile('map', 'state.json')).status !== 'running')
  await endHelper(helper)
})

test('an answer the run can\'t go on with stays saved: the ticket says why, and Try again continues it with that answer', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  startTickets(repo)
  const script = join(repo.claudeDir, 'script.json')
  const loggedIn = JSON.parse(readFileSync(script, 'utf8')) as object
  writeFileSync(script, JSON.stringify({ ...loggedIn, isLoggedOut: true }))
  const helper = startHelper(repo)
  await showRun(helper, repo, 'map', 'the map')

  helper.send({ type: 'answer', repo: repo.dir, run: 'map', question: 'a/session-1.1', answers: ['Everyone'] })
  const stuck = await helper.waitForMessage('the reason', (m) => m.type === 'run' && ticketsOf(m)[0].state === 'stuck')
  assert.match(stuck.continueProblem as string, /claude.*log/i)
  assert.equal(ticketsOf(stuck)[0].line, stuck.continueProblem)
  assert.deepEqual([stuck.sentence, ticketsOf(stuck)[1].state], ['Needs you: the run couldn\'t go on with your answer.', 'ready'])
  assert.equal(helper.messages().some((m) => m.type === 'continue-refused'), false, 'the ticket says it, not an alert')
  assert.deepEqual(helper.messages().filter((m) => m.type === 'needs-you').map((m) => m.line), ['Needs you: the run couldn\'t go on with your answer'])

  writeFileSync(script, JSON.stringify(loggedIn))
  helper.send({ type: 'continue', repo: repo.dir, run: 'map' })
  const again = await helper.waitForMessage('the working ticket', (m) => m.type === 'run' && ticketsOf(m)[0].line === 'Working')
  assert.equal(again.continueProblem, null)

  writeFileSync(join(repo.home, 'go'), '')
  await waitFor('the run to wait again', () => JSON.parse(repo.runFile('map', 'state.json')).status !== 'running')
  await endHelper(helper)
})

test('a run goes on with an answer without asking GitHub first, and one that is refused or can\'t be saved says why', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  startTickets(repo)
  writeFileSync(join(repo.claudeDir, 'gh-logged-out'), '')
  // A file where the answers of b go: they can't be saved.
  mkdirSync(join(repo.runHome('map'), 'answers'), { recursive: true })
  writeFileSync(join(repo.runHome('map'), 'answers', 'b'), '')
  const helper = startHelper(repo)
  await showRun(helper, repo, 'map', 'the map')

  helper.send({ type: 'answer', repo: repo.dir, run: 'map', question: 'b/session-1.1', answers: ['Text'] })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'answer-refused')
  assert.equal(refused.question, 'b/session-1.1')
  assert.match((refused.errors as string[])[0], /^Your answer couldn't be saved: /)

  helper.send({ type: 'answer', repo: repo.dir, run: 'map', question: 'a/session-1.1', answers: ['Everyone'] })
  await helper.waitForMessage('the working ticket', (m) => m.type === 'run' && ticketsOf(m)[0].line === 'Working')
  assert.equal(repo.ghCalls().some((call) => call.startsWith('auth')), false)

  writeFileSync(join(repo.home, 'go'), '')
  await waitFor('the run to wait again', () => JSON.parse(repo.runFile('map', 'state.json')).status !== 'running')
  await endHelper(helper)
})

test('while a run waits for you in a growing list, the helper asks for the list\'s version, and continues the run once when it changed since the run last read the list, never when it is unchanged or can\'t be read', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const [version, checks] = [join(repo.home, 'version'), join(repo.home, 'checks')]
  writeFileSync(version, 'v1')
  const list = startTickets(repo, `\n    list_version: 'echo {{run.id}} >> ${checks}; cat ${version}'`)
  const countResumes = (): number => repo.runFile('map', 'events.log').split('run map resumed').length - 1
  const countChecks = (): number => existsSync(checks) ? readFileSync(checks, 'utf8').split('\n').filter(Boolean).length : 0
  /** Opens a helper that shows the run, which looks at the list once at its start. */
  const checkOnce = async (what: string): Promise<LiveHelper> => {
    const before = countChecks()
    const helper = startHelper(repo)
    await showRun(helper, repo, 'map', 'the map')
    await waitFor(what, () => countChecks() > before)
    // Two more reads of the run homes: what the check found has been acted on.
    await new Promise((r) => setTimeout(r, 700))
    assert.equal(countChecks(), before + 1, 'the next check comes later')
    return helper
  }

  // Changed after the run read the list, and before anyone looked at it: the first look finds it.
  writeFileSync(version, 'v2')
  writeFileSync(list, '[{"id":"a","title":"Who can join?"},{"id":"b","title":"Which format?"},{"id":"c","title":"Name it","depends_on":["a"]},{"id":"d","title":"Colour","depends_on":["b"]}]')
  const helper = startHelper(repo)
  const grown = await showRun(helper, repo, 'map', 'the added ticket', (m) => ticketsOf(m).length === 4)
  assert.deepEqual(ticketsOf(grown)[3], { id: 'd', title: 'Colour', state: 'waiting', line: 'Waits for Which format?', questions: [], block: 'tickets' })
  await waitFor('the run to wait again', () => JSON.parse(repo.runFile('map', 'state.json')).status === 'waiting')
  await endHelper(helper)

  await endHelper(await checkOnce('an unchanged list'))
  rmSync(version)
  await endHelper(await checkOnce('a list that can\'t be read'))
  assert.equal(countResumes(), 1)
})

test('an agent\'s round shows its questions and the small things it decided; an answer that changes what it decided and attaches files is saved, the files copied into the run home, and the session goes on', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [
    { text: '<questions>\n{"questions": [{"title": "Name", "question": "What is it called?"}], "decided": ["Sorted by name"]}\n</questions>' },
    { run: 'cat "$(printf \'%s\' "$FAKE_CLAUDE_PROMPT" | sed -n \'s/^- \\(\\/.*sketch.txt\\)$/\\1/p\')"; echo; echo "<finished/>"' },
  ] })
  repo.writeFlow('grill', `
run_branch: pf/grill
nodes:
  - id: grill
    label: Grill me
    agent: Grill me.
    can_ask: true
  - id: after
    shell: "printf '%s' '{{grill.output}}' > out.txt"
`)
  assert.equal(repo.cli('start', 'grill').code, 4)
  const sketch = join(repo.home, 'Desktop', 'sketch.txt')
  mkdirSync(join(repo.home, 'Desktop'), { recursive: true })
  writeFileSync(sketch, 'a drawing')
  const helper = startHelper(repo)
  helper.send({ type: 'show-run', repo: repo.dir, run: 'grill' })
  const view = await helper.waitForMessage('the run view', (m) => m.type === 'run')

  assert.deepEqual(view.questions, [{
    id: 'run/grill-1.1', item: 'run', node: 'grill', label: 'Grill me', isApproval: false, isRound: true,
    questions: [{ title: 'Name', question: 'What is it called?' }], decided: ['Sorted by name'],
  }])

  helper.send({ type: 'answer', repo: repo.dir, run: 'grill', question: 'run/grill-1.1', answers: ['Potluck'], decided: ['Sorted by date'], attachments: [sketch] })
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')

  const copy = join(repo.runHome('grill'), 'attachments', 'run', 'grill-1.1', 'sketch.txt')
  assert.equal(readFileSync(copy, 'utf8'), 'a drawing')
  assert.deepEqual(JSON.parse(repo.runFile('grill', 'answers/run/grill-1.1.json')), { answers: ['Potluck'], decided: ['Sorted by date'], attachments: [copy] })
  assert.match(repo.claudeSessions()[1].prompt, /"Sorted by name": changed by the user to "Sorted by date"/)
  assert.equal(repo.git('show', 'pf/grill:out.txt'), 'a drawing')
  await endHelper(helper)
})

test('an answer whose attached file does not exist is refused, and nothing is saved', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: '<questions>\n[{"title": "Name", "question": "What is it called?"}]\n</questions>' }] })
  repo.writeFlow('grill', 'run_branch: pf/grill\nnodes:\n  - id: grill\n    agent: Grill me.\n    can_ask: true\n')
  assert.equal(repo.cli('start', 'grill').code, 4)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'answer', repo: repo.dir, run: 'grill', question: 'run/grill-1.1', answers: ['Potluck'], attachments: [join(repo.home, 'gone.png')] })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'answer-refused')

  assert.deepEqual(refused.errors, [`There is no file ${join(repo.home, 'gone.png')} to attach.`])
  assert.equal(repo.runFileExists('grill', 'answers/run/grill-1.1.json'), false)
  await endHelper(helper)
})

test('files attached to an ask node\'s question are refused, and nothing is saved: only an agent\'s round takes them', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('asks', ASKS)
  assert.equal(repo.cli('start', 'asks').code, 4)
  const sketch = join(repo.home, 'sketch.txt')
  writeFileSync(sketch, 'a drawing')
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'answer', repo: repo.dir, run: 'asks', question: 'run/database-1', answers: ['SQLite'], attachments: [sketch] })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'answer-refused')

  assert.deepEqual(refused.errors, ['Files can be attached only to an agent\'s round of questions.'])
  assert.equal(repo.runFileExists('asks', 'answers/run/database-1.json'), false)
  await endHelper(helper)
})

const CHECKLIST_GAPS = GAPS.replace('kind: gaps', 'kind: gaps\n    pr_checklist: true')

/** The run's pull request as the PR script writes it, with a line the developer added by hand. */
const PR_BODY = [
  '**Not ready to merge: 2 gaps need your decision.**',
  '',
  '## To do',
  '',
  '**Fix before merging**',
  '',
  '- [ ] **1. A crash leaves Claude running.** Claude keeps working after a crash.',
  '- [ ] **2. Names are hard to change.** Claude keeps working after a crash.',
  '',
  'A line the developer added by hand.',
].join('\n')

/** A run waiting on its gaps, whose ask keeps the PR checklist of an open pull request. */
function startChecklistGaps(repo: TestRepo): void {
  repo.scriptClaude({ sessions: [{ text: `<questions>\n${JSON.stringify([GAP, { ...GAP, title: 'Names are hard to change' }])}\n</questions>` }] })
  repo.writeFlow('gaps', CHECKLIST_GAPS)
  repo.openPr(PR_BODY)
  assert.equal(repo.cli('start', 'gaps').code, 4)
}

test('a decided gap is ticked on the PR with its decision under it right away, and nothing else of the description changes', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  startChecklistGaps(repo)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'draft', repo: repo.dir, run: 'gaps', question: 'run/decide-1', draft: [{ answer: 'Stop Claude after a crash' }, null] })
  await waitFor('the decision on the PR', () => repo.prBody().includes('[x]'))

  assert.equal(repo.prBody(), PR_BODY.replace(
    '- [ ] **1. A crash leaves Claude running.** Claude keeps working after a crash.',
    '- [x] **1. A crash leaves Claude running.** Claude keeps working after a crash.\n  **Decision:** Stop Claude after a crash',
  ))
  await endHelper(helper)
})

test('changing a decision changes its text on the PR, and a skipped gap stays unticked', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  startChecklistGaps(repo)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')
  const draft = (first: unknown, second: unknown): void => helper.send({ type: 'draft', repo: repo.dir, run: 'gaps', question: 'run/decide-1', draft: [first, second] })

  draft({ answer: 'Stop Claude after a crash' }, { answer: 'Leave it as it is' })
  await waitFor('both decisions on the PR', () => repo.prBody().includes('Leave it as it is'))
  draft({ answer: 'Warn me, and\nlog it' }, { skipped: true })
  await waitFor('the changed decision on the PR', () => repo.prBody().includes('Warn me'))

  assert.equal(repo.prBody(), PR_BODY.replace(
    '- [ ] **1. A crash leaves Claude running.** Claude keeps working after a crash.',
    '- [x] **1. A crash leaves Claude running.** Claude keeps working after a crash.\n  **Decision:** Warn me, and log it',
  ))
  await endHelper(helper)
})

test('a decision GitHub can\'t take yet holds nothing up, and is written to the PR once GitHub is back', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  startChecklistGaps(repo)
  repo.cutOffGitHub(true)
  const helper = startHelper(repo)
  helper.send({ type: 'show-run', repo: repo.dir, run: 'gaps' })
  await helper.waitForMessage('the run view', (m) => m.type === 'run')

  helper.send({ type: 'draft', repo: repo.dir, run: 'gaps', question: 'run/decide-1', draft: [{ answer: 'Stop Claude after a crash' }, null] })
  await helper.waitForMessage('the view with the draft', (m) => m.type === 'run' && (m.questions as { draft?: unknown }[])[0]?.draft !== undefined)
  await waitFor('a try to reach GitHub', () => repo.ghCalls().some((call) => call.startsWith('pr view')))
  assert.equal(repo.prBody(), PR_BODY)

  repo.cutOffGitHub(false)
  await waitFor('the decision on the PR', () => repo.prBody().includes('[x]'))

  assert.equal(repo.prBody(), PR_BODY.replace(
    '- [ ] **1. A crash leaves Claude running.** Claude keeps working after a crash.',
    '- [x] **1. A crash leaves Claude running.** Claude keeps working after a crash.\n  **Decision:** Stop Claude after a crash',
  ))
  await endHelper(helper)
})

test('a decision the run could not write to the PR is written by the helper once GitHub is back, and the run went on', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  startChecklistGaps(repo)
  repo.cutOffGitHub(true)
  const answerPath = join(repo.runHome('gaps'), 'answers', 'run', 'decide-1.json')
  mkdirSync(join(repo.runHome('gaps'), 'answers', 'run'), { recursive: true })
  writeFileSync(answerPath, JSON.stringify({ answers: [null, 'Leave it as it is'] }))

  const r = repo.cli('resume', 'gaps')
  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.prBody(), PR_BODY)

  repo.cutOffGitHub(false)
  const helper = startHelper(repo)
  await waitFor('the decision on the PR', () => repo.prBody().includes('[x]'))

  assert.equal(repo.prBody(), PR_BODY.replace(
    '- [ ] **2. Names are hard to change.** Claude keeps working after a crash.',
    '- [x] **2. Names are hard to change.** Claude keeps working after a crash.\n  **Decision:** Leave it as it is',
  ))
  await endHelper(helper)
})

const CHANGES = `${GAPS}
  - id: changes
    label: Changes
    agent: "Make these changes: {{decide.work}}"
    when: "{{decide.needs_work}}"
  - id: merge_approval
    label: Merge approval
    kind: changes
    gaps: decide
    ask:
      question: Merge these changes?
    retry_from: changes
`

/** Answers a question as the helper does, without a helper: a file in the run home. */
function writeAnswer(repo: TestRepo, runId: string, questionId: string, body: unknown): void {
  const path = join(repo.runHome(runId), 'answers', `${questionId}.json`)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(body))
}

test('at the merge approval, deciding a skipped gap is sent from the app without a comment, saved with the decisions, and goes back to the session', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: `<questions>\n${JSON.stringify([GAP, { ...GAP, title: 'Names are hard to change' }])}\n</questions>` }, { text: 'made' }] })
  repo.writeFlow('changes', CHANGES)
  assert.equal(repo.cli('start', 'changes').code, 4)
  writeAnswer(repo, 'changes', 'run/decide-1', { answers: ['Stop Claude after a crash', null] })
  assert.equal(repo.cli('resume', 'changes').code, 4)
  const helper = startHelper(repo)
  helper.send({ type: 'show-run', repo: repo.dir, run: 'changes' })
  const view = await helper.waitForMessage('the merge approval', (m) => m.type === 'run' && (m.questions as { kind?: string }[]).some((q) => q.kind === 'changes'))
  const [approval] = view.questions as { questions: { changes: { undecided: { title: string }[] } }[] }[]
  assert.deepEqual(approval.questions[0].changes.undecided.map((u) => u.title), ['Names are hard to change'])

  helper.send({ type: 'answer', repo: repo.dir, run: 'changes', question: 'run/merge_approval-1', answers: ['No'], decisions: ['Stop Claude after a crash', 'Only warn me', 'one too many'] })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'answer-refused')
  assert.deepEqual(refused.errors, ['Give a decision, or null, for each of the 2 gaps.'])

  helper.send({ type: 'answer', repo: repo.dir, run: 'changes', question: 'run/merge_approval-1', answers: ['No'], decisions: ['Stop Claude after a crash', 'Only warn me'] })
  await waitFor('the merge approval asked again', () => repo.runFileExists('changes', 'questions/run/merge_approval-2.json'))

  assert.deepEqual(JSON.parse(repo.runFile('changes', 'answers/run/merge_approval-1.json')), { answers: ['No'], decisions: ['Stop Claude after a crash', 'Only warn me'] })
  assert.match(repo.claudeSessions()[2].prompt, /Names are hard to change: Only warn me/)
  await endHelper(helper)
})

test('while the AI makes the changes, the run view says how many are made, which one it works on, and that nothing needs you', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: `<questions>\n${JSON.stringify([GAP, { ...GAP, title: 'Names are hard to change' }, { ...GAP, title: 'The app is slow' }, { ...GAP, title: 'The docs are old' }])}\n</questions>` }, { isHanging: true }] })
  repo.writeFlow('changes', CHANGES)
  assert.equal(repo.cli('start', 'changes').code, 4)
  writeAnswer(repo, 'changes', 'run/decide-1', { answers: ['Stop Claude after a crash', 'Leave it as it is', 'Make it fast', 'Rewrite them'] })
  // What an earlier session wrote doesn't count for this one.
  const progress = join(repo.runHome('changes'), 'changes-progress.txt')
  writeFileSync(progress, 'done 4\n')
  utimesSync(progress, new Date(0), new Date(0))
  const live = repo.spawnCli('resume', 'changes')
  await waitFor('the session making the changes', () => existsSync(join(repo.claudeDir, 'hang-1.pid')))
  const helper = startHelper(repo)

  try {
    helper.send({ type: 'show-run', repo: repo.dir, run: 'changes' })
    const first = await helper.waitForMessage('the run view', (m) => m.type === 'run')
    assert.equal(first.sentence, 'Making your changes: 0 of 3 done.')

    writeFileSync(progress, 'start 1\ndone 1\nstart 3\n')
    const view = await helper.waitForMessage('the progress', (m) => m.type === 'run' && m.sentence === 'Making your changes: 1 of 3 done.')

    assert.equal(view.needsYou, false)
    assert.match(view.detail as string, /^Now: The app is slow\. .*Nothing needs you\. You get a notification when they are ready to merge\.$/)
    // The run keeps its graph: the changes are on the node that makes them.
    const nodes = view.nodes as { id: string, changes: { decisions: unknown[], done: number, total: number } | null }[]
    assert.deepEqual(nodes.filter((n) => n.changes !== null).map((n) => n.id), ['changes'])
    const changes = nodes.find((n) => n.id === 'changes')!.changes!
    assert.deepEqual(changes.decisions, [
      { title: 'A crash leaves Claude running', decision: 'Stop Claude after a crash', needsWork: true, progress: 'done' },
      { title: 'Names are hard to change', decision: 'Leave it as it is', needsWork: false, progress: 'waiting' },
      { title: 'The app is slow', decision: 'Make it fast', needsWork: true, progress: 'working' },
      { title: 'The docs are old', decision: 'Rewrite them', needsWork: true, progress: 'waiting' },
    ])
    assert.deepEqual([changes.done, changes.total], [1, 3])
  } finally {
    const stopped = await repo.spawnCli('stop', 'changes').done
    assert.equal(stopped.code, 0, stopped.stderr + stopped.stdout)
    await live.done
    await endHelper(helper)
  }
})

const MERGES = `
run_branch: pf/gaps
gates:
  full:
    checks:
      - { id: tests, run: "test ! -f broken.txt" }
nodes:
  - id: check_findings
    agent: Write the gaps as questions.
    writes_questions: true
  - id: decide
    label: Gaps
    kind: gaps
    ask: "{{check_findings.output}}"
  - id: changes
    agent: "Make these changes: {{decide.work}}"
    when: "{{decide.needs_work}}"
  - id: merge_approval
    label: Merge approval
    kind: changes
    gaps: decide
    pr_merge: full
    ask:
      question: Merge these changes?
    retry_from: changes
`

/** A run waiting at its merge approval, with one gap left without a decision and its PR's branch on the remote. */
function reachMerge(repo: TestRepo): void {
  repo.addRemote()
  repo.scriptClaude({ sessions: [{ text: `<questions>\n${JSON.stringify([GAP])}\n</questions>` }] })
  repo.writeFlow('merges', MERGES)
  assert.equal(repo.cli('start', 'merges').code, 4)
  writeAnswer(repo, 'merges', 'run/decide-1', { answers: [null] })
  assert.equal(repo.cli('resume', 'merges').code, 4)
  repo.git('push', '-q', 'origin', 'pf/gaps')
}

test('Merge from the app merges with a gap left without a decision: gaps never turn it off', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  reachMerge(repo)
  const helper = startHelper(repo)

  helper.send({ type: 'answer', repo: repo.dir, run: 'merges', question: 'run/merge_approval-1', answers: ['Yes'] })
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')

  assert.ok(repo.ghCalls().includes('pr merge pf/gaps --merge'))
  await endHelper(helper)
})

test('while the gates are red, Merge is refused with the reason, and nothing is saved', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  reachMerge(repo)
  repo.pushToRemote('main', 'broken.txt', 'broken\n')
  writeAnswer(repo, 'merges', 'run/merge_approval-1', { answers: ['Yes'] })
  assert.equal(repo.cli('resume', 'merges').code, 4)
  const helper = startHelper(repo)

  helper.send({ type: 'answer', repo: repo.dir, run: 'merges', question: 'run/merge_approval-2', answers: ['Yes'] })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'answer-refused')

  assert.deepEqual(refused.errors, ['Merge is off while the gates are red: check tests failed.'])
  assert.equal(repo.runFileExists('merges', 'answers/run/merge_approval-2.json'), false)
  await endHelper(helper)
})

test('a PR merged on GitHub while the run waits at the merge finishes the run', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  reachMerge(repo)
  repo.setPrState('MERGED')

  const helper = startHelper(repo)
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')

  assert.ok(!repo.ghCalls().some((c) => c.startsWith('pr merge')))
  await endHelper(helper)
})

test('a PR closed on GitHub while the run waits at the merge stops the run, which no longer needs you', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  reachMerge(repo)
  repo.setPrState('CLOSED')

  const helper = startHelper(repo)
  const runs = await helper.waitForMessage('the stopped run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'stopped')

  assert.deepEqual(findGroup(runs, repo.dir)!.runs, [{ id: 'merges', status: 'stopped', reason: 'pr-closed', needsYou: false, line: 'Stopped: the pull request was closed on GitHub' }])
  helper.send({ type: 'show-run', repo: repo.dir, run: 'merges' })
  const view = await helper.waitForMessage('the run view', (m) => m.type === 'run')
  assert.equal(view.sentence, 'Stopped: the pull request was closed on GitHub.')
  assert.ok(repo.exists('README.md'))
  await endHelper(helper)
})

test('a run at its plan approval shows what you get and the plan\'s issues as a graph, and Later is sent without a comment', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('plan', `
run_branch: pf/plan
nodes:
  - id: write_plan
    agent: Write the plan.
  - id: approve_plan
    label: Approve the plan
    kind: plan
    plan: "{{run.home}}/plan.json"
    ask:
      question: Build this plan?
    retry_from: write_plan
`)
  const plan = {
    summary: 'You can export your orders as a CSV file.',
    issues: [
      { id: 'csv', title: 'Orders as CSV', body: 'The CSV.', depends_on: [] },
      { id: 'button', title: 'Export button', body: 'The button.', depends_on: ['csv'] },
      { id: 'help', title: 'Help page', body: 'The help.', depends_on: [] },
    ],
    no_test_paths: 'This plan changes no screen.',
  }
  repo.scriptClaude({ sessions: [{ run: `node -e "require('fs').writeFileSync(process.env.PLAN, process.argv[1])" '${JSON.stringify(plan)}'` }] })
  assert.equal(repo.cliWithEnv({ PLAN: join(repo.runHome('plan'), 'plan.json') }, 'start', 'plan').code, 4)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'show-run', repo: repo.dir, run: 'plan' })
  const view = await helper.waitForMessage('the run view', (m) => m.type === 'run')

  const [asked] = view.questions as { kind: string, questions: { plan: { summary: string, graph: ViewGraph } }[] }[]
  assert.equal(asked.kind, 'plan')
  const shown = asked.questions[0].plan
  assert.equal(shown.summary, 'You can export your orders as a CSV file.')
  const box = (title: string): ViewItem => shown.graph.items.find((i) => i.title === title)!
  assert.deepEqual(shown.graph.items.map((i) => i.title).sort(), ['Export button', 'Help page', 'Orders as CSV'])
  assert.ok(box('Export button').x > box('Orders as CSV').x, 'an issue stands right of what it waits for')
  assert.equal(box('Help page').x, box('Orders as CSV').x, 'issues that wait for nothing start the graph')
  assert.deepEqual(shown.graph.edges.map((e) => [e.from, e.to]), [['csv', 'button']])
  assert.deepEqual(box('Export button').waitsFor, ['Orders as CSV'])

  helper.send({ type: 'answer', repo: repo.dir, run: 'plan', question: 'run/approve_plan-1', answers: ['Later'] })
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')

  assert.equal(JSON.parse(repo.runFile('plan', 'state.json')).nodes.approve_plan.output, 'later')
  await endHelper(helper)
})

test('test paths changed on the plan screen are sent with the approval, and test paths without steps are refused', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('plan', `
run_branch: pf/plan
nodes:
  - id: write_plan
    agent: Write the plan.
  - id: approve_plan
    kind: plan
    plan: "{{run.home}}/plan.json"
    ask:
      question: Build this plan?
    retry_from: write_plan
`)
  const path = { id: 'export', title: 'Export your orders', needs: 'Signed in, with two orders.', steps: [{ do: 'Tap Export', see: 'A CSV file with two rows' }] }
  const plan = { summary: 'You can export your orders.', issues: [{ id: 'csv', title: 'Orders as CSV', depends_on: [] }], test_paths: [path] }
  repo.scriptClaude({ sessions: [{ run: `node -e "require('fs').writeFileSync(process.env.PLAN, process.argv[1])" '${JSON.stringify(plan)}'` }] })
  const planFile = join(repo.runHome('plan'), 'plan.json')
  assert.equal(repo.cliWithEnv({ PLAN: planFile }, 'start', 'plan').code, 4)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'answer', repo: repo.dir, run: 'plan', question: 'run/approve_plan-1', answers: ['Yes'], test_paths: [{ ...path, steps: [] }] })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'answer-refused')
  assert.match((refused.errors as string[])[0], /Give each test path its steps/)
  assert.equal(repo.runFileExists('plan', 'answers/run/approve_plan-1.json'), false)

  const added = { id: 'share', title: 'Share the export', needs: 'Signed in, with one order.', steps: [{ do: 'Tap Share', see: 'The share sheet' }] }
  helper.send({ type: 'answer', repo: repo.dir, run: 'plan', question: 'run/approve_plan-1', answers: ['Yes'], test_paths: [path, added] })
  await helper.waitForMessage('the finished run', (m) => m.type === 'runs' && findGroup(m, repo.dir)?.runs[0]?.status === 'finished')

  assert.deepEqual(JSON.parse(readFileSync(planFile, 'utf8')).test_paths, [path, added])
  await endHelper(helper)
})

test('at the plan approval, an earlier answer changed there is sent without a comment, and the planning session gets the change', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('plan', `
run_branch: pf/plan
nodes:
  - id: write_plan
    agent: Write the plan.
    can_ask: true
  - id: approve_plan
    kind: plan
    plan: "{{run.home}}/plan.json"
    ask:
      question: Build this plan?
    retry_from: write_plan
`)
  const plan = { summary: 'You can export your orders.', issues: [{ id: 'csv', title: 'Orders as CSV', depends_on: [] }], no_test_paths: 'This plan changes no screen.' }
  const writePlan = { run: `node -e "require('fs').writeFileSync(process.argv[1], process.argv[2]); console.log('Planned.\\n<finished/>')" '${join(repo.runHome('plan'), 'plan.json')}' '${JSON.stringify(plan)}'` }
  repo.scriptClaude({ sessions: [
    { text: '<questions>\n{"questions": [{"title": "Format", "question": "Which file?"}], "decided": ["The file is named orders.csv"]}\n</questions>' },
    writePlan, writePlan,
  ] })
  assert.equal(repo.cli('start', 'plan').code, 4)
  mkdirSync(join(repo.runHome('plan'), 'answers', 'run'), { recursive: true })
  writeFileSync(join(repo.runHome('plan'), 'answers', 'run', 'write_plan-1.1.json'), JSON.stringify({ answers: ['CSV'], decided: ['The file is named orders.csv'] }))
  assert.equal(repo.cli('resume', 'plan').code, 4)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'show-run', repo: repo.dir, run: 'plan' })
  const view = await helper.waitForMessage('the run view', (m) => m.type === 'run')
  const [asked] = view.questions as { questions: { planning: unknown }[] }[]
  assert.deepEqual(asked.questions[0].planning, { answers: [{ title: 'Format', question: 'Which file?', answer: 'CSV' }], decided: ['The file is named orders.csv'] })

  helper.send({ type: 'answer', repo: repo.dir, run: 'plan', question: 'run/approve_plan-1', answers: ['No'], changed: [{ title: 'Format', answer: 'Excel' }] })
  await waitFor('the plan to be asked again', () => repo.runFileExists('plan', 'questions/run/approve_plan-2.json'))

  assert.equal(helper.messages().some((m) => m.type === 'answer-refused'), false)
  assert.match(repo.claudeSessions()[2].prompt, /"Format": Which file\? was answered "CSV", and is now "Excel"/)
  await endHelper(helper)
})

/** What the tester reported, made up: one test path works, one has a mismatch, and one wasn't tested. */
const TEST_REPORT = {
  paths: [
    {
      id: 'bring', title: 'Bring a dish', result: 'passed', video: '/videos/bring.mp4', mismatches: [], tool_failures: [],
      steps: [
        { step: 1, do: 'Open "Friday potluck"', see: 'Who brings what', result: 'passed', retried: false, video_at: 0 },
        { step: 2, do: 'Tap "Add"', see: 'Your dish is on the list', result: 'passed', retried: true, video_at: 9 },
      ],
    },
    {
      id: 'change', title: 'Change your dish', result: 'mismatch', video: '/videos/change.mp4', tool_failures: [],
      steps: [
        { step: 1, do: 'Open "Friday potluck"', see: 'Who brings what', result: 'passed', retried: false, video_at: 0, design: '/designs/potluck.png' },
        { step: 2, do: 'Tap your lemon tart', see: 'The sheet from the design', result: 'mismatch', retried: true, video_at: 12.5 },
        { step: 3, do: 'Tap "Take it back"', see: 'Your dish is gone', result: 'not-tested', retried: false, not_tested_because: 'Needs the step before it.' },
      ],
      mismatches: [{
        step: 2, kind: 'differs-from-design', expected: 'A "Take it back" button', seen: 'No "Take it back" button',
        screenshot: '/shots/sheet.png', design: '/designs/sheet.html', where: { app: { x: 10, y: 600, width: 370, height: 44 }, design: { x: 10, y: 640, width: 370, height: 44 } },
      }],
    },
    {
      id: 'offline', title: 'Bring a dish without internet', result: 'not-tested', not_tested_because: 'The simulator\'s internet could not be switched off.',
      mismatches: [], tool_failures: [],
      steps: [{ step: 1, do: 'Switch off the internet', see: 'The app says you are offline', result: 'not-tested', retried: false, not_tested_because: 'The simulator\'s internet could not be switched off.' }],
    },
  ],
}

/** A flow whose node says that its result is a test report, and puts out `report`. */
function startTestReport(repo: TestRepo, report: unknown): void {
  const file = join(repo.home, 'report.json')
  writeFileSync(file, JSON.stringify(report))
  repo.writeFlow('tested', `
run_branch: pf/tested
nodes:
  - id: test
    label: Test
    result: test-report
    shell: "cat '${file}'"
`)
  assert.equal(repo.cli('start', 'tested').code, 0)
}

interface ViewMismatch { kind: string, expected: string, seen: string, screenshot: string | null, design: string | null, where: unknown, at: number | null, gap: { question: string, index: number, number: number, title: string } | null }
interface ViewStep { step: number, do: string, see: string, result: string, retried: boolean, notTestedBecause: string | null, at: number | null, mismatches: ViewMismatch[], design: { file: string, differences: unknown[] } | null }
interface ViewPath { id: string, title: string, result: string, notTestedBecause: string | null, video: string | null, steps: ViewStep[], dots: number[] }
interface ViewTestReport { sentence: string, paths: ViewPath[], open: { path: number, at: number } }

test('a node whose result is a test report shows one sentence on how many test paths work, every test path with its video and steps, and opens at the first mismatch', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  startTestReport(repo, TEST_REPORT)

  const helper = startHelper(repo)
  const view = await showRun(helper, repo, 'tested', 'the run view')

  const report = (view.nodes as (ViewNode & { testReport: ViewTestReport | null })[])[0].testReport!
  assert.equal(report.sentence, '1 of 3 test paths work, 1 has a mismatch and 1 wasn\'t tested.')
  assert.deepEqual(report.paths.map((p) => [p.title, p.result, p.video]), [
    ['Bring a dish', 'passed', '/videos/bring.mp4'], ['Change your dish', 'mismatch', '/videos/change.mp4'], ['Bring a dish without internet', 'not-tested', null],
  ])
  // It opens at the first mismatch: the second path, where its second step starts.
  assert.deepEqual(report.open, { path: 1, at: 12.5 })
  const [, change, offline] = report.paths
  assert.deepEqual(change.dots, [12.5])
  assert.deepEqual(change.steps.map((s) => [s.do, s.result, s.at]), [['Open "Friday potluck"', 'passed', 0], ['Tap your lemon tart', 'mismatch', 12.5], ['Tap "Take it back"', 'not-tested', null]])
  assert.equal(change.steps[2].notTestedBecause, 'Needs the step before it.')
  assert.deepEqual(change.steps[1].mismatches.map((m) => [m.kind, m.expected, m.seen, m.screenshot, m.design, m.at]), [['differs-from-design', 'A "Take it back" button', 'No "Take it back" button', '/shots/sheet.png', '/designs/sheet.html', 12.5]])
  // Beside the video: the design of the screen each step leads to, with where the app differs.
  assert.deepEqual(change.steps.map((s) => s.design), [
    { file: '/designs/potluck.png', differences: [] }, { file: '/designs/sheet.html', differences: [{ x: 10, y: 640, width: 370, height: 44 }] }, null,
  ])
  assert.equal(report.paths[0].steps[1].retried, true)
  assert.equal(offline.notTestedBecause, 'The simulator\'s internet could not be switched off.')
  await endHelper(helper)
})

test('a test report where every test path works says so, and opens on the first test path', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  startTestReport(repo, { paths: [TEST_REPORT.paths[0], { ...TEST_REPORT.paths[0], id: 'again', title: 'Bring a second dish' }] })

  const helper = startHelper(repo)
  const view = await showRun(helper, repo, 'tested', 'the run view')

  const report = (view.nodes as (ViewNode & { testReport: ViewTestReport | null })[])[0].testReport!
  assert.equal(report.sentence, 'All 2 test paths work.')
  assert.deepEqual(report.open, { path: 0, at: 0 })
  await endHelper(helper)
})

test('the sentence of a test report counts in words: one test path that works, and several that weren\'t tested', { timeout: 60_000 }, async () => {
  const one = new TestRepo()
  startTestReport(one, { paths: [TEST_REPORT.paths[0]] })
  const several = new TestRepo()
  startTestReport(several, { paths: [TEST_REPORT.paths[2], { ...TEST_REPORT.paths[2], id: 'again', title: 'Change a dish without internet' }] })

  for (const [repo, sentence] of [[one, 'The test path works.'], [several, '0 of 2 test paths work and 2 weren\'t tested.']] as const) {
    const helper = startHelper(repo)
    const view = await showRun(helper, repo, 'tested', 'the run view')
    assert.equal((view.nodes as (ViewNode & { testReport: ViewTestReport | null })[])[0].testReport!.sentence, sentence)
    await endHelper(helper)
  }
})

test('while the tester works, the test paths it finished can be watched, and those its lanes walk are named, each in its approved place', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.fakeSimulator()
  const step = (title: string): { do: string, see: string } => ({ do: title, see: 'It works' })
  const paths = [
    { id: 'bring', title: 'Bring a dish', needs: 'An event.', steps: [step('Bring')] },
    { id: 'change', title: 'Change your dish', needs: 'A dish.', steps: [step('Change')] },
    { id: 'offline', title: 'Bring a dish without internet', needs: 'No internet.', steps: [step('Bring')] },
  ]
  repo.write('test-paths.json', JSON.stringify({ test_paths: paths }))
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'test paths')
  repo.writeFlow('tests', `
run_branch: pf/tests
nodes:
  - id: paths
    shell: "cp test-paths.json {{run.home}}/test-paths.json"
  - id: test
    label: Test
    result: test-report
    test: Walk the test path.
    start_app: Read the test setup.
    test_paths: "{{run.home}}/test-paths.json"
    lanes: 2
`)
  const inTestFolder = (file: string, content: unknown): { run: string } => ({ run: `printf '%s' '${JSON.stringify(content)}' > "$PROJECT_FLOW_TEST_DIR/${file}"` })
  repo.scriptClaude({ sessions: [
    inTestFolder('start.json', { build: 'mkdir -p build/Potluck.app', app: 'build/Potluck.app', bundle: 'com.example.potluck' }),
    // The second path is finished first; the others are still walked.
    { run: `case "$FAKE_CLAUDE_PROMPT" in *'Test path "Change your dish"'*) ${inTestFolder('report.json', { steps: [{ step: 1, result: 'passed' }], mismatches: [] }).run} ;; *) echo $$ >> '${join(repo.claudeDir, 'walking')}'; exec sleep 600 ;; esac` },
  ] })
  const live = repo.spawnCli('start', 'tests')
  try {
    await waitFor('two paths to be walked', () => existsSync(join(repo.claudeDir, 'walking')) && readFileSync(join(repo.claudeDir, 'walking'), 'utf8').trim().split('\n').length === 2)

    const helper = startHelper(repo)
    const view = await showRun(helper, repo, 'tests', 'the run view with the test report', (m) => (m.nodes as { testReport: unknown }[])[1].testReport !== null)

    const report = (view.nodes as (ViewNode & { testReport: ViewTestReport })[])[1].testReport
    assert.equal(report.sentence, 'Walking 2 test paths at once, 1 of 3 done; so far 1 works.')
    assert.deepEqual(report.paths.map((p) => [p.title, p.result]), [['Bring a dish', 'testing'], ['Change your dish', 'passed'], ['Bring a dish without internet', 'testing']])
    assert.match(report.paths[1].video!, /path-2\/video\.mp4$/)
    assert.deepEqual(report.open, { path: 0, at: 0 })
    await endHelper(helper)
  } finally {
    live.child.kill('SIGINT')
    await live.done
  }
})

test('a mismatch and its gap link to each other: the gap shows the mismatch with its pictures and the second of its video, and the report names the gap', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const file = join(repo.home, 'report.json')
  writeFileSync(file, JSON.stringify(TEST_REPORT))
  const gap = { ...GAP, title: 'You can\'t take your dish back', number: 1, mismatches: [{ path: 'change', step: 2 }] }
  repo.scriptClaude({ sessions: [{ text: `<questions>\n${JSON.stringify([GAP, gap])}\n</questions>` }] })
  repo.writeFlow('tested', `
run_branch: pf/tested
nodes:
  - id: test
    label: Test
    result: test-report
    shell: "cat '${file}'"
  - id: check_findings
    agent: Write the gaps as questions.
    writes_questions: true
  - id: decide
    label: Gaps
    kind: gaps
    ask: "{{check_findings.output}}"
`)
  assert.equal(repo.cli('start', 'tested').code, 4)

  const helper = startHelper(repo)
  const view = await showRun(helper, repo, 'tested', 'the run view')

  const [asked] = view.questions as { questions: { title: string, mismatch?: unknown }[] }[]
  assert.equal(asked.questions[0].mismatch, undefined)
  assert.deepEqual(asked.questions[1].mismatch, {
    pathId: 'change', path: 'Change your dish', step: 'Tap your lemon tart', kind: 'differs-from-design', expected: 'A "Take it back" button', seen: 'No "Take it back" button',
    screenshot: '/shots/sheet.png', design: '/designs/sheet.html', where: TEST_REPORT.paths[1].mismatches[0].where, video: '/videos/change.mp4', at: 12.5,
  })
  const report = (view.nodes as (ViewNode & { testReport: ViewTestReport })[])[0].testReport
  assert.deepEqual(report.paths[1].steps[1].mismatches[0].gap, { question: 'run/decide-1', index: 1, number: 1, title: 'You can\'t take your dish back' })
  await endHelper(helper)
})

test('the phases of a flow are graphs of their own: what has no label is left out, and what runs together or lies on different paths is side by side', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('phases', `
run_branch: pf/phases
nodes:
  - { id: read, phase: Plan, label: Start, description: Reads the idea., shell: echo read }
  - { id: plumbing, shell: echo hidden }
  - { id: talk, path: talk, label: Questions, shell: echo talk }
  - { id: chart, path: map, label: Draw the map, shell: echo, when: "false" }
  - { id: tickets, path: map, label: Tickets, shell: echo, when: "false" }
  - { id: plan, label: Write the plan, shell: echo plan }
  - { id: spec, phase: Review, together: reviews, label: Compare to plan, shell: echo spec }
  - { id: code, together: reviews, label: Code review, shell: "false" }
  - { id: findings, label: Check findings, shell: echo findings }
`)
  assert.equal(repo.cli('start', 'phases').code, 4)

  const helper = startHelper(repo)
  const view = await showRun(helper, repo, 'phases', 'the run view')

  const [plan, review] = view.phases as ViewPhase[]
  assert.deepEqual([plan.name, plan.status, plan.done, plan.total], ['Plan', 'done', 3, 3])
  // Rows of 48 with 24 between two ways through the flow.
  assert.deepEqual(plan.nodes, [
    { id: 'read', x: 0, y: 36 }, { id: 'talk', x: 234, y: 0 }, { id: 'chart', x: 234, y: 72 }, { id: 'tickets', x: 468, y: 72 }, { id: 'plan', x: 702, y: 36 },
  ])
  assert.deepEqual(plan.edges.map((e) => `${e.from}>${e.to}`).sort(), ['chart>tickets', 'read>chart', 'read>talk', 'talk>plan', 'tickets>plan'])
  assert.deepEqual([review.name, review.status, review.done, review.total], ['Review', 'gaveUp', 1, 3])
  assert.deepEqual(review.edges.map((e) => `${e.from}>${e.to}`), ['spec>findings', 'code>findings'])
  assert.deepEqual(review.focus, { x: 0, y: 72, width: 182, height: 48 })
  assert.equal(view.currentPhase, 1)
  assert.equal((view.nodes as { description: string | null }[])[0].description, 'Reads the idea.')
  await endHelper(helper)
})

test('a node without a label shows in its phase once it fails, with why, so that it can be opened', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('broken', `
run_branch: pf/broken
nodes:
  - { id: read, phase: Plan, label: Start, shell: echo read }
  - { id: plumbing, shell: "echo no network >&2; false" }
`)
  assert.equal(repo.cli('start', 'broken').code, 4)

  const helper = startHelper(repo)
  const view = await showRun(helper, repo, 'broken', 'the run view')

  assert.deepEqual((view.phases as ViewPhase[])[0].nodes.map((n) => n.id), ['read', 'plumbing'])
  assert.match((view.nodes as { failure: string | null }[])[1].failure ?? '', /no network/)
  await endHelper(helper)
})

/** A `gh` that makes a repo by adding the remote and pushing, as the real one does, to a bare repo in the home folder. */
function fakeRepoCreation(repo: TestRepo): void {
  const gh = join(repo.claudeDir, 'bin', 'gh')
  writeFileSync(gh, `#!/bin/sh
echo "$*" >> '${join(repo.home, 'gh.log')}'
case "$1 $2" in
  "api user") echo me ;;
  "api user/orgs") echo our-team ;;
  "repo create")
    if [ -f '${join(repo.home, 'name-taken')}' ]; then echo 'GraphQL: Name already exists on this account (createRepository)' >&2; exit 1; fi
    git init -q --bare -b main '${join(repo.home, 'remote.git')}' && git -C "$6" remote add origin '${join(repo.home, 'remote.git')}' && git -C "$6" push -q origin HEAD ;;
esac
`)
  chmodSync(gh, 0o755)
  repo.writeShellRc(`export HOME='${repo.home}' GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t`)
}

const gitIn = (folder: string, ...args: string[]): string => spawnSync('git', args, { cwd: folder, encoding: 'utf8' }).stdout.trim()

test('one message makes the repo of a folder that has none, private, and leaves the files in it alone', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  fakeRepoCreation(repo)
  const folder = join(realpathSync(repo.home), 'recipes')
  mkdirSync(folder)
  writeFileSync(join(folder, 'notes.txt'), 'mine')
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'create-repo', path: folder, name: 'recipes', owner: 'our-team' })
  const made = await helper.waitForMessage('the new repo', (m) => m.type === 'repo-created' || m.type === 'create-refused')

  assert.deepEqual(made, { type: 'repo-created', repo: folder })
  assert.match(readFileSync(join(repo.home, 'gh.log'), 'utf8'), /^repo create our-team\/recipes --private --source /m)
  assert.equal(gitIn(folder, 'status', '--porcelain'), '?? notes.txt')
  assert.equal(gitIn(folder, 'ls-tree', '--name-only', 'origin/main'), '', 'the first commit is empty')
  assert.equal(helper.messages().findLast((m) => m.type === 'flows')?.project, 'ready')
  await endHelper(helper)
})

test('a new project gets its folder and its repo, and the folder projects go into is remembered', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  fakeRepoCreation(repo)
  const parent = join(realpathSync(repo.home), 'projects')
  mkdirSync(join(parent, 'taken'), { recursive: true })
  writeFileSync(join(parent, 'taken', 'file'), '')
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'create-repo', parent, name: 'taken' })
  const taken = await helper.waitForMessage('the first refusal', (m) => m.type === 'create-refused')
  helper.send({ type: 'create-repo', parent, name: 'calorie tracker' })
  const badName = await helper.waitForMessage('the second refusal', (m) => m.type === 'create-refused' && m !== taken)
  helper.send({ type: 'create-repo', parent, name: 'calories', isPrivate: false })
  const made = await helper.waitForMessage('the new project', (m) => m.type === 'repo-created')
  helper.send({ type: 'list-owners' })
  const owners = await helper.waitForMessage('the owners', (m) => m.type === 'owners')

  assert.deepEqual(taken.errors, [`There is already something at ${join(parent, 'taken')}.`])
  assert.deepEqual(badName.errors, ['A name may only have letters, digits, ".", "_" and "-", and no spaces.'])
  assert.deepEqual(readdirSync(parent).sort(), ['calories', 'taken'])
  assert.equal(made.repo, join(parent, 'calories'))
  assert.match(readFileSync(join(repo.home, 'gh.log'), 'utf8'), /^repo create calories --public /m)
  assert.deepEqual(owners, { type: 'owners', owners: ['me', 'our-team'], projectsFolder: parent })
  await endHelper(helper)
})

test('a repo GitHub refuses says why, and trying again goes on from there', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  fakeRepoCreation(repo)
  writeFileSync(join(repo.home, 'name-taken'), '')
  const folder = join(realpathSync(repo.home), 'recipes')
  mkdirSync(folder)
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'create-repo', path: folder, name: 'recipes' })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'create-refused')
  rmSync(join(repo.home, 'name-taken'))
  helper.send({ type: 'create-repo', path: folder, name: 'recipes' })
  await helper.waitForMessage('the new repo', (m) => m.type === 'repo-created')

  assert.deepEqual(refused.errors, ['GraphQL: Name already exists on this account (createRepository)'])
  assert.equal(gitIn(folder, 'log', '--format=%s'), 'Start')
  await endHelper(helper)
})

test('how long a node ran leaves out the time it waited for you, and a question has no time of its own', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', 'run_branch: pf/hello\nnodes:\n  - { id: talk, label: Talk, shell: "true" }\n  - { id: pick, label: Pick one, shell: "true" }\n')
  assert.equal(repo.cli('start', 'hello').code, 0)
  writeFileSync(join(repo.runHome('hello'), 'events.log'), [
    '2026-12-01T10:00:00Z  run     talk#1                start  agent session',
    '2026-12-01T10:10:00Z  run     talk#1                wait   asking · round 1 · Tempo',
    '2026-12-01T10:10:00Z  run     -                     wait   run waiting · question · run/talk-1.1',
    '2026-12-01T11:00:00Z  run     -                     start  run hello resumed on pf/hello',
    '2026-12-01T11:00:00Z  run     talk#1                start  round 1 answered · continuing its session',
    '2026-12-01T11:05:00Z  run     talk#1                ok     done',
    '2026-12-01T11:05:00Z  run     pick#1                wait   asking · Pick one',
    '2026-12-01T12:05:00Z  run     pick#1                ok     answered',
    '',
  ].join('\n'))

  const helper = startHelper(repo)
  const view = await showRun(helper, repo, 'hello', 'the run view')

  assert.deepEqual((view.nodes as ViewNode[]).map((n) => n.time), ['15m00s', ''])
  await endHelper(helper)
})
