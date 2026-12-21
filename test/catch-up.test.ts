import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TestRepo, waitFor } from './test-repo.ts'

/** A shell loop that waits until `pattern` shows up in the run's events.log. */
const waitForEventCommand = (repo: TestRepo, pattern: string): string =>
  `until grep -Eq "${pattern}" ${repo.runHome('hello')}/events.log; do sleep 0.05; done`

/**
 * a and b start together from the base. b's first check fails only once a's merge went green,
 * so b's retry of implement is the first moment a.txt could reach b's worktree. Each implement
 * notes whether it sees a.txt.
 */
const buildRetryAfterGreenFlow = (repo: TestRepo, catchUp: string): string => `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
${catchUp}
    nodes:
      - id: implement
        max_runs: 2
        shell: 'if [ -f a.txt ]; then echo yes; else echo no; fi >> ${repo.home}/{{item.id}}-seen; echo {{item.id}} > {{item.id}}.txt'
      - id: check
        retry_from: implement
        shell: 'if [ {{item.id}} = b ] && [ ! -f ${repo.home}/b-red ]; then touch ${repo.home}/b-red; ${waitForEventCommand(repo, '  a +integrate#1 +ok')}; exit 1; fi'
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
`

test('with catch_up, the last green commit is merged into the item branch before each retry, not before the first run', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildRetryAfterGreenFlow(repo, '    catch_up: true'))

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readFileSync(join(repo.home, 'a-seen'), 'utf8'), 'no\n')
  assert.equal(readFileSync(join(repo.home, 'b-seen'), 'utf8'), 'no\nyes\n')
  const files = repo.git('ls-tree', '--name-only', 'pf/hello').split('\n')
  assert.ok(files.includes('a.txt') && files.includes('b.txt'), files.join(' '))
})

test('without catch_up, a retry never merges the last green commit', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildRetryAfterGreenFlow(repo, ''))

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readFileSync(join(repo.home, 'b-seen'), 'utf8'), 'no\nno\n')
})

/**
 * a and b both write shared.txt, so b catching up with a's green merge conflicts. b's first check
 * fails only once a's merge went green. `resolve` is the flow's conflict handler.
 */
const buildConflictOnRetryFlow = (repo: TestRepo, resolve: string, maxRuns = 2): string => `
run_branch: pf/hello
handlers:
  - id: resolve
    shell: '${resolve}'
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    catch_up: true
    catch_up_on_failure: [resolve]
    nodes:
      - id: implement
        max_runs: ${maxRuns}
        shell: 'echo {{item.id}} >> ${repo.home}/{{item.id}}-runs; [ -f {{item.id}}.txt ] || echo {{item.id}} > shared.txt; echo {{item.id}} > {{item.id}}.txt'
      - id: check
        retry_from: implement
        shell: 'if [ {{item.id}} = b ] && [ ! -f ${repo.home}/b-red ]; then touch ${repo.home}/b-red; ${waitForEventCommand(repo, '  a +integrate#1 +ok')}; exit 1; fi'
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
`

test('a catch-up conflict runs the catch_up_on_failure handlers in the item\'s worktree; cleared, the merge is committed and the retry goes ahead', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildConflictOnRetryFlow(repo, `printf "a\\\\nb\\\\n" > shared.txt; echo "{{item.id}} {{last_failure}}" > ${repo.home}/resolve-saw; pwd -P`))

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/hello:shared.txt'), 'a\nb')
  assert.equal(readFileSync(join(repo.home, 'b-runs'), 'utf8'), 'b\nb\n', 'the retry went ahead')
  assert.match(readFileSync(join(repo.home, 'resolve-saw'), 'utf8'), /^b .*conflict.*shared\.txt/)
  const s = JSON.parse(repo.runFile('hello', 'state.json'))
  const b = s.nodes.units.items.b
  assert.equal(b.nodes.resolve.runs, 1)
  assert.equal(b.nodes.resolve.output, b.worktree, 'the handler ran in the item\'s worktree')
  assert.equal(s.nodes.units.items.a.nodes.resolve, undefined)
})

test('an unresolved catch-up conflict aborts the catch-up merge and uses up a run of the retry target\'s budget', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildConflictOnRetryFlow(repo, 'true', 2))

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(readFileSync(join(repo.home, 'b-runs'), 'utf8'), 'b\n', 'the failed catch-up used up the second run')
  const s = JSON.parse(repo.runFile('hello', 'state.json'))
  const b = s.nodes.units.items.b
  assert.equal(b.status, 'quarantined')
  assert.equal(b.reason, 'budget used up')
  assert.equal(b.nodes.resolve.runs, 1)
  assert.equal(repo.git('-C', b.worktree, 'status', '--porcelain'), '', 'the catch-up merge was aborted')
  assert.equal(repo.git('show', `${b.branch}:shared.txt`), 'b', 'the item branch is as it was')
  assert.equal(repo.git('rev-list', '--merges', '--count', `${s.base}..${b.branch}`), '0')
  assert.match(repo.runFile('hello', 'events.log'), / {2}b +.*catch-up conflict in shared\.txt · conflict markers left in shared\.txt · catch-up aborted/)
})

test('a catch-up stopped while its conflict handler runs is done again on resume, before the retry target runs', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const h = repo.home
  repo.writeFlow('hello', buildConflictOnRetryFlow(repo, `if [ ! -f ${h}/ready ]; then touch ${h}/ready; sleep 300; fi; printf "a\\\\nb\\\\n" > shared.txt`))
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the conflict handler to be ready', () => existsSync(join(h, 'ready')))
  live.child.kill('SIGINT')
  const stopped = await live.done
  assert.equal(stopped.code, 130, stopped.stderr + stopped.stdout)
  const b = JSON.parse(repo.runFile('hello', 'state.json')).nodes.units.items.b
  assert.equal(repo.git('-C', b.worktree, 'status', '--porcelain'), '', 'the halfway catch-up merge was undone')

  const r = repo.cli('resume')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/hello:shared.txt'), 'a\nb')
  assert.equal(readFileSync(join(h, 'b-runs'), 'utf8'), 'b\nb\n', 'the retry ran once, after the catch-up')
  const s = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(s.nodes.units.items.b.nodes.resolve.runs, 2)
  assert.equal(s.nodes.units.items.b.catchUpTarget, undefined)
})
