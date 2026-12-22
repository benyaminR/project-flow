// Whether the design is still to be settled: the plan changes a screen that the design doesn't cover
// yet. A design attached at the start, or a prototype picked while planning, covers its screens, and a
// screen left to the agents is covered too.
// Usage: node needs-design.mjs <plan.json> <design.json>   Prints true or false.
import { existsSync, readFileSync } from 'node:fs'

const [planPath, designPath] = process.argv.slice(2)
if (!planPath || !designPath) {
  console.error('usage: node needs-design.mjs <plan.json> <design.json>')
  process.exit(2)
}

const screens = JSON.parse(readFileSync(planPath, 'utf8')).screens ?? []
const covered = existsSync(designPath) ? JSON.parse(readFileSync(designPath, 'utf8')).screens ?? [] : []
console.log(screens.some((screen) => !covered.some((c) => c.id === screen.id)) ? 'true' : 'false')
