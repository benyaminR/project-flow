import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TestRepo } from './test-repo.ts'

const readState = (repo: TestRepo, runId: string) => JSON.parse(repo.runFile(runId, 'state.json'))

/** A shell loop that waits until `pattern` shows up in the run's events.log. */
const waitForEventCommand = (repo: TestRepo, pattern: string): string =>
  `until grep -Eq "${pattern}" ${repo.runHome('hello')}/events.log; do sleep 0.05; done`

test('a lock lets one item through at a time, first come first served', () => {
  const repo = new TestRepo()
  const h = repo.home
  // c arrives first and holds the lock until a waits; b arrives while c holds it, a only after b waits.
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"},{"id":"c"}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 3
    nodes:
      - id: arrive
        shell: 'case {{item.id}} in b) until [ -f ${h}/in-c ]; do sleep 0.05; done;; a) ${waitForEventCommand(repo, '  b +integrate#1 +wait')};; esac'
      - id: integrate
        lock: merge
        nodes:
          - id: hold
            shell: 'echo in-{{item.id}} >> ${h}/order; touch ${h}/in-{{item.id}}; if [ {{item.id}} = c ]; then ${waitForEventCommand(repo, '  a +integrate#1 +wait')}; fi; echo out-{{item.id}} >> ${h}/order'
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readFileSync(join(h, 'order'), 'utf8'), 'in-c\nout-c\nin-b\nout-b\nin-a\nout-a\n')
  assert.match(repo.runFile('hello', 'events.log'), / {2}a +integrate#1 +wait +waiting for lock merge · held by c/)
})

test('inside a lock, a red gate followed by a reset to pre_sha never wipes out another item\'s merge', () => {
  const repo = new TestRepo()
  const h = repo.home
  // a's first implement leaves a file the full gate rejects; b reaches the lock while a holds it.
  repo.writeFlow('hello', `
run_branch: pf/hello
gates:
  full:
    checks:
      - { id: clean, run: "[ ! -f bad ] || { echo bad file; exit 1; }" }
handlers:
  - id: reset
    shell: "git reset -q --hard {{merge.pre_sha}} && git clean -fdq"
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: implement
        max_runs: 2
        shell: 'echo {{item.id}} > {{item.id}}.txt; if [ {{item.id}} = a ] && [ ! -f ${h}/a-red ]; then touch ${h}/a-red bad; else rm -f bad; fi; [ {{item.id}} = a ] || ${waitForEventCommand(repo, '  a +integrate#1 +start')}'
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
            retry_from: implement
          - id: reinstall
            shell: "true"
            on_failure: [reset]
            retry_from: implement
          - id: full_gate
            gate: full
            on_failure: [reset]
            retry_from: implement
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const files = repo.git('ls-tree', '--name-only', 'pf/hello').split('\n')
  assert.ok(files.includes('a.txt') && files.includes('b.txt'), `both merges are on the run branch: ${files.join(' ')}`)
  assert.ok(!files.includes('bad'), 'the red merge was reset away')
  const s = readState(repo, 'hello')
  assert.equal(s.nodes.units.items.a.nodes.full_gate.runs, 2)
  assert.equal(s.nodes.units.items.a.nodes.reset.runs, 1)
  assert.equal(s.lastGreen, repo.git('rev-parse', 'pf/hello'))
})

test('the last green commit moves when a locked section ends green, and new items start from it', () => {
  const repo = new TestRepo()
  const base = repo.git('rev-parse', 'main')
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b","depends_on":["a"]}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        shell: "echo {{item.id}} > {{item.id}}.txt"
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = readState(repo, 'hello')
  const aMerge = s.nodes.units.items.a.nodes.merge.mergedSha
  assert.notEqual(aMerge, base)
  assert.equal(s.nodes.units.items.b.startSha, aMerge, 'b starts from a\'s green merge')
  assert.equal(s.lastGreen, repo.git('rev-parse', 'pf/hello'))
  assert.match(repo.runFile('hello', 'events.log'), new RegExp(` {2}a +integrate#1 +ok +lock merge released · last green ${aMerge.slice(0, 7)}`))
})

test('a merge whose locked section later fails leaves the last green commit, and the lock goes to the next item', () => {
  const repo = new TestRepo()
  const base = repo.git('rev-parse', 'main')
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: implement
        shell: 'echo {{item.id}} > {{item.id}}.txt; [ {{item.id}} = a ] || ${waitForEventCommand(repo, '  a +integrate#1 +start')}'
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
          - id: full_gate
            shell: '[ ! -f a.txt ] || [ -f b.txt ] || { echo red; exit 1; }'
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const s = readState(repo, 'hello')
  const { a, b } = s.nodes.units.items
  assert.equal(a.status, 'quarantined')
  assert.equal(a.nodes.merge.status, 'done')
  assert.equal(b.status, 'done', 'a released the lock when it failed')
  assert.equal(b.startSha, base)
  assert.equal(s.lastGreen, b.nodes.merge.mergedSha, 'only b\'s green section moved the last green commit')
  assert.match(repo.runFile('hello', 'events.log'), / {2}a +integrate#1 +fail +lock merge released\n/)
})

test('a lock on a single node lets one item through it at a time', () => {
  const repo = new TestRepo()
  const h = repo.home
  // a reaches the lock first and holds it until b waits for it.
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: arrive
        shell: '[ {{item.id}} = a ] || until [ -f ${h}/in-a ]; do sleep 0.05; done'
      - id: hold
        lock: merge
        shell: 'echo in-{{item.id}} >> ${h}/order; touch ${h}/in-{{item.id}}; if [ {{item.id}} = a ]; then ${waitForEventCommand(repo, '  b +hold#1 +wait')}; fi; echo out-{{item.id}} >> ${h}/order'
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readFileSync(join(h, 'order'), 'utf8'), 'in-a\nout-a\nin-b\nout-b\n')
  const events = repo.runFile('hello', 'events.log')
  assert.match(events, / {2}b +hold#1 +wait +waiting for lock merge · held by a/)
  assert.match(events, / {2}a +hold#1 +ok +lock merge released · last green/)
})

test('a node sent back inside its locked section that then passes leaves the section green', () => {
  const repo = new TestRepo()
  const h = repo.home
  repo.writeFlow('hello', `
run_branch: pf/hello
handlers:
  - id: reset
    shell: "git reset -q --hard {{merge.pre_sha}}"
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        shell: "echo a > a.txt"
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
            max_runs: 2
          - id: full_gate
            shell: '[ -f ${h}/red ] || { touch ${h}/red; echo red; exit 1; }'
            on_failure: [reset]
            retry_from: merge
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = readState(repo, 'hello')
  assert.equal(s.nodes.units.items.a.nodes.merge.runs, 2)
  assert.equal(s.lastGreen, repo.git('rev-parse', 'pf/hello'))
  assert.equal(s.lastGreen, s.nodes.units.items.a.nodes.merge.mergedSha)
  assert.match(repo.runFile('hello', 'events.log'), / {2}a +integrate#1 +ok +lock merge released · last green/)
})

test('a changed_only gate in a lock block filters on the item\'s own changes, not on other items\' merges', () => {
  const repo = new TestRepo()
  const h = repo.home
  // b starts before a merges, and reaches the lock only after a is done.
  repo.writeFlow('hello', `
run_branch: pf/hello
gates:
  full:
    changed_only: true
    checks:
      - { id: a, paths: [a.txt], run: "echo a >> ${h}/ran" }
      - { id: b, paths: [b.txt], run: "echo b >> ${h}/ran" }
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: work
        shell: 'echo {{item.id}} > {{item.id}}.txt; if [ {{item.id}} = b ]; then ${waitForEventCommand(repo, '  a +- +ok +item done')}; fi'
      - id: integrate
        lock: merge
        nodes:
          - { id: merge, merge: {} }
          - { id: full_gate, gate: full }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readFileSync(join(h, 'ran'), 'utf8'), 'a\nb\n')
})
