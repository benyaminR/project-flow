// Top-level nodes that run at the same time (`together`), and what a flow file may name of its own folder (`flow.dir`).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { NAMES } from '../src/names.ts'
import { TestRepo } from './test-repo.ts'

/** Each of the two waits until the other one has started, so they only pass side by side. */
const MEETING = `
run_branch: pf/meet
nodes:
  - { id: before, shell: echo ready }
  - { id: one, together: reviews, shell: 'touch "$HOME/one"; while [ ! -f "$HOME/two" ]; do sleep 0.05; done; echo first', timeout: 20s }
  - { id: two, together: reviews, shell: 'touch "$HOME/two"; while [ ! -f "$HOME/one" ]; do sleep 0.05; done; echo second', timeout: 20s }
  - { id: after, shell: 'echo "{{one.output}} {{two.output}}"' }
`

const nodesOf = (repo: TestRepo, run: string): Record<string, { status: string, runs: number, output?: string }> => JSON.parse(repo.runFile(run, 'state.json')).nodes

test('nodes with the same together run at the same time, and the node after them has what came out of each', () => {
  const repo = new TestRepo()
  repo.writeFlow('meet', MEETING)

  const r = repo.cli('start', 'meet')

  assert.equal(r.code, 0, r.stdout + r.stderr)
  assert.equal(nodesOf(repo, 'meet').after.output, 'first second')
})

test('when one of them fails, the others finish first, and Continue runs only the one that failed', () => {
  const repo = new TestRepo()
  repo.writeFlow('half', `
run_branch: pf/half
nodes:
  - { id: bad, together: reviews, shell: 'test -f "$HOME/fixed"' }
  - { id: good, together: reviews, shell: 'sleep 0.5; echo fine' }
  - { id: after, shell: echo done }
`)

  const r = repo.cli('start', 'half')

  assert.equal(r.code, 4, r.stdout + r.stderr)
  assert.match(r.stdout, /run waiting · needs-you · bad failed/)
  assert.deepEqual(Object.values(nodesOf(repo, 'half')).map((n) => n.status), ['failed', 'done', 'pending'])

  writeFileSync(join(repo.home, 'fixed'), '')
  assert.equal(repo.cli('resume', 'half').code, 0)
  assert.deepEqual(Object.values(nodesOf(repo, 'half')).map((n) => [n.status, n.runs]), [['done', 2], ['done', 1], ['done', 1]])
})

test('sent back to a node before them, all of them run again', () => {
  const repo = new TestRepo()
  repo.writeFlow('again', `
run_branch: pf/again
nodes:
  - { id: work, shell: echo work, max_runs: 2 }
  - { id: one, together: reviews, shell: echo one }
  - { id: two, together: reviews, shell: echo two }
  - { id: gate, retry_from: work, shell: 'if [ -f "$HOME/tried" ]; then true; else touch "$HOME/tried"; false; fi' }
`)

  const r = repo.cli('start', 'again')

  assert.equal(r.code, 0, r.stdout + r.stderr)
  assert.deepEqual(Object.values(nodesOf(repo, 'again')).map((n) => n.runs), [2, 2, 2, 2])
})

test('what runs together can\'t refer to each other, send work back or ask, and only top-level nodes run together', () => {
  const refuse = (yaml: string, message: RegExp): void => {
    const repo = new TestRepo()
    repo.writeFlow('bad', yaml)
    const r = repo.cli('start', 'bad')
    assert.equal(r.code, 2, r.stdout + r.stderr)
    assert.match(r.stderr, message)
    assert.ok(!existsSync(join(repo.home, NAMES.homeFolder)))
  }
  refuse(`
nodes:
  - { id: one, together: x, shell: echo }
  - { id: two, together: x, shell: 'echo {{one.output}}' }
`, /"two": \{\{one\.output\}\} refers to "one", which can't have run yet/)
  refuse(`
nodes:
  - { id: zero, shell: echo }
  - { id: one, together: x, shell: echo, retry_from: zero }
  - { id: two, together: x, agent: hello, can_ask: true }
`, /"one": a node that runs together with others can't have retry_from[\s\S]*"two": a node that runs together with others can't ask/)
  refuse(`
nodes:
  - { id: list, shell: echo }
  - id: each
    for_each: "{{list.output}}"
    nodes: [{ id: one, together: x, shell: echo }]
`, /"one": only a top-level node has together/)
})

test('flow.dir is the folder of the flow file, wherever the node runs', () => {
  const repo = new TestRepo()
  repo.writeFlow('here', `
run_branch: pf/here
nodes:
  - { id: where, shell: 'echo "{{flow.dir}}"' }
`)

  assert.equal(repo.cli('start', 'here').code, 0)

  assert.equal(nodesOf(repo, 'here').where.output, join(repo.dir, NAMES.flowsFolder))
})
