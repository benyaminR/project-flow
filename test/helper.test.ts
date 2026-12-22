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
  assert.equal(view.graph, null)
  assert.deepEqual((view.nodes as ViewNode[]).map((n) => [n.id, n.label, n.status]), [['read_repo', 'Read the repo', 'done'], ['write_spec', 'write_spec', 'done']])
  await endHelper(helper)
})

interface ViewItem { id: string, title: string, status: string, now: string, x: number, y: number, near: string[], waitsFor: string[], then: string[], nodes: ViewNode[] }
interface ViewGraph { width: number, height: number, items: ViewItem[], edges: { from: string, to: string, x1: number, y1: number, x2: number, y2: number, gaveUp: boolean }[], focus: { x: number, y: number, width: number, height: number } | null }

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
  const graph = view.graph as ViewGraph
  // Boxes 182 × 48, columns 52 apart, rows 12 apart; each column centred on the tallest.
  assert.deepEqual(graph.items.map((i) => [i.id, i.title, i.status, i.x, i.y]),
    [['a', 'Sign up', 'done', 0, 30], ['b', 'Recipes', 'done', 234, 0], ['c', 'Friends', 'done', 234, 60], ['d', 'Potluck', 'done', 468, 30]])
  assert.equal(graph.width, 650)
  assert.equal(graph.height, 108)
  assert.deepEqual(graph.edges.find((e) => e.from === 'a' && e.to === 'c'), { from: 'a', to: 'c', x1: 182, y1: 54, x2: 234, y2: 84, gaveUp: false })
  assert.equal(graph.edges.length, 4)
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
  const graph = view.graph as ViewGraph
  assert.deepEqual(graph.items.map((i) => [i.id, i.status, i.now]), [['a', 'gaveUp', 'gave up at Do the work'], ['b', 'held', 'held back by Sign up'], ['c', 'done', '']])
  assert.equal(graph.edges.find((e) => e.from === 'a')?.gaveUp, true)
  assert.deepEqual(graph.focus, { x: 0, y: 0, width: 182, height: 48 })
  const a = graph.items.find((i) => i.id === 'a')!
  assert.deepEqual(a.nodes.map((n) => [n.id, n.label, n.status, n.runs, n.logs]), [
    ['prepare', 'Prepare', 'done', 1, [join(repo.runHome('hello'), 'logs', 'a', 'prepare-1')]],
    ['work', 'Do the work', 'gaveUp', 1, [join(repo.runHome('hello'), 'logs', 'a', 'work-1')]],
  ])
  assert.match(a.nodes[0].time, /^\d+s$/)
  assert.deepEqual([a.waitsFor, a.then, a.near], [[], ['Recipes'], ['a', 'b']])
  const b = graph.items.find((i) => i.id === 'b')!
  assert.deepEqual([b.waitsFor, b.then, b.near], [['Sign up'], [], ['b', 'a']])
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
    const view = await showRun(helper, repo, 'hello', 'the running view', (m) => (m.graph as ViewGraph | null)?.items[0]?.status === 'running')
    assert.equal(view.sentence, '1 item in progress.')
    assert.equal(view.detail, '0 of 2 done. Nothing needs you.')
    assert.equal(view.needsYou, false)
    const graph = view.graph as ViewGraph
    assert.deepEqual(graph.items.map((i) => [i.id, i.status, i.now]), [['a', 'running', 'Do the work'], ['b', 'pending', '']])
    assert.deepEqual(graph.items[0].nodes.map((n) => [n.id, n.status]), [['prepare', 'done'], ['work', 'running']])
    assert.deepEqual(graph.focus, { x: 0, y: 0, width: 182, height: 48 })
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

  assert.deepEqual((view.graph as ViewGraph).items.map((i) => [i.id, i.status]), [['a', 'gaveUp'], ['b', 'gaveUp']])
  await endHelper(helper)
})
