import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TestRepo } from './test-repo.ts'

const readState = (repo: TestRepo, runId: string) => JSON.parse(repo.runFile(runId, 'state.json'))

test('a merge merges the item branch into the run branch and exposes pre_sha and merged_sha to later nodes', () => {
  const repo = new TestRepo()
  const base = repo.git('rev-parse', 'main')
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        shell: "echo a > a.txt"
      - id: merge
        merge: {}
      - id: report
        shell: "echo {{merge.pre_sha}} {{merge.merged_sha}}"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/hello:a.txt'), 'a')
  const merged = repo.git('rev-parse', 'pf/hello')
  assert.equal(repo.git('rev-parse', 'pf/hello^1'), base, 'the merge commit sits on the run branch as it was')
  const item = readState(repo, 'hello').nodes.units.items.a
  assert.equal(item.nodes.report.output, `${base} ${merged}`)
  assert.equal(repo.git('status', '--porcelain', '--untracked-files=no'), '', 'the user\'s working copy is untouched')
})

/** Two items that both write f.txt: a merges cleanly, b's merge conflicts with it. */
const buildConflictingFlow = (handler: string): string => `
run_branch: pf/hello
handlers:
  - id: conflict
    shell: '${handler}'
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        shell: "echo {{item.id}} > f.txt"
      - id: merge
        merge: {}
        on_failure: [conflict]
`

test('a merge conflict is rescued by its on_failure handlers in the run worktree; with no markers left the orchestrator commits the merge', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildConflictingFlow('echo "$PWD|{{last_failure}}" > ../rescue.txt; echo resolved > f.txt'))

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/hello:f.txt'), 'resolved')
  assert.equal(repo.git('rev-list', '--parents', '-n1', 'pf/hello').split(' ').length, 3, 'the run branch ends in a merge commit')
  const items = readState(repo, 'hello').nodes.units.items
  assert.equal(items.b.nodes.merge.status, 'done')
  assert.equal(items.b.nodes.merge.mergedSha, repo.git('rev-parse', 'pf/hello'))
  assert.equal(repo.runFile('hello', 'rescue.txt'), `${repo.runHome('hello')}/run|merge conflict in f.txt\n`)
})

test('a conflict its handlers leave unresolved aborts the merge, leaves the run branch clean and fails the node', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildConflictingFlow('true'))

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const items = readState(repo, 'hello').nodes.units.items
  assert.equal(items.a.status, 'done')
  assert.equal(items.b.status, 'quarantined')
  assert.equal(items.b.nodes.merge.status, 'failed')
  assert.match(items.b.nodes.merge.failure, /merge conflict in f\.txt/)
  assert.equal(repo.git('rev-parse', 'pf/hello'), items.a.nodes.merge.mergedSha, 'the run branch is where a\'s merge left it')
  const run = `${repo.runHome('hello')}/run`
  assert.equal(repo.git('-C', run, 'status', '--porcelain'), '', 'the run worktree is clean')
  assert.equal(repo.git('show', 'pf/hello:f.txt'), 'a')
  assert.match(repo.runFile('hello', 'events.log'), / {2}b +merge#1 +fail +merge conflict in f\.txt · conflict markers left in f\.txt · merge aborted/)
})

test('a conflict handler that ends the merge itself fails the node and the run branch goes back to pre_sha', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildConflictingFlow('echo resolved > f.txt && git add -A && git commit -qm "by hand"'))

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const items = readState(repo, 'hello').nodes.units.items
  assert.equal(items.b.nodes.merge.status, 'failed')
  assert.match(items.b.nodes.merge.failure, /the merge is no longer in progress/)
  assert.equal(repo.git('rev-parse', 'pf/hello'), items.b.nodes.merge.preSha, 'the handler\'s commit is gone from the run branch')
  assert.equal(repo.git('show', 'pf/hello:f.txt'), 'a')
})
