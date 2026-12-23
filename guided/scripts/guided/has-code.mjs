// Whether the repo in the current folder has code yet: any file git tracks besides a README, a license,
// git's own files and the flow's copy in .project-flow/. In a repo without code there is nothing for the
// gates to check until the first issue has built the skeleton.
// Usage: node has-code.mjs
// Prints true or false.
import { execFileSync } from 'node:child_process'

const NOT_CODE = /^(readme[^/]*|licen[cs]e[^/]*|\.gitignore|\.gitattributes|\.project-flow\/.*)$/i
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean)
console.log(files.some((file) => !NOT_CODE.test(file)))
