// The `ask` node: a flow stops to ask the user something, and goes on once the answer is in the run home.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  repo.writeFlow('items', ITEMS.replace('concurrency: 1', 'concurrency: 2').replace('"echo {{item.id}} > {{item.id}}.txt"', '"while [ {{item.id}} = c ] && [ ! -f \\"$HOME/go\\" ]; do sleep 0.05; done; echo {{item.id}} > {{item.id}}.txt"'))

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

const GAPS_FLOW = `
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

test('an ask of gaps shows each gap with the recommended option first and "Leave it as it is" always there, as the last option', () => {
  const repo = new TestRepo()
  const left = { ...GAP, title: 'Names are hard to change', options: [...GAP.options, { label: 'Leave it as it is', explanation: 'Nothing changes.', needs_no_work: true }] }
  repo.scriptClaude({ sessions: [{ text: `<questions>\n${JSON.stringify([GAP, left])}\n</questions>` }] })
  repo.writeFlow('gaps', GAPS_FLOW)

  assert.equal(repo.cli('start', 'gaps').code, 4)

  const asked = JSON.parse(repo.runFile('gaps', 'questions/run/decide-1.json'))
  assert.equal(asked.kind, 'gaps')
  const labels = asked.questions.map((q: { options: { label: string }[] }) => q.options.map((o) => o.label))
  assert.deepEqual(labels, [
    ['Stop Claude after a crash', 'Only warn me', 'Leave it as it is'],
    ['Stop Claude after a crash', 'Only warn me', 'Leave it as it is'],
  ])
  assert.equal(asked.questions[0].options[2].needs_no_work, true)
  assert.deepEqual(asked.questions[0].diagram, GAP.diagram)
  assert.equal(asked.questions[0].explain_more, GAP.explain_more)
})

test('a skipped gap has no decision: its answer is null, and the run goes on with the decisions there are', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: `<questions>\n${JSON.stringify([GAP, { ...GAP, title: 'Names are hard to change' }])}\n</questions>` }] })
  repo.writeFlow('gaps', GAPS_FLOW)
  assert.equal(repo.cli('start', 'gaps').code, 4)

  answer(repo, 'gaps', 'run/decide-1', { answers: [null, 'Leave it as it is'] })
  const r = repo.cli('resume', 'gaps')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(JSON.parse(readState(repo, 'gaps').nodes.decide.output!), [
    { title: 'A crash leaves Claude running', answer: null },
    { title: 'Names are hard to change', answer: 'Leave it as it is' },
  ])
})

test('a question that can\'t be skipped can\'t be answered with null', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: `<questions>\n${JSON.stringify([{ ...GAP, can_skip: false }])}\n</questions>` }] })
  repo.writeFlow('gaps', GAPS_FLOW)
  assert.equal(repo.cli('start', 'gaps').code, 4)

  answer(repo, 'gaps', 'run/decide-1', { answers: [null] })
  const r = repo.cli('resume', 'gaps')

  assert.notEqual(r.code, 0)
  assert.equal(readState(repo, 'gaps').nodes.decide.status, 'failed')
  assert.match(repo.runFile('gaps', 'events.log'), /answer unreadable · .*question 1 can't be skipped/)
})

test('a dry run prints each gap of a list it can read, and never waits', () => {
  const repo = new TestRepo()
  repo.write('gaps.json', JSON.stringify([GAP, { ...GAP, title: 'Names are hard to change', question: 'Rename them now?' }]))
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'gaps')
  repo.writeFlow('gaps', `
run_branch: pf/gaps
nodes:
  - id: check_findings
    shell: cat gaps.json
    dry_run: run
  - id: decide
    kind: gaps
    ask: "{{check_findings.output}}"
`)

  const r = repo.cli('start', 'gaps', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /A crash leaves Claude running: \*\*Today:\*\* Claude keeps working after a crash\./)
  assert.match(r.stdout, /Names are hard to change: Rename them now\?/)
})

const CHECKLIST_FLOW = GAPS_FLOW.replace('kind: gaps', 'kind: gaps\n    pr_checklist: true')

/** The run's pull request as the PR script writes it, with a line the developer added by hand. */
const PR_BODY = [
  '## To do',
  '',
  '- [ ] **1. A crash leaves Claude running.** Claude keeps working after a crash.',
  '- [ ] **2. Names are hard to change.** Claude keeps working after a crash.',
  '',
  'A line the developer added by hand.',
].join('\n')

test('an ask that keeps the PR checklist writes each decision to the run branch\'s PR once the answer is in the run home', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: `<questions>\n${JSON.stringify([GAP, { ...GAP, title: 'Names are hard to change' }])}\n</questions>` }] })
  repo.writeFlow('gaps', CHECKLIST_FLOW)
  repo.openPr(PR_BODY)
  assert.equal(repo.cli('start', 'gaps').code, 4)

  answer(repo, 'gaps', 'run/decide-1', { answers: [null, 'Leave it as it is'] })
  const r = repo.cli('resume', 'gaps')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.prBody(), PR_BODY.replace(
    '- [ ] **2. Names are hard to change.** Claude keeps working after a crash.',
    '- [x] **2. Names are hard to change.** Claude keeps working after a crash.\n  **Decision:** Leave it as it is',
  ))
  assert.ok(repo.ghCalls().every((call) => call.startsWith('pr view pf/gaps') || call.startsWith('pr edit pf/gaps')), repo.ghCalls().join('\n'))
})

test('the PR checklist is never read back: a gap ticked by hand on GitHub has no decision, and its box is unticked again', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: `<questions>\n${JSON.stringify([GAP, { ...GAP, title: 'Names are hard to change' }])}\n</questions>` }] })
  repo.writeFlow('gaps', CHECKLIST_FLOW)
  repo.openPr(PR_BODY)
  assert.equal(repo.cli('start', 'gaps').code, 4)
  repo.openPr(PR_BODY.replace(
    '- [ ] **1. A crash leaves Claude running.** Claude keeps working after a crash.',
    '- [x] **1. A crash leaves Claude running.** Claude keeps working after a crash.\n  **Decision:** Only warn me',
  ))

  answer(repo, 'gaps', 'run/decide-1', { answers: [null, 'Leave it as it is'] })
  const r = repo.cli('resume', 'gaps')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(JSON.parse(readState(repo, 'gaps').nodes.decide.output!), [
    { title: 'A crash leaves Claude running', answer: null },
    { title: 'Names are hard to change', answer: 'Leave it as it is' },
  ])
  assert.equal(repo.prBody(), PR_BODY.replace(
    '- [ ] **2. Names are hard to change.** Claude keeps working after a crash.',
    '- [x] **2. Names are hard to change.** Claude keeps working after a crash.\n  **Decision:** Leave it as it is',
  ))
})

test('a dry run of an ask that keeps the PR checklist never touches a PR', () => {
  const repo = new TestRepo()
  repo.write('gaps.json', JSON.stringify([GAP]))
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'gaps')
  repo.writeFlow('gaps', `
run_branch: pf/gaps
nodes:
  - id: check_findings
    shell: cat gaps.json
    dry_run: run
  - id: decide
    kind: gaps
    pr_checklist: true
    ask: "{{check_findings.output}}"
`)
  repo.openPr(PR_BODY)

  const r = repo.cli('start', 'gaps', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /ask: \*\*Today:\*\* Claude keeps working after a crash\. · stub answer/)
  assert.deepEqual(repo.ghCalls(), [])
  assert.equal(repo.prBody(), PR_BODY)
})

const PLAN_APPROVAL = `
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
  - id: build
    shell: "printf '%s' '{{approve_plan.output}}' > approved.txt"
`

test('a plan approval shows the plan the agent wrote, offers to start now or later, and a later start goes on with the output later', () => {
  const repo = new TestRepo()
  repo.writeFlow('plan', PLAN_APPROVAL)
  const plan = {
    summary: 'You can export your orders as a CSV file.',
    issues: [
      { id: '12', number: 12, title: 'Orders table', body: 'An existing issue.', depends_on: [] },
      { id: 'export', title: 'Export button', body: 'A new issue.', depends_on: ['12'] },
    ],
    no_test_paths: 'This plan changes no screen.',
  }
  repo.scriptClaude({ sessions: [{ run: `node -e "require('fs').writeFileSync(process.env.PLAN, process.argv[1])" '${JSON.stringify(plan)}'` }] })

  assert.equal(repo.cliWithEnv({ PLAN: join(repo.runHome('plan'), 'plan.json') }, 'start', 'plan').code, 4)
  const asked = JSON.parse(repo.runFile('plan', 'questions/run/approve_plan-1.json'))

  assert.equal(asked.kind, 'plan')
  assert.equal(asked.isApproval, true)
  assert.deepEqual(asked.questions[0].options.map((o: { label: string }) => o.label), ['Yes', 'Later', 'No'])
  assert.deepEqual(asked.questions[0].plan, plan)

  answer(repo, 'plan', 'run/approve_plan-1', { answers: ['Later'] })
  const resumed = repo.cli('resume', 'plan')

  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout)
  assert.equal(repo.git('show', 'pf/plan:approved.txt'), 'later')
  assert.equal(repo.claudeSessions().length, 1)
})

/** A plan with its test paths and the test setup the AI wrote the first time something is to be tested. */
const PLAN_WITH_PATHS = {
  summary: 'You can export your orders as a CSV file.',
  issues: [{ id: 'export', title: 'Export button', body: 'A new issue.', depends_on: [] }],
  test_paths: [
    {
      id: 'export-orders', title: 'Export your orders', needs: 'Signed in as the test customer, with two orders.',
      steps: [{ do: 'Open Orders', see: 'Your two orders' }, { do: 'Tap Export', see: 'A CSV file with two rows' }],
    },
    {
      id: 'export-offline', title: 'Export without a connection', needs: 'Signed in, and the backend stopped.',
      steps: [{ do: 'Tap Export', see: 'A message that the export needs a connection' }], missing: ['A way to stop the backend'],
    },
  ],
  test_setup: {
    file: '.project-flow/test-setup.md',
    text: '# Test setup\n\nBackend: `npm run dev` in `server/`, on http://localhost:8080.\nApp: the `Shop` scheme.\nLogin: test@example.com / test1234.\nTest data: `npm run seed`.\nCopy: `.env`.\n',
  },
}

const writePlanSession = (plan: unknown): { run: string } => ({ run: `node -e "require('fs').writeFileSync(process.env.PLAN, process.argv[1])" '${JSON.stringify(plan)}'` })

test('test paths changed, added or removed on the plan screen are approved with the plan, also when a test path needs something that is missing', () => {
  const repo = new TestRepo()
  repo.writeFlow('plan', PLAN_APPROVAL)
  repo.scriptClaude({ sessions: [writePlanSession(PLAN_WITH_PATHS)] })
  const planFile = join(repo.runHome('plan'), 'plan.json')
  assert.equal(repo.cliWithEnv({ PLAN: planFile }, 'start', 'plan').code, 4)
  const asked = JSON.parse(repo.runFile('plan', 'questions/run/approve_plan-1.json'))
  assert.deepEqual(asked.questions[0].plan.test_paths, PLAN_WITH_PATHS.test_paths)
  assert.deepEqual(asked.questions[0].plan.test_setup, PLAN_WITH_PATHS.test_setup)

  const edited = [
    { ...PLAN_WITH_PATHS.test_paths[1], steps: [{ do: 'Tap Export', see: 'A message: "Export needs a connection"' }] },
    { id: 'share', title: 'Share the export', needs: 'Signed in, with one order.', steps: [{ do: 'Tap Export, then Share', see: 'The share sheet with the CSV file' }] },
  ]
  answer(repo, 'plan', 'run/approve_plan-1', { answers: ['Yes'], test_paths: edited })
  const r = repo.cli('resume', 'plan')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const approved = JSON.parse(readFileSync(planFile, 'utf8'))
  assert.deepEqual(approved.test_paths, edited)
  assert.deepEqual(approved.issues, PLAN_WITH_PATHS.issues)
  assert.deepEqual(approved.test_setup, PLAN_WITH_PATHS.test_setup)
})

test('a plan without test paths says why, and one that doesn\'t say why is not shown', () => {
  const said = new TestRepo()
  said.writeFlow('plan', PLAN_APPROVAL)
  const noScreen = { ...PLAN_WITH_PATHS, test_paths: [], no_test_paths: 'This plan changes no screen.', test_setup: undefined }
  said.scriptClaude({ sessions: [writePlanSession(noScreen)] })
  assert.equal(said.cliWithEnv({ PLAN: join(said.runHome('plan'), 'plan.json') }, 'start', 'plan').code, 4)
  const asked = JSON.parse(said.runFile('plan', 'questions/run/approve_plan-1.json'))
  assert.deepEqual(asked.questions[0].plan.test_paths, [])
  assert.equal(asked.questions[0].plan.no_test_paths, 'This plan changes no screen.')

  const silent = new TestRepo()
  silent.writeFlow('plan', PLAN_APPROVAL)
  silent.scriptClaude({ sessions: [writePlanSession({ ...noScreen, no_test_paths: undefined })] })
  const r = silent.cliWithEnv({ PLAN: join(silent.runHome('plan'), 'plan.json') }, 'start', 'plan')
  assert.notEqual(r.code, 0)
  assert.equal(silent.runFileExists('plan', 'questions/run/approve_plan-1.json'), false)
  assert.match(silent.runFile('plan', 'events.log'), /a plan without test paths says why, in "no_test_paths"/)

  const left = new TestRepo()
  left.writeFlow('plan', PLAN_APPROVAL)
  left.scriptClaude({ sessions: [writePlanSession({ ...noScreen, test_paths: undefined, no_test_paths: undefined })] })
  assert.notEqual(left.cliWithEnv({ PLAN: join(left.runHome('plan'), 'plan.json') }, 'start', 'plan').code, 0)
  assert.match(left.runFile('plan', 'events.log'), /a plan without test paths says why, in "no_test_paths"/)
})

test('a plan whose test setup names a backend that is not on the Mac is not shown', () => {
  const repo = new TestRepo()
  repo.writeFlow('plan', PLAN_APPROVAL)
  const remote = { ...PLAN_WITH_PATHS, test_setup: { ...PLAN_WITH_PATHS.test_setup, text: 'Backend: https://api.shop.example.com\nLogin: test@example.com / test1234.\n' } }
  repo.scriptClaude({ sessions: [writePlanSession(remote)] })

  const r = repo.cliWithEnv({ PLAN: join(repo.runHome('plan'), 'plan.json') }, 'start', 'plan')

  assert.notEqual(r.code, 0)
  assert.equal(repo.runFileExists('plan', 'questions/run/approve_plan-1.json'), false)
  assert.match(repo.runFile('plan', 'events.log'), /the test setup names a backend that is not on this Mac: https:\/\/api\.shop\.example\.com/)

  const lookalike = new TestRepo()
  lookalike.writeFlow('plan', PLAN_APPROVAL)
  lookalike.scriptClaude({ sessions: [writePlanSession({ ...remote, test_setup: { ...remote.test_setup, text: 'Backend: http://127.shop.example.com:8080\n' } })] })
  assert.notEqual(lookalike.cliWithEnv({ PLAN: join(lookalike.runHome('plan'), 'plan.json') }, 'start', 'plan').code, 0)
  assert.match(lookalike.runFile('plan', 'events.log'), /not on this Mac: http:\/\/127\.shop\.example\.com:8080/)
})

test('a plan with a test path walked with an issue it doesn\'t have, or with a mic file or microphone it can\'t read, is not shown', () => {
  const readRefusal = (change: Record<string, unknown>): string => {
    const repo = new TestRepo()
    repo.writeFlow('plan', PLAN_APPROVAL)
    repo.scriptClaude({ sessions: [writePlanSession({ ...PLAN_WITH_PATHS, test_paths: [{ ...PLAN_WITH_PATHS.test_paths[0], ...change }] })] })
    repo.cliWithEnv({ PLAN: join(repo.runHome('plan'), 'plan.json') }, 'start', 'plan')
    return repo.runFileExists('plan', 'questions/run/approve_plan-1.json') ? 'shown' : repo.runFile('plan', 'events.log')
  }

  assert.equal(readRefusal({ issue: 'export', mic_file: 'sounds/e4.wav', microphone: 'allowed' }), 'shown')
  assert.equal(readRefusal({ issue: null }), 'shown')
  assert.match(readRefusal({ issue: 'import' }), /the test path "export-orders" is walked with issue "import", which is not in the plan/)
  assert.match(readRefusal({ mic_file: '../e4.wav' }), /"mic_file" must be a sound file inside the repo/)
  assert.match(readRefusal({ microphone: 'yes' }), /"microphone" must be "allowed" or "refused"/)
})

test('a plan shows its design, kept in the run home, with each changed screen; a design kept in the repo is not shown', () => {
  const repo = new TestRepo()
  repo.writeFlow('plan', PLAN_APPROVAL)
  const designs = join(repo.runHome('plan'), 'designs')
  const design = {
    screens: [
      { id: 'orders', title: 'Orders', file: join(designs, 'round-1', 'b', 'orders.html'), from: 'picked' },
      { id: 'receipt', title: 'Receipt', file: null, from: 'agents' },
    ],
  }
  const plan = { ...PLAN_WITH_PATHS, test_setup: undefined, screens: [{ id: 'orders', title: 'Orders' }, { id: 'receipt', title: 'Receipt' }], design }
  repo.scriptClaude({ sessions: [{ run: `mkdir -p ${designs}/round-1/b && echo '<html></html>' > ${designs}/round-1/b/orders.html && ${writePlanSession(plan).run}` }] })

  assert.equal(repo.cliWithEnv({ PLAN: join(repo.runHome('plan'), 'plan.json') }, 'start', 'plan').code, 4)

  const asked = JSON.parse(repo.runFile('plan', 'questions/run/approve_plan-1.json'))
  assert.deepEqual(asked.questions[0].plan.design, design)

  const inRepo = new TestRepo()
  inRepo.writeFlow('plan', PLAN_APPROVAL)
  const kept = { ...plan, design: { screens: [{ id: 'orders', title: 'Orders', file: 'designs/orders.html', from: 'attached' }] } }
  inRepo.scriptClaude({ sessions: [{ run: `mkdir -p designs && echo '<html></html>' > designs/orders.html && ${writePlanSession(kept).run}` }] })
  const r = inRepo.cliWithEnv({ PLAN: join(inRepo.runHome('plan'), 'plan.json') }, 'start', 'plan')
  assert.notEqual(r.code, 0)
  assert.equal(inRepo.runFileExists('plan', 'questions/run/approve_plan-1.json'), false)
  assert.match(inRepo.runFile('plan', 'events.log'), /the design of Orders is not kept in the run home: designs\/orders\.html/)
})
