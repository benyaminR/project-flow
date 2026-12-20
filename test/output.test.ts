import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TestRepo } from './test-repo.ts'

test('a non-TTY start prints the events.log lines, then a plain exit summary', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: first
    shell: echo one > one.txt
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const events = repo.runFile('hello', 'events.log')
  assert.ok(r.stdout.startsWith(events), 'stdout begins with the event lines')
  const summary = r.stdout.slice(events.length)
  assert.match(summary, /finished +hello in \d+s +exit 0/)
  assert.ok(summary.includes(`logs     ${repo.runHome('hello')}/`), summary)
  assert.ok(!r.stdout.includes('\u001b['), 'no colour or redraw')
})

test('a run waiting on you says which node failed and how to see why', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: broken
    shell: "echo 'error: it broke'; exit 1"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4)
  assert.match(r.stdout, /waiting · needs-you +hello .*exit 4/)
  assert.match(r.stdout, /broken failed/)
  assert.match(r.stdout, /error: it broke/)
  assert.ok(r.stdout.includes(`${repo.runHome('hello')}/logs/run/broken-1/`))
})
