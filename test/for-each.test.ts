import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TestRepo } from './test-repo.ts'

const readState = (repo: TestRepo, runId: string) => JSON.parse(repo.runFile(runId, 'state.json'))

test('a for-each runs its body once per item, each in its own item worktree on its own item branch', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a","title":"Alpha"},{"id":"b","title":"Beta"}]'
  - id: units
    for_each: "{{discover.output}}"
    item_branch: "pf/hello-{{item.id}}"
    nodes:
      - id: work
        shell: "echo '{{item.title}} {{item.branch}} {{item.worktree}} {{item.start_sha}}' > work.txt && pwd -P && git rev-parse --abbrev-ref HEAD"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = readState(repo, 'hello')
  const start = repo.git('rev-parse', 'main')
  for (const [id, title] of [['a', 'Alpha'], ['b', 'Beta']]) {
    const item = s.nodes.units.items[id]
    assert.equal(item.status, 'done')
    const worktree = join(repo.runHome('hello'), 'worktrees', id)
    assert.equal(item.nodes.work.output, `${worktree}\npf/hello-${id}`)
    assert.match(repo.runFile('hello', `logs/${id}/work-1/combined.log`), new RegExp(`pf/hello-${id}`))
    assert.match(repo.runFile('hello', `logs/${id}/work-1/command.sh`), new RegExp(`${title} pf/hello-${id} ${worktree} ${start}`))
    assert.equal(existsSync(worktree), false, 'a done item\'s worktree is removed')
    assert.equal(repo.git('branch', '--list', `pf/hello-${id}`), '', 'a done item\'s branch is removed')
  }
  assert.equal(s.nodes.units.status, 'done')
  assert.match(repo.runFile('hello', 'events.log'), / {2}a +work#1 +ok +/)
})

for (const [what, list, error] of [
  ['invalid JSON', 'not json', /not valid JSON/],
  ['a non-array value', '{"id":"a"}', /must be a JSON array/],
  ['an item with no id', '[{"title":"x"}]', /item 1 has no id/],
  ['a duplicate id', '[{"id":"a"},{"id":"a"}]', /duplicate item id "a"/],
] as const) {
  test(`${what} fails the node that produced the list`, () => {
    const repo = new TestRepo()
    repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '${list}'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: work, shell: "true" }
`)

    const r = repo.cli('start', 'hello')

    assert.equal(r.code, 4, r.stderr + r.stdout)
    const s = readState(repo, 'hello')
    assert.equal(s.nodes.discover.status, 'failed')
    assert.match(s.nodes.discover.failure, error)
    assert.equal(s.nodes.units.status, 'pending')
  })
}

test('no more than concurrency items run at once', () => {
  const repo = new TestRepo()
  const running = join(repo.home, 'running')
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"},{"id":"c"},{"id":"d"}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: work
        # Each item waits (up to 10s) to see a second one running, so two always overlap.
        shell: |
          mkdir -p ${running} && touch ${running}/{{item.id}}
          ls ${running} | wc -l | tr -d ' ' >> ${repo.home}/seen
          for i in $(seq 100); do [ $(ls ${running} | wc -l) -ge 2 ] && break; [ -f ${repo.home}/seen-2 ] && break; sleep 0.1; done
          [ $(ls ${running} | wc -l) -ge 2 ] && touch ${repo.home}/seen-2
          rm ${running}/{{item.id}}
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const seen = readFileSync(join(repo.home, 'seen'), 'utf8').trim().split('\n').map(Number)
  assert.equal(seen.length, 4)
  assert.ok(Math.max(...seen) <= 2, `at most 2 at once, saw ${seen}`)
  assert.ok(existsSync(join(repo.home, 'seen-2')), 'two items ran at once')
})

test('an item starts only once every item it depends on is done', () => {
  const repo = new TestRepo()
  const log = join(repo.home, 'order')
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"c","depends_on":["a","b"]},{"id":"a"},{"id":"b","depends_on":["a"]}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 3
    nodes:
      - { id: first, shell: "echo {{item.id}}:first >> ${log}" }
      - { id: second, shell: "sleep 0.3; echo {{item.id}}:second >> ${log}" }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['a:first', 'a:second', 'b:first', 'b:second', 'c:first', 'c:second'])
})

test("inside a for-each, <id>.output and <id>.status refer to this item's run", () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - { id: discover, shell: "echo '[{\\"id\\":\\"a\\"},{\\"id\\":\\"b\\"}]'" }
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - { id: name, shell: "echo name-{{item.id}}" }
      - { id: use, shell: "echo '{{name.output}} {{name.status}} {{discover.status}}'" }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = readState(repo, 'hello')
  assert.equal(s.nodes.units.items.a.nodes.use.output, 'name-a done done')
  assert.equal(s.nodes.units.items.b.nodes.use.output, 'name-b done done')
})

test('a failing body node quarantines its item and everything downstream; unrelated items keep going, and the run waits there without running any later node', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b","depends_on":["a"]},{"id":"c","depends_on":["b"]},{"id":"d"}]'
  - id: units
    for_each: "{{discover.output}}"
    item_branch: "pf/hello-{{item.id}}"
    nodes:
      - { id: work, shell: "echo {{item.id}} > work.txt" }
      - { id: check, shell: "if [ {{item.id}} = a ]; then echo 'a is broken'; exit 1; fi" }
  - { id: report, continue_on_error: true, shell: "echo reported > report.txt" }
  - { id: pr, shell: "echo opened > pr.txt" }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const s = readState(repo, 'hello')
  assert.equal(s.status, 'waiting')
  assert.equal(s.reason, 'needs-you')
  const items = s.nodes.units.items
  assert.equal(items.a.status, 'quarantined')
  assert.equal(items.a.reason, 'check failed')
  assert.match(items.a.failure, /a is broken/)
  assert.equal(items.b.status, 'quarantined')
  assert.equal(items.b.reason, 'depends on quarantined a')
  assert.equal(items.c.status, 'quarantined')
  assert.equal(items.c.reason, 'depends on quarantined b')
  assert.equal(items.d.status, 'done')
  assert.equal(s.nodes.units.status, 'failed')
  // continue_on_error covers a node's own failure, not an incomplete build before it.
  assert.deepEqual(s.nodes.report, { status: 'pending', runs: 0 })
  assert.deepEqual(s.nodes.pr, { status: 'pending', runs: 0 })
  assert.throws(() => repo.git('show', 'pf/hello:report.txt'))
  assert.throws(() => repo.git('show', 'pf/hello:pr.txt'))

  // The quarantined item's work is kept, in its worktree and on its branch; the done item's is removed.
  const worktreeA = join(repo.runHome('hello'), 'worktrees', 'a')
  assert.equal(readFileSync(join(worktreeA, 'work.txt'), 'utf8'), 'a\n')
  assert.equal(repo.git('show', 'pf/hello-a:work.txt'), 'a')
  assert.match(repo.git('log', '--format=%s', 'pf/hello-a'), /^work: hello\/a$/m)
  assert.equal(existsSync(join(repo.runHome('hello'), 'worktrees', 'd')), false)
  assert.equal(repo.git('branch', '--list', 'pf/hello-d'), '')
  // b and c never started: no worktree, no branch.
  assert.equal(existsSync(join(repo.runHome('hello'), 'worktrees', 'b')), false)
  assert.equal(repo.git('branch', '--list', 'pf/hello-b'), '')

  assert.match(r.stdout, /waiting · needs-you +hello · items are quarantined +exit 4/)
  assert.match(r.stdout, new RegExp(`✗ a · check failed\\n +last failure +a is broken\\n +worktree +${worktreeA} \\(kept\\) · branch pf/hello-a`))
  assert.match(r.stdout, /✗ b · depends on quarantined a\n/)
  assert.match(r.stdout, /✗ c · depends on quarantined b\n/)
  assert.match(repo.runFile('hello', 'events.log'), / {2}b +- +fail +quarantined: depends on quarantined a/)
})

test('an item that depends on an id not in the list is quarantined up front, with its downstream items', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a","depends_on":["zz"]},{"id":"b","depends_on":["a"]},{"id":"c"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: work, shell: "echo {{item.id}} >> ${join('..', '..', 'ran')}" }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const items = readState(repo, 'hello').nodes.units.items
  assert.equal(items.a.status, 'quarantined')
  assert.equal(items.a.reason, 'missing dependency zz')
  assert.equal(items.b.status, 'quarantined')
  assert.equal(items.b.reason, 'depends on quarantined a')
  assert.equal(items.a.nodes.work.runs, 0)
  assert.equal(items.c.status, 'done')
  assert.match(r.stdout, /✗ a · missing dependency zz\n/)
})

test('a dependency cycle is reported and its items, and theirs, are quarantined', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a","depends_on":["c"]},{"id":"b","depends_on":["a"]},{"id":"c","depends_on":["b"]},{"id":"d","depends_on":["c"]},{"id":"e"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: work, shell: "true" }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const items = readState(repo, 'hello').nodes.units.items
  for (const id of ['a', 'b', 'c']) {
    assert.equal(items[id].status, 'quarantined')
    assert.match(items[id].reason, /^deadlock: dependency cycle /)
  }
  assert.equal(items.d.reason, 'depends on quarantined c')
  assert.equal(items.e.status, 'done')
  assert.match(repo.runFile('hello', 'events.log'), / {2}run +units#1 +fail +dependency cycle a → c → b → a/)
})

test('a for-each with continue_on_error lets later nodes run, but quarantined items still leave the run waiting', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    continue_on_error: true
    nodes:
      - { id: check, shell: "test {{item.id}} != a" }
  - { id: pr, shell: "echo opened > pr.txt" }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const s = readState(repo, 'hello')
  assert.equal(s.status, 'waiting')
  assert.equal(s.reason, 'needs-you')
  assert.equal(s.nodes.units.status, 'failed')
  assert.equal(s.nodes.units.items.a.status, 'quarantined')
  assert.equal(s.nodes.pr.status, 'done')
  assert.match(r.stdout, /✗ a · check failed\n/)
})

test('two items whose item_branch renders the same: the second is quarantined and the run goes on', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a","area":"ui"},{"id":"b","area":"ui"},{"id":"c","area":"api"}]'
  - id: units
    for_each: "{{discover.output}}"
    item_branch: "pf/hello-{{item.area}}"
    nodes:
      - { id: work, shell: "true" }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const items = readState(repo, 'hello').nodes.units.items
  assert.equal(items.a.status, 'done')
  assert.equal(items.b.status, 'quarantined')
  assert.equal(items.b.reason, 'item_branch: "pf/hello-ui" is already item a\'s branch')
  assert.equal(items.c.status, 'done')
})

test('an item whose item worktree cannot be created is quarantined with the git error', () => {
  const repo = new TestRepo()
  repo.git('branch', 'pf/hello-a')
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    item_branch: "pf/hello-{{item.id}}"
    nodes:
      - { id: work, shell: "true" }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const items = readState(repo, 'hello').nodes.units.items
  assert.equal(items.a.status, 'quarantined')
  assert.equal(items.a.reason, 'item worktree not created')
  assert.match(items.a.failure, /already exists/)
  assert.equal(items.a.startSha, undefined)
  assert.equal(items.b.status, 'done')
})

test('a for-each past its timeout fails, its running items interrupted and left to resume', { timeout: 60_000 }, () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    timeout: 1s
    nodes:
      - id: work
        shell: sleep 300
`)

  const started = Date.now()
  const r = repo.cli('start', 'hello')

  assert.notEqual(r.code, 0, r.stderr + r.stdout)
  assert.ok(Date.now() - started < 30_000, 'the for-each did not wait for its item')
  const s = readState(repo, 'hello')
  assert.equal(s.nodes.units.status, 'failed')
  assert.match(s.nodes.units.failure, /timed out after 1s/)
  assert.equal(s.nodes.units.items.a.status, 'pending')
  assert.equal(s.nodes.units.items.a.nodes.work.status, 'interrupted')
})

test('what a top-level node brought in before a green top-level gate is where the items start: the latest main, checked', () => {
  const repo = new TestRepo()
  repo.addRemote()
  repo.writeFlow('hello', `
run_branch: pf/hello
gates:
  full:
    checks:
      - { id: news, run: "test -f news.txt" }
nodes:
  - id: latest
    shell: git fetch -q origin main && git merge -q --no-edit FETCH_HEAD
  - id: baseline
    gate: full
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: look
        shell: cat news.txt
`)
  repo.pushToRemote('main', 'news.txt', 'new on main\n')

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readState(repo, 'hello').nodes.units.items.a.nodes.look.output, 'new on main')
})
