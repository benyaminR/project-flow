import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { NAMES } from '../src/names.ts'
import { TestRepo } from './test-repo.ts'

function refuses(yaml: string, message: RegExp): void {
  const repo = new TestRepo()
  repo.writeFlow('bad', yaml)

  const r = repo.cli('start', 'bad')

  assert.equal(r.code, 2, r.stdout + r.stderr)
  assert.match(r.stderr, message)
  assert.equal(r.stdout, '', 'nothing ran')
  assert.ok(!existsSync(join(repo.home, NAMES.runHome)), 'no run home is created')
  assert.equal(repo.git('branch', '--list', 'pf/bad'), '', 'no run branch is created')
}

test('an unknown top-level key is refused', () => {
  refuses(`
run_branch: pf/bad
nodez: []
nodes:
  - { id: a, shell: "touch ran" }
`, /unknown key "nodez"/)
})

test('an unknown key on a node is refused', () => {
  refuses(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran", retries: 3 }
`, /node "a": unknown key "retries"/)
})

test('top-level x- keys are ignored and can hold YAML anchors', () => {
  const repo = new TestRepo()
  repo.writeFlow('ok', `
run_branch: pf/ok
x-commands:
  hello: &hello "echo hi > hi.txt"
nodes:
  - { id: a, shell: *hello }
`)

  const r = repo.cli('start', 'ok')

  assert.equal(r.code, 0, r.stdout + r.stderr)
  assert.equal(repo.git('show', 'pf/ok:hi.txt'), 'hi')
})

test('an x- key on a node is still unknown', () => {
  refuses(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran", x-note: hi }
`, /node "a": unknown key "x-note"/)
})

test('a node without an id is refused', () => {
  refuses(`
run_branch: pf/bad
nodes:
  - { shell: "touch ran" }
`, /node 1: missing id/)
})

test('a duplicate id is refused', () => {
  refuses(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran" }
  - { id: a, shell: "touch ran2" }
`, /duplicate id "a"/)
})

test('a node with no payload key is refused', () => {
  refuses(`
run_branch: pf/bad
nodes:
  - { id: a, timeout: 5m }
`, /node "a": needs exactly one of agent, shell, gate, merge/)
})

test('a timeout that is not a duration is refused', () => {
  refuses(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran", timeout: 5 minutes }
`, /node "a": timeout "5 minutes" is not a duration/)
})

test('a node with two payload keys is refused', () => {
  refuses(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran", agent: prompts/a.md }
`, /node "a": needs exactly one of agent, shell, gate, merge/)
})

test('every flow error is reported at once', () => {
  refuses(`
run_branch: pf/bad
nodez: []
nodes:
  - { shell: "touch ran" }
  - { id: b, shell: "touch ran", agent: x.md }
`, /unknown key "nodez"[\s\S]*missing id[\s\S]*node "b": needs exactly one/)
})

test('a flow that does not exist is refused', () => {
  const repo = new TestRepo()

  const r = repo.cli('start', 'nope')

  assert.equal(r.code, 2)
  assert.match(r.stderr, /no flow "nope"/)
  assert.ok(r.stderr.includes(`${NAMES.flowsDir}/nope.yaml`))
})

test('a template in run_branch is refused until templates are built', () => {
  refuses(`
run_branch: "pf/{{run.id}}"
nodes:
  - { id: a, shell: "touch ran" }
`, /"run_branch": templates are not supported yet/)
})
