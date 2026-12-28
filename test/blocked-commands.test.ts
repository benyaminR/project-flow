// The check before each Bash command, through the command line Claude Code's hook calls it with.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'

const HOOK = join(import.meta.dirname, '../src/check-command.ts')

/** The guided flow's own list. */
const LIST = parse(readFileSync(join(import.meta.dirname, '../guided/flows/guided.yaml'), 'utf8')).defaults.blocked_commands

/** One call of the hook: what it printed, and what it wrote to its log. */
function check(input: string, list: string = JSON.stringify(LIST)): { code: number | null, stdout: string, log: Record<string, string>[] } {
  const dir = mkdtempSync(join(tmpdir(), 'project-flow-check-'))
  const [listPath, logPath] = [join(dir, 'list.json'), join(dir, 'log.jsonl')]
  writeFileSync(listPath, list)
  const r = spawnSync(process.execPath, ['--no-warnings', HOOK, listPath, logPath], { input, encoding: 'utf8' })
  const log = existsSync(logPath) ? readFileSync(logPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
  return { code: r.status, stdout: r.stdout, log }
}

/** The id of the entry that refuses a command, or null when it may run. */
function readRefusal(command: string): string | null {
  const { code, stdout, log } = check(JSON.stringify({ tool_name: 'Bash', tool_input: { command } }))
  assert.equal(code, 0)
  assert.ok(!log[0]?.error, log[0]?.error)
  assert.equal(stdout !== '', log.length === 1, 'every refusal is logged, and nothing else')
  return log[0]?.id ?? null
}

test('a blocked command is refused with what to do instead, and logged', () => {
  const { code, stdout, log } = check(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'pkill -f stryker' } }))
  assert.equal(code, 0)
  const { hookSpecificOutput: output } = JSON.parse(stdout)
  assert.equal(output.hookEventName, 'PreToolUse')
  assert.equal(output.permissionDecision, 'deny')
  assert.match(output.permissionDecisionReason, /`pkill`.*blocked here.*by their process id/s)
  assert.deepEqual(log, [{ id: 'kill_by_name', command: 'pkill -f stryker' }])
})

test('a check that breaks lets the command through, and says so in its log', () => {
  for (const [input, list] of [['not json', undefined], ['{"tool_input":{"command":"pkill x"}}', '{ broken']] as const) {
    const { code, stdout, log } = check(input, list)
    assert.equal(code, 0)
    assert.equal(stdout, '')
    assert.equal(log.length, 1)
    assert.match(log[0].error, /JSON/)
  }
})

const CASES: Record<string, [string, string[]][]> = {
  'a command is found wherever a shell line runs it': [
    ['kill_by_name', [
      'cd apps/api && pkill -f node', 'true; killall node', 'ps aux | xargs pkill', 'FOO=1 BAR="a b" pkill x', 'env -u A FOO=1 pkill x',
      'sudo /usr/bin/pkill x', 'timeout -k 5 30 pkill x', 'sh -c "cd a && pkill x"', "bash -lc 'pkill x'", 'echo $(pkill x)', 'echo "`pkill x`"',
      '(pkill x)', 'if true; then pkill x; fi', 'sleep 1 & pkill x', 'ls\npkill x', 'x=$(pkill y) echo', 'eval "pkill x"', '! pkill x',
      'bash <<EOF\npkill x\nEOF', 'cat <<EOF > a.txt\nhello\nEOF\npkill x', 'pk""ill x', 'nohup pkill x >/dev/null 2>&1 &', 'cat <(pkill x)', '{ pkill x; }',
    ]],
    ['mutation_testing', [
      'npx stryker run', 'stryker run --mutate src/a.ts', './node_modules/.bin/stryker run', 'npm run mutation -w apps/api', 'npm --prefix apps/api run mutation',
      'npm run -w apps/api mutation -- --mutate "src/a.ts:1-4"', 'yarn mutation', 'pnpm --filter api run test:mutation', 'npm exec stryker run',
      'PROJECT_FLOW_CHANGED_SINCE=abc node "/x y/scripts/guided/check-mutation.mjs"', 'node node_modules/@stryker-mutator/core/bin/stryker.js run', 'npx --yes stryker run | tail -5', 'npx -p @stryker-mutator/core stryker run', 'npx @stryker-mutator/core run',
    ]],
    ['gate', ['npm run gate', 'npm run -s gate 2>&1 | tail -40', 'npm run --silent gate', 'yarn gate', 'pnpm run gate', 'npm run-script gate', 'npm ci && npm run gate', 'npm run gate -- src/a.test.ts']],
  ],
  'a mere mention is not a command': [
    ['', [
      'grep stryker package.json', 'grep -rn "pkill x" .', 'git commit -m "npm test"', "git commit -m 'run && pkill x'", 'cat stryker.config.json', 'echo pkill', 'which pkill',
      'command -v pkill', 'man killall', 'ls # && pkill x', 'gh issue create --body "npm run gate; pkill x"', "git commit -m \"$(cat <<'EOF'\nIt doesn't (pkill x)\nnpm test\nEOF\n)\"",
      "cat > run.sh <<'EOF'\npkill x\nEOF", 'cat scripts/check-mutation.mjs', 'npm run lint -- src/mutation.ts', 'npm run migration -w apps/api', 'npm run gate-docs', 'node stryker.config.mjs',
      'npm install -D @stryker-mutator/core', 'npm ci', 'npm run typecheck', 'npm view jest', 'git add jest.config.js', 'echo "a \\" pkill x"', 'ps aux | grep -v pkill', 'kill 1234', 'rg "vitest|jest" src',
    ]],
  ],
  'the whole suite is refused, however it is named': [
    ['whole_suite', [
      'npm test', 'npm run test:unit', 'npm t', 'npm run test', 'npm test -w apps/api', 'npm test 2>&1 | tail -20', 'npm test > out.test.ts', 'pnpm test', 'yarn test', 'npx jest', 'npx jest --ci --config jest.config.js', 'npx vitest run', 'npx vitest',
      'npx vitest run --config ./vitest.config.ts --reporter=./my.reporter.ts', 'node --test', 'node --import tsx --test', 'node --test --import ./setup.ts', 'node --test "test/**/*.test.ts"', 'node --test test/*.test.ts',
      'npx jest .', 'npx jest src', 'node --test test/', "npx jest 'src/**/*.{test,spec}.tsx'", 'CI=1 npm test -- --coverage', 'cd apps/api && npx vitest run', 'node node_modules/jest/bin/jest.js --runInBand', 'npx jest -t "logs in"',
      'npm test -- src/a.test.ts && npm test',
    ]],
  ],
  'named test files run': [
    ['', [
      'npm test -- src/a.test.ts', 'npm test src/a.test.ts', 'npx jest src/a.test.ts', 'npx jest --runInBand --config jest.config.js src/a.test.ts -t "logs in"', 'node --test test/a.test.ts', 'npx jest "src/app/[id].test.tsx"',
      'node --test --test-concurrency=4 test/a.test.ts test/b.test.ts 2>&1 | tail -30', 'node --import tsx --test test/a.test.ts', 'npx vitest run src/a.test.ts --reporter dot', 'node --test --test-name-pattern "logs in" test/a.test.ts',
      'cd apps/api && npx vitest run src/routes/a.test.ts', 'npx jest --findRelatedTests src/login.ts', 'npm test -w apps/api -- src/a.test.ts', 'node --test test/login*.test.ts', 'npx jest $(git diff --name-only | grep test)', 'git diff --name-only | xargs npx jest',
      'for f in a b; do node --test "test/$f.test.ts"; done', 'npx jest --listTests', 'npx vitest --version', 'node test/a.test.ts', 'node script.js --test', 'npx jest src/a.test.ts:12',
    ]],
  ],
}
for (const [title, groups] of Object.entries(CASES)) {
  test(title, async (t) => {
    for (const [id, commands] of groups) for (const command of commands) {
      await t.test(command, () => assert.equal(readRefusal(command), id || null))
    }
  })
}
