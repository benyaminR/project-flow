// The `ask` node: a flow stops to ask the user something, and goes on once the answer is in the run home.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { RunState } from '../src/store.ts'
import { TestRepo, waitFor } from './test-repo.ts'

/** Answers a question as the helper does: a file in the run home, under the question's id. */
function answer(repo: TestRepo, runId: string, questionId: string, body: unknown): void {
  const path = join(repo.runHome(runId), 'answers', `${questionId}.json`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(body))
}

const readState = (repo: TestRepo, runId: string): RunState => JSON.parse(repo.runFile(runId, 'state.json'))

test('a top-level question makes the run wait with the reason question, and its answer is the node\'s output', () => {
  const repo = new TestRepo()
  repo.write('plan.md', '# the plan\n')
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'plan')
  repo.writeFlow('asks', `
run_branch: pf/asks
nodes:
  - id: database
    label: Pick a database
    ask:
      question: Which database?
      options:
        - label: SQLite
          explanation: One file.
        - label: Postgres
          explanation: A server.
      show: [plan.md]
  - id: after
    shell: "printf '%s' '{{database.output}}' > answer.txt"
`)

  const first = repo.cli('start', 'asks')

  assert.equal(first.code, 4, first.stderr + first.stdout)
  assert.match(first.stdout, /waiting · question {2}asks · a question is open/)
  assert.match(first.stdout, /\? run\/database-1 · Pick a database/)
  const waiting = readState(repo, 'asks')
  assert.equal(waiting.status, 'waiting')
  assert.equal(waiting.reason, 'question')
  assert.equal(waiting.nodes.database.status, 'asking')
  assert.equal(waiting.nodes.after.status, 'pending')
  const asked = JSON.parse(repo.runFile('asks', 'questions/run/database-1.json'))
  assert.equal(asked.id, 'run/database-1')
  assert.equal(asked.isApproval, false)
  assert.deepEqual(asked.questions, [{
    title: 'Pick a database',
    question: 'Which database?',
    options: [{ label: 'SQLite', explanation: 'One file.' }, { label: 'Postgres', explanation: 'A server.' }],
    attachments: [join(waiting.worktree, 'plan.md')],
  }])

  answer(repo, 'asks', 'run/database-1', { answers: ['Postgres, but only for production'] })
  const resumed = repo.cli('resume', 'asks')

  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout)
  const done = readState(repo, 'asks')
  assert.equal(done.status, 'finished')
  assert.equal(done.nodes.database.output, 'Postgres, but only for production')
  assert.equal(repo.git('show', 'pf/asks:answer.txt'), 'Postgres, but only for production')
})

/** The session a call continued, or null for a new session. */
const continued = (argv: string[]): string | null => argv.includes('--resume') ? argv[argv.indexOf('--resume') + 1] : null

const APPROVAL = `
run_branch: pf/approve
nodes:
  - id: write_spec
    agent: Write the plan to plan.md.
  - id: approve_plan
    ask:
      question: Build this plan?
      show: [plan.md]
    retry_from: write_spec
  - id: build
    shell: "printf '%s' '{{approve_plan.output}}' > approved.txt"
`

test('an approval\'s No sends the comment to the retry_from agent\'s own session, costs no budget, and asks again; Yes goes on', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ writes: { 'plan.md': 'one big issue\n' } }, { writes: { 'plan.md': 'two issues\n' } }] })
  repo.writeFlow('approve', APPROVAL)

  assert.equal(repo.cli('start', 'approve').code, 4)
  const asked = JSON.parse(repo.runFile('approve', 'questions/run/approve_plan-1.json'))
  assert.equal(asked.isApproval, true)
  assert.deepEqual(asked.questions[0].options.map((o: { label: string }) => o.label), ['Yes', 'No'])

  answer(repo, 'approve', 'run/approve_plan-1', { answers: ['No'], comment: 'Split it in two.' })
  const afterNo = repo.cli('resume', 'approve')

  assert.equal(afterNo.code, 4, afterNo.stderr + afterNo.stdout)
  const [first, second] = repo.claudeSessions()
  assert.equal(continued(first.argv), null)
  assert.equal(continued(second.argv), 'fake-0')
  assert.match(second.prompt, /Split it in two\./)
  assert.match(second.prompt, /Build this plan\?/)
  assert.match(second.prompt, /all of the work/)
  const waiting = readState(repo, 'approve')
  assert.equal(waiting.reason, 'question')
  assert.equal(waiting.nodes.write_spec.runs, 2)
  assert.equal(waiting.nodes.write_spec.runs - (waiting.nodes.write_spec.unchargedRuns ?? 0), 1, 'the run after a No is not charged')
  assert.equal(waiting.nodes.build.status, 'pending')
  assert.equal(repo.runFileExists('approve', 'questions/run/approve_plan-2.json'), true)

  answer(repo, 'approve', 'run/approve_plan-2', { answers: ['Yes'] })
  const afterYes = repo.cli('resume', 'approve')

  assert.equal(afterYes.code, 0, afterYes.stderr + afterYes.stdout)
  assert.equal(repo.claudeSessions().length, 2)
  assert.equal(repo.git('show', 'pf/approve:plan.md'), 'two issues')
  assert.equal(repo.git('show', 'pf/approve:approved.txt'), 'Yes')
})

test('an approval sent back to an agent whose session is gone starts a fresh one with the earlier questions and answers', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ writes: { 'plan.md': 'one big issue\n' } }, { isSessionLost: true }, { writes: { 'plan.md': 'two issues\n' } }] })
  repo.writeFlow('approve', APPROVAL)
  assert.equal(repo.cli('start', 'approve').code, 4)

  answer(repo, 'approve', 'run/approve_plan-1', { answers: ['No'], comment: 'Split it in two.' })
  const r = repo.cli('resume', 'approve')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const [, lost, fresh] = repo.claudeSessions()
  assert.equal(continued(lost.argv), 'fake-0')
  assert.equal(continued(fresh.argv), null)
  assert.match(fresh.prompt, /Write the plan to plan\.md\./)
  assert.match(fresh.prompt, /Build this plan\?/)
  assert.match(fresh.prompt, /Split it in two\./)
  assert.equal(readState(repo, 'approve').nodes.write_spec.status, 'done')
})

const ITEMS = `
run_branch: pf/items
nodes:
  - id: discover
    shell: echo '[{"id":"a","asks":true},{"id":"b","asks":false,"depends_on":["a"]},{"id":"c","asks":false}]'
  - id: build
    for_each: "{{discover.output}}"
    concurrency: 1
    nodes:
      - id: choose
        when: "{{item.asks}}"
        ask:
          question: How should {{item.id}} look?
      - id: work
        shell: "echo {{item.id}} > {{item.id}}.txt"
      - id: merge
        merge: {}
`

test('an asking item gives up its place: what doesn\'t need the answer goes on, what depends on it waits, and then the run waits', () => {
  const repo = new TestRepo()
  repo.writeFlow('items', ITEMS)

  const r = repo.cli('start', 'items')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = readState(repo, 'items')
  assert.equal(state.status, 'waiting')
  assert.equal(state.reason, 'question')
  const items = state.nodes.build.items!
  assert.equal(items.a.nodes.choose.status, 'asking')
  assert.equal(items.c.status, 'done')
  assert.equal(items.b.status, 'pending')
  assert.equal(items.b.reason, undefined)
  assert.deepEqual(JSON.parse(repo.runFile('items', 'questions/a/choose-1.json')).questions[0].question, 'How should a look?')

  answer(repo, 'items', 'a/choose-1', { answers: ['Round'] })
  const resumed = repo.cli('resume', 'items')

  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout)
  const done = readState(repo, 'items')
  assert.deepEqual(Object.values(done.nodes.build.items!).map((i) => i.status), ['done', 'done', 'done'])
  assert.equal(done.nodes.build.items!.a.nodes.choose.output, 'Round')
  for (const id of ['a', 'b', 'c']) assert.equal(repo.git('show', `pf/items:${id}.txt`), id)
})

test('a live run picks up an answer from the run home while other work still goes on, and never waits', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('items', ITEMS.replace('"echo {{item.id}} > {{item.id}}.txt"', '"while [ {{item.id}} = c ] && [ ! -f \\"$HOME/go\\" ]; do sleep 0.05; done; echo {{item.id}} > {{item.id}}.txt"'))

  const live = repo.spawnCli('start', 'items')
  await waitFor('the question', () => repo.runFileExists('items', 'questions/a/choose-1.json'))
  answer(repo, 'items', 'a/choose-1', { answers: ['Round'] })
  await waitFor('the answer to be picked up', () => readState(repo, 'items').nodes.build.items!.a.nodes.choose.status === 'done')
  writeFileSync(join(repo.home, 'go'), '')
  const r = await live.done

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.doesNotMatch(repo.runFile('items', 'events.log'), /run waiting/)
  assert.equal(readState(repo, 'items').nodes.build.items!.a.nodes.choose.output, 'Round')
})

test('an asking item keeps the lock it holds: the items behind it wait without being quarantined, and it goes first on resume', () => {
  const repo = new TestRepo()
  repo.writeFlow('items', `
run_branch: pf/items
nodes:
  - id: discover
    shell: echo '[{"id":"a","asks":true},{"id":"c","asks":false}]'
  - id: build
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: work
        shell: "echo {{item.id}} > {{item.id}}.txt"
      - id: land
        lock: run-branch
        nodes:
          - id: choose
            when: "{{item.asks}}"
            ask:
              question: Land {{item.id}}?
          - id: merge
            merge: {}
`)

  const r = repo.cli('start', 'items')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = readState(repo, 'items')
  assert.equal(state.reason, 'question')
  assert.equal(state.locks?.['run-branch'], 'a')
  assert.equal(state.nodes.build.items!.a.heldLock, 'run-branch')
  assert.equal(state.nodes.build.items!.c.status, 'pending')
  assert.equal(state.nodes.build.items!.c.nodes.merge.status, 'pending')

  answer(repo, 'items', 'a/choose-1', { answers: ['Yes'] })
  const resumed = repo.cli('resume', 'items')

  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout)
  const merges = repo.runFile('items', 'events.log').split('\n').filter((line) => /merge#1 +ok/.test(line)).map((line) => line.split(/\s+/)[1])
  assert.deepEqual(merges, ['a', 'c'])
})

test('an ask shows the list of questions an earlier agent wrote, and its output is each title with its answer', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{
    writes: { 'docs/naming.md': '# names\n' },
    text: '<questions>\n[{"title":"Names","question":"Rename it?","attachments":["docs/naming.md"]},{"title":"Colours","question":"Which ones?","options":[{"label":"Red","explanation":"Warm."},{"label":"Blue","explanation":"Cool."}],"pick_several":true}]\n</questions>',
  }] })
  repo.writeFlow('gaps', `
run_branch: pf/gaps
nodes:
  - id: gaps
    agent: Write the gaps as questions.
    writes_questions: true
  - id: decide
    ask: "{{gaps.output}}"
`)

  assert.equal(repo.cli('start', 'gaps').code, 4)
  const state = readState(repo, 'gaps')
  const asked = JSON.parse(repo.runFile('gaps', 'questions/run/decide-1.json'))
  assert.deepEqual(asked.questions.map((q: { title: string }) => q.title), ['Names', 'Colours'])
  assert.deepEqual(asked.questions[0].attachments, [join(state.worktree, 'docs/naming.md')])

  answer(repo, 'gaps', 'run/decide-1', { answers: ['Leave it as it is', ['Red', 'Blue']] })
  const r = repo.cli('resume', 'gaps')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(JSON.parse(readState(repo, 'gaps').nodes.decide.output!), [
    { title: 'Names', answer: 'Leave it as it is' },
    { title: 'Colours', answer: ['Red', 'Blue'] },
  ])
})

test('a dry run prints each question, never waits, takes a stub as the answer and an approval as approved', () => {
  const repo = new TestRepo()
  repo.writeFlow('approve', APPROVAL)

  const r = repo.cli('start', 'approve', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /approve_plan .*Build this plan\?/)
  assert.match(r.stdout, /approve_plan .*approved/)
  assert.match(r.stdout, /build .*printf '%s' '<dry run: approve_plan\.output>'/)
  assert.equal(repo.claudeSessions().length, 0)
})
