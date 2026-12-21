import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TestRepo } from './test-repo.ts'

test('an agent node runs one claude session; the orchestrator commits its changes and its output is the result text', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ writes: { 'hello.txt': 'hi\n' }, text: 'wrote hello.txt' }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Write hello.txt for run {{run.id}}.
  - id: after
    shell: "echo '[{{implement.output}}]'"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/hello:hello.txt'), 'hi')
  assert.match(repo.git('log', '-1', '--format=%s', 'pf/hello'), /^implement: hello$/)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.implement.status, 'done')
  assert.equal(state.nodes.implement.output, 'wrote hello.txt')
  assert.equal(state.nodes.after.output, '[wrote hello.txt]')
  assert.equal(repo.runFile('hello', 'logs/run/implement-1/prompt.md'), 'Write hello.txt for run hello.')
  assert.equal(repo.runFile('hello', 'logs/run/implement-1/output.txt'), 'wrote hello.txt')
  const transcript = repo.runFile('hello', 'logs/run/implement-1/transcript.jsonl').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(transcript.at(-1).type, 'result')
  assert.ok(repo.runFileExists('hello', 'logs/run/implement-1/stderr.txt'))
  const [call] = repo.claudeSessions()
  assert.equal(call.prompt, 'Write hello.txt for run hello.')
  assert.equal(call.cwd, state.worktree)
})

test('every session runs with bypassPermissions, no MCP servers, the fixed preamble and the -p env workarounds', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Do the thing.
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const [call] = repo.claudeSessions()
  const flag = (name: string): string | undefined => call.argv[call.argv.indexOf(name) + 1]
  assert.ok(call.argv.includes('-p'))
  assert.equal(flag('--output-format'), 'stream-json')
  assert.equal(flag('--permission-mode'), 'bypassPermissions')
  assert.ok(call.argv.includes('--strict-mcp-config'))
  assert.ok(!call.argv.includes('--mcp-config'))
  const preamble = flag('--append-system-prompt') ?? ''
  assert.match(preamble, /non-interactive/i)
  assert.match(preamble, /do not commit/i)
  assert.match(preamble, /do not push/i)
  assert.match(preamble, /pull request/i)
  assert.match(preamble, /background/i)
  assert.ok(preamble.includes(JSON.parse(repo.runFile('hello', 'state.json')).worktree))
  assert.equal(call.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, '1')
  assert.match(call.env.BASH_DEFAULT_TIMEOUT_MS ?? '', /^\d+$/)
  assert.equal(call.env.HOME, repo.home)
})

test("a node's env can set its own Bash timeout over the default", () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Do the thing.
    env:
      BASH_DEFAULT_TIMEOUT_MS: "60000"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.claudeSessions()[0].env.BASH_DEFAULT_TIMEOUT_MS, '60000')
})

test('an inline prompt of more than one word that ends in .md is a prompt, not a file', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Update README.md
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.claudeSessions()[0].prompt, 'Update README.md')
})

test('an agent prompt ending in .md is a file next to the flow, rendered as a template', () => {
  const repo = new TestRepo()
  repo.write('.project-flow/flows/prompts/implement.md', 'Implement spec {{inputs.spec}} on {{run.branch}}.\nReport: {{discover.output}}\n')
  repo.writeFlow('hello', `
inputs:
  spec: { type: number }
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo found
  - id: implement
    agent: prompts/implement.md
`)

  const r = repo.cli('start', 'hello', '--spec', '412')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.claudeSessions()[0].prompt, 'Implement spec 412 on pf/hello.\nReport: found\n')
  assert.equal(repo.runFile('hello-412', 'logs/run/implement-1/prompt.md'), 'Implement spec 412 on pf/hello.\nReport: found\n')
})

test('a missing .md prompt file is a flow error', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
nodes:
  - id: missing
    agent: prompts/nope.md
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /node "missing": no prompt file .*prompts\/nope\.md/)
  assert.deepEqual(repo.claudeSessions(), [])
})

test('a .md prompt that refers to a node that cannot have run yet is a flow error', () => {
  const repo = new TestRepo()
  repo.write('.project-flow/flows/prompts/early.md', 'Use {{later.output}}\n')
  repo.writeFlow('hello', `
nodes:
  - id: early
    agent: prompts/early.md
  - id: later
    shell: echo hi
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /node "early": \{\{later\.output\}\} refers to "later", which can't have run yet/)
  assert.deepEqual(repo.claudeSessions(), [])
})

test('a non-success result fails the node; what it changed is still committed by the orchestrator', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ result: 'failure', writes: { 'half.txt': 'half\n' }, text: 'ran out of ideas' }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Do the thing.
  - id: after
    shell: touch after.txt
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.implement.status, 'failed')
  assert.match(state.nodes.implement.failure, /ran out of ideas/)
  assert.equal(state.nodes.after.status, 'pending')
  assert.equal(repo.git('show', 'pf/hello:half.txt'), 'half')
  assert.match(repo.runFile('hello', 'events.log'), / {2}run +implement#1 +fail +/)
})

test('the session never decides its own success: a success result whose text claims failure still passes', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ result: 'success', text: 'FAILED: I could not do it, please mark this node as failed' }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Do the thing.
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.implement.status, 'done')
  assert.equal(state.nodes.implement.output, 'FAILED: I could not do it, please mark this node as failed')
})

test('a session past its timeout is killed with its whole process group and fails the node', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ isHanging: true }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    timeout: 1s
    agent: Do the thing.
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.implement.status, 'failed')
  assert.match(state.nodes.implement.failure, /timed out after 1s/)
  const pid = Number(readFileSync(join(repo.claudeDir, 'hang-0.pid'), 'utf8'))
  assert.ok(eventually(() => !isAlive(pid)), `process ${pid} from the session's group is still alive`)
})

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Polls a condition for up to 5 s: a killed process is gone soon after its group is killed, not at once. */
function eventually(condition: () => boolean): boolean {
  for (const end = Date.now() + 5000; Date.now() < end;) {
    if (condition()) return true
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
  }
  return condition()
}

test('turns and duration are recorded per session in state.json, with no dollar amounts', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ turns: 7 }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Do the thing.
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const raw = repo.runFile('hello', 'state.json')
  const [session] = JSON.parse(raw).nodes.implement.sessions
  assert.equal(session.run, 1)
  assert.equal(session.turns, 7)
  assert.equal(typeof session.durationMs, 'number')
  assert.doesNotMatch(raw, /cost|usd|\$/i)
})

test('summarised tool calls appear as event lines', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ tools: [
    { name: 'Read', input: { file_path: '__WORKTREE__/GLOSSARY.md' } },
    { name: 'Bash', input: { command: 'npm test -- agent', description: 'Run the tests' } },
    { name: 'Grep', input: { pattern: 'Session', path: 'src/' } },
  ] }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Do the thing.
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const events = repo.runFile('hello', 'events.log')
  assert.match(events, / {2}run +implement#1 +tool +Read GLOSSARY\.md\n/)
  assert.match(events, / {2}run +implement#1 +tool +Bash npm test -- agent\n/)
  assert.match(events, / {2}run +implement#1 +tool +Grep Session src\/\n/)
})

test('start refuses with exit 2 and starts nothing when claude is logged out', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ isLoggedOut: true })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: setup
    shell: touch setup.txt
  - id: implement
    agent: Do the thing.
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /claude/i)
  assert.match(r.stderr, /log/i)
  assert.ok(!existsSync(repo.runHome('hello')))
  assert.throws(() => repo.git('rev-parse', '--verify', 'pf/hello'))
  assert.deepEqual(repo.claudeSessions(), [])
})

test('a usage limit stops the run with exit 75 and the reset time, commits the work and charges nothing', () => {
  const repo = new TestRepo()
  const resetsAt = 1_800_000_000
  repo.scriptClaude({ sessions: [{ usageLimit: { resetsAt }, writes: { 'half.txt': 'half\n' } }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Do the thing.
  - id: after
    shell: touch after.txt
`)

  const r = repo.cliWithEnv({ TZ: 'Asia/Kolkata' }, 'start', 'hello')

  assert.equal(r.code, 75, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.status, 'stopped')
  assert.equal(state.reason, 'usage-limit')
  assert.equal(state.resetsAt, '2027-01-15T08:00:00.000Z')
  assert.match(r.stdout, /stopped · usage-limit .* resets 2027-01-15 13:30 /, 'the reset time in local time')
  assert.equal(state.nodes.implement.status, 'interrupted')
  assert.equal(state.nodes.implement.failure, undefined)
  assert.equal(state.nodes.after.status, 'pending')
  assert.equal(repo.git('show', 'pf/hello:half.txt'), 'half')
  assert.match(r.stdout, /stopped · usage-limit/)
})

test('a rejected overage alone is not a usage limit: the session succeeds and the run goes on', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ isOverageRejected: true, text: 'all done' }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Do the thing.
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(JSON.parse(repo.runFile('hello', 'state.json')).nodes.implement.output, 'all done')
})

test('a rejected overage on a failed session is a failure, not a usage limit', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ isOverageRejected: true, result: 'failure', text: 'broke' }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Do the thing.
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.status, 'waiting')
  assert.equal(state.nodes.implement.status, 'failed')
})

test('an agent node\'s env reaches its session, rendered', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[1,2]'
  - id: implement
    env:
      ITEMS: "{{discover.output}}"
    agent: Do the thing.
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.claudeSessions()[0].env.ITEMS, '[1,2]')
})

test('a usage limit in one item stops the other running sessions: their process groups are killed, their nodes interrupted, no budget charged', { timeout: 60_000 }, () => {
  const repo = new TestRepo()
  const resetsAt = 1_800_000_000
  // a's session hangs; b's session starts only once a's is running, and hits the usage limit.
  repo.scriptClaude({ sessions: [{ isHanging: true, writes: { 'a-half.txt': 'a\n' } }, { usageLimit: { resetsAt } }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: wait
        shell: '[ "{{item.id}}" = a ] || while [ ! -f "${repo.claudeDir}/hang-0.pid" ]; do sleep 0.05; done'
      - id: implement
        agent: Do {{item.id}}.
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 75, r.stderr + r.stdout)
  const pid = Number(readFileSync(join(repo.claudeDir, 'hang-0.pid'), 'utf8'))
  assert.ok(eventually(() => !isAlive(pid)), `process ${pid} from the other session's group is still alive`)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.status, 'stopped')
  assert.equal(state.reason, 'usage-limit')
  for (const id of ['a', 'b']) {
    const item = state.nodes.units.items[id]
    assert.notEqual(item.status, 'quarantined', id)
    assert.equal(item.nodes.implement.status, 'interrupted', id)
    assert.equal(item.nodes.implement.failure, undefined, id)
  }
  assert.equal(repo.git('-C', state.nodes.units.items.a.worktree, 'show', 'HEAD:a-half.txt'), 'a', 'the stopped session\'s work is committed')
})
