import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TestRepo } from './test-repo.ts'

const readState = (repo: TestRepo, runId: string) => JSON.parse(repo.runFile(runId, 'state.json'))

test('a failing node sends the work back to its retry target, which runs on from there in the same worktree', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        shell: "echo run >> runs.txt"
        max_runs: 2
      - id: check
        shell: "[ $(wc -l < runs.txt) -ge 2 ] || { echo 'not enough runs'; exit 1; }; cat runs.txt"
        retry_from: implement
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const item = readState(repo, 'hello').nodes.units.items.a
  assert.equal(item.status, 'done')
  assert.equal(item.failure, undefined, 'a failure that was sent back is not the item\'s failure')
  assert.equal(item.nodes.implement.runs, 2)
  assert.equal(item.nodes.check.runs, 2)
  assert.equal(item.nodes.check.output, 'run\nrun', 'the second run built on the first in the same worktree')
  assert.ok(repo.runFileExists('hello', 'logs/a/implement-2/command.sh'))
  assert.ok(repo.runFileExists('hello', 'logs/a/check-2/combined.log'))
  const events = repo.runFile('hello', 'events.log')
  assert.match(events, / {2}a +check#1 +fail +/)
  assert.match(events, / {2}a +implement#2 +ok +/)
  assert.match(events, / {2}a +check#2 +ok +/)
})

test('every failure that points at a retry target shares its one max_runs budget; when it is used up the item is quarantined', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        shell: "echo run >> runs.txt"
        max_runs: 2
      - id: first
        shell: "[ $(wc -l < runs.txt) -ge 2 ] || { echo 'first wants a second run'; exit 1; }"
        retry_from: implement
      - id: second
        shell: "echo 'second always fails'; exit 1"
        retry_from: implement
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const item = readState(repo, 'hello').nodes.units.items.a
  assert.equal(item.status, 'quarantined')
  assert.equal(item.reason, 'budget used up')
  assert.equal(item.nodes.implement.runs, 2)
  assert.equal(item.nodes.first.runs, 2)
  assert.equal(item.nodes.second.runs, 1)
  assert.match(repo.runFile('hello', 'events.log'), / {2}a +- +fail +quarantined: budget used up/)
})

test('max_runs defaults to 1: a failure pointing at a target that has run once quarantines the item', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: implement, shell: "true" }
      - { id: check, shell: "exit 1", retry_from: implement }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const item = readState(repo, 'hello').nodes.units.items.a
  assert.equal(item.reason, 'budget used up')
  assert.equal(item.nodes.implement.runs, 1)
})

test('last_failure is empty on a retry target\'s first run and holds the last failure\'s text after', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ writes: { 'work.txt': 'one\n' } }, { writes: { 'work.txt': 'two\n' } }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
gates:
  unit:
    checks:
      - { id: tests, run: "grep -q two work.txt || { echo 'expected two in work.txt'; exit 1; }" }
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        agent: "Implement {{item.id}}. Last failure: [{{last_failure}}]"
        max_runs: 2
      - id: unit_gate
        gate: unit
        retry_from: implement
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const prompts = repo.claudeSessions().map((c) => c.prompt)
  assert.equal(prompts.length, 2)
  assert.match(prompts[0], /Last failure: \[\]/)
  assert.match(prompts[1], /Last failure: \[check tests failed\nexpected two in work.txt\n?\]/)
  assert.equal(repo.runFile('hello', 'logs/a/implement-2/prompt.md').includes('expected two in work.txt'), true)
})

test('an on_failure handler runs in the caller\'s item and worktree before the failure counts, and its changes are committed', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
handlers:
  - id: reset
    shell: "echo '{{item.id}} {{implement.output}} {{last_failure}}' > reset.txt; pwd -P"
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: implement, shell: "echo built-{{item.id}}" }
      - id: check
        shell: "[ {{item.id}} != a ] || { echo 'a is broken'; exit 1; }"
        on_failure: [reset]
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const s = readState(repo, 'hello')
  const a = s.nodes.units.items.a
  assert.equal(a.status, 'quarantined', 'the failure still counts')
  assert.equal(a.reason, 'check failed')
  assert.equal(a.nodes.reset.runs, 1)
  assert.equal(a.nodes.reset.output, a.worktree, 'the handler ran in the item\'s worktree')
  assert.equal(repo.git('show', 'pf/hello-a:reset.txt'), 'a built-a a is broken')
  assert.equal(repo.git('log', '-1', '--format=%s', 'pf/hello-a'), 'reset: hello/a')
  assert.equal(s.nodes.units.items.b.status, 'done')
  assert.equal(s.nodes.units.items.b.nodes.reset, undefined, 'a handler never runs in sequence')
  assert.equal(s.nodes.reset, undefined)
  const events = repo.runFile('hello', 'events.log')
  assert.match(events, / {2}a +reset#1 +ok +exit 0 · committed/)
  assert.ok(events.indexOf('reset#1') < events.indexOf('quarantined'), 'the handler runs before the failure counts')
  assert.ok(repo.runFileExists('hello', 'logs/a/reset-1/command.sh'))
})

test('top-level nodes retry and run handlers too, in the run worktree', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
handlers:
  - id: note
    shell: "echo '{{last_failure}}' >> notes.txt"
nodes:
  - id: implement
    shell: "echo run >> runs.txt; echo '[{{last_failure}}]'"
    max_runs: 2
  - id: check
    shell: "[ $(wc -l < runs.txt) -ge 2 ] || { echo 'one run is not enough'; exit 1; }"
    retry_from: implement
    on_failure: [note]
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = readState(repo, 'hello')
  assert.equal(s.status, 'finished')
  assert.equal(s.nodes.implement.runs, 2)
  assert.equal(s.nodes.implement.output, '[one run is not enough]')
  assert.equal(s.nodes.note.runs, 1)
  assert.equal(repo.git('show', 'pf/hello:notes.txt'), 'one run is not enough')
  assert.deepEqual(repo.git('log', '--format=%s', 'pf/hello').split('\n').slice(0, 4), ['implement: hello', 'note: hello', 'implement: hello', 'initial'])
  const events = repo.runFile('hello', 'events.log')
  assert.match(events, / {2}run +note#1 +ok +/)
  assert.match(events, / {2}run +check#2 +ok +/)
})

test('a top-level node with no budget left leaves the run waiting', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - { id: implement, shell: "true" }
  - { id: check, shell: "exit 1", retry_from: implement }
  - { id: after, shell: "true" }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const s = readState(repo, 'hello')
  assert.equal(s.nodes.implement.runs, 1)
  assert.equal(s.nodes.after.status, 'pending')
  assert.match(repo.runFile('hello', 'events.log'), /run waiting · needs-you · check failed · budget used up/)
})

test('last_failure belongs to the retry target the failure was sent back to: another target\'s first run sees it empty', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    shell: "echo run >> runs.txt; echo '[{{last_failure}}]'"
    max_runs: 2
  - id: check
    shell: "[ $(wc -l < runs.txt) -ge 2 ] || { echo 'one run is not enough'; exit 1; }"
    retry_from: implement
  - id: polish
    shell: "echo '[{{last_failure}}]'"
  - { id: lint, shell: "true", retry_from: polish }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = readState(repo, 'hello')
  assert.equal(s.nodes.implement.output, '[one run is not enough]')
  assert.equal(s.nodes.polish.output, '[]')
})

test('a failing for-each runs its on_failure handlers in the run worktree, and the failure still counts', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
handlers:
  - id: note
    shell: "echo 'noted: {{last_failure}}' > notes.txt"
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    on_failure: [note]
    nodes:
      - { id: check, shell: "exit 1" }
  - { id: after, shell: "true" }
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const s = readState(repo, 'hello')
  assert.equal(s.nodes.units.items.a.status, 'quarantined')
  assert.equal(s.nodes.note.runs, 1)
  assert.match(repo.git('show', 'pf/hello:notes.txt'), /^noted: /)
  assert.equal(s.nodes.after.status, 'skipped', 'the failure still counts')
})
