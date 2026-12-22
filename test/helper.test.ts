// The helper as a real process: what it tells the app over stdout, and what it does with the app's messages on stdin.
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { TestRepo, waitFor, type LiveHelper } from './test-repo.ts'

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

  assert.equal(repo.cli('start', 'hello').code, 0)
  const runs = await helper.waitForMessage('the new run', (m) => m.type === 'runs' && findGroup(m, repo.dir) !== undefined)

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
