// PROTOTYPE, throwaway. Question: what should a readable PR description look like? (issue #44)
// Seven variants of PR 37's description plus today's, on a mock GitHub PR page, switched by ?variant=.
// Usage: node prototypes/readable-pr/build.mjs && open prototypes/readable-pr/index.html
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const here = import.meta.dirname
const prompts = JSON.parse(readFileSync(join(here, 'prompts.json'), 'utf8'))
const variants = [
  ['today', 'Today', '0-today.md'],
  ['A', 'Checklist', 'a-checklist.md'],
  ['B', 'Walkthrough', 'b-walkthrough.md'],
  ['C', 'One prompt', 'c-decisions.md'],
  ['D', 'Map', 'd-map.md'],
  ['E', 'PR skill', 'e-pr-skill.md'],
  ['E2', 'E, one prompt', 'e2-one-prompt.md', 'e2-first-comment.md'],
  ['E3', 'E2 + decisions', 'e3-decisions.md', 'e3-first-comment.md'],
]
mkdirSync(join(here, 'local'), { recursive: true })
const render = (text) => execFileSync('gh', ['api', '-X', 'POST', '/markdown', '--input', '-'], {
  input: JSON.stringify({ text, mode: 'gfm', context: 'benyaminR/project-flow' }), encoding: 'utf8',
})
const pages = variants.map(([key, name, file, commentFile]) => {
  let md = readFileSync(join(here, 'variants', file), 'utf8')
  md = md.replace(/^( *)\{\{prompt:(\d)\}\}$/gm, (_, pad, n) => {
    return prompts[n].split('\n').map((l) => (l ? (file.startsWith('a-') ? '  ' : pad) + l : l)).join('\n')
  })
  writeFileSync(join(here, 'local', file), md)
  const html = render(md)
  const comment = commentFile ? render(readFileSync(join(here, 'variants', commentFile), 'utf8')) : ''
  const visible = md.replace(/<details>[\s\S]*?<\/details>/g, '').replace(/```[\s\S]*?```/g, '')
  return { key, name, html, comment, words: visible.split(/\s+/).filter((w) => /\w/.test(w)).length, chars: md.length }
})
const data = JSON.stringify(pages).replace(/</g, '\\u003c')
writeFileSync(join(here, 'index.html'), readFileSync(join(here, 'page.html'), 'utf8').replace('/*DATA*/null', () => data))
for (const p of pages) console.log(p.key, p.name, `${p.words} visible words, ${p.chars} chars`)
