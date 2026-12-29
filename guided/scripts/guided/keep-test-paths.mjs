// Keeps the test paths as they were approved with the plan, read-only. Every walk of the tester reads them from here, so
// what a session writes to the plan later changes nothing. Run again, it leaves them as they are.
// Usage: node keep-test-paths.mjs <plan.json> <test-paths.json>   Prints how many there are.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

const [planPath, keptPath] = process.argv.slice(2)
if (!planPath || !keptPath) {
  console.error('usage: node keep-test-paths.mjs <plan.json> <test-paths.json>')
  process.exit(2)
}
if (existsSync(keptPath)) {
  console.log('the test paths stay as approved')
  process.exit(0)
}

const { test_paths: paths = [], no_test_paths } = JSON.parse(readFileSync(planPath, 'utf8'))
writeFileSync(`${keptPath}.tmp`, JSON.stringify({ test_paths: paths, no_test_paths }, null, 2) + '\n', { mode: 0o444 })
renameSync(`${keptPath}.tmp`, keptPath)
console.log(`${paths.length} test paths approved`)
