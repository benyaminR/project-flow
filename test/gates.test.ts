import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TestRepo } from './test-repo.ts'

/** A shell loop that waits until `pattern` shows up in the run's events.log. */
const waitForEventCommand = (repo: TestRepo, pattern: string): string =>
  `until grep -Eq "${pattern}" ${repo.runHome('hello')}/events.log; do sleep 0.05; done`

/** A file a check wrote in the run worktree (gates never commit). */
function readWorktreeFile(repo: TestRepo, runId: string, path: string): string {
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
  assert.equal(readWorktreeFile(repo, 'g', 'order.txt'), 'one\ntwo\nthree\n')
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
const buildRendezvousCommand = (me: string, other: string): string =>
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
          - { id: left, run: ${buildRendezvousCommand('left', 'right')} }
          - id: backend
            checks:
              - { id: right, run: ${buildRendezvousCommand('right', 'left')} }
              - { id: after_right, run: echo after_right >> order.txt }
      - { id: last, run: echo last >> order.txt }
nodes:
  - id: check
    gate: ci
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const order = readWorktreeFile(repo, 'g', 'order.txt').trimEnd().split('\n')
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
const buildFlakyCommand = (name: string, failures: number, say: string): string =>
  `"echo run >> ${name}.runs; [ $(wc -l < ${name}.runs) -gt ${failures} ] && exit 0; echo '${say}'; exit 1"`

const readRunCount = (repo: TestRepo, name: string): number =>
  readWorktreeFile(repo, 'g', `${name}.runs`).trimEnd().split('\n').length

test('retry_on runs a check again once when its output matches, and only once', () => {
  const repo = new TestRepo()
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    retry_on: "Test host process crashed|Test Run Aborted"
    checks:
      - { id: crashes_once, run: ${buildFlakyCommand('crashes_once', 1, 'Test host process crashed')} }
      - { id: crashes_twice, run: ${buildFlakyCommand('crashes_twice', 2, 'oh no, Test Run Aborted')} }
nodes:
  - id: check
    gate: ci
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(readRunCount(repo, 'crashes_once'), 2)
  assert.equal(readRunCount(repo, 'crashes_twice'), 2)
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
      - { id: real_failure, run: ${buildFlakyCommand('real_failure', 1, 'Assert.Equal failed')} }
nodes:
  - id: check
    gate: ci
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(readRunCount(repo, 'real_failure'), 1)
})

test('a check\'s own retry_on overrides the gate\'s', () => {
  const repo = new TestRepo()
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    retry_on: "gate flake"
    checks:
      - { id: own, retry_on: "check flake", run: ${buildFlakyCommand('own', 1, 'check flake')} }
      - { id: inherits, run: ${buildFlakyCommand('inherits', 1, 'gate flake')} }
      - { id: overridden, retry_on: "check flake", run: ${buildFlakyCommand('overridden', 1, 'gate flake')} }
nodes:
  - id: check
    gate: ci
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(readRunCount(repo, 'own'), 2)
  assert.equal(readRunCount(repo, 'inherits'), 2)
  assert.equal(readRunCount(repo, 'overridden'), 1)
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
  assert.equal(readWorktreeFile(repo, 'g', 'patient.txt'), 'patient\n')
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
  assert.equal(readWorktreeFile(repo, 'g', 'services/api/where.txt'), join(repo.runHome('g'), 'run', 'services/api') + '\n')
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

/** A flow whose one item changes the given files, then runs a changed_only gate recording each check it runs. */
const buildPathFilterFlow = (touch: string, gate: string): string => `
run_branch: pf/g
gates:
  ci:
${gate}
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: work
        shell: "${touch}"
      - id: check
        gate: ci
`

const readRanChecks = (ran: string): string[] =>
  existsSync(ran) ? readFileSync(ran, 'utf8').trimEnd().split('\n').sort() : []

test('a changed_only gate skips checks whose paths match none of the files the item changed', () => {
  const repo = new TestRepo()
  const ran = join(repo.home, 'ran.txt')
  repo.writeFlow('g', buildPathFilterFlow('mkdir -p app && echo hi > app/screen.txt', `
    changed_only: true
    checks:
      - { id: backend, paths: ["src/**"], run: "echo backend >> ${ran}" }
      - { id: mobile, paths: ["app/**", "shared/**"], run: "echo mobile >> ${ran}" }
      - { id: always, run: "echo always >> ${ran}" }
`))

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readRanChecks(ran), ['always', 'mobile'])
})

test('a skipped group skips everything inside it, and skipped checks show as skipped in the logs', () => {
  const repo = new TestRepo()
  const ran = join(repo.home, 'ran.txt')
  repo.writeFlow('g', buildPathFilterFlow('mkdir -p app && echo hi > app/screen.txt', `
    changed_only: true
    checks:
      - id: backend
        paths: ["src/**"]
        parallel:
          - { id: build, run: "echo build >> ${ran}" }
          - { id: tests, paths: ["app/**"], run: "echo tests >> ${ran}" }
      - id: mobile
        paths: ["app/**"]
        checks:
          - { id: lint, run: "echo lint >> ${ran}" }
          - { id: e2e, paths: ["e2e/**"], run: "echo e2e >> ${ran}" }
`))

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readRanChecks(ran), ['lint'])
  const events = repo.runFile('g', 'events.log')
  assert.match(events, / {2}a +check#1 +skip +group backend skipped · no changed file matches src\/\*\*/)
  assert.match(events, / {2}a +check#1 +skip +check e2e skipped · no changed file matches e2e\/\*\*/)
  for (const id of ['build', 'tests', 'e2e']) {
    assert.match(repo.runFile('g', `logs/a/check-1/${id}.log`), /skipped/, id)
  }
})

test('the filter uses every file changed since item.start_sha, across earlier commits', () => {
  const repo = new TestRepo()
  const ran = join(repo.home, 'ran.txt')
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    changed_only: true
    checks:
      - { id: backend, paths: ["src/**"], run: "echo backend >> ${ran}" }
      - { id: mobile, paths: ["app/**"], run: "echo mobile >> ${ran}" }
      - { id: docs, paths: ["docs/**"], run: "echo docs >> ${ran}" }
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: backend_work, shell: "mkdir -p src && echo x > src/api.txt" }
      - { id: mobile_work, shell: "mkdir -p app && echo x > app/screen.txt" }
      - { id: check, gate: ci }
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readRanChecks(ran), ['backend', 'mobile'])
})

test('paths match dotfiles, globs starting with ./, and the old path of a moved file', () => {
  const repo = new TestRepo()
  const ran = join(repo.home, 'ran.txt')
  repo.write('src/api.txt', 'x\n')
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'api')
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    changed_only: true
    checks:
      - { id: backend, paths: ["src/**"], run: "echo backend >> ${ran}" }
      - { id: mobile, paths: ["./app/**"], run: "echo mobile >> ${ran}" }
      - { id: docs, paths: ["docs/**"], run: "echo docs >> ${ran}" }
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: move, shell: "mkdir -p lib && git mv src/api.txt lib/api.txt" }
      - { id: dotfile, shell: "mkdir -p app && echo x > app/.eslintrc" }
      - { id: check, gate: ci }
`)

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readRanChecks(ran), ['backend', 'mobile'])
})

test('an item that changed no files runs every check', () => {
  const repo = new TestRepo()
  const ran = join(repo.home, 'ran.txt')
  repo.writeFlow('g', buildPathFilterFlow('true', `
    changed_only: true
    checks:
      - { id: backend, paths: ["src/**"], run: "echo backend >> ${ran}" }
      - id: mobile
        paths: ["app/**"]
        checks:
          - { id: lint, run: "echo lint >> ${ran}" }
`))

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readRanChecks(ran), ['backend', 'lint'])
  assert.doesNotMatch(repo.runFile('g', 'events.log'), /skip/)
})

test('a gate without changed_only ignores paths', () => {
  const repo = new TestRepo()
  const ran = join(repo.home, 'ran.txt')
  repo.writeFlow('g', buildPathFilterFlow('mkdir -p app && echo hi > app/screen.txt', `
    checks:
      - { id: backend, paths: ["src/**"], run: "echo backend >> ${ran}" }
      - { id: mobile, paths: ["app/**"], run: "echo mobile >> ${ran}" }
`))

  const r = repo.cli('start', 'g')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readRanChecks(ran), ['backend', 'mobile'])
})

for (const [where, defaults, nodeTimeout] of [
  ['defaults.timeout', 'defaults: { timeout: 1s }', ''],
  ['its own timeout', '', '\n    timeout: 1s'],
] as const) {
  test(`a gate node past ${where} fails, and its checks are killed`, { timeout: 60_000 }, () => {
    const repo = new TestRepo()
    repo.writeFlow('hello', `
run_branch: pf/hello
${defaults}
gates:
  slow:
    checks:
      - { id: hang, run: "sleep 300" }
nodes:
  - id: check
    gate: slow${nodeTimeout}
`)

    const started = Date.now()
    const r = repo.cli('start', 'hello')

    assert.notEqual(r.code, 0, r.stderr + r.stdout)
    assert.ok(Date.now() - started < 30_000, 'the gate did not wait for its check')
    const node = JSON.parse(repo.runFile('hello', 'state.json')).nodes.check
    assert.equal(node.status, 'failed')
    assert.match(node.failure, /timed out after 1s/)
  })
}

test('a gate check gets PROJECT_FLOW_DRY_RUN=0 in a real run', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
gates:
  env:
    checks:
      - { id: dry, run: 'test "$PROJECT_FLOW_DRY_RUN" = 0' }
nodes:
  - id: check
    gate: env
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
})

test('a gate check is told where the flow, the run home and its logs are, and where the changes began: never at another item\'s work', () => {
  const repo = new TestRepo()
  const seen = join(repo.home, 'seen')
  const list = 'for f in $(git diff --name-only "$PROJECT_FLOW_CHANGED_SINCE" HEAD); do printf " $f"; done'
  repo.writeFlow('hello', `
run_branch: pf/hello
gates:
  look:
    checks:
      - { id: folders, run: 'test -f "$PROJECT_FLOW_FLOW_DIR/hello.yaml" && test -f "$PROJECT_FLOW_RUN_HOME/state.json" && test -d "$PROJECT_FLOW_LOG_FOLDER"' }
      - { id: changed, run: '{ printf "$(git branch --show-current):"; ${list}; echo; } >> ${seen}' }
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    catch_up: true
    item_branch: "{{item.id}}"
    nodes:
      - id: implement
        max_runs: 2
        shell: 'echo {{item.id}} >> {{item.id}}.txt; [ {{item.id}} = a ] || ${waitForEventCommand(repo, '  a +- +ok +item done')}'
      - { id: unit, gate: look }
      - id: once
        retry_from: implement
        shell: '[ {{item.id}} = a ] || [ -f ${seen}-b ] || { touch ${seen}-b; exit 1; }'
      - id: integrate
        lock: merge
        nodes:
          - { id: merge, merge: {} }
          - { id: full, gate: look }
  - id: more
    shell: echo more > more.txt && git add -A && git commit -q -m more
  - { id: last, gate: look }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readFileSync(seen, 'utf8').trim().split('\n'), [
    'a: a.txt', 'pf/hello: a.txt', // a is merged while b is built
    'b: b.txt', 'b: b.txt', 'pf/hello: b.txt', // b caught up with a before its second try
    'pf/hello: more.txt',
  ])
})

const OWN_CHECKS = `
run_branch: pf/g
gates:
  full:
    checks_file: .project-flow/checks.json
    checks:
      - { id: shipped, run: echo shipped >> order.txt }
nodes:
  - { id: check, gate: full }
`

test('a gate runs the checks of its checks_file where the repo has it, instead of its own', () => {
  const without = new TestRepo()
  without.writeFlow('g', OWN_CHECKS)
  assert.equal(without.cli('start', 'g').code, 0)
  assert.equal(readWorktreeFile(without, 'g', 'order.txt'), 'shipped\n')

  const repo = new TestRepo()
  repo.writeFlow('g', OWN_CHECKS)
  repo.write('.project-flow/checks.json', '{ "checks": [{ "id": "own", "run": "echo own >> order.txt" }] }')
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'checks')
  assert.equal(repo.cli('start', 'g').code, 0)
  assert.equal(readWorktreeFile(repo, 'g', 'order.txt'), 'own\n')
})

test('a checks_file that holds no checks fails the gate and says what is wrong, and never passes it', () => {
  for (const [text, message] of [['{', /checks\.json: not valid JSON/], ['{ "checks": [] }', /checks\.json: needs a list of "checks"/], ['{ "checks": [{ "id": "a", "ruin": "x" }] }', /check "a": needs run/]] as const) {
    const repo = new TestRepo()
    repo.writeFlow('g', OWN_CHECKS)
    repo.write('.project-flow/checks.json', text)
    repo.git('add', '-A')
    repo.git('commit', '-q', '-m', 'checks')

    const r = repo.cli('start', 'g')

    assert.equal(r.code, 4, r.stdout)
    assert.match(JSON.parse(repo.runFile('g', 'state.json')).nodes.check.failure, message)
  }
})

/** What the event log says about the checks of `check#1`: its marks and texts, without the seconds. */
const readCheckEvents = (repo: TestRepo): string[] => repo.runFile('g', 'events.log').split('\n')
  .flatMap((line) => /check#1 +(\S+) +(check \S+(?: · .+)?)$/.exec(line)?.slice(1, 3).join(' ') ?? [])
  .map((text) => text.replace(/[\d.]+ s$/, 'N s'))

test('the event log says when each check started and how long it took, also for checks that run together, fail, run twice or are killed', () => {
  const repo = new TestRepo()
  repo.writeFlow('g', `
run_branch: pf/g
gates:
  ci:
    retry_on: crashed
    checks:
      - { id: install, run: sleep 1 }
      - { id: flaky, run: ${buildFlakyCommand('flaky', 1, 'it crashed')} }
      - id: all
        parallel:
          - { id: slow, run: "touch slow.started; sleep 30" }
          - { id: broken, run: "while [ ! -f slow.started ]; do sleep 0.05; done; exit 1" }
nodes:
  - id: check
    gate: ci
`)

  assert.equal(repo.cli('start', 'g').code, 4)

  const told = readCheckEvents(repo)
  assert.deepEqual(told.slice(0, 4), ['start check install', 'ok check install · passed · N s', 'start check flaky', 'ok check flaky · passed · ran twice · N s'])
  assert.deepEqual(told.slice(4, 6).sort(), ['start check broken', 'start check slow'])
  assert.deepEqual(told.slice(6), ['fail check broken · failed · N s', 'stop check slow · stopped · N s'])
  const seconds = Number(/check install · passed · ([\d.]+) s/.exec(repo.runFile('g', 'events.log'))![1])
  assert.ok(seconds >= 1 && seconds < 10, `install took ${seconds} s`)
})
