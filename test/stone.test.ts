import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NAMES } from '../src/names.ts'
import { TestRepo, waitFor } from './test-repo.ts'

const STONE = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'flow-schema', 'stone.yaml')

test('Stone\'s draft flow loads unchanged and its dry run completes with sample prompts and scripts', () => {
  const repo = new TestRepo()
  repo.git('branch', 'master')
  repo.writeFlow('stone', readFileSync(STONE, 'utf8'))
  for (const prompt of ['implement', 'review', 'conflict', 'spec-review', 'naming-audit']) {
    repo.write(join(NAMES.flowsFolder, 'prompts', `${prompt}.md`), `Sample ${prompt} prompt for spec {{inputs.spec}}.\n`)
  }
  repo.write('.project-flow/scripts/discover.mjs', `console.log(JSON.stringify([
  { id: '101', title: 'Domain', body: 'Add the domain', depends_on: [] },
  { id: '102', title: 'Endpoint', body: 'Add the endpoint', depends_on: ['101'] },
]))\n`)
  repo.write('.project-flow/scripts/precheck.mjs', `if (process.env.${NAMES.envPrefix}DRY_RUN !== '1') process.exit(1)\n`)

  const r = repo.cli('start', 'stone', '--spec', '412', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /RUN\s+run\s+discover\s+\$ node \.project-flow\/scripts\/discover\.mjs 412/)
  assert.match(r.stdout, /RUN\s+run\s+precheck\s+/)
  assert.match(r.stdout, /STUBBED\s+101\s+implement\s+agent prompt:\n\s+Sample implement prompt for spec 412\./)
  assert.match(r.stdout, /STUBBED\s+102\s+full_gate\s+gate full/)
  assert.match(r.stdout, /STUBBED\s+run\s+pr\s+\$ node \.project-flow\/scripts\/open-pr\.mjs 412 claude\/project-stone-412 master/)
  assert.deepEqual(repo.claudeSessions(), [])
  assert.equal(existsSync(join(repo.home, NAMES.homeFolder)), false)
})

/**
 * A reduced, Stone-shaped flow: discover → install → baseline gate → per-item implement → gate →
 * review → gate → locked merge → reinstall → full gate → close, then two reports, then the PR script.
 * Scripts and prompts are samples; every agent node runs the fake `claude`, which plays `agent.mjs`.
 */
const STONE_SHAPED = `
inputs:
  spec:     { type: number }
  pr:       { type: boolean, default: true }
  baseline: { type: boolean, default: true }
run_branch: "claude/project-stone-{{inputs.spec}}"
defaults:
  timeout: 5m
gates:
  unit:
    changed_only: true
    checks:
      - id: all
        parallel:
          - { id: clean, run: sh .project-flow/scripts/clean.sh }
          - { id: docs, paths: ["docs/**"], run: "exit 1" }
  full:
    checks:
      - { id: clean, run: sh .project-flow/scripts/clean.sh }
handlers:
  - id: conflict
    agent: prompts/conflict.md
  - id: reset
    shell: "git reset -q --hard {{merge.pre_sha}} && git clean -fdq"
nodes:
  - id: discover
    shell: "node .project-flow/scripts/discover.mjs {{inputs.spec}}"
    dry_run: run
  - id: install
    shell: sh .project-flow/scripts/log.sh install run
  - id: baseline
    gate: full
    when: "{{inputs.baseline}}"
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    item_branch: "claude/project-stone-{{inputs.spec}}-{{item.id}}"
    catch_up: true
    catch_up_on_failure: [conflict]
    nodes:
      - id: unit_install
        shell: sh .project-flow/scripts/log.sh install {{item.id}}
      - id: implement
        agent: prompts/implement.md
        max_runs: 2
      - id: unit_gate
        gate: unit
        retry_from: implement
      - id: review
        agent: prompts/review.md
        retry_from: implement
      - id: review_gate
        gate: unit
        retry_from: implement
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
            on_failure: [conflict]
            retry_from: implement
          - id: reinstall
            shell: sh .project-flow/scripts/log.sh reinstall {{item.id}}
            on_failure: [reset]
            retry_from: implement
          - id: full_gate
            gate: full
            on_failure: [reset]
            retry_from: implement
      - id: close_issue
        shell: 'sh .project-flow/scripts/log.sh closed "{{item.id}} {{merge.merged_sha}} {{run.branch}}"'
        continue_on_error: true
  - id: spec_review
    agent: prompts/spec-review.md
    continue_on_error: true
  - id: naming_audit
    agent: prompts/naming-audit.md
    continue_on_error: true
  - id: pr
    when: "{{inputs.pr}}"
    shell: "sh .project-flow/scripts/open-pr.sh {{inputs.spec}} {{run.branch}} {{run.base}}"
    env:
      SPEC_REVIEW: "{{spec_review.output}}"
      SPEC_REVIEW_STATUS: "{{spec_review.status}}"
      NAMING_AUDIT: "{{naming_audit.output}}"
      NAMING_AUDIT_STATUS: "{{naming_audit.status}}"
`

/**
 * What every session does, chosen by the first word of its prompt. a and b both write shared.txt,
 * and b starts work only after a merged and c started, so b's merge conflicts. c (after a) first leaves
 * a bad file that the unit gate rejects once b merged green; its retry sees the failure and b's work.
 * With `$HOME/break-a`, a leaves the bad file every time. With `$HOME/stop-c`, c's retry hangs once.
 */
const AGENT = (repo: TestRepo): string => `
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
const h = ${JSON.stringify(repo.home)}
const events = ${JSON.stringify(join(repo.runHome('stone-412'), 'events.log'))}
const prompt = process.env.FAKE_CLAUDE_PROMPT
const [kind, id] = prompt.split(/\\s+/)
const waitFor = (pattern) => { while (!(existsSync(events) && new RegExp(pattern).test(readFileSync(events, 'utf8')))) execSync('sleep 0.05') }
appendFileSync(h + '/sessions', kind + ' ' + (id ?? '') + '\\n')
if (kind === 'implement') {
  appendFileSync(h + '/implement-' + id, prompt + '\\n---\\n')
  const retry = !/last failure: $/m.test(prompt)
  if (id === 'a') {
    writeFileSync('a.txt', 'a\\n'); writeFileSync('shared.txt', 'a\\n')
    if (existsSync(h + '/break-a')) writeFileSync('bad', 'bad\\n')
  }
  if (id === 'b') {
    if (!existsSync(h + '/break-a')) { waitFor('  a +integrate#1 +ok'); waitFor('  c +implement#1 +start') }
    writeFileSync('b.txt', 'b\\n'); writeFileSync('shared.txt', 'b\\n')
  }
  if (id === 'c') {
    if (!retry) {
      appendFileSync(h + '/c-saw-b', String(existsSync('b.txt')) + '\\n')
      writeFileSync('c.txt', 'c\\n'); writeFileSync('bad', 'bad\\n')
    }
    else {
      if (existsSync(h + '/stop-c')) { rmSync(h + '/stop-c'); waitFor('  b +close_issue#1 +ok'); writeFileSync(h + '/ready', ''); execSync('sleep 300') }
      appendFileSync(h + '/c-saw-b', String(existsSync('b.txt')) + '\\n')
      rmSync('bad')
    }
  }
  console.log('implemented ' + id)
} else if (kind === 'review') {
  console.log('review of ' + id + ': looks good')
} else if (kind === 'conflict') {
  writeFileSync(h + '/conflict-saw', prompt)
  writeFileSync('shared.txt', 'a\\nb\\n')
  console.log('resolved')
} else if (kind === 'spec-review') {
  console.log('Spec review: every item is done')
} else if (kind === 'naming-audit') {
  process.exit(1)
}
`

function stoneShapedRepo(): TestRepo {
  const repo = new TestRepo()
  const h = repo.home
  repo.writeFlow('stone', STONE_SHAPED)
  const prompts: Record<string, string> = {
    implement: 'implement {{item.id}} {{item.title}}\nlast failure: {{last_failure}}\n',
    review: 'review {{item.id}} {{item.start_sha}}...HEAD\n',
    conflict: 'conflict\n{{last_failure}}\n',
    'spec-review': 'spec-review {{discover.output}}\n',
    'naming-audit': 'naming-audit\n',
  }
  for (const [name, prompt] of Object.entries(prompts)) repo.write(join(NAMES.flowsFolder, 'prompts', `${name}.md`), prompt)
  repo.write('.project-flow/scripts/discover.mjs', `console.log(JSON.stringify([
  { id: 'a', title: 'Alpha' },
  { id: 'b', title: 'Beta', depends_on: [] },
  { id: 'c', title: 'Gamma', depends_on: ['a'] },
]))\n`)
  repo.write('.project-flow/scripts/log.sh', `echo "$2" >> ${h}/$1\n`)
  repo.write('.project-flow/scripts/clean.sh', `if [ -f bad ]; then until grep -Eq "  b +integrate#1 +ok" ${repo.runHome('stone-412')}/events.log; do sleep 0.05; done; echo "bad file left"; exit 1; fi\n`)
  repo.write('.project-flow/scripts/open-pr.sh', `{ echo "args: $*"; echo "SPEC_REVIEW=$SPEC_REVIEW"; echo "SPEC_REVIEW_STATUS=$SPEC_REVIEW_STATUS"; echo "NAMING_AUDIT=$NAMING_AUDIT"; echo "NAMING_AUDIT_STATUS=$NAMING_AUDIT_STATUS"; } > ${h}/pr\n`)
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'add the stone-shaped flow')
  writeFileSync(join(h, 'agent.mjs'), AGENT(repo))
  repo.scriptClaude({ sessions: [{ run: `node ${join(h, 'agent.mjs')}` }] })
  return repo
}

const readLines = (path: string): string[] => readFileSync(path, 'utf8').split('\n').filter(Boolean)

test('a Stone-shaped run with a dependency, a red gate, a merge conflict and a catch-up reaches finished, and the reports reach the PR script', { timeout: 120_000 }, () => {
  const repo = stoneShapedRepo()
  const h = repo.home

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = JSON.parse(repo.runFile('stone-412', 'state.json'))
  assert.equal(s.status, 'finished')
  const branch = 'claude/project-stone-412'
  const files = repo.git('ls-tree', '--name-only', branch).split('\n')
  for (const f of ['a.txt', 'b.txt', 'c.txt']) assert.ok(files.includes(f), `${f} is on the run branch: ${files.join(' ')}`)
  assert.ok(!files.includes('bad'), 'the red work never reached the run branch')
  assert.equal(repo.git('show', `${branch}:shared.txt`), 'a\nb', 'the conflict handler rescued b\'s merge')
  assert.equal(s.lastGreen, repo.git('rev-parse', branch))

  // c depends on a: it started from a's green merge.
  const items = s.nodes.units.items
  assert.equal(repo.git('show', `${items.c.startSha}:a.txt`), 'a')

  // c's red unit gate sent it back to implement with last_failure; its retry had caught up with b.
  assert.equal(items.c.nodes.implement.runs, 2)
  assert.match(readFileSync(join(h, 'implement-c'), 'utf8').split('---')[1], /last failure: .*clean[\s\S]*bad file left/)
  assert.deepEqual(readLines(join(h, 'c-saw-b')), ['false', 'true'])
  assert.equal(items.a.nodes.implement.runs, 1)
  assert.equal(items.b.nodes.implement.runs, 1)

  // b's merge conflicted and the conflict handler rescued it.
  assert.equal(items.b.nodes.conflict.runs, 1)
  assert.match(readFileSync(join(h, 'conflict-saw'), 'utf8'), /shared\.txt/)
  assert.equal(items.b.nodes.merge.status, 'done')

  // Every item closed once, with its merged sha; install ran once for the run and once per item.
  assert.deepEqual(readLines(join(h, 'closed')).map((l) => l.split(' ')[0]).sort(), ['a', 'b', 'c'])
  assert.deepEqual(readLines(join(h, 'install')).sort(), ['a', 'b', 'c', 'run'])
  assert.equal(readLines(join(h, 'reinstall')).length, 3)

  // The reports reach the PR script through env; the failing naming audit doesn't stop it.
  assert.equal(s.nodes.naming_audit.status, 'failed')
  assert.equal(readFileSync(join(h, 'pr'), 'utf8'), [
    `args: 412 ${branch} main`,
    'SPEC_REVIEW=Spec review: every item is done',
    'SPEC_REVIEW_STATUS=done',
    'NAMING_AUDIT=',
    'NAMING_AUDIT_STATUS=failed',
    '',
  ].join('\n'))

  // Successful items leave no item branch behind.
  assert.equal(repo.git('branch', '--list', `${branch}-*`), '')
})

test('a Stone-shaped run where one item runs out of budget ends waiting / needs-you, quarantines its downstream items and runs neither the reports nor the PR', { timeout: 120_000 }, () => {
  const repo = stoneShapedRepo()
  const h = repo.home
  writeFileSync(join(h, 'break-a'), '')

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const s = JSON.parse(repo.runFile('stone-412', 'state.json'))
  assert.equal(s.status, 'waiting')
  assert.equal(s.reason, 'needs-you')
  const items = s.nodes.units.items
  assert.equal(items.a.status, 'quarantined')
  assert.equal(items.a.reason, 'budget used up')
  assert.equal(items.a.nodes.implement.runs, 2)
  assert.equal(items.c.status, 'quarantined')
  assert.match(items.c.reason, /depends on quarantined a/)
  assert.equal(items.b.status, 'done')
  assert.equal(s.nodes.spec_review.status, 'pending')
  assert.equal(s.nodes.pr.status, 'pending')
  assert.equal(existsSync(join(h, 'pr')), false, 'the PR script never ran')
  assert.ok(!readLines(join(h, 'sessions')).some((l) => l.startsWith('implement c')), 'c never started')
  assert.ok(existsSync(items.a.worktree), 'a\'s work is kept')
  assert.match(r.stdout, /a\b.*quarantined|quarantined.*\ba\b/)
})

test('a Stone-shaped run stopped partway and resumed still ends finished, and no completed node runs again', { timeout: 120_000 }, async () => {
  const repo = stoneShapedRepo()
  const h = repo.home
  writeFileSync(join(h, 'stop-c'), '')
  const live = repo.spawnCli('start', 'stone', '--spec', '412')
  await waitFor('c\'s retry to be running', () => existsSync(join(h, 'ready')))
  live.child.kill('SIGINT')
  const stopped = await live.done
  assert.equal(stopped.code, 130, stopped.stderr + stopped.stdout)
  const before = JSON.parse(repo.runFile('stone-412', 'state.json'))
  assert.equal(before.status, 'stopped')
  assert.equal(before.nodes.units.items.c.nodes.implement.status, 'interrupted')

  const r = repo.cli('resume')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = JSON.parse(repo.runFile('stone-412', 'state.json'))
  assert.equal(s.status, 'finished')
  assert.equal(repo.git('show', 'claude/project-stone-412:shared.txt'), 'a\nb')
  const items = s.nodes.units.items
  for (const id of ['a', 'b']) {
    for (const node of ['unit_install', 'implement', 'unit_gate', 'review', 'review_gate', 'merge', 'reinstall', 'full_gate', 'close_issue']) {
      assert.equal(items[id].nodes[node].runs, 1, `${id} ${node} ran once`)
    }
  }
  assert.equal(s.nodes.discover.runs, 1)
  assert.equal(s.nodes.baseline.runs, 1)
  assert.deepEqual(readLines(join(h, 'install')).sort(), ['a', 'b', 'c', 'run'], 'no install ran twice')
  assert.deepEqual(readLines(join(h, 'closed')).map((l) => l.split(' ')[0]).sort(), ['a', 'b', 'c'])
  assert.deepEqual(readLines(join(h, 'sessions')).filter((l) => /^implement [ab]$/.test(l)).sort(), ['implement a', 'implement b'])
  assert.equal(items.c.nodes.implement.status, 'done')
  assert.equal(items.c.nodes.unit_install.runs, 1)
  assert.equal(readFileSync(join(h, 'pr'), 'utf8').split('\n')[2], 'SPEC_REVIEW_STATUS=done')
})
