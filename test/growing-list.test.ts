// Lists that grow during a run: a for-each with `reread: true` reads its list again after each item,
// by running the node that made it once more.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { RunState } from '../src/store.ts'
import { TestRepo } from './test-repo.ts'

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

test('with choose_next, the user chooses among the ready items in an ordinary question, the first ready one recommended', () => {
  const repo = new TestRepo()
  repo.writeFlow('pick', `
run_branch: pf/pick
nodes:
  - id: discover
    shell: echo '[{"id":"a","title":"Alpha"},{"id":"b","title":"Beta"},{"id":"c","title":"Gamma"}]'
  - id: units
    label: Planning sessions
    for_each: "{{discover.output}}"
    choose_next: true
    nodes:
      - id: work
        shell: echo {{item.id}} >> ${repo.home}/order
`)

  const first = repo.cli('start', 'pick')

  assert.equal(first.code, 4, first.stderr + first.stdout)
  const waiting = readState(repo, 'pick')
  assert.equal(waiting.status, 'waiting')
  assert.equal(waiting.reason, 'question')
  const asked = JSON.parse(repo.runFile('pick', 'questions/run/units-1.json'))
  assert.equal(asked.id, 'run/units-1')
  assert.equal(asked.isApproval, false)
  assert.equal(asked.label, 'Planning sessions')
  assert.deepEqual(asked.questions[0].options, [
    { label: 'a', explanation: 'Alpha' }, { label: 'b', explanation: 'Beta' }, { label: 'c', explanation: 'Gamma' },
  ])
  assert.equal(asked.questions[0].recommended, 'a')

  answer(repo, 'pick', 'run/units-1', { answers: ['c'] })
  assert.equal(repo.cli('resume', 'pick').code, 4)
  const again = JSON.parse(repo.runFile('pick', 'questions/run/units-2.json'))
  assert.deepEqual(again.questions[0].options.map((o: { label: string }) => o.label), ['a', 'b'])
  assert.equal(again.questions[0].recommended, 'a')

  answer(repo, 'pick', 'run/units-2', { answers: ['b'] })
  const done = repo.cli('resume', 'pick')

  assert.equal(done.code, 0, done.stderr + done.stdout)
  assert.deepEqual(readFileSync(join(repo.home, 'order'), 'utf8').trim().split('\n'), ['c', 'b', 'a'])
  assert.equal(repo.runFileExists('pick', 'questions/run/units-3.json'), false, 'one ready item asks nothing')
})

test('a dry run prints the question which item comes next, never waits, and takes the recommended one', () => {
  const repo = new TestRepo()
  repo.writeFlow('pick', `
run_branch: pf/pick
nodes:
  - id: discover
    dry_run: run
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    choose_next: true
    nodes:
      - { id: work, shell: "echo {{item.id}}" }
`)

  const r = repo.cli('start', 'pick', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /STUBBED\s+run\s+units\s+ask: Which of these comes next\? a, b · taken as recommended a/)
  assert.ok(r.stdout.indexOf('echo a') < r.stdout.indexOf('echo b'), 'a went first')
  assert.match(r.stdout, /dry run ok/)
})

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

test('with choose_next and reread, a resumed run whose list now has other ready items asks again which comes next, with all of them', () => {
  const repo = new TestRepo()
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a"},{"id":"b"}]')
  repo.writeFlow('pick', `
run_branch: pf/pick
nodes:
  - id: discover
    shell: cat ${list}
  - id: units
    for_each: "{{discover.output}}"
    reread: true
    choose_next: true
    nodes:
      - id: work
        shell: echo {{item.id}} >> ${repo.home}/order
`)
  assert.equal(repo.cli('start', 'pick').code, 4)
  writeFileSync(list, '[{"id":"a"},{"id":"b"},{"id":"c"}]')

  const r = repo.cli('resume', 'pick')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const again = JSON.parse(repo.runFile('pick', 'questions/run/units-2.json'))
  assert.deepEqual(again.questions[0].options.map((o: { label: string }) => o.label), ['a', 'b', 'c'])
  const s = readState(repo, 'pick')
  assert.equal(s.status, 'waiting')
  assert.equal(s.reason, 'question')

  answer(repo, 'pick', 'run/units-2', { answers: ['c'] })
  assert.equal(repo.cli('resume', 'pick').code, 4)
  assert.deepEqual(readFileSync(join(repo.home, 'order'), 'utf8').trim().split('\n'), ['c'])
})

test('with choose_next and reread, a resumed run whose ready items did not change keeps the question it asked', () => {
  const repo = new TestRepo()
  repo.writeFlow('pick', `
run_branch: pf/pick
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    reread: true
    choose_next: true
    nodes:
      - { id: work, shell: "echo {{item.id}}" }
`)
  assert.equal(repo.cli('start', 'pick').code, 4)

  const r = repo.cli('resume', 'pick')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(repo.runFileExists('pick', 'questions/run/units-2.json'), false)
  assert.equal(readState(repo, 'pick').reason, 'question')
})

test('with choose_next and reread, an item chosen that is no longer ready once the list is read again is not started, and which comes next is asked again', () => {
  const repo = new TestRepo()
  const list = join(repo.home, 'list.json')
  writeFileSync(list, '[{"id":"a"},{"id":"b"},{"id":"c"}]')
  repo.writeFlow('pick', `
run_branch: pf/pick
nodes:
  - id: discover
    shell: cat ${list}
  - id: units
    for_each: "{{discover.output}}"
    reread: true
    choose_next: true
    nodes:
      - id: work
        shell: echo {{item.id}} >> ${repo.home}/order
`)
  assert.equal(repo.cli('start', 'pick').code, 4)
  answer(repo, 'pick', 'run/units-1', { answers: ['c'] })
  writeFileSync(list, '[{"id":"a"},{"id":"b"},{"id":"c","depends_on":["a"]}]')

  const r = repo.cli('resume', 'pick')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const again = JSON.parse(repo.runFile('pick', 'questions/run/units-2.json'))
  assert.deepEqual(again.questions[0].options.map((o: { label: string }) => o.label), ['a', 'b'])
  assert.equal(readState(repo, 'pick').nodes.units.items!.c.status, 'pending')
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
