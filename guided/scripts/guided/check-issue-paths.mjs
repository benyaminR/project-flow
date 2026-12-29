// Whether an issue may join the rest after its test paths were walked: not while the app can't be built, or a test
// path has a mismatch. The first two times that sends the issue back; from the third on, the user is asked instead.
// What could not be tested never holds an issue up: every test path is walked again once everything is built.
// Usage: node check-issue-paths.mjs <folder> <issue>   Reads the test report in $TEST_REPORT and its node's status in
//   $TEST_STATUS. Prints {"ask": <whether to ask the user>, "text": <what is wrong>}, or fails with what is wrong.
//   <folder> keeps how often the issue was red, and `<issue>.failed.md`, everything the tester saw.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [folder, item] = process.argv.slice(2)
if (!folder || !item) {
  console.error('usage: node check-issue-paths.mjs <folder> <issue>')
  process.exit(2)
}
/** The red result from which on the user is asked. */
const ASK_FROM = 3
/** A failure keeps only the last 20 lines of what is printed. */
const MAX_LINES = 12

const report = process.env.TEST_STATUS === 'done' && process.env.TEST_REPORT ? JSON.parse(process.env.TEST_REPORT) : { paths: [] }
const seen = report.paths.flatMap((path) => {
  const mismatches = path.mismatches.map((m) => ({ ...m, title: path.title, video: path.video }))
  // A step the session called a mismatch without saying more about it.
  const bare = path.steps.filter((s) => s.result === 'mismatch' && !mismatches.some((m) => m.step === s.step))
    .map((s) => ({ step: s.step, expected: s.see, seen: 'something else', title: path.title, video: path.video }))
  return [...mismatches, ...bare]
})
const redPath = join(folder, `${item}.red`)
const failedPath = join(folder, `${item}.failed.md`)
if (report.build_failed === undefined && !seen.length) {
  rmSync(redPath, { force: true })
  rmSync(failedPath, { force: true })
  console.log(JSON.stringify({ ask: false, text: '' }))
  process.exit(0)
}

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()
const lines = report.build_failed !== undefined
  ? [`- The Release build of the app failed: ${oneLine(report.build_failed.split('\n').at(-1))}`]
  : seen.map((m) => `- ${m.title}, step ${m.step}. Expected: ${oneLine(m.expected)} Seen: ${oneLine(m.seen)}`)
const files = (m) => [['The app', m.screenshot], ['The design', m.design_screenshot ?? m.design], ['The video', m.video]]
  .filter(([, file]) => file).map(([what, file]) => `  - ${what}: ${file}`)
mkdirSync(folder, { recursive: true })
writeFileSync(failedPath, report.build_failed !== undefined
  ? `${lines[0]}\n\n\`\`\`\n${report.build_failed}\n\`\`\`\n`
  : `${seen.map((m, i) => [lines[i], ...files(m)].join('\n')).join('\n')}\n`)
const text = [...lines.slice(0, MAX_LINES), ...lines.length > MAX_LINES ? [`- and ${lines.length - MAX_LINES} more`] : []].join('\n')

const red = (existsSync(redPath) ? Number(readFileSync(redPath, 'utf8')) : 0) + 1
writeFileSync(redPath, String(red))
if (red >= ASK_FROM) {
  console.log(JSON.stringify({ ask: true, text }))
  process.exit(0)
}
console.error(`The app was tested with this issue, and it is not right yet:\n${text}\nAll of it, with the screenshots and videos: ${failedPath}`)
process.exit(1)
