// PROTOTYPE, throwaway. Puts data.json into page.html: node build.mjs writes time-view.html.
import { readFileSync, writeFileSync } from 'node:fs'
const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8')
writeFileSync(new URL('time-view.html', import.meta.url), read('page.html').replace('/*DATA*/null', () => read('data.json').replaceAll('<', '\\u003c')))
