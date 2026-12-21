import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { NAMES } from '../src/names.ts'
import { TestRepo } from './test-repo.ts'

test('a dry run stubs shell nodes, prints their rendered command, and writes nothing: no run home, no branch, no worktree', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  spec: { type: number }
run_branch: pf/hello
nodes:
  - id: touch
    shell: echo {{inputs.spec}} > touched.txt
`)
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'add flow')
  const branchesBefore = repo.git('branch', '--list')
  const worktreesBefore = repo.git('worktree', 'list')

  const r = repo.cli('start', 'hello', '--spec', '412', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /STUBBED\s+run\s+touch\s+\$ echo 412 > touched.txt/)
  assert.equal(existsSync(join(repo.home, NAMES.homeFolder)), false)
  assert.equal(repo.git('branch', '--list'), branchesBefore)
  assert.equal(repo.git('worktree', 'list'), worktreesBefore)
  assert.equal(repo.exists('touched.txt'), false)
})

test('a dry run never calls Claude: an agent prints its rendered prompt, a gate its checks, and both pass with stub output', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  spec: { type: number }
run_branch: pf/hello
gates:
  unit:
    checks:
      - { id: build, run: exit 1 }
      - id: after_build
        parallel:
          - { id: lint, run: exit 1 }
          - { id: tests, run: exit 1 }
nodes:
  - id: implement
    agent: "Implement spec {{inputs.spec}}."
  - id: check
    gate: unit
  - id: report
    shell: echo "{{implement.output}} {{check.status}}"
`)

  const r = repo.cli('start', 'hello', '--spec', '412', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(repo.claudeSessions(), [])
  assert.match(r.stdout, /STUBBED\s+run\s+implement\s+agent prompt:\n\s+Implement spec 412\./)
  assert.match(r.stdout, /STUBBED\s+run\s+check\s+gate unit: build → \(lint \| tests\) · pass/)
  assert.match(r.stdout, /STUBBED\s+run\s+report\s+\$ echo "<dry run: implement\.output> done"/)
  assert.equal(existsSync(join(repo.home, NAMES.homeFolder)), false)
})

test('a dry_run: run shell runs for real with PROJECT_FLOW_DRY_RUN=1, and its real output drives the for-each', () => {
  const repo = new TestRepo()
  repo.write('discover.sh', `echo '[{"id":"a","title":"Alpha","dry":"'"$${NAMES.envPrefix}DRY_RUN"'"},{"id":"b","title":"Beta","dry":"x","depends_on":["a"]}]'\n`)
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: sh discover.sh
    dry_run: run
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        agent: "Do {{item.title}} (dry {{item.dry}})"
      - id: merge
        merge: {}
`)
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'add flow')
  const branchesBefore = repo.git('branch', '--list')

  const r = repo.cli('start', 'hello', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /RUN\s+run\s+discover\s+\$ sh discover.sh/)
  assert.match(r.stdout, /STUBBED\s+a\s+implement\s+agent prompt:\n\s+Do Alpha \(dry 1\)/)
  assert.match(r.stdout, /STUBBED\s+a\s+merge\s+merge pf\/hello-a into pf\/hello · pass/)
  assert.match(r.stdout, /STUBBED\s+b\s+implement\s+agent prompt:\n\s+Do Beta/)
  assert.deepEqual(repo.claudeSessions(), [])
  assert.equal(repo.git('branch', '--list'), branchesBefore)
  assert.equal(existsSync(join(repo.home, NAMES.homeFolder)), false)
})

test('a for-each over a stubbed node iterates over one stub item, and still walks its body', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: ./discover.sh
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        agent: "Do {{item.title}}"
      - id: close
        shell: gh issue close {{item.id}}
`)

  const r = repo.cli('start', 'hello', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /STUBBED\s+run\s+discover\s+\$ \.\/discover\.sh/)
  assert.match(r.stdout, /units\s+for-each over 1 item: stub/)
  assert.match(r.stdout, /STUBBED\s+stub\s+implement\s+agent prompt:\n\s+Do <dry run: item\.title>/)
  assert.match(r.stdout, /STUBBED\s+stub\s+close\s+\$ gh issue close stub/)
  assert.match(r.stdout, /dry run ok/)
})

test('a dry run evaluates when: a skipped node shows as SKIPPED', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  pr: { type: boolean, default: true }
run_branch: pf/hello
nodes:
  - id: discover
    shell: ./discover.sh
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: ui_check
        when: "{{inputs.pr}}"
        shell: ./ui.sh
  - id: pr
    when: "{{inputs.pr}}"
    shell: gh pr create
`)

  const r = repo.cli('start', 'hello', '--no-pr', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /SKIPPED\s+stub\s+ui_check\s+when \{\{inputs\.pr\}\} is false/)
  assert.match(r.stdout, /SKIPPED\s+run\s+pr\s+when \{\{inputs\.pr\}\} is false/)
  assert.doesNotMatch(r.stdout, /gh pr create/)
})

test('a dry run whose logic does not complete, such as on a template render error, exits 1', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo hello
    dry_run: run
  - id: report
    shell: echo {{discover.output.missing}}
  - id: after
    shell: echo after
`)

  const r = repo.cli('start', 'hello', '--dry-run')

  assert.equal(r.code, 1, r.stderr + r.stdout)
  assert.match(r.stdout, /FAILED\s+run\s+report\s+not rendered · template \{\{discover\.output\.missing\}\}: no such value/)
  assert.doesNotMatch(r.stdout, /echo after/)
  assert.match(r.stdout, /dry run failed/)
  assert.equal(existsSync(join(repo.home, NAMES.homeFolder)), false)
})

test('a dry run walks templates into stub output: a dotted path renders a stub, and a when over it is taken as true', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: review
    agent: Review it.
  - id: fix
    when: "{{review.output.changes_requested}}"
    shell: echo fixing
  - id: units
    for_each: "{{review.output}}"
    nodes:
      - id: note
        shell: echo {{item.meta.title}}
`)

  const r = repo.cli('start', 'hello', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /STUBBED\s+run\s+fix\s+when \{\{review\.output\.changes_requested\}\} renders stub output · taken as true/)
  assert.match(r.stdout, /STUBBED\s+run\s+fix\s+\$ echo fixing/)
  assert.match(r.stdout, /STUBBED\s+stub\s+note\s+\$ echo <dry run: item\.meta\.title>/)
  assert.deepEqual(repo.claudeSessions(), [])
})

test('a failing dry_run: run shell fails the dry run with exit 1', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: exit 3
    dry_run: run
  - id: after
    shell: echo after
`)

  const r = repo.cli('start', 'hello', '--dry-run')

  assert.equal(r.code, 1, r.stderr + r.stdout)
  assert.match(r.stdout, /RUN\s+run\s+discover\s+\$ exit 3 .*· exit 3/)
  assert.match(r.stdout, /FAILED\s+run\s+discover\s+exit 3/)
  assert.doesNotMatch(r.stdout, /echo after/)
  assert.equal(existsSync(join(repo.home, NAMES.homeFolder)), false)
})

test('a dry_run value other than run is a flow error, with exit 2', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
nodes:
  - id: a
    shell: "true"
    dry_run: yes
`)

  const r = repo.cli('start', 'hello', '--dry-run')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /dry_run must be run/)
})

test('a dry run of an invalid flow is refused before it starts, with exit 2', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
nodes:
  - id: a
    shell: "true"
    colour: blue
`)

  const r = repo.cli('start', 'hello', '--dry-run')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /unknown key "colour"/)
})

test('a dry run is not refused by an unfinished run with the same id, and leaves that run untouched', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: broken
    shell: exit 1
`)
  assert.equal(repo.cli('start', 'hello').code, 4)
  const state = repo.runFile('hello', 'state.json')
  const events = repo.runFile('hello', 'events.log')
  assert.equal(repo.cli('start', 'hello').code, 2)

  const r = repo.cli('start', 'hello', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /STUBBED\s+run\s+broken\s+\$ exit 1/)
  assert.equal(repo.runFile('hello', 'state.json'), state)
  assert.equal(repo.runFile('hello', 'events.log'), events)
})
