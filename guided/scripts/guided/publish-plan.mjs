// Puts the plan on GitHub before it is shown: the spec issue when the run started without one, and
// the plan's new issues, each with `## Parent` naming the spec and `## Blocked by` naming the issues it
// waits for, and `## Test mic` when a test path walked with it has a sound file. A plan worked on again after a change was asked for updates what the run created: a spec
// or issue it changed is edited, and an issue gone from the plan is closed as not planned. What
// existed before the run is never touched. Each number is written back to the plan as soon as the
// issue exists, so that a run that stopped halfway creates none twice; what the run created is kept
// beside the plan in `published.json`, each issue by its id in the plan, so that a plan written again
// without the numbers still names the same issues.
// Usage: node publish-plan.mjs <plan.json> [<spec>]   <spec> is the spec issue the run started from, or
// "null". Prints {"spec": <number>, "issues": [{"id", "title", "body", "depends_on"}, ...]}, the build's list.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const [planPath, specArg] = process.argv.slice(2)
if (!planPath) {
  console.error('usage: node publish-plan.mjs <plan.json> [<spec>]')
  process.exit(2)
}

const plan = JSON.parse(readFileSync(planPath, 'utf8'))
const publishedPath = join(dirname(planPath), 'published.json')
const published = existsSync(publishedPath) ? JSON.parse(readFileSync(publishedPath, 'utf8')) : { spec: null, issues: [] }
const writeJson = (path, value) => {
  writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 2) + '\n')
  renameSync(`${path}.tmp`, path)
}
const save = () => {
  writeJson(planPath, plan)
  writeJson(publishedPath, published)
}
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim()
const readNumber = (url) => {
  const number = Number(url.match(/(\d+)\s*$/)?.[1])
  if (!Number.isInteger(number)) throw new Error(`gh issue create printed no issue: ${url}`)
  return number
}

try {
  // The spec: the one the run started from, or the one it created, or a new one. A number the
  // planning agent wrote itself is not trusted, so that a run started from an idea never takes over
  // an issue that existed before it.
  plan.spec ??= {}
  plan.spec.number = /^\d+$/.test(String(specArg ?? '')) ? Number(specArg) : published.spec ?? undefined
  if (plan.spec.number === undefined) {
    if (!plan.spec.title || !plan.spec.body) throw new Error('the plan has no spec issue, and no "spec" with a "title" and a "body" to create one')
    plan.spec.number = readNumber(gh('issue', 'create', '--title', plan.spec.title, '--body', plan.spec.body))
    published.spec = plan.spec.number
    save()
  } else if (plan.spec.number === published.spec && plan.spec.title && plan.spec.body) {
    gh('issue', 'edit', String(plan.spec.number), '--title', plan.spec.title, '--body', plan.spec.body)
  }
  const spec = plan.spec.number

  // An issue that exists has its number as its id, also when the planning agent left out its `number`;
  // so has an issue the run created, by its id in the plan.
  const createdNumber = (id) => published.issues.find((p) => p.id === String(id))?.number
  for (const issue of plan.issues) {
    if (issue.number === undefined && /^\d+$/.test(String(issue.id))) issue.number = Number(issue.id)
    issue.number ??= createdNumber(issue.id)
  }
  const isCreated = (number) => published.issues.some((p) => p.number === number)
  const byId = new Map(plan.issues.map((issue) => [String(issue.id), issue]))
  const readMicFiles = (issue) => (plan.test_paths ?? [])
    .filter((path) => path.mic_file && path.issue != null && [String(issue.id), String(issue.number)].includes(String(path.issue))).map((path) => path.mic_file)
  /** The issue's text, and that the app can hear a sound file, when it is tested with one. */
  const buildText = (issue) => {
    const files = [...new Set(readMicFiles(issue))]
    return [String(issue.body ?? '').trim(), ...files.length ? [`## Test mic\n\nIn the simulator only, the app opened with \`-testMicFile <full path>\` hears that sound file instead of the microphone. `
      + `Commit ${files.map((file) => `\`${file}\``).join(', ')}.`] : []].filter(Boolean).join('\n\n')
  }
  const buildBody = (issue, blockers) => [
    buildText(issue),
    `## Parent\n\n#${spec}`,
    `## Blocked by\n\n${blockers.length ? blockers.map((n) => `- #${n}`).join('\n') : 'None - can start immediately'}`,
  ].filter(Boolean).join('\n\n')

  /** Creates an issue once the issues it waits for exist, so that its `## Blocked by` can name them. */
  const create = (issue, path = []) => {
    if (issue.number !== undefined) return issue.number
    if (path.includes(issue.id)) throw new Error(`the plan's issues wait for each other in a circle: ${[...path, issue.id].join(' → ')}`)
    const blockers = readBlockers(issue, path)
    issue.number = readNumber(gh('issue', 'create', '--title', issue.title, '--body', buildBody(issue, blockers)))
    published.issues.push({ id: String(issue.id), number: issue.number })
    save()
    return issue.number
  }
  const readBlockers = (issue, path = []) => (issue.depends_on ?? []).map((id) => {
    const blocker = byId.get(String(id))
    if (!blocker) throw new Error(`issue "${issue.id}" waits for "${id}", which is not in the plan`)
    return create(blocker, [...path, issue.id])
  })

  const isNew = new Set(plan.issues.filter((issue) => issue.number === undefined))
  for (const issue of plan.issues) create(issue)
  // What the run created before and is still in the plan takes the plan's text; what is gone is closed.
  for (const issue of plan.issues) {
    if (isNew.has(issue) || !isCreated(issue.number)) continue
    gh('issue', 'edit', String(issue.number), '--title', issue.title, '--body', buildBody(issue, readBlockers(issue)))
  }
  const kept = new Set(plan.issues.map((issue) => issue.number))
  for (const { number } of published.issues.filter((p) => !kept.has(p.number))) {
    gh('issue', 'close', String(number), '--reason', 'not planned', '--comment', 'Taken out of the plan.')
    published.issues = published.issues.filter((p) => p.number !== number)
    save()
  }
  save()

  const numberOf = (id) => {
    const blocker = byId.get(String(id))
    if (!blocker) throw new Error(`an issue waits for "${id}", which is not in the plan`)
    return blocker.number
  }
  console.log(JSON.stringify({
    spec,
    issues: plan.issues.map((issue) => ({ id: issue.number, title: issue.title, body: buildText(issue), depends_on: (issue.depends_on ?? []).map(numberOf) })),
  }))
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
