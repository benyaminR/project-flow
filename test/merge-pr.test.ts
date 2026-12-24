// Merge from the app: Merge at the merge approval takes in fixes pushed to the PR's branch, brings in
// the latest main, reruns the gates, pushes and calls `gh pr merge`. A failure undoes the half-done
// merge and asks the merge approval again, with the error and a link to the PR.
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

const GAP = {
  title: 'A crash leaves Claude running',
  question: '**Today:** Claude keeps working after a crash.',
  can_skip: true,
  options: [{ label: 'Stop Claude after a crash', explanation: 'Leftovers are stopped first.' }],
  recommended: 'Stop Claude after a crash',
  why: 'Nothing keeps running behind your back.',
}

const MERGE_FLOW = `
run_branch: pf/merge
gates:
  full:
    checks:
      - { id: tests, run: "test ! -f broken.txt" }
nodes:
  - id: check_findings
    agent: Write the gaps as questions.
    writes_questions: true
  - id: decide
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
  - id: close_spec
    shell: echo closed
`

/** A run waiting at its merge approval, with its run branch pushed to the remote as its PR's branch. */
function reachMergeApproval(): TestRepo {
  const repo = new TestRepo()
  repo.addRemote()
  repo.scriptClaude({ sessions: [{ text: `<questions>\n${JSON.stringify([GAP])}\n</questions>` }] })
  repo.writeFlow('merge', MERGE_FLOW)
  assert.equal(repo.cli('start', 'merge').code, 4)
  answer(repo, 'merge', 'run/decide-1', { answers: ['Leave it as it is'] })
  assert.equal(repo.cli('resume', 'merge').code, 4)
  assert.ok(repo.runFileExists('merge', 'questions/run/merge_approval-1.json'), 'the merge approval is asked')
  repo.git('push', '-q', 'origin', 'pf/merge')
  return repo
}

test('Merge takes in fixes pushed to the PR\'s branch and the latest main, reruns the gates, pushes and calls gh pr merge with a merge commit, and the run finishes', () => {
  const repo = reachMergeApproval()
  repo.pushToRemote('pf/merge', 'fix.txt', 'pushed fix\n')
  repo.pushToRemote('main', 'news.txt', 'news on main\n')

  answer(repo, 'merge', 'run/merge_approval-1', { answers: ['Yes'] })
  const r = repo.cli('resume', 'merge')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.remoteGit('show', 'pf/merge:fix.txt'), 'pushed fix')
  assert.equal(repo.remoteGit('show', 'pf/merge:news.txt'), 'news on main')
  const state = readState(repo, 'merge')
  assert.equal(state.status, 'finished')
  assert.equal(state.nodes.close_spec.status, 'done')
  assert.ok(repo.runFileExists('merge', 'logs/run/merge_approval-1/tests.log'), 'the gates ran again')
  const calls = repo.ghCalls()
  assert.ok(calls.includes('pr merge pf/merge --merge'), calls.join('\n'))
  assert.ok(!calls.some((c) => c.includes('--admin') || c.includes('--auto') || c.startsWith('pr checks')))
})

test('a conflict with the latest main undoes the half-done merge and brings the merge screen back with the error and a link to the PR; Merge again repeats it', () => {
  const repo = reachMergeApproval()
  const before = repo.git('rev-parse', 'pf/merge')
  repo.pushToRemote('main', 'README.md', '# changed on main\n')
  repo.pushToRemote('pf/merge', 'README.md', '# changed on the PR\n')

  answer(repo, 'merge', 'run/merge_approval-1', { answers: ['Yes'] })
  const r = repo.cli('resume', 'merge')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = readState(repo, 'merge')
  assert.equal(state.status, 'waiting')
  assert.equal(state.reason, 'question')
  const [again] = JSON.parse(repo.runFile('merge', 'questions/run/merge_approval-2.json')).questions
  assert.match(again.merge.error, /The latest main conflicts with this branch in README\.md/)
  assert.equal(again.merge.pr, 'https://github.com/example/project/pull/7')
  assert.equal(again.merge.offBecause, null)
  assert.equal(repo.git('rev-parse', 'pf/merge'), before, 'the run branch is where it was')
  const run = `${repo.runHome('merge')}/run`
  assert.equal(repo.git('-C', run, 'status', '--porcelain'), '', 'no merge is left in progress')
  assert.ok(!repo.ghCalls().some((c) => c.startsWith('pr merge')))

  repo.pushToRemote('pf/merge', 'README.md', '# changed on main\n')
  answer(repo, 'merge', 'run/merge_approval-2', { answers: ['Yes'] })
  const merged = repo.cli('resume', 'merge')

  assert.equal(merged.code, 0, merged.stderr + merged.stdout)
  assert.equal(readState(repo, 'merge').status, 'finished')
})

test('the first merge screen links to the PR and has no error', () => {
  const repo = reachMergeApproval()
  const [first] = JSON.parse(repo.runFile('merge', 'questions/run/merge_approval-1.json')).questions
  assert.deepEqual(first.merge, { pr: 'https://github.com/example/project/pull/7', error: null, offBecause: null })
})

test('gates that are red with the latest main push nothing, undo the merge, and turn Merge off with the reason', () => {
  const repo = reachMergeApproval()
  const before = repo.git('rev-parse', 'pf/merge')
  const pushed = repo.remoteGit('rev-parse', 'pf/merge')
  repo.pushToRemote('main', 'broken.txt', 'broken\n')

  answer(repo, 'merge', 'run/merge_approval-1', { answers: ['Yes'] })
  const r = repo.cli('resume', 'merge')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const [again] = JSON.parse(repo.runFile('merge', 'questions/run/merge_approval-2.json')).questions
  assert.equal(again.merge.offBecause, 'check tests failed')
  assert.match(again.merge.error, /The gates are red with the latest main: check tests failed/)
  assert.equal(repo.git('rev-parse', 'pf/merge'), before)
  assert.equal(repo.remoteGit('rev-parse', 'pf/merge'), pushed, 'nothing was pushed')
  assert.ok(!repo.ghCalls().some((c) => c.startsWith('pr merge')))
})

test('when GitHub refuses the merge, the merge screen comes back with what GitHub said; a repo without merge commits is merged as it allows', () => {
  const repo = reachMergeApproval()
  repo.allowMergeMethods({ mergeCommitAllowed: false, squashMergeAllowed: true, rebaseMergeAllowed: true })
  repo.refuseGhMerge('Pull request is not mergeable: the base branch policy prohibits the merge.')

  answer(repo, 'merge', 'run/merge_approval-1', { answers: ['Yes'] })
  assert.equal(repo.cli('resume', 'merge').code, 4)

  const [again] = JSON.parse(repo.runFile('merge', 'questions/run/merge_approval-2.json')).questions
  assert.match(again.merge.error, /GitHub didn't merge the pull request: Pull request is not mergeable: the base branch policy prohibits the merge\./)

  repo.refuseGhMerge(null)
  answer(repo, 'merge', 'run/merge_approval-2', { answers: ['Yes'] })
  const r = repo.cli('resume', 'merge')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(repo.ghCalls().filter((c) => c.startsWith('pr merge')), ['pr merge pf/merge --squash', 'pr merge pf/merge --squash'])
})

test('a PR merged on GitHub while the run waits at the merge finishes the run without merging again', () => {
  const repo = reachMergeApproval()

  answer(repo, 'merge', 'run/merge_approval-1', { answers: ['Yes'], onGitHub: 'merged' })
  const r = repo.cli('resume', 'merge')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const state = readState(repo, 'merge')
  assert.equal(state.status, 'finished')
  assert.equal(state.nodes.close_spec.status, 'done')
  assert.ok(!repo.ghCalls().some((c) => c.startsWith('pr merge')))
})

test('a PR closed on GitHub while the run waits at the merge stops the run and deletes nothing', () => {
  const repo = reachMergeApproval()
  const before = repo.git('rev-parse', 'pf/merge')

  answer(repo, 'merge', 'run/merge_approval-1', { answers: ['No'], comment: 'The pull request was closed on GitHub.', onGitHub: 'closed' })
  const r = repo.cli('resume', 'merge')

  assert.notEqual(r.code, 0)
  const state = readState(repo, 'merge')
  assert.equal(state.status, 'stopped')
  assert.equal(state.reason, 'pr-closed')
  assert.equal(state.nodes.changes.status, 'skipped', 'nothing is sent back')
  assert.equal(repo.git('rev-parse', 'pf/merge'), before)
  assert.ok(repo.exists('.git') && repo.runFileExists('merge', 'run/README.md'), 'the run worktree is kept')
  assert.equal(repo.remoteGit('rev-parse', 'pf/merge'), before)
})

test('a dry run takes the merge as approved and never touches the PR', () => {
  const repo = new TestRepo()
  repo.writeFlow('merge', MERGE_FLOW)

  const r = repo.cli('start', 'merge', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /STUBBED\s+run\s+merge_approval\s+ask: Merge these changes\? · taken as approved/)
  assert.deepEqual(repo.ghCalls(), [])
})
