// The helper as a real process: what it tells the app over stdout, and what it does with the app's messages on stdin.
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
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

test('a run stopped by a usage limit says when the limit resets, in local time, and does not need you', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  // 2027-01-15 08:00 UTC
  repo.scriptClaude({ sessions: [{ usageLimit: { resetsAt: 1_800_000_000 } }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: build
    agent: Build it.
`)
  assert.equal(repo.cli('start', 'hello').code, 75)

  const helper = startHelper(repo, { TZ: 'Europe/Berlin' })
  const runs = await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  assert.deepEqual(findGroup(runs, repo.dir)!.runs, [{ id: 'hello', status: 'stopped', reason: 'usage-limit', needsYou: false, line: 'Usage limit, resets at 09:00' }])
  await endHelper(helper)
})

test('a chosen folder that is no git repo is refused in one sentence, and the helper goes on', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const folder = join(repo.home, 'not-a-repo')
  repo.write('../home/not-a-repo/notes.txt', 'x\n')
  const helper = startHelper(repo)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')

  helper.send({ type: 'add-repo', path: folder })
  const refused = await helper.waitForMessage('the refusal', (m) => m.type === 'error')
  helper.send({ type: 'add-repo', path: repo.dir })
  const added = await helper.waitForMessage('the added repo', (m) => m.type === 'runs' && findGroup(m, repo.dir) !== undefined)

  assert.equal(refused.text, `${folder} is not in a git repo.`)
  assert.ok(findGroup(added, repo.dir))
  assert.equal(readGroups(added).find((g) => g.path === folder), undefined)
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
  assert.deepEqual(flows.map((f) => f.name), ['broken', 'build'])
  assert.deepEqual(flows[1], { name: 'build', errors: [], inputs: [
    { name: 'spec', type: 'number', description: 'The spec issue to build', default: null },
    { name: 'model', type: 'string', description: null, default: 'opus' },
    { name: 'draft', type: 'boolean', description: 'Open the PR as a draft', default: true },
  ] })
  assert.deepEqual(flows[0].inputs, [])
  assert.ok(flows[0].errors.length > 0, `no flow errors in ${JSON.stringify(flows[0])}`)
  await endHelper(helper)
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
  helper.send({ type: 'start', repo: repo.dir, flow: 'hello', inputs: { name: 'a b' } })
  const wrongId = await helper.waitForMessage('the second refusal', (m) => m.type === 'start-refused' && m !== wrongInputs)
  helper.send({ type: 'start', repo: repo.dir, flow: 'broken', inputs: {} })
  const flowErrors = await helper.waitForMessage('the third refusal', (m) => m.type === 'start-refused' && m !== wrongInputs && m !== wrongId)
  helper.send({ type: 'start', repo: repo.dir, flow: '../flows/hello', inputs: { name: 'x' } })
  const outside = await helper.waitForMessage('the fourth refusal', (m) => m.type === 'start-refused' && m !== wrongInputs && m !== wrongId && m !== flowErrors)

  assert.deepEqual(wrongInputs.errors, ['"name" is required.', '"count" must be a number, not "many".', '"colour" is not an input of this flow.'])
  assert.deepEqual(wrongId.errors, ['run id "hello-a b" may only use letters, digits, ".", "_" and "-" (from the inputs without a default)'])
  assert.deepEqual(flowErrors.errors, ['node "greet": needs exactly one of agent, shell, gate, merge'])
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
