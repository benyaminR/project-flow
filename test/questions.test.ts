import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TestRepo } from './test-repo.ts'
import { isKeptInRunHome } from '../src/questions.ts'

const FLOW = `
run_branch: pf/gaps
nodes:
  - id: gaps
    agent: Write the gaps as questions.
    writes_questions: true
  - id: after
    shell: "printf '%s' '{{gaps.output}}' > after.json"
`

const block = (q: unknown): string => `<questions>\n${JSON.stringify([q])}\n</questions>`
/** The session a call continued, or null for a new session. */
const continued = (argv: string[]): string | null => argv.includes('--resume') ? argv[argv.indexOf('--resume') + 1] : null

test('an agent that writes questions is taught the format, and its output is the list it wrote', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: [
    'I checked everything.',
    '<questions>',
    '[{"title": "Database", "question": "Which one?", "options": [{"label": "SQLite", "explanation": "One file."}, {"label": "Postgres", "explanation": "A server."}], "recommended": "SQLite", "why": "Simplest."}]',
    '</questions>',
  ].join('\n') }] })
  repo.writeFlow('gaps', FLOW)

  const r = repo.cli('start', 'gaps')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const [call] = repo.claudeSessions()
  const preamble = call.argv[call.argv.indexOf('--append-system-prompt') + 1]
  assert.match(preamble, /^<questions>$/m)
  assert.match(preamble, /^<\/questions>$/m)
  assert.match(preamble, /JSON array/)
  assert.match(preamble, /start of a line/)
  assert.doesNotMatch(preamble, /never ask/)
  assert.match(preamble, /never use a tool to ask/)
  for (const key of ['title', 'question', 'options', 'explanation', 'recommended', 'why', 'pick_several', 'attachments', 'diagram', 'explain_more', 'label', 'can_skip', 'needs_no_work']) {
    assert.ok(preamble.includes(`"${key}"`), `the preamble teaches "${key}"`)
  }
  const state = JSON.parse(repo.runFile('gaps', 'state.json'))
  assert.equal(state.nodes.gaps.status, 'done')
  assert.deepEqual(JSON.parse(state.nodes.gaps.output), [{
    title: 'Database', question: 'Which one?',
    options: [{ label: 'SQLite', explanation: 'One file.' }, { label: 'Postgres', explanation: 'A server.' }],
    recommended: 'SQLite', why: 'Simplest.',
  }])
  assert.deepEqual(JSON.parse(repo.git('show', 'pf/gaps:after.json')), JSON.parse(state.nodes.gaps.output))
})

test('the opening tag counts only at the start of a line, so a reply may mention it before the block', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: [
    'I will end with <questions> and a JSON array.',
    '<questions>',
    '[{"title": "Tags", "question": "Is </questions> fine inside a question?"}]',
    '</questions>',
  ].join('\n') }] })
  repo.writeFlow('gaps', FLOW)

  const r = repo.cli('start', 'gaps')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('gaps', 'state.json'))
  assert.deepEqual(JSON.parse(state.nodes.gaps.output), [{ title: 'Tags', question: 'Is </questions> fine inside a question?' }])
})

test('an opening tag at the start of a line counts even with the list on the same line', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: 'Done.\n<questions>[{"title": "T", "question": "Q"}]</questions>' }] })
  repo.writeFlow('gaps', FLOW)

  const r = repo.cli('start', 'gaps')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.claudeSessions().length, 1)
  const state = JSON.parse(repo.runFile('gaps', 'state.json'))
  assert.deepEqual(JSON.parse(state.nodes.gaps.output), [{ title: 'T', question: 'Q' }])
})

test('an unreadable list goes back to the same session with what was wrong, and a readable one then passes', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [
    { text: 'Here are my questions, in prose.' },
    { text: '<questions>\n[{"title": "Broken",]\n</questions>' },
    { text: '<questions>\n[]\n</questions>' },
  ] })
  repo.writeFlow('gaps', FLOW)

  const r = repo.cli('start', 'gaps')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const [first, second, third] = repo.claudeSessions()
  assert.equal(continued(first.argv), null)
  assert.equal(continued(second.argv), 'fake-0')
  assert.match(second.prompt, /did not end with a <questions> block/)
  assert.equal(continued(third.argv), 'fake-0')
  assert.match(third.prompt, /not valid JSON/)
  const state = JSON.parse(repo.runFile('gaps', 'state.json'))
  assert.equal(state.nodes.gaps.status, 'done')
  assert.deepEqual(JSON.parse(state.nodes.gaps.output), [])
})

test('a list still unreadable after two corrections fails the node, with what was wrong', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ text: 'No block at all.' }] })
  repo.writeFlow('gaps', FLOW)

  const r = repo.cli('start', 'gaps')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const sessions = repo.claudeSessions()
  assert.equal(sessions.length, 3)
  assert.deepEqual(sessions.map((s) => continued(s.argv)), [null, 'fake-0', 'fake-0'])
  const state = JSON.parse(repo.runFile('gaps', 'state.json'))
  assert.equal(state.nodes.gaps.status, 'failed')
  assert.match(state.nodes.gaps.failure, /did not end with a <questions> block/)
  assert.equal(state.nodes.after.status, 'pending')
})

test('a question holds options, a recommendation, attachments and the optional extras; an empty recommendation is ignored', () => {
  const repo = new TestRepo()
  const gap = {
    title: 'Orders can be lost',
    question: 'A second tap sends the order twice. What should happen?',
    options: [
      { label: 'Ignore the second tap', explanation: 'The button waits for the first.', diagram: ['Tap', 'Tap is ignored', 'One order'] },
      { label: 'Leave it as it is', explanation: 'Two orders stay possible.', needs_no_work: true },
    ],
    recommended: 'Ignore the second tap',
    why: 'Nobody wants two orders.',
    pick_several: false,
    attachments: ['notes.md', 'https://example.com/design.png'],
    diagram: ['Tap', 'Tap', 'Two orders'],
    explain_more: 'Like pressing a lift button twice: it should still come once.',
    label: 'fix before merging',
    can_skip: true,
  }
  const several = {
    title: 'Platforms',
    question: 'Where should it run?',
    options: [{ label: 'iOS', explanation: 'Phones.' }, { label: 'Mac', explanation: 'Desktops.' }, { label: 'Web', explanation: 'Browsers.' }],
    recommended: ['iOS', 'Mac'],
    why: 'That is where the users are.',
    pick_several: true,
  }
  const open = { title: 'Name', question: 'What should the app be called?', options: [], recommended: '' }
  repo.scriptClaude({ sessions: [{ writes: { 'notes.md': '# notes\n' }, text: `<questions>\n${JSON.stringify([gap, several, open], null, 2)}\n</questions>` }] })
  repo.writeFlow('gaps', FLOW)

  const r = repo.cli('start', 'gaps')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.claudeSessions().length, 1)
  const state = JSON.parse(repo.runFile('gaps', 'state.json'))
  assert.deepEqual(JSON.parse(state.nodes.gaps.output), [gap, several, { title: 'Name', question: 'What should the app be called?', options: [] }])
})

test('a question without a title, or recommending what it does not offer, is unreadable and goes back to its session', () => {
  const repo = new TestRepo()
  const options = [{ label: 'A', explanation: 'First.' }, { label: 'B', explanation: 'Second.' }]
  repo.scriptClaude({ sessions: [
    { text: block({ question: 'No title?' }) },
    { text: block({ title: 'T', question: 'Q', options, recommended: 'C', why: 'R' }) },
    { text: block({ title: 'T', question: 'Q', options, recommended: ['A', 'B'], why: 'R' }) },
  ] })
  repo.writeFlow('gaps', FLOW)

  const r = repo.cli('start', 'gaps')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const [, second, third] = repo.claudeSessions()
  assert.match(second.prompt, /Question 1 needs a "title"/)
  assert.match(third.prompt, /Question 1: "recommended" must repeat an option's label exactly/)
  const state = JSON.parse(repo.runFile('gaps', 'state.json'))
  assert.equal(state.nodes.gaps.status, 'failed')
  assert.match(state.nodes.gaps.failure, /Question 1: "recommended" can be a list only when several can be picked/)
})

test('an attachment that does not exist, or an extra of the wrong kind, is unreadable', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [
    { text: block({ title: 'T', question: 'Q', attachments: ['missing.md'] }) },
    { text: block({ title: 'T', question: 'Q', can_skip: 'yes' }) },
    { text: block({ title: 'T', question: 'Q', options: [{ label: 'A', explanation: 'E', needs_no_work: 1 }] }) },
  ] })
  repo.writeFlow('gaps', FLOW)

  const r = repo.cli('start', 'gaps')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const [, second, third] = repo.claudeSessions()
  assert.match(second.prompt, /Question 1: "attachments" names missing\.md, which does not exist/)
  assert.match(third.prompt, /Question 1: "can_skip" must be true or false/)
  const state = JSON.parse(repo.runFile('gaps', 'state.json'))
  assert.match(state.nodes.gaps.failure, /Question 1, option 1: "needs_no_work" must be true or false/)
})

test('a recommendation without a why, or an attachment outside the worktree, is unreadable', () => {
  const repo = new TestRepo()
  const options = [{ label: 'A', explanation: 'First.' }]
  repo.scriptClaude({ sessions: [
    { text: block({ title: 'T', question: 'Q', options, recommended: 'A' }) },
    { text: block({ title: 'T', question: 'Q', attachments: ['../outside.md'] }) },
    { text: block({ title: 'T', question: 'Q', attachments: ['/etc/hosts'] }) },
  ] })
  repo.writeFlow('gaps', FLOW)

  const r = repo.cli('start', 'gaps')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const [, second, third] = repo.claudeSessions()
  assert.match(second.prompt, /Question 1: a "recommended" needs a "why"/)
  assert.match(third.prompt, /Question 1: "attachments" names \.\.\/outside\.md, which is not in the worktree/)
  const state = JSON.parse(repo.runFile('gaps', 'state.json'))
  assert.match(state.nodes.gaps.failure, /Question 1: "attachments" names \/etc\/hosts, which is not in the worktree/)
})

test('a dry run gives an agent that writes questions a stub, like any agent', () => {
  const repo = new TestRepo()
  repo.writeFlow('gaps', FLOW)

  const r = repo.cli('start', 'gaps', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(repo.claudeSessions(), [])
  assert.match(r.stdout, /STUBBED\s+run\s+gaps\s+agent prompt:/)
  assert.match(r.stdout, /printf '%s' '<dry run: gaps\.output>' > after\.json/)
})

test('writes_questions other than true or false is a flow error', () => {
  const repo = new TestRepo()
  repo.writeFlow('gaps', `
nodes:
  - id: gaps
    agent: Write the gaps.
    writes_questions: "yes"
`)

  const r = repo.cli('start', 'gaps')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /node "gaps": writes_questions must be true or false/)
})

test('a file is kept in the run home only by its full path, and never in a worktree of the run, which is the repo', () => {
  const home = '/runs/r1'
  assert.equal(isKeptInRunHome('/runs/r1/designs/round-1/a/index.html', home), true)
  assert.equal(isKeptInRunHome('/runs/r1/..notes.md', home), true)
  assert.equal(isKeptInRunHome('designs/round-1/a/index.html', home), false)
  assert.equal(isKeptInRunHome('/runs/r1/run/design.html', home), false)
  assert.equal(isKeptInRunHome('/runs/r1/worktrees/12/design.html', home), false)
  assert.equal(isKeptInRunHome('/runs/r2/designs/a.html', home), false)
  assert.equal(isKeptInRunHome('/etc/hosts', home), false)
})
