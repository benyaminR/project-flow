import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TestRepo } from './test-repo.ts'

test('start <name> runs top-level shell nodes in list order on the run branch and finishes', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: first
    shell: echo one >> order.txt
  - id: second
    shell: echo two >> order.txt
`)
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'add flow')

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /finished/)
  assert.equal(repo.git('show', 'pf/hello:order.txt'), 'one\ntwo')
})

test('the run branch is cut from the default branch and the working copy is never touched', () => {
  const repo = new TestRepo()
  repo.git('checkout', '-q', '-b', 'feature')
  repo.write('feature.txt', 'feature work\n')
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'feature')
  repo.write('dirty.txt', 'uncommitted\n')
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: touch
    shell: echo changed > README.md
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('rev-parse', 'pf/hello~1'), repo.git('rev-parse', 'main'))
  assert.equal(repo.git('branch', '--show-current'), 'feature')
  assert.equal(repo.read('README.md'), '# test repo\n')
  assert.equal(repo.read('dirty.txt'), 'uncommitted\n')
})

test('base picks the branch the run branch is cut from', () => {
  const repo = new TestRepo()
  repo.git('branch', 'develop')
  repo.git('checkout', '-q', 'develop')
  repo.write('develop.txt', 'x\n')
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'develop work')
  repo.git('checkout', '-q', 'main')
  repo.writeFlow('hello', `
base: develop
run_branch: pf/hello
nodes:
  - id: noop
    shell: "true"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('rev-parse', 'pf/hello'), repo.git('rev-parse', 'develop'))
})

test('the orchestrator commits after each node that left changes, naming the node; a node with no changes makes no commit', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: write_a
    shell: echo a > a.txt
  - id: look_only
    shell: ls
  - id: write_b
    shell: echo b > b.txt
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const subjects = repo.git('log', '--format=%s', 'main..pf/hello').split('\n')
  assert.equal(subjects.length, 2)
  assert.match(subjects[0], /write_b/)
  assert.match(subjects[1], /write_a/)
  assert.equal(repo.git('show', 'pf/hello:a.txt'), 'a')
})

test('start ./path.yaml runs a flow file outside the flows folder', () => {
  const repo = new TestRepo()
  repo.write('try/mine.yaml', `
run_branch: pf/mine
nodes:
  - id: write
    shell: echo hi > hi.txt
`)

  const r = repo.cli('start', './try/mine.yaml')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/mine:hi.txt'), 'hi')
})

test('a non-zero exit fails the node, leaves the run waiting on you, and records the output tail as the failure', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: broken
    shell: "echo compiling; echo 'error: it broke' >&2; exit 3"
  - id: after
    shell: echo never > never.txt
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.match(r.stdout, /waiting/)
  assert.match(r.stdout, /needs-you/)
  assert.throws(() => repo.git('show', 'pf/hello:never.txt'))
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.status, 'waiting')
  assert.equal(state.reason, 'needs-you')
  assert.equal(state.nodes.broken.status, 'failed')
  assert.match(state.nodes.broken.failure, /compiling\nerror: it broke/)
  assert.equal(state.nodes.after.status, 'pending')
})

test('a second start with the same run id is refused and leaves the earlier run untouched', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: touch
    shell: echo hi > hi.txt
`)
  assert.equal(repo.cli('start', 'hello').code, 0)
  const before = repo.runFile('hello', 'state.json')

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /a run "hello" already exists \(finished\)/)
  assert.match(r.stderr, /git branch -D pf\/hello/)
  assert.equal(repo.runFile('hello', 'state.json'), before)
})
