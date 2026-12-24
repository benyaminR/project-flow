import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TestRepo } from './test-repo.ts'

test('base and run_branch are templates over the inputs', () => {
  const repo = new TestRepo()
  repo.git('branch', 'release-7')
  repo.git('checkout', '-q', 'release-7')
  repo.write('release.txt', '7\n')
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'release work')
  repo.git('checkout', '-q', 'main')
  repo.writeFlow('stone', `
inputs:
  spec:    { type: number }
  release: { type: string, default: "7" }
base: "release-{{inputs.release}}"
run_branch: "pf/stone-{{inputs.spec}}"
nodes:
  - { id: noop, shell: "true" }
`)

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('rev-parse', 'pf/stone-412'), repo.git('rev-parse', 'release-7'))
  const state = JSON.parse(repo.runFile('stone-412', 'state.json'))
  assert.equal(state.base, 'release-7')
  assert.equal(state.branch, 'pf/stone-412')
})

test('templates render run.id, run.branch, run.base, run.last_green and run.worktree', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: show
    shell: "printf '%s\\\\n' {{run.id}} {{run.branch}} {{run.base}} {{run.last_green}} {{run.worktree}}"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.show.output, ['hello', 'pf/hello', 'main', repo.git('rev-parse', 'main'), `${repo.runHome('hello')}/run`].join('\n'))
})

test("a node's output and status render in later nodes; a dotted path into an output reads it as JSON", () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: |
      echo '[{"id": 7, "title": "first"}, {"id": 9, "tags": ["a", "b"]}]'
  - id: use
    shell: "echo '{{discover.status}} {{discover.output.0.title}} {{discover.output.1.id}} {{discover.output.1.tags}}' > used.txt"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/hello:used.txt'), 'done first 9 ["a","b"]')
})

test('a template path missing at render time fails the node and the run waits on you', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: "echo '{\\"items\\": []}'"
  - id: use
    shell: "echo {{discover.output.title}} > used.txt"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.use.status, 'failed')
  assert.match(state.nodes.use.failure, /\{\{discover\.output\.title\}\}/)
  assert.throws(() => repo.git('show', 'pf/hello:used.txt'))
})

test('run.home renders as the run home, so a node can keep a note outside the repo', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: note
    shell: "printf kept > {{run.home}}/note.md && printf '%s' {{run.home}}"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.note.output, repo.runHome('hello'))
  assert.equal(repo.runFile('hello', 'note.md'), 'kept')
  assert.equal(repo.git('ls-tree', '--name-only', 'pf/hello').includes('note.md'), false)
})
