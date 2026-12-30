// The time view, as the helper sends it to the app: runs whose event logs hold times chosen here, so that
// what each number must be is known from the start.
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatEvent, type EventMark } from '../src/store.ts'
import { TestRepo, waitFor, type LiveHelper } from './test-repo.ts'

interface Line { key: string, label: string, kind: string, time: string, share: number, waiting: string, runs: number, count: number, hasFailed: boolean, isRunning: boolean, note: string | null, children: Line[] }
interface Highlight { title: string, label: string, time: string, grouping: 'node' | 'item', opens: string[] }
interface TimeView { type: 'time', repo: string, id: string, isLive: boolean, work: string, waiting: string, off: string, total: string, highlights: Highlight[], byNode: Line[], byItem: Line[] | null }

const started: LiveHelper[] = []
afterEach(() => {
  for (const helper of started.splice(0)) if (helper.child.exitCode === null) helper.child.kill('SIGKILL')
})

/** When the runs of these tests began; their events are told in minutes after it. */
const begin = Date.parse('2026-12-01T10:00:00Z')
type Told = [minutes: number, who: string, mark: EventMark, text: string]

/** Puts these events in the run's log instead of its own. `who` is `node#n`, `item/node#n`, or `-` for the run itself. */
function tell(repo: TestRepo, run: string, told: Told[], from = begin): void {
  const lines = told.map(([minutes, who, mark, text]) => {
    const [, item = 'run', node, n] = /^(?:(.+)\/)?(?:(.+)#(\d+)|-)$/.exec(who)!
    return formatEvent({ item, ...node !== undefined && { node, n: Number(n) }, mark, text }, new Date(from + minutes * 60_000))
  })
  writeFileSync(join(repo.runHome(run), 'events.log'), lines.join('\n') + '\n')
}

/** Asks the helper for a run's times, as the app does when its Time screen opens. */
async function showTime(repo: TestRepo, run: string): Promise<TimeView> {
  const helper = repo.spawnHelper()
  started.push(helper)
  await helper.waitForMessage('the run list', (m) => m.type === 'runs')
  helper.send({ type: 'show-time', repo: repo.dir, run })
  const view = await helper.waitForMessage('the time view', (m) => m.type === 'time' && m.id === run) as unknown as TimeView
  helper.child.stdin!.end()
  await helper.exited
  return view
}

/** A finished run of a flow with these nodes. */
function finish(nodes: string): TestRepo {
  const repo = new TestRepo()
  repo.writeFlow('t', `run_branch: pf/t\nnodes:\n${nodes}`)
  const r = repo.cli('start', 't')
  assert.equal(r.code, 0, r.stderr + r.stdout)
  return repo
}

/** Lines as `label · time · waiting`, each with its own lines under it. */
type Outline = (string | [string, Outline])[]
const outline = (lines: Line[]): Outline => lines.map((l) => {
  const text = [l.label, l.time, ...l.waiting ? [`+ ${l.waiting}`] : [], ...l.runs > 1 ? [`${l.runs} runs`] : [], ...l.count > 1 ? [`${l.count}×`] : [], ...l.hasFailed ? ['failed'] : []].join(' · ')
  return l.children.length ? [text, outline(l.children)] : text
})

const TWO_NODES = `
  - { id: talk, label: Talk, shell: "true" }
  - { id: write, label: Write, shell: "true" }
`

test('a run\'s work time leaves out waiting for you and not running, and work side by side counts once', { timeout: 60_000 }, async () => {
  const repo = finish(TWO_NODES)
  tell(repo, 't', [
    [0, '-', 'start', 'run t on pf/t from main'],
    [0, 'talk#1', 'start', 'agent session'],
    [10, 'talk#1', 'wait', 'asking · round 1 · Tempo'],
    [10, '-', 'wait', 'run waiting · question · run/talk-1.1'],
    [15, '-', 'start', 'run t resumed on pf/t'],
    [15, 'talk#1', 'start', 'round 1 answered · continuing its session'],
    [25, 'talk#1', 'ok', 'done'],
    [25, 'write#1', 'start', 'agent session'],
    [30, 'write#1', 'stop', 'interrupted'],
    [30, '-', 'stop', 'run stopped · user'],
    [150, '-', 'start', 'run t resumed on pf/t'],
    [150, 'write#2', 'start', 'agent session'],
    [152, 'talk#2', 'start', 'agent session'],
    [154, 'talk#2', 'ok', 'done'],
    [155, 'write#2', 'ok', 'done'],
  ])

  const view = await showTime(repo, 't')

  assert.equal(view.work, '30 min')
  assert.equal(view.waiting, '5 min')
  assert.equal(view.off, '2 h 00 min')
  assert.equal(view.total, '2 h 35 min')
  assert.equal(view.isLive, false)
})

const TWO_PHASES = `
  - { id: talk, phase: Plan, label: Talk, shell: "true" }
  - { id: plumbing, shell: "true" }
  - id: list
    label: Find the work
    shell: echo '[{"id":"a","title":"Sign up"},{"id":"b","title":"Recipes"}]'
  - id: build
    phase: Build
    label: Build the parts
    for_each: "{{list.output}}"
    nodes:
      - { id: implement, label: Write the code, shell: "true" }
      - { id: review, label: Code review, shell: "true" }
      - { id: tidy, shell: "true" }
  - { id: sum_up, phase: Review, label: Sum up, shell: "true" }
`

const PARALLEL_BUILD: Told[] = [
  [0, '-', 'start', 'run t on pf/t from main'],
  [0, 'talk#1', 'start', 'agent session'],
  [8, 'talk#1', 'wait', 'asking · round 1 · Tempo'],
  [11, 'talk#1', 'start', 'round 1 answered · continuing its session'],
  [13, 'talk#1', 'ok', 'done'],
  [13, 'plumbing#1', 'start', 'true'],
  [15, 'plumbing#1', 'ok', 'exit 0'],
  [15, 'build#1', 'start', 'for-each over 2 items'],
  [15, 'a/implement#1', 'start', 'agent session'],
  [15, 'b/implement#1', 'start', 'agent session'],
  [35, 'b/implement#1', 'ok', 'done'],
  [35, 'b/review#1', 'start', 'agent session'],
  [37, 'b/review#1', 'fail', 'found something'],
  [37, 'b/implement#2', 'start', 'agent session'],
  [45, 'a/implement#1', 'ok', 'done'],
  [47, 'b/implement#2', 'ok', 'done'],
  [47, 'b/review#2', 'start', 'agent session'],
  [48, 'b/review#2', 'ok', 'done'],
  [48, 'a/tidy#1', 'start', 'true'],
  [49, 'a/tidy#1', 'ok', 'exit 0'],
  [49, 'build#1', 'ok', '2 items done'],
]

test('the time is broken down by phase, node, item and run, the longest first, with side-by-side work counted once in a phase only', { timeout: 60_000 }, async () => {
  const repo = finish(TWO_PHASES)
  tell(repo, 't', PARALLEL_BUILD)

  const view = await showTime(repo, 't')

  assert.deepEqual(outline(view.byNode), [
    ['Plan · 12 min · + 3 min', ['Talk · 10 min · + 3 min', 'Small steps in between · 2 min']],
    ['Build · 34 min', [
      ['Write the code · 1 h 00 min · 3 runs', ['Sign up · 30 min', ['Recipes · 30 min · 2 runs', ['Run 1 · 20 min', 'Run 2 · 10 min']]]],
      ['Code review · 3 min · 2 runs', [['Recipes · 3 min · 2 runs', ['Run 1 · 2 min · failed', 'Run 2 · 1 min']]]],
      'Small steps in between · 1 min',
    ]],
    'Review · ',
  ])
  assert.deepEqual(view.byNode.map((l) => l.note === null), [true, false, true])
  assert.match(view.byNode[1].note!, /side by side.* 34 min/)
})

test('by item, a phase lists its items with the nodes of each', { timeout: 60_000 }, async () => {
  const repo = finish(TWO_PHASES)
  tell(repo, 't', PARALLEL_BUILD)

  const view = await showTime(repo, 't')

  assert.deepEqual(outline(view.byItem!), [
    ['Plan · 12 min · + 3 min', ['Talk · 10 min · + 3 min', 'Small steps in between · 2 min']],
    ['Build · 34 min', [
      ['Recipes · 33 min', [
        ['Write the code · 30 min · 2 runs', ['Run 1 · 20 min', 'Run 2 · 10 min']],
        ['Code review · 3 min · 2 runs', ['Run 1 · 2 min · failed', 'Run 2 · 1 min']],
      ]],
      ['Sign up · 30 min', ['Write the code · 30 min']],
      'Small steps in between · 1 min',
    ]],
    'Review · ',
  ])
})

const GATE = `
  - { id: check, label: Checks, gate: ci }
gates:
  ci: { checks: [{ id: install, run: "true" }, { id: unit_tests, run: "true" }, { id: lint, run: "true" }] }
`

test('a gate\'s steps are its checks, each with how long it took, and one that failed says so', { timeout: 60_000 }, async () => {
  const repo = finish(GATE)
  tell(repo, 't', [
    [0, '-', 'start', 'run t on pf/t from main'],
    [0, 'check#1', 'start', 'gate ci'],
    [0, 'check#1', 'start', 'check install'],
    [1, 'check#1', 'ok', 'check install · passed · 60 s'],
    [1, 'check#1', 'start', 'check unit_tests'],
    [1, 'check#1', 'start', 'check lint'],
    [4, 'check#1', 'stop', 'check lint · stopped · 180 s'],
    [4, 'check#1', 'fail', 'check unit_tests · failed · ran twice · 181.5 s'],
    [4, 'check#1', 'fail', 'check unit_tests failed'],
  ])

  const view = await showTime(repo, 't')

  assert.deepEqual(outline(view.byNode), [['Checks · 4 min · failed', ['Unit tests · 3 min 02 s · 2× · failed', 'Lint · 3 min', 'Install · 1 min']]])
  assert.match(view.byNode[0].note!, /side by side/)
  assert.equal(view.byItem, null)
})

test('a gate from before its checks were timed has a time, and no steps', { timeout: 60_000 }, async () => {
  const repo = finish(GATE)
  tell(repo, 't', [
    [0, '-', 'start', 'run t on pf/t from main'],
    [0, 'check#1', 'start', 'gate ci'],
    [0, 'check#1', 'skip', 'check lint skipped · no changed file matches src/**'],
    [4, 'check#1', 'ok', 'gate ci passed'],
  ])

  assert.deepEqual(outline((await showTime(repo, 't')).byNode), ['Checks · 4 min'])
})

test('the tester\'s steps are what it got ready and each test path by its title, without waiting for its turn on the Mac', { timeout: 60_000 }, async () => {
  const repo = finish(`
  - { id: test, label: Test the app, when: "false", test: Walk it., start_app: Read it., test_paths: paths.json }
`)
  tell(repo, 't', [
    [0, '-', 'start', 'run t on pf/t from main'],
    [0, 'test#1', 'start', 'tester'],
    [0, 'test#1', 'wait', 'another run is testing on this Mac · waiting until it is done'],
    [7, 'test#1', 'start', 'lane 1 · simulator X · iPhone-17 · iOS-27-3'],
    [7, 'test#1', 'ok', 'time · lane 1 · simulator start · 20 s'],
    [8, 'test#1', 'ok', 'time · lane 2 · simulator start · 20 s'],
    [10, 'test#1', 'ok', 'time · build · 120 s'],
    [10, 'test#1', 'start', 'lane 1 · test path 1 of 2 · Sign in'],
    [10, 'test#1', 'start', 'lane 2 · test path 2 of 2 · Sign out · and in again'],
    [11, 'test#1', 'wait', 'lane 1 · install failed · trying again, 2 of 3 · busy'],
    [12, 'test#1', 'ok', 'time · lane 2 · walk sign-out · 100 s'],
    [12, 'test#1', 'fail', 'lane 2 · test path 2 · Sign out · and in again · mismatch'],
    [13, 'test#1', 'ok', 'time · lane 1 · walk sign-in · 170 s'],
    [13, 'test#1', 'ok', 'lane 1 · test path 1 · Sign in · passed'],
    [13, 'test#1', 'ok', '1 of 2 test paths passed'],
  ])

  const view = await showTime(repo, 't')

  assert.deepEqual(outline(view.byNode), [['Test the app · 6 min', [
    'Waiting for its turn · 7 min', 'Sign in · 2 min 50 s', 'Build the app · 2 min', 'Sign out · and in again · 1 min 40 s · failed', 'Start the simulator · 40 s · 2×',
  ]]])
  assert.equal(view.work, '6 min')
})

test('an AI session\'s steps are the kinds of work its commands were, said to be close and not exact', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const far = `cd /a/folder/${'far/'.repeat(30)}away && npx vitest run`
  repo.scriptClaude({ sessions: [{ tools: [
    { name: 'Read', input: { file_path: 'README.md' } }, { name: 'Bash', input: { command: far } }, { name: 'Write', input: { file_path: 'a.ts' } }, { name: 'Bash', input: { command: 'npm test' } },
  ] }] })
  repo.writeFlow('t', 'run_branch: pf/t\nnodes:\n  - { id: write, label: Write, agent: Write it. }\n')
  assert.equal(repo.cli('start', 't').code, 0)
  tell(repo, 't', [
    [0, '-', 'start', 'run t on pf/t from main'],
    [0, 'write#1', 'start', 'agent session'],
    [3, 'write#1', 'tool', 'Read README.md'],
    [5, 'write#1', 'tool', `Bash ${far.slice(0, 94)}…`],
    [11, 'write#1', 'tool', 'Write a.ts'],
    [15, 'write#1', 'tool', 'Bash npm test'],
    [16, 'write#1', 'ok', 'done'],
  ])

  const view = await showTime(repo, 't')

  // What a call was for lasts until the next one.
  assert.deepEqual(outline(view.byNode), [['Write · 16 min', ['Running tests and checks · 7 min', 'Reading and thinking · 5 min', 'Writing files · 4 min']]])
  assert.match(view.byNode[0].note!, /close, not exact/)
})

const TESTED = `
  - id: list
    phase: Plan
    label: Find the work
    shell: echo '[{"id":"a","title":"Sign up"},{"id":"b","title":"Recipes"}]'
  - id: build
    phase: Build
    label: Build the parts
    for_each: "{{list.output}}"
    nodes:
      - { id: implement, label: Write the code, shell: "true" }
      - { id: check, label: Checks, gate: ci }
      - { id: try, label: Test the part, when: "false", test: Walk it., start_app: Read it., test_paths: paths.json }
  - { id: test, phase: Review, label: Test the app, when: "false", test: Walk it., start_app: Read it., test_paths: paths.json }
gates:
  ci: { checks: [{ id: mutation, run: "true" }] }
`

test('beside the total stand the slowest node, item and step and all of the testing, each with the lines it opens', { timeout: 60_000 }, async () => {
  const repo = finish(TESTED)
  tell(repo, 't', [
    [0, '-', 'start', 'run t on pf/t from main'],
    [1, 'a/implement#1', 'start', 'agent session'],
    [20, 'a/implement#1', 'ok', 'done'],
    [20, 'b/implement#1', 'start', 'agent session'],
    [25, 'b/implement#1', 'ok', 'done'],
    [25, 'b/check#1', 'start', 'gate ci'],
    [25, 'b/check#1', 'fail', 'check mutation · failed · 0 s'],
    [25, 'b/check#1', 'fail', 'check mutation failed'],
    [25, 'b/check#2', 'start', 'gate ci'],
    [25, 'b/check#2', 'start', 'check mutation'],
    [43, 'b/check#2', 'ok', 'check mutation · passed · 1080 s'],
    [43, 'b/check#2', 'ok', 'gate ci passed'],
    [43, 'a/try#1', 'start', 'tester'],
    [46, 'a/try#1', 'ok', '1 of 1 test paths passed'],
    [46, 'test#1', 'start', 'tester'],
    [50, 'test#1', 'ok', '3 of 3 test paths passed'],
  ])

  const view = await showTime(repo, 't')

  assert.deepEqual(view.highlights.map((h) => [h.title, h.label, h.time, h.grouping]), [
    ['Slowest node', 'Write the code', '24 min', 'node'],
    ['Longest item', 'Recipes', '23 min', 'item'],
    ['Longest single step', 'Mutation, in Recipes', '18 min', 'item'],
    ['Testing in the app', 'Build and Review', '7 min', 'node'],
  ])
  // Every line a highlight opens is one of its list, from the phase down to the line it is about.
  const labels = (lines: Line[], opens: string[]): string[] => lines.flatMap((l) => [...opens.includes(l.key) ? [l.label] : [], ...labels(l.children, opens)])
  assert.deepEqual(view.highlights.map((h) => labels(h.grouping === 'item' ? view.byItem! : view.byNode, h.opens)), [
    ['Build', 'Write the code'], ['Build', 'Recipes'], ['Build', 'Recipes', 'Checks', 'Run 2'], ['Build', 'Test the part', 'Review', 'Test the app'],
  ])
})

test('a run without items, checks or testing shows only what it has, and a flow without phases starts with its nodes', { timeout: 60_000 }, async () => {
  const repo = finish(TWO_NODES)
  tell(repo, 't', [
    [0, '-', 'start', 'run t on pf/t from main'],
    [0, 'talk#1', 'start', 'true'],
    [2, 'talk#1', 'ok', 'exit 0'],
    [2, 'write#1', 'start', 'true'],
    [6, 'write#1', 'ok', 'exit 0'],
  ])

  const view = await showTime(repo, 't')

  assert.deepEqual(outline(view.byNode), ['Write · 4 min', 'Talk · 2 min'])
  assert.deepEqual(view.byNode.map((l) => l.share), [1, 0.5])
  assert.deepEqual(view.highlights.map((h) => [h.title, h.label, h.time]), [['Slowest node', 'Write', '4 min']])
})

test('while a run works its times go on until now, and the check it is at shows', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('t', `
run_branch: pf/t
nodes:
  - { id: check, label: Checks, gate: ci }
gates:
  ci: { checks: [{ id: install, run: "true" }, { id: hang, run: 'touch "$HOME/ready"; sleep 300' }] }
`)
  const live = repo.spawnCli('start', 't')
  try {
    await waitFor('the check to hang', () => existsSync(join(repo.home, 'ready')))
    tell(repo, 't', [
      [0, '-', 'start', 'run t on pf/t from main'],
      [0, 'check#1', 'start', 'gate ci'],
      [0, 'check#1', 'start', 'check install'],
      [10, 'check#1', 'ok', 'check install · passed · 600 s'],
      [10, 'check#1', 'start', 'check hang'],
    ], Date.now() - 30 * 60_000)

    const view = await showTime(repo, 't')

    assert.equal(view.isLive, true)
    assert.equal(view.work, '30 min')
    assert.deepEqual(outline(view.byNode), [['Checks · 30 min', ['Hang · 20 min', 'Install · 10 min']]])
    assert.deepEqual([view.byNode[0].isRunning, view.byNode[0].children.map((l) => l.isRunning)], [true, [true, false]])
  } finally {
    live.child.kill('SIGINT')
    await live.done
  }
})

test('a run stopped or waiting for you is not at work: the time since goes to where it belongs', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('t', 'run_branch: pf/t\nnodes:\n  - { id: write, label: Write, shell: "true" }\n  - { id: pick, label: Pick one, ask: { question: Which one? } }\n')
  assert.equal(repo.cli('start', 't').code, 4)
  tell(repo, 't', [
    [0, '-', 'start', 'run t on pf/t from main'],
    [0, 'write#1', 'start', 'true'],
    [10, 'write#1', 'ok', 'exit 0'],
    [10, 'pick#1', 'wait', 'asking · Which one?'],
    [10, '-', 'wait', 'run waiting · question · run/pick-1'],
  ], Date.now() - 30 * 60_000)

  const view = await showTime(repo, 't')

  assert.deepEqual([view.work, view.waiting, view.off, view.total], ['10 min', '20 min', '0 s', '30 min'])
  assert.deepEqual(outline(view.byNode), ['Write · 10 min', 'Pick one ·  · + 20 min'])
  assert.equal(view.byNode[1].isRunning, false)
})
