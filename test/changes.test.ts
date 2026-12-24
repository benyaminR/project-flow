// The changes: after "Make these changes", one session makes every decision that needs work, one gate
// checks it, and the merge approval (kind changes) shows the result, where it can be sent back in your own words.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { RunState } from '../src/store.ts'
import { TestRepo } from './test-repo.ts'

/** Answers a question as the helper does: a file in the run home, under the question's id. */
function answer(repo: TestRepo, runId: string, questionId: string, body: unknown): void {
  const path = join(repo.runHome(runId), 'answers', `${questionId}.json`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(body))
}

const readState = (repo: TestRepo, runId: string): RunState => JSON.parse(repo.runFile(runId, 'state.json'))

/** Gaps as the checking session writes them, in the question format. */
const CRASH = {
  title: 'A crash leaves Claude running',
  question: '**Today:** Claude keeps working after a crash.',
  can_skip: true,
  diagram: ['project-flow crashes', 'Claude keeps working'],
  options: [
    { label: 'Stop Claude after a crash', explanation: 'Leftovers are stopped first.', diagram: ['You open the run', 'Claude is stopped'] },
    { label: 'Only warn me', explanation: 'You stop it yourself.', diagram: ['A warning', 'You stop Claude'] },
  ],
  recommended: 'Stop Claude after a crash',
  why: 'Nothing keeps running behind your back.',
}
const NAMES_GAP = { ...CRASH, title: 'Names are hard to change', question: '**Today:** the JSON field is order_no.', diagram: ['order_no ships'] }
const DOCS_GAP = { ...CRASH, title: 'The docs are out of date', question: '**Today:** the README names the old command.', diagram: ['README says run'] }

const CHANGES_FLOW = `
run_branch: pf/changes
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
    label: Changes
    agent: "Make these changes: {{decide.work}}"
    when: "{{decide.needs_work}}"
    max_runs: 3
  - id: changes_gate
    gate: full
    when: "{{decide.needs_work}}"
    retry_from: changes
  - id: merge_approval
    label: Merge approval
    kind: changes
    gaps: decide
    ask:
      question: Merge these changes?
    retry_from: changes
`

const GAPS_TURN = { text: `<questions>\n${JSON.stringify([CRASH, NAMES_GAP, DOCS_GAP])}\n</questions>` }

test('one session gets every decision that needs work and none that doesn\'t, then the gate runs and the merge approval is asked', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [GAPS_TURN, { writes: { 'fixed.txt': 'fixed\n' }, text: '## 1. A crash leaves Claude running\n\nA test kills the run.' }] })
  repo.writeFlow('changes', CHANGES_FLOW)
  assert.equal(repo.cli('start', 'changes').code, 4)

  answer(repo, 'changes', 'run/decide-1', { answers: ['Stop Claude after a crash', 'Rename the field to order_number', 'Leave it as it is'] })
  const r = repo.cli('resume', 'changes')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const sessions = repo.claudeSessions()
  assert.equal(sessions.length, 2, 'one session makes all the changes')
  assert.match(sessions[1].prompt, /A crash leaves Claude running/)
  assert.match(sessions[1].prompt, /Stop Claude after a crash/)
  assert.match(sessions[1].prompt, /Names are hard to change/)
  assert.match(sessions[1].prompt, /Rename the field to order_number/)
  assert.doesNotMatch(sessions[1].prompt, /The docs are out of date/)
  const state = readState(repo, 'changes')
  assert.equal(state.nodes.changes_gate.status, 'done')
  assert.equal(state.reason, 'question')
  const asked = JSON.parse(repo.runFile('changes', 'questions/run/merge_approval-1.json'))
  assert.equal(asked.kind, 'changes')
  assert.equal(asked.isApproval, true)
})

test('the check shows each change with its diagram before and after and how it was checked, then the gaps left as they are and those without a decision', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [GAPS_TURN, { writes: { 'fixed.txt': 'fixed\n' }, text: 'All done.\n\n## 1. A crash leaves Claude running\n\nA test kills the run and sees Claude stopped.\n\n## 9. Not a gap\n\nIgnored.' }] })
  repo.writeFlow('changes', CHANGES_FLOW)
  assert.equal(repo.cli('start', 'changes').code, 4)

  answer(repo, 'changes', 'run/decide-1', { answers: ['Stop Claude after a crash', 'Leave it as it is', null] })
  assert.equal(repo.cli('resume', 'changes').code, 4)

  const [approval] = JSON.parse(repo.runFile('changes', 'questions/run/merge_approval-1.json')).questions
  assert.equal(approval.question, 'Merge these changes?')
  assert.deepEqual({ made: approval.changes.made, left: approval.changes.left, undecided: approval.changes.undecided }, {
    made: [{
      number: 1, title: 'A crash leaves Claude running', decision: 'Stop Claude after a crash',
      before: ['project-flow crashes', 'Claude keeps working'], after: ['You open the run', 'Claude is stopped'],
      checked: 'A test kills the run and sees Claude stopped.', code: null, inApp: null,
    }],
    left: [{ number: 2, title: 'Names are hard to change', decision: 'Leave it as it is' }],
    undecided: [{ number: 3, title: 'The docs are out of date' }],
  })
})

test('a gate that still fails after three tries of the session makes the run wait like any stuck node, and the merge approval is not asked', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [GAPS_TURN, { writes: { 'broken.txt': 'broken\n' } }] })
  repo.writeFlow('changes', CHANGES_FLOW)
  assert.equal(repo.cli('start', 'changes').code, 4)

  answer(repo, 'changes', 'run/decide-1', { answers: ['Stop Claude after a crash', 'Leave it as it is', null] })
  const r = repo.cli('resume', 'changes')

  assert.notEqual(r.code, 0)
  const state = readState(repo, 'changes')
  assert.equal(state.status, 'waiting')
  assert.equal(state.reason, 'needs-you')
  assert.equal(state.nodes.changes.runs, 3)
  assert.equal(repo.claudeSessions().length, 4)
  assert.equal(repo.runFileExists('changes', 'questions/run/merge_approval-1.json'), false)
})

test('when no decision needs work, no session starts, no gate runs, and the merge approval comes next', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [GAPS_TURN] })
  repo.writeFlow('changes', CHANGES_FLOW)
  assert.equal(repo.cli('start', 'changes').code, 4)

  answer(repo, 'changes', 'run/decide-1', { answers: ['Leave it as it is', null, 'Leave it as it is'] })
  const r = repo.cli('resume', 'changes')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(repo.claudeSessions().length, 1)
  const state = readState(repo, 'changes')
  assert.equal(state.nodes.changes.status, 'skipped')
  assert.equal(state.nodes.changes_gate.status, 'skipped')
  const [approval] = JSON.parse(repo.runFile('changes', 'questions/run/merge_approval-1.json')).questions
  assert.deepEqual(approval.changes.made, [])
  assert.equal(approval.changes.left.length, 2)
})

/** The session a call continued, or null for a new session. */
const continued = (argv: string[]): string | null => argv.includes('--resume') ? argv[argv.indexOf('--resume') + 1] : null

test('"This isn\'t right" sends the comment to the same session as often as needed, without using up its tries, and the gate runs again', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [GAPS_TURN, { writes: { 'fixed.txt': 'one\n' } }, { writes: { 'fixed.txt': 'two\n' } }, { writes: { 'fixed.txt': 'three\n' } }, { writes: { 'fixed.txt': 'four\n' } }] })
  repo.writeFlow('changes', CHANGES_FLOW)
  assert.equal(repo.cli('start', 'changes').code, 4)
  answer(repo, 'changes', 'run/decide-1', { answers: ['Stop Claude after a crash', 'Leave it as it is', null] })
  assert.equal(repo.cli('resume', 'changes').code, 4)

  for (const [n, comment] of [[1, 'It should also say so.'], [2, 'Say it in the sidebar.'], [3, 'Shorter, please.']] as const) {
    answer(repo, 'changes', `run/merge_approval-${n}`, { answers: ['No'], comment })
    const r = repo.cli('resume', 'changes')
    assert.equal(r.code, 4, r.stderr + r.stdout)
    const session = repo.claudeSessions().at(-1)!
    assert.equal(continued(session.argv), 'fake-1', 'the same session goes on')
    assert.match(session.prompt, new RegExp(comment.replace('.', '\\.')))
  }

  const state = readState(repo, 'changes')
  assert.equal(state.nodes.changes.runs, 4)
  assert.equal(state.nodes.changes.runs - (state.nodes.changes.unchargedRuns ?? 0), 1, 'a No costs none of its three tries')
  assert.equal(state.nodes.changes_gate.runs, 4, 'the gate runs again each time')
  assert.equal(repo.runFileExists('changes', 'questions/run/merge_approval-4.json'), true)

  answer(repo, 'changes', 'run/merge_approval-4', { answers: ['Yes'] })
  const r = repo.cli('resume', 'changes')
  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/changes:fixed.txt'), 'four')
})

test('"This isn\'t right" when nothing needed work starts the session with the comment, and the gate runs', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [GAPS_TURN, { writes: { 'fixed.txt': 'fixed\n' } }] })
  repo.writeFlow('changes', CHANGES_FLOW)
  assert.equal(repo.cli('start', 'changes').code, 4)
  answer(repo, 'changes', 'run/decide-1', { answers: ['Leave it as it is', null, 'Leave it as it is'] })
  assert.equal(repo.cli('resume', 'changes').code, 4)

  answer(repo, 'changes', 'run/merge_approval-1', { answers: ['No'], comment: 'Fix the docs after all.' })
  const r = repo.cli('resume', 'changes')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const sessions = repo.claudeSessions()
  assert.equal(sessions.length, 2)
  assert.match(sessions[1].prompt, /Fix the docs after all\./)
  const state = readState(repo, 'changes')
  assert.equal(state.nodes.changes.status, 'done')
  assert.equal(state.nodes.changes_gate.status, 'done')
  assert.equal(repo.runFileExists('changes', 'questions/run/merge_approval-2.json'), true)
})

test('deciding a skipped gap or changing a decision at the merge approval takes the same route: the same session gets it, the gate runs, and the merge approval shows it', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [GAPS_TURN, { writes: { 'fixed.txt': 'one\n' } }, { writes: { 'fixed.txt': 'two\n' } }] })
  repo.writeFlow('changes', CHANGES_FLOW)
  assert.equal(repo.cli('start', 'changes').code, 4)
  answer(repo, 'changes', 'run/decide-1', { answers: ['Stop Claude after a crash', 'Leave it as it is', null] })
  assert.equal(repo.cli('resume', 'changes').code, 4)

  answer(repo, 'changes', 'run/merge_approval-1', { answers: ['No'], decisions: ['Stop Claude after a crash', 'Rename the field to order_number', 'Leave it as it is'] })
  const r = repo.cli('resume', 'changes')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const session = repo.claudeSessions().at(-1)!
  assert.equal(continued(session.argv), 'fake-1')
  assert.match(session.prompt, /Names are hard to change/)
  assert.match(session.prompt, /Rename the field to order_number/)
  const state = readState(repo, 'changes')
  assert.deepEqual(JSON.parse(state.nodes.decide.output!), [
    { title: 'A crash leaves Claude running', answer: 'Stop Claude after a crash' },
    { title: 'Names are hard to change', answer: 'Rename the field to order_number' },
    { title: 'The docs are out of date', answer: 'Leave it as it is' },
  ])
  assert.equal(state.nodes.changes_gate.runs, 2)
  const [approval] = JSON.parse(repo.runFile('changes', 'questions/run/merge_approval-2.json')).questions
  assert.deepEqual(approval.changes.made.map((m: { title: string }) => m.title), ['A crash leaves Claude running', 'Names are hard to change'])
  assert.deepEqual(approval.changes.left.map((m: { title: string }) => m.title), ['The docs are out of date'])
  assert.deepEqual(approval.changes.undecided, [])
})

/** The run's pull request as the PR script writes it. */
const PR_BODY = [
  '## To do',
  '',
  '- [ ] **1. A crash leaves Claude running.** Claude keeps working after a crash.',
  '- [ ] **2. Names are hard to change.** The JSON field is order_no.',
  '- [ ] **3. The docs are out of date.** The README names the old command.',
  '',
  'A line the developer added by hand.',
].join('\n')

test('once the gate passed, the gaps changed say Fixed on the PR checklist, and the merge approval links each change to the code', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [GAPS_TURN, { writes: { 'fixed.txt': 'fixed\n' } }] })
  repo.writeFlow('changes', CHANGES_FLOW.replace('kind: gaps', 'kind: gaps\n    pr_checklist: true'))
  repo.openPr(PR_BODY)
  assert.equal(repo.cli('start', 'changes').code, 4)

  answer(repo, 'changes', 'run/decide-1', { answers: ['Stop Claude after a crash', 'Leave it as it is', null] })
  const r = repo.cli('resume', 'changes')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(repo.prBody(), [
    '## To do',
    '',
    '- [x] **1. A crash leaves Claude running.** Claude keeps working after a crash.',
    '  **Fixed:** Stop Claude after a crash',
    '- [x] **2. Names are hard to change.** The JSON field is order_no.',
    '  **Decision:** Leave it as it is',
    '- [ ] **3. The docs are out of date.** The README names the old command.',
    '',
    'A line the developer added by hand.',
  ].join('\n'))
  const [approval] = JSON.parse(repo.runFile('changes', 'questions/run/merge_approval-1.json')).questions
  assert.equal(approval.changes.made[0].code, 'https://github.com/example/project/pull/7/files')
})

test('a decision changed at the merge approval says so on the PR checklist, and a gap Fixed whose decision stays says Fixed', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [GAPS_TURN, { writes: { 'fixed.txt': 'fixed\n' } }, { writes: { 'broken.txt': 'broken\n' } }] })
  repo.writeFlow('changes', CHANGES_FLOW.replace('kind: gaps', 'kind: gaps\n    pr_checklist: true'))
  repo.openPr(PR_BODY)
  assert.equal(repo.cli('start', 'changes').code, 4)
  answer(repo, 'changes', 'run/decide-1', { answers: ['Stop Claude after a crash', 'Leave it as it is', null] })
  assert.equal(repo.cli('resume', 'changes').code, 4)

  answer(repo, 'changes', 'run/merge_approval-1', { answers: ['No'], decisions: ['Stop Claude after a crash', 'Rename the field to order_number', null] })
  const r = repo.cli('resume', 'changes')

  assert.notEqual(r.code, 0, 'the gate stays red, so the merge approval is not asked again')
  assert.equal(repo.prBody(), [
    '## To do',
    '',
    '- [x] **1. A crash leaves Claude running.** Claude keeps working after a crash.',
    '  **Fixed:** Stop Claude after a crash',
    '- [x] **2. Names are hard to change.** The JSON field is order_no.',
    '  **Decision:** Rename the field to order_number',
    '- [ ] **3. The docs are out of date.** The README names the old command.',
    '',
    'A line the developer added by hand.',
  ].join('\n'))
})

test('a dry run walks the changes and their gate, and takes the merge approval as approved', () => {
  const repo = new TestRepo()
  repo.writeFlow('changes', CHANGES_FLOW)

  const r = repo.cli('start', 'changes', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /STUBBED\s+run\s+changes\s+when \{\{decide\.needs_work\}\} renders stub output · taken as true/)
  assert.match(r.stdout, /STUBBED\s+run\s+changes\s+agent prompt:\n\s+Make these changes: <dry run: decide\.work>/)
  assert.match(r.stdout, /STUBBED\s+run\s+merge_approval\s+ask: Merge these changes\? · taken as approved/)
  assert.deepEqual(repo.claudeSessions(), [])
})
