import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TestRepo } from './test-repo.ts'

test('env reaches the shell, rendered, so free text can be handed over safely as "$VAR"', () => {
  const repo = new TestRepo()
  repo.write('report.txt', 'it\'s "done"; rm -rf nothing `and` $HOME\n')
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'report')
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: report
    shell: cat report.txt
  - id: use
    env:
      REPORT: "{{report.output}}"
      STATUS: "{{report.status}}"
    shell: 'printf "%s|%s" "$STATUS" "$REPORT" > used.txt'
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/hello:used.txt'), 'done|it\'s "done"; rm -rf nothing `and` $HOME')
})

test('every shell gets PROJECT_FLOW_DRY_RUN=0 on a real run', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: show
    shell: 'echo "dry=$PROJECT_FLOW_DRY_RUN"'
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(JSON.parse(repo.runFile('hello', 'state.json')).nodes.show.output, 'dry=0')
})

test('shell templates are pasted raw, unquoted', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  words: { type: string, default: "one two three" }
run_branch: pf/hello
nodes:
  - id: count
    shell: 'for w in {{inputs.words}}; do echo "$w"; done | wc -l | tr -d " "'
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(JSON.parse(repo.runFile('hello', 'state.json')).nodes.count.output, '3')
})

test('when: false skips the node, its status is skipped and its output is empty', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  pr: { type: boolean, default: true }
run_branch: pf/hello
nodes:
  - id: open_pr
    when: "{{inputs.pr}}"
    shell: echo opened > pr.txt
  - id: after
    shell: "echo '[{{open_pr.status}}][{{open_pr.output}}]'"
`)

  const r = repo.cli('start', 'hello', '--no-pr')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.throws(() => repo.git('show', 'pf/hello:pr.txt'))
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.open_pr.status, 'skipped')
  assert.equal(state.nodes.after.output, '[skipped][]')
  assert.match(repo.runFile('hello', 'events.log'), / {2}run +open_pr#1 +skip +/)
})

test('when: true runs the node', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  pr: { type: boolean, default: true }
run_branch: pf/hello
nodes:
  - id: open_pr
    when: "{{inputs.pr}}"
    shell: echo opened > pr.txt
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/hello:pr.txt'), 'opened')
})

test('when that renders anything but true or false fails the node', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  pr: { type: string, default: "yes" }
run_branch: pf/hello
nodes:
  - id: open_pr
    when: "{{inputs.pr}}"
    shell: echo opened > pr.txt
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.open_pr.status, 'failed')
  assert.match(state.nodes.open_pr.failure, /when must render true or false, got "yes"/)
  assert.throws(() => repo.git('show', 'pf/hello:pr.txt'))
})

test('continue_on_error lets the run continue past a failure; the failed output is empty', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: report
    continue_on_error: true
    shell: "echo partial; exit 1"
  - id: pr
    env:
      REPORT: "{{report.output}}"
      REPORT_STATUS: "{{report.status}}"
    shell: 'echo "[$REPORT_STATUS][$REPORT]" > pr.txt'
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/hello:pr.txt'), '[failed][]')
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.status, 'finished')
  assert.equal(state.nodes.report.status, 'failed')
})

test('continue_on_error must be a boolean', () => {
  const repo = new TestRepo()
  repo.writeFlow('bad', `
run_branch: pf/bad
nodes:
  - { id: a, shell: "true", continue_on_error: "yes" }
`)

  const r = repo.cli('start', 'bad')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /node "a": continue_on_error must be true or false/)
})

test("a node's env can't override PROJECT_FLOW_DRY_RUN", () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: show
    env: { PROJECT_FLOW_DRY_RUN: "1" }
    shell: 'echo "dry=$PROJECT_FLOW_DRY_RUN"'
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(JSON.parse(repo.runFile('hello', 'state.json')).nodes.show.output, 'dry=0')
})

test('a timeout counts as a failure even when the command catches TERM and exits 0', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: stuck
    timeout: 1s
    shell: "trap 'exit 0' TERM; sleep 30 & wait"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.stuck.status, 'failed')
  assert.match(state.nodes.stuck.failure, /timed out after 1s/)
})

test('a node past its timeout is killed, with everything it started, and counts as a failure', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: stuck
    timeout: 1s
    shell: "sleep 30; echo late > late.txt"
  - id: after
    shell: echo never > never.txt
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.stuck.status, 'failed')
  assert.match(state.nodes.stuck.failure, /timed out after 1s/)
  assert.equal(state.nodes.after.status, 'pending')
})

test('defaults.timeout applies to nodes without their own timeout', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
defaults:
  timeout: 1s
nodes:
  - id: quick
    timeout: 1m
    shell: "sleep 2; echo ok"
  - id: stuck
    continue_on_error: true
    shell: "sleep 30"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.quick.status, 'done')
  assert.equal(state.nodes.stuck.status, 'failed')
  assert.match(state.nodes.stuck.failure, /timed out after 1s/)
})

test('defaults.blocked_commands are refused to every agent session, and must be plain commands', () => {
  const repo = new TestRepo()
  const flow = (blocked: string): string => `
run_branch: pf/hello
defaults:
  blocked_commands: ${blocked}
nodes:
  - id: implement
    agent: Do the thing.
`
  repo.writeFlow('hello', flow('["*stryker run*", "npm run slow *"]'))
  const r = repo.cli('start', 'hello')
  assert.equal(r.code, 0, r.stderr + r.stdout)
  const { argv } = repo.claudeSessions()[0]
  const at = argv.indexOf('--disallowedTools')
  assert.deepEqual(argv.slice(at + 1, at + 4), ['Bash(*stryker run*)', 'Bash(npm run slow *)', '--strict-mcp-config'])

  repo.writeFlow('bad', flow('["a), Edit(b"]'))
  const bad = repo.cli('start', 'bad')
  assert.equal(bad.code, 2, bad.stderr + bad.stdout)
  assert.match(bad.stderr, /"defaults": blocked_commands must be a list of commands, without brackets or commas/)
})

test('a timeout that is not a duration is a flow error', () => {
  const repo = new TestRepo()
  repo.writeFlow('bad', `
run_branch: pf/bad
defaults:
  timeout: soon
nodes:
  - { id: a, shell: "true", timeout: 5 }
`)

  const r = repo.cli('start', 'bad')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /"defaults": timeout must be a duration like 30s, 45m or 2h, got "soon"/)
  assert.match(r.stderr, /node "a": timeout must be a duration like 30s, 45m or 2h, got "5"/)
})
