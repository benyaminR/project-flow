// Lists that grow during a run: a for-each with `reread: true` reads its list again after each item,
// by running the node that made it once more.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { RunState } from '../src/store.ts'
import { TestRepo, waitFor } from './test-repo.ts'

const readState = (repo: TestRepo, runId: string): RunState => JSON.parse(repo.runFile(runId, 'state.json'))

test('with reread, an item added to the list while another runs is picked up and built', () => {
  const repo = new TestRepo()
  const list = join(repo.home, 'list.json')
  repo.writeFlow('grow', `
run_branch: pf/grow
nodes:
  - id: discover
    shell: cat ${list}
  - id: units
    for_each: "{{discover.output}}"
    reread: true
    nodes:
      - id: work
        shell: |
          echo {{item.id}} >> ${repo.home}/order
          [ {{item.id}} = a ] && echo '[{"id":"a"},{"id":"b","depends_on":["a"]}]' > ${list}
          true
`)
  writeFileSync(list, '[{"id":"a"}]')

  const r = repo.cli('start', 'grow')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = readState(repo, 'grow')
  assert.deepEqual(Object.keys(s.nodes.units.items!), ['a', 'b'])
  assert.equal(s.nodes.units.items!.b.status, 'done')
  assert.deepEqual(readFileSync(join(repo.home, 'order'), 'utf8').trim().split('\n'), ['a', 'b'])
  assert.ok(s.nodes.discover.runs >= 2, 'discover ran again')
})

test('read again, an item that is gone and never started is dropped, a started one is kept, and changed dependencies count', () => {
  const repo = new TestRepo()
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a"},{"id":"c"},{"id":"d","depends_on":["c"]}]')
  repo.writeFlow('grow', `
run_branch: pf/grow
nodes:
  - id: discover
    shell: cat ${list}
  - id: units
    for_each: "{{discover.output}}"
    reread: true
    nodes:
      - id: work
        shell: |
          echo {{item.id}} >> ${repo.home}/order
          [ {{item.id}} = a ] && echo '[{"id":"d","depends_on":["b"]},{"id":"b"}]' > ${list}
          true
`)

  const r = repo.cli('start', 'grow')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = readState(repo, 'grow')
  assert.deepEqual(Object.keys(s.nodes.units.items!).sort(), ['a', 'b', 'd'])
  assert.deepEqual(s.nodes.units.items!.d.dependsOn, ['b'])
  assert.deepEqual(readFileSync(join(repo.home, 'order'), 'utf8').trim().split('\n'), ['a', 'b', 'd'])
  assert.match(repo.runFile('grow', 'events.log'), /list read again · added b · dropped c · changed d/)
})

test('an item that is quarantined reads the list again too, and an item given up for a cycle the list no longer has is looked at again', () => {
  const repo = new TestRepo()
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a"},{"id":"x","depends_on":["y"]},{"id":"y","depends_on":["x"]}]')
  repo.writeFlow('grow', `
run_branch: pf/grow
nodes:
  - id: discover
    shell: cat ${list}
  - id: units
    for_each: "{{discover.output}}"
    reread: true
    nodes:
      - id: work
        shell: |
          echo {{item.id}} >> ${repo.home}/order
          [ {{item.id}} = a ] && echo '[{"id":"a"},{"id":"x"},{"id":"y","depends_on":["x"]}]' > ${list} && exit 1
          true
`)

  const r = repo.cli('start', 'grow')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const s = readState(repo, 'grow')
  assert.equal(s.nodes.units.items!.a.status, 'quarantined')
  assert.equal(s.nodes.units.items!.x.status, 'done')
  assert.equal(s.nodes.units.items!.y.status, 'done')
  assert.deepEqual(readFileSync(join(repo.home, 'order'), 'utf8').trim().split('\n'), ['a', 'x', 'y'])
})

test('a resumed run reads the list again instead of using only the saved one', () => {
  const repo = new TestRepo()
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a"},{"id":"b","depends_on":["a"]}]')
  repo.writeFlow('grow', `
run_branch: pf/grow
nodes:
  - id: discover
    shell: cat ${list}
  - id: units
    for_each: "{{discover.output}}"
    reread: true
    nodes:
      - id: work
        shell: "[ {{item.id}} != a ] && echo {{item.id}} >> ${repo.home}/order"
`)
  assert.equal(repo.cli('start', 'grow').code, 4)
  assert.equal(readState(repo, 'grow').nodes.units.items!.b.status, 'quarantined')
  writeFileSync(list, '[{"id":"a"},{"id":"b"}]')

  const r = repo.cli('resume', 'grow')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const s = readState(repo, 'grow')
  assert.equal(s.nodes.units.items!.a.status, 'quarantined')
  assert.equal(s.nodes.units.items!.b.status, 'done')
  assert.deepEqual(readFileSync(join(repo.home, 'order'), 'utf8').trim().split('\n'), ['b'])
})

test('read again, an added item with a missing dependency or in a cycle is quarantined as on the first read, and the rest is built', () => {
  const repo = new TestRepo()
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a"}]')
  repo.writeFlow('grow', `
run_branch: pf/grow
nodes:
  - id: discover
    shell: cat ${list}
  - id: units
    for_each: "{{discover.output}}"
    reread: true
    nodes:
      - id: work
        shell: |
          [ {{item.id}} = a ] && echo '[{"id":"a"},{"id":"m","depends_on":["nowhere"]},{"id":"x","depends_on":["y"]},{"id":"y","depends_on":["x"]},{"id":"ok"}]' > ${list}
          true
`)

  const r = repo.cli('start', 'grow')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const s = readState(repo, 'grow')
  const items = s.nodes.units.items!
  assert.equal(items.ok.status, 'done')
  assert.equal(items.m.reason, 'missing dependency nowhere')
  assert.match(items.x.reason!, /^deadlock: dependency cycle/)
  assert.match(items.y.reason!, /^deadlock: dependency cycle/)
  assert.equal(s.status, 'waiting')
  assert.equal(s.reason, 'needs-you')
})

test('a dry run of a for-each that reads its list again walks the list once, and says it would read it again', () => {
  const repo = new TestRepo()
  repo.writeFlow('grow', `
run_branch: pf/grow
nodes:
  - id: discover
    dry_run: run
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    reread: true
    nodes:
      - { id: work, shell: "echo {{item.id}}" }
`)

  const r = repo.cli('start', 'grow', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /units\s+for-each over 2 items: a b · reads its list again after each item, not in a dry run/)
  assert.equal(r.stdout.match(/RUN\s+run\s+discover/g)?.length, 1, 'discover ran once')
  assert.match(r.stdout, /dry run ok/)
})

/** Answers a question as the helper does: a file in the run home, under the question's id. */
function answer(repo: TestRepo, runId: string, questionId: string, body: unknown): void {
  const path = join(repo.runHome(runId), 'answers', `${questionId}.json`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(body))
}

test('an entry the list says is done starts done and never runs, and the items that wait for it can start', () => {
  const repo = new TestRepo()
  repo.writeFlow('grow', `
run_branch: pf/grow
nodes:
  - id: discover
    shell: echo '[{"id":"a","done":true},{"id":"b","depends_on":["a"]}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: work
        shell: echo {{item.id}} >> ${repo.home}/order
`)

  const r = repo.cli('start', 'grow')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const items = readState(repo, 'grow').nodes.units.items!
  assert.equal(items.a.status, 'done')
  assert.equal(items.a.nodes.work.runs, 0)
  assert.equal(items.b.status, 'done')
  assert.deepEqual(readFileSync(join(repo.home, 'order'), 'utf8').trim().split('\n'), ['b'])
})

test('read again, an item that is done takes what the list now says of it, such as what was decided, and keeps its dependencies', () => {
  const repo = new TestRepo()
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a","title":"Who can join?"},{"id":"b","depends_on":["a"]}]')
  repo.writeFlow('grow', `
run_branch: pf/grow
nodes:
  - id: discover
    shell: cat ${list}
  - id: units
    for_each: "{{discover.output}}"
    reread: true
    nodes:
      - id: work
        shell: |
          [ {{item.id}} = a ] && echo '[{"id":"a","title":"Who can join?","done":true,"decided":"Anyone with the link"},{"id":"b","depends_on":["a"]}]' > ${list}
          true
`)

  const r = repo.cli('start', 'grow')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const items = readState(repo, 'grow').nodes.units.items!
  assert.equal(items.a.status, 'done')
  assert.equal(items.a.fields.decided, 'Anyone with the link')
  assert.equal(items.a.nodes.work.runs, 1)
  assert.equal(items.b.status, 'done')
})

/** Asks about the item it is given, and finishes with the answer. */
const ASKS_AND_FINISHES = `
case "$FAKE_CLAUDE_PROMPT" in
  *"answered your questions"*) printf '%s\\n' "$FAKE_CLAUDE_PROMPT" | sed -n 's/^ *Answer: //p'; echo '<finished/>' ;;
  *) printf '<questions>\\n[{"title": "%s", "question": "What about it?"}]\\n</questions>\\n' "$FAKE_CLAUDE_PROMPT" ;;
esac`

/** A map of tickets: one with `asks` waits for the user, any other only works. */
const buildMapFlow = (list: string, concurrency: number, work: string): string => `
run_branch: pf/map
nodes:
  - id: read_map
    shell: |
      ${list}
  - id: tickets
    for_each: "{{read_map.output}}"
    reread: true
    concurrency: ${concurrency}
    nodes:
      - id: session
        when: "{{item.asks}}"
        agent: "{{item.id}}"
        can_ask: true
      - id: work
        shell: |
          ${work}
`

const itemsOf = (repo: TestRepo): NonNullable<RunState['nodes'][string]['items']> => readState(repo, 'map').nodes.tickets.items!

test('while an item asks, every other ready item runs, also one that another item unblocked or added, and nothing asks which comes next', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ run: ASKS_AND_FINISHES }] })
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a","asks":true},{"id":"b","asks":false},{"id":"c","asks":false,"depends_on":["b"]}]')
  repo.writeFlow('map', buildMapFlow(`cat ${list}`, 1, `[ {{item.id}} != b ] || echo '[{"id":"a","asks":true},{"id":"b","asks":false},{"id":"c","asks":false,"depends_on":["b"]},{"id":"d","asks":false}]' > ${list}`))

  const r = repo.cli('start', 'map')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.deepEqual(Object.entries(itemsOf(repo)).map(([id, item]) => [id, item.status]), [['a', 'pending'], ['b', 'done'], ['c', 'done'], ['d', 'done']])
  assert.deepEqual(readdirSync(join(repo.runHome('map'), 'questions')), ['a'])
})

test('an item that ends while the list is being read again has it read once more, even when all others ask', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ run: ASKS_AND_FINISHES }] })
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a","asks":true},{"id":"b","asks":false},{"id":"c","asks":false}]')
  // The read after b takes its list, then lasts until c, which adds d, has ended.
  const read = `list=$(cat ${list}); [ -f $HOME/b-ended ] && [ ! -f $HOME/reading ] && touch $HOME/reading && while [ ! -f $HOME/c-ended ]; do sleep 0.05; done && sleep 0.5; echo "$list"`
  const work = `case {{item.id}} in b) touch $HOME/b-ended ;; c) while [ ! -f $HOME/reading ]; do sleep 0.05; done; echo '[{"id":"a","asks":true},{"id":"b","asks":false},{"id":"c","asks":false},{"id":"d","asks":false}]' > ${list}; touch $HOME/c-ended ;; esac`
  repo.writeFlow('map', buildMapFlow(read, 3, work))

  const r = repo.cli('start', 'map')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(itemsOf(repo).d?.status, 'done')
})

test('several items ask at once, and an answer continues only its own item, in a live run and in one that waits', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ run: ASKS_AND_FINISHES }] })
  repo.writeFlow('map', buildMapFlow(`echo '[{"id":"a","asks":true},{"id":"b","asks":true},{"id":"c","asks":true},{"id":"d","asks":false}]'`, 5, '[ {{item.id}} != d ] || while [ ! -f $HOME/go ]; do sleep 0.05; done'))
  const live = repo.spawnCli('start', 'map')
  const questionOf = (id: string): string => `questions/${id}/session-1.1.json`
  await waitFor('the three questions', () => ['a', 'b', 'c'].every((id) => repo.runFileExists('map', questionOf(id))))
  const asked = repo.runFile('map', questionOf('a'))

  answer(repo, 'map', 'b/session-1.1', { answers: ['yes, b'] })
  await waitFor('b done', () => itemsOf(repo).b.status === 'done')
  assert.equal(itemsOf(repo).d.status, 'running')
  writeFileSync(join(repo.home, 'go'), '')
  assert.equal((await live.done).code, 4)

  answer(repo, 'map', 'c/session-1.1', { answers: ['yes, c'] })
  assert.equal(repo.cli('resume', 'map').code, 4)
  const items = itemsOf(repo)
  assert.deepEqual(['a', 'b', 'c', 'd'].map((id) => items[id].nodes.session.status), ['asking', 'done', 'done', 'skipped'])
  assert.deepEqual([items.b.nodes.session.output, items.c.nodes.session.output], ['yes, b', 'yes, c'])
  assert.equal(repo.runFile('map', questionOf('a')), asked, 'the question of a is still the one it asked')
  assert.equal(repo.claudeSessions().length, 5, 'one session per question, and one more per answer')
})

test('while a resumed run reads its list again, a session with an answer still sees the list as last read, and a read that fails holds up no later answer', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ run: ASKS_AND_FINISHES }] })
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a","asks":true},{"id":"b","asks":true},{"id":"c","asks":true}]')
  // Slow enough that the sessions go on while it is read.
  repo.writeFlow('map', buildMapFlow(`[ ! -f $HOME/slow ] || sleep 1; cat ${list}`, 5, 'true').replace('agent: "{{item.id}}"', 'agent: "{{item.id}} of a map that is {{read_map.status}}"'))
  assert.equal(repo.cli('start', 'map').code, 4)
  writeFileSync(join(repo.home, 'slow'), '')
  const statuses = (): string[] => Object.values(itemsOf(repo)).map((item) => item.nodes.session.status)

  answer(repo, 'map', 'a/session-1.1', { answers: ['yes'] })
  assert.equal(repo.cli('resume', 'map').code, 4)
  assert.deepEqual(statuses(), ['done', 'asking', 'asking'])

  const kept = readFileSync(list)
  rmSync(list)
  for (const [id, expected] of [['b', ['done', 'done', 'asking']], ['c', ['done', 'done', 'done']]] as const) {
    answer(repo, 'map', `${id}/session-1.1`, { answers: ['yes'] })
    assert.equal(repo.cli('resume', 'map').code, 4)
    assert.deepEqual(statuses(), expected)
  }
  writeFileSync(list, kept)
  assert.equal(repo.cli('resume', 'map').code, 0)
})

test('an answered item waits for a free place, and takes it before any item that has not started', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ run: ASKS_AND_FINISHES }] })
  const work = 'echo "+ {{item.id}}" >> $HOME/work; while [ ! -f $HOME/go-{{item.id}} ]; do sleep 0.05; done; echo "- {{item.id}}" >> $HOME/work'
  repo.writeFlow('map', buildMapFlow(`echo '[{"id":"a","asks":true},{"id":"b","asks":false},{"id":"c","asks":false}]'`, 1, work))
  const live = repo.spawnCli('start', 'map')
  const worked = (): string[] => existsSync(join(repo.home, 'work')) ? readFileSync(join(repo.home, 'work'), 'utf8').trim().split('\n') : []
  await waitFor('b at work', () => worked().includes('+ b'))

  answer(repo, 'map', 'a/session-1.1', { answers: ['yes'] })
  await new Promise((r) => setTimeout(r, 1000))
  assert.equal(itemsOf(repo).a.nodes.session.status, 'asking', 'the one place is taken')
  for (const id of ['a', 'b', 'c']) writeFileSync(join(repo.home, `go-${id}`), '')

  assert.equal((await live.done).code, 0)
  assert.deepEqual(worked(), ['+ b', '- b', '+ a', '- a', '+ c', '- c'])
})

test('an item that asks stops asking once the list says it is done, as when its ticket is closed on GitHub', () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ run: ASKS_AND_FINISHES }] })
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a","asks":true},{"id":"b","asks":false},{"id":"c","asks":false,"depends_on":["a"]}]')
  repo.writeFlow('map', buildMapFlow(`cat ${list}`, 5, `[ {{item.id}} != b ] || { while [ ! -f ${repo.runHome('map')}/questions/a/session-1.1.json ]; do sleep 0.05; done; echo '[{"id":"a","asks":true,"done":true},{"id":"b","asks":false},{"id":"c","asks":false,"depends_on":["a"]}]' > ${list}; }`))

  const r = repo.cli('start', 'map')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const items = itemsOf(repo)
  assert.deepEqual(Object.values(items).map((item) => item.status), ['done', 'done', 'done'])
  assert.equal(items.a.nodes.session.status, 'skipped')
})

test('a run saved while an older version asked which item comes next resumes, and starts every ready item', () => {
  const repo = new TestRepo()
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[]')
  const flow = buildMapFlow(`cat ${list}`, 5, 'true') + `
  - id: after
    ask: { question: "Go on?" }
`
  repo.writeFlow('map', flow)
  assert.equal(repo.cli('start', 'map').code, 4)
  // As the older version left it: the for-each itself asks, and nothing started.
  const tickets = [{ id: 'a', asks: false }, { id: 'b', asks: false }]
  const s = readState(repo, 'map')
  s.nodes.after = { status: 'pending', runs: 0 }
  Object.assign(s.nodes.tickets, { status: 'asking', isAskingNext: true, nextAsked: 1, items: Object.fromEntries(tickets.map((fields) => [fields.id, {
    status: 'pending', fields, dependsOn: [], branch: `pf/map-${fields.id}`, worktree: join(repo.runHome('map'), 'worktrees', fields.id),
    nodes: { session: { status: 'pending', runs: 0 }, work: { status: 'pending', runs: 0 } },
  }])) })
  writeFileSync(join(repo.runHome('map'), 'state.json'), JSON.stringify(s))
  writeFileSync(join(repo.runHome('map'), 'flow.yaml'), flow.replace('reread: true', 'reread: true\n    choose_next: true'))
  writeFileSync(join(repo.runHome('map'), 'questions', 'run', 'tickets-1.json'), JSON.stringify({ id: 'run/tickets-1', item: 'run', node: 'tickets', label: 'tickets', isApproval: false, questions: [{ title: 'tickets', question: 'Which of these comes next?' }] }))
  writeFileSync(list, JSON.stringify(tickets))

  const r = repo.cli('resume', 'map', '--accept-flow-changes')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.deepEqual(Object.values(itemsOf(repo)).map((item) => item.status), ['done', 'done'])
  assert.equal(readState(repo, 'map').nodes.after.status, 'asking')
})

test('on resume, an item with an answer goes on straight away while the list is still read again, and a failed read doesn\'t cancel it', () => {
  const repo = new TestRepo()
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a"},{"id":"b"},{"id":"c","depends_on":["a"]}]')
  const asks = { text: '<questions>\n[{"title": "One", "question": "First?"}]\n</questions>' }
  repo.scriptClaude({ sessions: [asks, asks, { run: 'echo worked >> "$HOME/order"; echo "<finished/>"' }] })
  repo.writeFlow('grow', `
run_branch: pf/grow
nodes:
  - id: discover
    shell: |
      # Read again, it lasts until the answered session worked, and then can't be read.
      if [ -f ${repo.home}/again ]; then
        i=0; while [ ! -f ${repo.home}/order ] && [ $i -lt 100 ]; do sleep 0.05; i=$((i+1)); done
        [ ! -f ${repo.home}/offline ] || { rm ${repo.home}/offline; echo read >> ${repo.home}/order; exit 1; }
      fi
      cat ${list}
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    reread: true
    nodes:
      - { id: session, agent: "Settle {{item.id}}.", can_ask: true }
`)
  assert.equal(repo.cli('start', 'grow').code, 4)
  writeFileSync(join(repo.home, 'again'), '')
  writeFileSync(join(repo.home, 'offline'), '')
  answer(repo, 'grow', 'a/session-1.1', { answers: ['Yes'] })

  const r = repo.cli('resume', 'grow')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const s = readState(repo, 'grow')
  assert.equal(readFileSync(join(repo.home, 'order'), 'utf8').split('\n')[0], 'worked')
  assert.deepEqual(Object.entries(s.nodes.units.items!).map(([id, item]) => [id, item.status === 'done', item.nodes.session.status]), [['a', true, 'done'], ['b', false, 'asking'], ['c', true, 'done']])
  assert.equal(s.reason, 'question')
})
