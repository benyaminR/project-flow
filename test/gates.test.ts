import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TestRepo } from './test-repo.ts'

/** A file a check wrote in the run worktree (gates never commit). */
function worktreeFile(repo: TestRepo, runId: string, path: string): string {
  return readFileSync(join(repo.runHome(runId), 'run', path), 'utf8')
}

test('a gate node runs its gate\'s checks in list order and passes when every check passes', () => {
  const repo = new TestRepo()
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  quick:
    checks:
      - { id: one, run: echo one >> order.txt }
      - { id: two, run: echo two >> order.txt }
      - { id: three, run: echo three >> order.txt }
nodes:
  - id: check
    gate: quick
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(worktreeFile(repo, 'g', 'order.txt'), 'one\ntwo\nthree\n')
  const state = JSON.parse(repo.runFile('g', 'state.json'))
  assert.equal(state.nodes.check.status, 'done')
})

test('the first failing check fails the gate, later checks never run, and its id and log tail become the failure', () => {
  const repo = new TestRepo()
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  quick:
    checks:
      - { id: build, run: "echo building; echo built > built.txt" }
      - { id: tests, run: "echo running tests; echo 'FAIL: adds numbers' >&2; exit 1" }
      - { id: lint, run: echo linted > linted.txt }
nodes:
  - id: check
    gate: quick
  - id: after
    shell: echo never > never.txt
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('g', 'state.json'))
  assert.equal(state.nodes.check.status, 'failed')
  assert.match(state.nodes.check.failure, /tests/)
  assert.match(state.nodes.check.failure, /running tests\nFAIL: adds numbers/)
  assert.equal(state.nodes.after.status, 'pending')
  assert.equal(repo.runFileExists('g', 'run/built.txt'), true)
  assert.equal(repo.runFileExists('g', 'run/linted.txt'), false)
  assert.match(repo.runFile('g', 'logs/run/check-1/build.log'), /building/)
  assert.match(repo.runFile('g', 'logs/run/check-1/tests.log'), /FAIL: adds numbers/)
  assert.equal(repo.runFileExists('g', 'logs/run/check-1/lint.log'), false)
  assert.match(r.stdout, /fail +check tests failed/)
})

/** A check that marks itself ready, then waits (bounded) for another check's mark: it passes only if both run at once. */
const rendezvous = (me: string, other: string): string =>
  `"touch ${me}.ready; i=0; while [ ! -f ${other}.ready ]; do i=$((i+1)); [ $i -gt 400 ] && exit 1; sleep 0.05; done; echo ${me} >> order.txt"`

test('a parallel: group runs its checks together, a checks: group runs them in order, and groups nest', () => {
  const repo = new TestRepo()
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    checks:
      - { id: restore, run: echo restore >> order.txt }
      - id: all
        parallel:
          - { id: left, run: ${rendezvous('left', 'right')} }
          - id: backend
            checks:
              - { id: right, run: ${rendezvous('right', 'left')} }
              - { id: after_right, run: echo after_right >> order.txt }
      - { id: last, run: echo last >> order.txt }
nodes:
  - id: check
    gate: ci
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const order = worktreeFile(repo, 'g', 'order.txt').trimEnd().split('\n')
  assert.equal(order[0], 'restore')
  assert.deepEqual(order.slice(1, 4).sort(), ['after_right', 'left', 'right'])
  assert.ok(order.indexOf('right') < order.indexOf('after_right'), order.join(','))
  assert.equal(order[4], 'last')
  for (const id of ['restore', 'left', 'right', 'after_right', 'last']) {
    assert.equal(repo.runFileExists('g', `logs/run/check-1/${id}.log`), true, id)
  }
})

test('the first failing check kills its running siblings', () => {
  const repo = new TestRepo()
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    checks:
      - id: all
        parallel:
          - { id: slow, run: "touch slow.started; sleep 3; echo survived > survived.txt" }
          - id: nested
            checks:
              - { id: slower, run: "sleep 3; echo survived > survived-nested.txt" }
          - { id: broken, run: "while [ ! -f slow.started ]; do sleep 0.05; done; echo 'it broke'; exit 1" }
nodes:
  - id: check
    gate: ci
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('g', 'state.json'))
  assert.match(state.nodes.check.failure, /broken/)
  assert.match(state.nodes.check.failure, /it broke/)
  spawnSync('sleep', ['4'])
  assert.equal(repo.runFileExists('g', 'run/survived.txt'), false, 'slow was killed')
  assert.equal(repo.runFileExists('g', 'run/survived-nested.txt'), false, 'slower was killed')
})

/** Counts its runs in `<name>.runs`, prints `say`, and fails on its first `failures` runs. */
const flaky = (name: string, failures: number, say: string): string =>
  `"echo run >> ${name}.runs; [ $(wc -l < ${name}.runs) -gt ${failures} ] && exit 0; echo '${say}'; exit 1"`

const runs = (repo: TestRepo, name: string): number =>
  worktreeFile(repo, 'g', `${name}.runs`).trimEnd().split('\n').length

test('retry_on runs a check again once when its output matches, and only once', () => {
  const repo = new TestRepo()
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    retry_on: "Test host process crashed|Test Run Aborted"
    checks:
      - { id: crashes_once, run: ${flaky('crashes_once', 1, 'Test host process crashed')} }
      - { id: crashes_twice, run: ${flaky('crashes_twice', 2, 'oh no, Test Run Aborted')} }
nodes:
  - id: check
    gate: ci
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(runs(repo, 'crashes_once'), 2)
  assert.equal(runs(repo, 'crashes_twice'), 2)
  const state = JSON.parse(repo.runFile('g', 'state.json'))
  assert.match(state.nodes.check.failure, /crashes_twice/)
})

test('a failure whose output does not match retry_on is not run again', () => {
  const repo = new TestRepo()
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    retry_on: "Test host process crashed"
    checks:
      - { id: real_failure, run: ${flaky('real_failure', 1, 'Assert.Equal failed')} }
nodes:
  - id: check
    gate: ci
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(runs(repo, 'real_failure'), 1)
})

test('a check\'s own retry_on overrides the gate\'s', () => {
  const repo = new TestRepo()
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    retry_on: "gate flake"
    checks:
      - { id: own, retry_on: "check flake", run: ${flaky('own', 1, 'check flake')} }
      - { id: inherits, run: ${flaky('inherits', 1, 'gate flake')} }
      - { id: overridden, retry_on: "check flake", run: ${flaky('overridden', 1, 'gate flake')} }
nodes:
  - id: check
    gate: ci
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(runs(repo, 'own'), 2)
  assert.equal(runs(repo, 'inherits'), 2)
  assert.equal(runs(repo, 'overridden'), 1)
  assert.match(JSON.parse(repo.runFile('g', 'state.json')).nodes.check.failure, /overridden/)
})

test('a check that outlives its timeout is killed and fails the gate; a check\'s own timeout overrides the gate\'s', () => {
  const repo = new TestRepo()
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    timeout: 1s
    checks:
      - { id: patient, timeout: 1m, run: "sleep 2; echo patient > patient.txt" }
      - { id: stuck, run: "echo waiting forever; sleep 30; echo woke > woke.txt" }
nodes:
  - id: check
    gate: ci
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(worktreeFile(repo, 'g', 'patient.txt'), 'patient\n')
  const failure = JSON.parse(repo.runFile('g', 'state.json')).nodes.check.failure
  assert.match(failure, /stuck/)
  assert.match(failure, /timed out after 1s/)
  assert.match(failure, /waiting forever/)
  assert.equal(repo.runFileExists('g', 'run/woke.txt'), false)
})

test('a check with cwd runs in that folder of the worktree', () => {
  const repo = new TestRepo()
  repo.write('services/api/marker.txt', 'api\n')
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'api')
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    checks:
      - { id: build, cwd: services/api, run: "cat marker.txt && pwd > where.txt" }
nodes:
  - id: check
    gate: ci
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(worktreeFile(repo, 'g', 'services/api/where.txt'), join(repo.runHome('g'), 'run', 'services/api') + '\n')
})

test('a check whose cwd does not exist fails the gate instead of crashing the run', () => {
  const repo = new TestRepo()
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    checks:
      - { id: build, cwd: services/nowhere, run: "true" }
nodes:
  - id: check
    gate: ci
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const failure = JSON.parse(repo.runFile('g', 'state.json')).nodes.check.failure
  assert.match(failure, /build/)
  assert.match(failure, /services\/nowhere/)
})
