// Keeps the test paths the tester walks, as they were approved with the plan. Run again later, it takes
// in the plan's test paths as they are now: a test path that changed, or is new, since it was approved is
// marked `changed`, and a test path the plan no longer has is gone.
// Usage: node keep-test-paths.mjs <plan.json> <test-paths.json>   Prints how many test paths changed.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

const [planPath, keptPath] = process.argv.slice(2)
if (!planPath || !keptPath) {
  console.error('usage: node keep-test-paths.mjs <plan.json> <test-paths.json>')
  process.exit(2)
}

const plan = JSON.parse(readFileSync(planPath, 'utf8'))
const now = plan.test_paths ?? []
const isFirst = !existsSync(keptPath)
const kept = isFirst ? [] : JSON.parse(readFileSync(keptPath, 'utf8')).test_paths
/** A test path without whether it was marked changed. */
const withoutMark = (path) => Object.fromEntries(Object.entries(path).filter(([key]) => key !== 'changed'))
/** A test path as it reads. */
const read = (path) => JSON.stringify(withoutMark(path))
const paths = now.map((path) => {
  if (isFirst) return path
  const before = kept.find((k) => k.id === path.id)
  const isChanged = before === undefined || read(before) !== read(path) || before.changed === true
  return isChanged ? { ...withoutMark(path), changed: true } : withoutMark(path)
})
writeFileSync(`${keptPath}.tmp`, JSON.stringify({ test_paths: paths, ...plan.no_test_paths !== undefined && { no_test_paths: plan.no_test_paths } }, null, 2) + '\n')
renameSync(`${keptPath}.tmp`, keptPath)
console.log(isFirst ? `${paths.length} test paths approved` : `${paths.filter((p) => p.changed).length} of ${paths.length} test paths changed`)
