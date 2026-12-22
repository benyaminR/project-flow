// Closes the spec and its Units' issues once the run's pull request is merged. An issue that is
// already closed stays closed; the spec must close, or the run waits for you.
// Usage: UNITS='[{"id": 101}, ...]' node close-spec.mjs <spec>
import { spawnSync } from 'node:child_process'

const [spec] = process.argv.slice(2)
if (!spec) {
  console.error('usage: node close-spec.mjs <spec>')
  process.exit(2)
}
const close = (issue) => spawnSync('gh', ['issue', 'close', String(issue), '--comment', 'Merged by project-flow.'], { encoding: 'utf8' })

for (const unit of JSON.parse(process.env.UNITS || '[]')) close(unit.id)
const closed = close(spec)
if (closed.status !== 0) {
  console.error(`couldn't close the spec #${spec}: ${closed.stderr.trim()}`)
  process.exit(1)
}
console.log(`closed the spec #${spec} and its issues`)
