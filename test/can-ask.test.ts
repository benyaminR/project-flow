// An agent with `can_ask`: it asks rounds of questions while it works, and the answers go to its own session.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { RunState } from '../src/store.ts'
import { TestRepo, waitFor } from './test-repo.ts'

/** Answers a question as the helper does: a file in the run home, under the question's id. */
function answer(repo: TestRepo, runId: string, questionId: string, body: unknown): void {
  const path = join(repo.runHome(runId), 'answers', `${questionId}.json`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(body))
}

const readState = (repo: TestRepo, runId: string): RunState => JSON.parse(repo.runFile(runId, 'state.json'))

/** The session a call continued, or null for a new session. */
const continued = (argv: string[]): string | null => argv.includes('--resume') ? argv[argv.indexOf('--resume') + 1] : null

/** The system prompt a session was started with. */
const preamble = (argv: string[]): string => argv[argv.indexOf('--append-system-prompt') + 1]

const GRILL = `
run_branch: pf/grill
nodes:
  - id: grill
    agent: Grill me about my idea.
    can_ask: true
  - id: after
    shell: "printf '%s' '{{grill.output}}' > out.txt"
`

test('a can_ask agent is taught to end every turn with questions or <finished/>, and its final output is what comes before the marker', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: 'The idea is clear.\n<finished/>' }, { text: 'plain' }] })
  repo.writeFlow('grill', GRILL)
  repo.writeFlow('plain', 'run_branch: pf/plain\nnodes:\n  - id: work\n    agent: Do it.\n')

  const r = repo.cli('start', 'grill')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const [session] = repo.claudeSessions()
  assert.match(preamble(session.argv), /<finished\/>/)
  assert.match(preamble(session.argv), /<questions>/)
  assert.doesNotMatch(preamble(session.argv), /never ask one/)
  assert.equal(readState(repo, 'grill').nodes.grill.output, 'The idea is clear.')
  assert.equal(repo.git('show', 'pf/grill:out.txt'), 'The idea is clear.')

  assert.equal(repo.cli('start', 'plain').code, 0)
  const plain = repo.claudeSessions()[1]
  assert.match(preamble(plain.argv), /never ask one/)
  assert.doesNotMatch(preamble(plain.argv), /<finished\/>/)
})

const ROUND = `I need to know two things.
<questions>
[
  { "title": "Users", "question": "Who uses it?", "options": [
    { "label": "Teams", "explanation": "Several people share it." },
    { "label": "One person", "explanation": "Private." }
  ], "recommended": "Teams", "why": "It grows better." },
  { "title": "Name", "question": "What is it called?" }
]
</questions>`

test('a round of questions waits for its answers, which go to the same session as its next message; later nodes see only the final output', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: ROUND }, { text: 'Spec: a team app called Potluck.\n<finished/>' }] })
  repo.writeFlow('grill', GRILL)

  const first = repo.cli('start', 'grill')

  assert.equal(first.code, 4, first.stderr + first.stdout)
  const waiting = readState(repo, 'grill')
  assert.equal(waiting.status, 'waiting')
  assert.equal(waiting.reason, 'question')
  assert.equal(waiting.nodes.grill.status, 'asking')
  assert.equal(waiting.nodes.after.status, 'pending')
  const asked = JSON.parse(repo.runFile('grill', 'questions/run/grill-1.1.json'))
  assert.equal(asked.id, 'run/grill-1.1')
  assert.equal(asked.node, 'grill')
  assert.equal(asked.isApproval, false)
  assert.deepEqual(asked.questions.map((q: { title: string }) => q.title), ['Users', 'Name'])
  assert.equal(asked.questions[0].recommended, 'Teams')

  answer(repo, 'grill', 'run/grill-1.1', { answers: ['Teams', 'Potluck'] })
  const resumed = repo.cli('resume', 'grill')

  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout)
  assert.doesNotMatch(resumed.stdout, /grill#1 +start +agent session/, 'no new session starts for an answered round')
  assert.match(resumed.stdout, /grill#1 +start +round 1 answered · continuing its session/)
  const sessions = repo.claudeSessions()
  assert.equal(sessions.length, 2)
  assert.equal(continued(sessions[1].argv), 'fake-0')
  assert.match(sessions[1].prompt, /Who uses it\?[\s\S]*Teams/)
  assert.match(sessions[1].prompt, /What is it called\?[\s\S]*Potluck/)
  const done = readState(repo, 'grill')
  assert.equal(done.status, 'finished')
  assert.equal(done.nodes.grill.runs, 1)
  assert.equal(done.nodes.grill.output, 'Spec: a team app called Potluck.')
  assert.equal(repo.git('show', 'pf/grill:out.txt'), 'Spec: a team app called Potluck.')
})

test('a turn that ends with neither questions nor <finished/> is told what was wrong twice, in the same session, then the node fails', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: 'All done, I think.' }, { text: '<questions>\n[{"title": "Users"}]\n</questions>' }, { text: 'Still no marker.' }] })
  repo.writeFlow('grill', GRILL)

  const r = repo.cli('start', 'grill')

  assert.notEqual(r.code, 0)
  const sessions = repo.claudeSessions()
  assert.equal(sessions.length, 3)
  assert.equal(continued(sessions[1].argv), 'fake-0')
  assert.equal(continued(sessions[2].argv), 'fake-0')
  assert.match(sessions[1].prompt, /neither a <questions> block nor <finished\/>/)
  assert.match(sessions[1].prompt, /<finished\/>/)
  assert.match(sessions[2].prompt, /Question 1 needs a "title" and a "question"/)
  const state = readState(repo, 'grill')
  assert.equal(state.nodes.grill.status, 'failed')
  assert.match(state.nodes.grill.failure ?? '', /neither a <questions> block nor <finished\/>/)
  assert.equal(state.nodes.after.status, 'pending')
})

test('a correction that brings a readable round is asked like any other round', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: 'Who uses it?' }, { text: ROUND }] })
  repo.writeFlow('grill', GRILL)

  assert.equal(repo.cli('start', 'grill').code, 4)
  assert.equal(repo.runFileExists('grill', 'questions/run/grill-1.1.json'), true)
})

test('a round can carry the small things the agent decided by itself: they are listed with the questions, and a changed one reaches the session', () => {
  const repo = new TestRepo()
  const round = `<questions>
{"questions": [{ "title": "Name", "question": "What is it called?" }],
 "decided": ["Dates are shown as 22 Dec 2026", "The list is sorted by name"]}
</questions>`
  repo.scriptClaude({ sessions: [{ text: round }, { text: 'Done.\n<finished/>' }] })
  repo.writeFlow('grill', GRILL)

  assert.equal(repo.cli('start', 'grill').code, 4)
  const asked = JSON.parse(repo.runFile('grill', 'questions/run/grill-1.1.json'))
  assert.deepEqual(asked.questions.map((q: { title: string }) => q.title), ['Name'])
  assert.deepEqual(asked.decided, ['Dates are shown as 22 Dec 2026', 'The list is sorted by name'])

  answer(repo, 'grill', 'run/grill-1.1', { answers: ['Potluck'], decided: ['Dates are shown as 22 Dec 2026', 'The list is sorted by date'] })
  const resumed = repo.cli('resume', 'grill')

  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout)
  const prompt = repo.claudeSessions()[1].prompt
  assert.match(prompt, /Dates are shown as 22 Dec 2026[^\n]*kept/)
  assert.match(prompt, /The list is sorted by name[^\n]*changed[^\n]*The list is sorted by date/)
})

test('a round with an empty list and nothing decided is not readable', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: '<questions>\n[]\n</questions>' }, { text: 'Done.\n<finished/>' }] })
  repo.writeFlow('grill', GRILL)

  assert.equal(repo.cli('start', 'grill').code, 0)
  assert.match(repo.claudeSessions()[1].prompt, /<finished\/>/)
})

test('files attached to an answer are named to the session, where they lie in the run home', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: ROUND }, { text: 'Done.\n<finished/>' }] })
  repo.writeFlow('grill', GRILL)
  assert.equal(repo.cli('start', 'grill').code, 4)
  const sketch = join(repo.runHome('grill'), 'attachments', 'run', 'grill-1.1', 'sketch.png')
  mkdirSync(dirname(sketch), { recursive: true })
  writeFileSync(sketch, 'png')

  answer(repo, 'grill', 'run/grill-1.1', { answers: ['Teams', 'Potluck'], attachments: [sketch] })
  const resumed = repo.cli('resume', 'grill')

  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout)
  assert.match(repo.claudeSessions()[1].prompt, new RegExp(`attached[\\s\\S]*${sketch.replaceAll('.', '\\.')}`))
})

test('inside a for-each several items ask at once; each answer goes to its own item\'s session', () => {
  const repo = new TestRepo()
  // Each session reads its prompt: a first turn asks about its item, a turn with answers finishes with them.
  repo.scriptClaude({ sessions: [{ run: `
case "$FAKE_CLAUDE_PROMPT" in
  *"answered your questions"*) printf '%s\\n' "$FAKE_CLAUDE_PROMPT" | sed -n 's/^ *Answer: //p'; echo '<finished/>' ;;
  *) item=$(printf '%s' "$FAKE_CLAUDE_PROMPT" | sed -n 's/^Item: //p'); printf '<questions>\\n[{"title": "%s", "question": "How should %s look?"}]\\n</questions>\\n' "$item" "$item" ;;
esac` }] })
  repo.writeFlow('items', `
run_branch: pf/items
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: build
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: grill
        agent: "Item: {{item.id}}"
        can_ask: true
      - id: note
        shell: "printf '%s' '{{grill.output}}' > note-{{item.id}}.txt"
`)

  const first = repo.cli('start', 'items')

  assert.equal(first.code, 4, first.stderr + first.stdout)
  const waiting = readState(repo, 'items')
  assert.equal(waiting.reason, 'question')
  assert.equal(JSON.parse(repo.runFile('items', 'questions/a/grill-1.1.json')).questions[0].question, 'How should a look?')
  assert.equal(JSON.parse(repo.runFile('items', 'questions/b/grill-1.1.json')).questions[0].question, 'How should b look?')

  answer(repo, 'items', 'a/grill-1.1', { answers: ['round and red'] })
  answer(repo, 'items', 'b/grill-1.1', { answers: ['square and blue'] })
  const resumed = repo.cli('resume', 'items')

  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout)
  const items = readState(repo, 'items').nodes.build.items!
  assert.equal(items.a.nodes.grill.output, 'round and red')
  assert.equal(items.b.nodes.grill.output, 'square and blue')
  assert.equal(items.a.nodes.note.status, 'done')
  const sessions = repo.claudeSessions()
  const sessionOf = (item: string): string => readState(repo, 'items').nodes.build.items![item].nodes.grill.sessionId!
  const answeredA = sessions.find((s) => s.prompt.includes('round and red'))!
  assert.equal(continued(answeredA.argv), sessionOf('a'))
  assert.notEqual(sessionOf('a'), sessionOf('b'))
})

test('an item\'s answer that arrives while another item still works goes to its session at once, and the run never waits', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [
    { text: '<questions>\n[{"title": "Look", "question": "How should a look?"}]\n</questions>' },
    { text: 'red\n<finished/>' },
  ] })
  repo.writeFlow('items', `
run_branch: pf/items
nodes:
  - id: discover
    shell: echo '[{"id":"a","asks":true},{"id":"c","asks":false}]'
  - id: build
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: grill
        when: "{{item.asks}}"
        agent: Ask about {{item.id}}.
        can_ask: true
      - id: work
        shell: 'while [ {{item.id}} = c ] && [ ! -f "$HOME/go" ]; do sleep 0.05; done'
`)
  const live = repo.spawnCli('start', 'items')

  await waitFor('the open round', () => repo.runFileExists('items', 'questions/a/grill-1.1.json'))
  answer(repo, 'items', 'a/grill-1.1', { answers: ['red'] })
  await waitFor('item a done', () => readState(repo, 'items').nodes.build.items?.a.status === 'done')
  writeFileSync(join(repo.home, 'go'), '')
  const done = await live.done

  assert.equal(done.code, 0, done.stderr + done.stdout)
  assert.doesNotMatch(done.stdout, /run waiting/)
  assert.equal(readState(repo, 'items').nodes.build.items!.a.nodes.grill.output, 'red')
})

test('a session that is gone when the answers come starts fresh with the prompt and every earlier question and answer', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: ROUND }, { isSessionLost: true }, { text: 'Spec.\n<finished/>' }] })
  repo.writeFlow('grill', GRILL)
  assert.equal(repo.cli('start', 'grill').code, 4)

  answer(repo, 'grill', 'run/grill-1.1', { answers: ['Teams', 'Potluck'] })
  const resumed = repo.cli('resume', 'grill')

  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout)
  const fresh = repo.claudeSessions()[2]
  assert.equal(continued(fresh.argv), null)
  assert.match(fresh.prompt, /^Grill me about my idea\./)
  assert.match(fresh.prompt, /Who uses it\?[\s\S]*Teams[\s\S]*What is it called\?[\s\S]*Potluck/)
  assert.equal(readState(repo, 'grill').nodes.grill.output, 'Spec.')
})

test('an agent asks round after round, each under its own question id, until it finishes', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [
    { text: ROUND },
    { text: '<questions>\n[{"title": "Colour", "question": "Which colour?"}]\n</questions>' },
    { text: 'Potluck, for teams, in green.\n<finished/>' },
  ] })
  repo.writeFlow('grill', GRILL)
  assert.equal(repo.cli('start', 'grill').code, 4)
  answer(repo, 'grill', 'run/grill-1.1', { answers: ['Teams', 'Potluck'] })

  assert.equal(repo.cli('resume', 'grill').code, 4)
  assert.equal(JSON.parse(repo.runFile('grill', 'questions/run/grill-1.2.json')).questions[0].title, 'Colour')
  answer(repo, 'grill', 'run/grill-1.2', { answers: ['green'] })
  const last = repo.cli('resume', 'grill')

  assert.equal(last.code, 0, last.stderr + last.stdout)
  const sessions = repo.claudeSessions()
  assert.equal(continued(sessions[2].argv), 'fake-0')
  assert.match(sessions[2].prompt, /Which colour\?[\s\S]*green/)
  assert.doesNotMatch(sessions[2].prompt, /Potluck/)
  const state = readState(repo, 'grill')
  assert.equal(state.nodes.grill.output, 'Potluck, for teams, in green.')
  assert.equal(state.nodes.grill.rounds?.length, 2)
})

test('an agent stopped while it works on its answers starts fresh on resume, with every earlier question and answer', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: ROUND }, { isHanging: true }, { text: 'Spec.\n<finished/>' }] })
  repo.writeFlow('grill', GRILL)
  assert.equal(repo.cli('start', 'grill').code, 4)
  answer(repo, 'grill', 'run/grill-1.1', { answers: ['Teams', 'Potluck'] })
  const live = repo.spawnCli('resume', 'grill')
  await waitFor('the session working on the answers', () => existsSync(join(repo.claudeDir, 'hang-1.pid')))

  // Not a synchronous call: the orchestrator writes its last lines to this process while it stops.
  const stopped = await repo.spawnCli('stop', 'grill').done
  assert.equal(stopped.code, 0, stopped.stderr + stopped.stdout)
  await live.done
  const resumed = repo.cli('resume', 'grill')

  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout)
  const fresh = repo.claudeSessions()[2]
  assert.match(fresh.prompt, /^Grill me about my idea\./)
  assert.match(fresh.prompt, /Who uses it\?[\s\S]*Teams[\s\S]*What is it called\?[\s\S]*Potluck/)
  assert.equal(readState(repo, 'grill').nodes.grill.output, 'Spec.')
})

test('an earlier answer changed with a later round\'s answer goes to the same session with the round\'s answers, and a fresh session sees the answer as changed', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [
    { text: ROUND },
    { text: 'One more thing.\n<questions>\n[{ "title": "Colour", "question": "Which colour?" }]\n</questions>' },
    { text: 'Spec: a private app called Potluck.\n<finished/>' },
  ] })
  repo.writeFlow('grill', GRILL)
  assert.equal(repo.cli('start', 'grill').code, 4)
  answer(repo, 'grill', 'run/grill-1.1', { answers: ['Teams', 'Potluck'] })
  assert.equal(repo.cli('resume', 'grill').code, 4)

  assert.deepEqual(JSON.parse(repo.runFile('grill', 'questions/run/grill-1.2.json')).earlier, {
    answers: [{ title: 'Users', question: 'Who uses it?', answer: 'Teams' }, { title: 'Name', question: 'What is it called?', answer: 'Potluck' }],
    decided: [],
  }, 'a later round shows the earlier answers, so that they can be changed')

  answer(repo, 'grill', 'run/grill-1.2', { answers: ['Green'], changed: [{ title: 'Users', answer: 'One person' }] })
  const r = repo.cli('resume', 'grill')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const last = repo.claudeSessions()[2]
  assert.ok(continued(last.argv) !== null, 'the same session goes on')
  assert.match(last.prompt, /1\. Colour: Which colour\?\n\s+Answer: Green/)
  assert.match(last.prompt, /"Users": Who uses it\? was answered "Teams", and is now "One person"/)
  const rounds = readState(repo, 'grill').nodes.grill.rounds!
  assert.deepEqual(rounds[0].answers, ['One person', 'Potluck'])
})

test('a round can attach files kept in the run home, such as designs to open in the browser, by their full path; a file elsewhere outside the worktree is still refused', () => {
  const repo = new TestRepo()
  const versions = join(repo.runHome('draw'), 'designs', 'round-1')
  const draw = (attachment: string): string => `mkdir -p ${versions}/a && echo '<html></html>' > ${versions}/a/index.html && printf '%s' '${JSON.stringify([{ title: 'Design', question: 'Which version?', options: [{ label: 'A', explanation: 'Cards.' }], attachments: [attachment] }])}' | sed '1s/^/Three versions.\\n<questions>\\n/;$s/$/\\n<\\/questions>/'`
  repo.scriptClaude({ sessions: [{ run: draw(`${versions}/a/index.html`) }] })
  repo.writeFlow('draw', 'run_branch: pf/draw\nnodes:\n  - id: design\n    agent: Draw three versions in {{run.home}}/designs.\n    can_ask: true\n')

  const r = repo.cli('start', 'draw')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const asked = JSON.parse(repo.runFile('draw', 'questions/run/design-1.1.json'))
  assert.deepEqual(asked.questions[0].attachments, [`${versions}/a/index.html`])

  const elsewhere = new TestRepo()
  elsewhere.scriptClaude({ sessions: [{ run: draw('/etc/hosts') }, { text: 'Still asking.\n<finished/>' }] })
  elsewhere.writeFlow('draw', 'run_branch: pf/draw\nnodes:\n  - id: design\n    agent: Draw three versions.\n    can_ask: true\n')
  elsewhere.cli('start', 'draw')
  assert.match(elsewhere.claudeSessions()[1].prompt, /\/etc\/hosts, which is not in the worktree/)
})
