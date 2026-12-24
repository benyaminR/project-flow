// Picks the test paths to walk again after the changes: those the review of the changes names, those on
// which a gap that needed work was seen, and those with a step nobody could test. Each one carries every
// decision, so that the tester takes what the user decided as right. When the review named none that can be read, all are walked.
// Usage: node pick-retest.mjs <test-paths.json> <changed-paths.json> <retest.json>   Prints how many.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const [keptPath, changedPath, out] = process.argv.slice(2)
if (!keptPath || !changedPath || !out) {
  console.error('usage: node pick-retest.mjs <test-paths.json> <changed-paths.json> <retest.json>')
  process.exit(2)
}
const readList = (text) => {
  try {
    const list = JSON.parse(text || '[]')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}
const kept = existsSync(keptPath) ? JSON.parse(readFileSync(keptPath, 'utf8')) : {}
const paths = kept.test_paths ?? []
const gaps = readList(process.env.GAPS).map((gap, i) => ({ ...gap, number: gap.number ?? i + 1 }))
const work = readList(process.env.WORK)
const answers = readList(process.env.DECISIONS)
const report = (() => {
  try {
    return JSON.parse(process.env.TEST_REPORT || '{}').paths ?? []
  } catch {
    return []
  }
})()

/** What the review of the changes named; null when it wrote nothing that can be read. */
const named = (() => {
  try {
    const list = JSON.parse(readFileSync(changedPath, 'utf8'))
    return Array.isArray(list) ? list : null
  } catch {
    return null
  }
})()
const isKnown = named !== null && named.every((id) => paths.some((path) => path.id === id))
const seen = work.flatMap(({ number }) => gaps.find((gap) => String(gap.number) === String(number))?.mismatches ?? []).map((m) => m.path)
const untested = report.filter((path) => path.steps?.some((step) => step.result === 'not-tested')).map((path) => path.id)
const picked = new Set(isKnown ? [...named, ...seen, ...untested] : paths.map((path) => path.id))

/** Every decision, by its gap's number; one that needed work also says what the option means. */
const decided = gaps.flatMap((gap, i) => {
  const answer = answers[i]?.answer
  if (answer === null || answer === undefined) return []
  const means = work.find((w) => String(w.number) === String(gap.number))?.explanation
  return [{ number: gap.number, text: `${gap.title}: ${[answer].flat().join(', ')}${means ? ` (${means})` : ''}` }]
})
const again = paths.filter((path) => picked.has(path.id)).map((path) => ({ ...path, decided }))
writeFileSync(out, `${JSON.stringify({ test_paths: again, no_test_paths: kept.no_test_paths ?? 'no test path covers the changes' }, null, 2)}\n`)
console.log(`${again.length} of ${paths.length} test paths are walked again${isKnown ? '' : ': the review of the changes did not say which'}`)
