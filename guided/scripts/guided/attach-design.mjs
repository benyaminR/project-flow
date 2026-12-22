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
// A design left on a plan that was written again would be shown, though it may no longer fit.
delete plan.design
const changedScreens = plan.screens ?? []
const design = changedScreens.length && existsSync(designPath) ? JSON.parse(readFileSync(designPath, 'utf8')) : null
const screens = (design?.screens ?? []).filter((screen) => changedScreens.some((c) => c.id === screen.id))
writeFileSync(`${planPath}.tmp`, JSON.stringify(design ? { ...plan, design: { ...design, screens } } : plan, null, 2) + '\n')
renameSync(`${planPath}.tmp`, planPath)
if (!changedScreens.length) console.log('no design: the plan changes no screen')
else if (!design) console.log(`no design: none is kept for the ${changedScreens.length} screens`)
else console.log(`a design for ${screens.length} of ${changedScreens.length} screens`)
