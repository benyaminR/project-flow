// Puts the design, kept in the run home, on the plan, for the screens the plan changes, so that the
// plan screen shows it and approving the plan approves it. The plan is written again after a change
// asked for at the plan; the design stays in its own file, and is put on it again.
// Usage: node attach-design.mjs <plan.json> <design.json>   Prints what it did.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

const [planPath, designPath] = process.argv.slice(2)
if (!planPath || !designPath) {
  console.error('usage: node attach-design.mjs <plan.json> <design.json>')
  process.exit(2)
}

const plan = JSON.parse(readFileSync(planPath, 'utf8'))
const changed = plan.screens ?? []
if (!changed.length || !existsSync(designPath)) {
  console.log('no design: the plan changes no screen')
  process.exit(0)
}
const design = JSON.parse(readFileSync(designPath, 'utf8'))
const screens = (design.screens ?? []).filter((screen) => changed.some((c) => c.id === screen.id))
writeFileSync(`${planPath}.tmp`, JSON.stringify({ ...plan, design: { ...design, screens } }, null, 2) + '\n')
renameSync(`${planPath}.tmp`, planPath)
console.log(`a design for ${screens.length} of ${changed.length} screens`)
