// Keeps the design the user attached at the start in the run home, where the agents read it however
// long the run takes: files are copied, links are listed as they are.
// Usage: DESIGN=<files and links, one per line> node keep-design.mjs <designs folder>
// Prints a JSON list of what was attached, [{"file": <its path in the run home>} | {"link": <url>}], empty
// when nothing was.
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'

const [folder] = process.argv.slice(2)
if (!folder) {
  console.error('usage: DESIGN=<files and links, one per line> node keep-design.mjs <designs folder>')
  process.exit(2)
}

const attached = String(process.env.DESIGN ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
const isLink = (text) => /^https?:\/\//.test(text)
const missing = attached.filter((text) => !isLink(text) && !(existsSync(text) && statSync(text).isFile()))
if (missing.length) {
  console.error(`the design is not there: ${missing.join(', ')}`)
  process.exit(1)
}
const names = new Set()
console.log(JSON.stringify(attached.map((text, i) => {
  if (isLink(text)) return { link: text }
  // Two files of the same name stay apart.
  const name = names.has(basename(text)) ? `${i + 1}-${basename(text)}` : basename(text)
  names.add(name)
  mkdirSync(folder, { recursive: true })
  copyFileSync(text, join(folder, name))
  return { file: join(folder, name) }
})))
