// What agent sessions may not run or write, which of their Bash commands that is, and how `claude` is told.
import { join } from 'node:path'
import type { CommandLimits, Defaults } from './flow.ts'
import { readCommands, readName, skipOptions } from './shell-line.ts'
import { render } from './template.ts'

/** Commands that agent sessions are refused, and what the session reads instead. The flow's own shells and gates may run them. */
export interface BlockedCommands {
  /** Names the entry, for a node's `allowed_commands` and in the event log. */
  id: string
  /**
   * How each command begins, `*` for any text in one word, as in `npm run *mutation*`. It is also found behind `npx`, as
   * `yarn` or `pnpm`, by its path, with options in between, and anywhere in a longer shell line.
   */
  commands: string[]
  /** What to do instead: the session reads it with the refusal. */
  instead: string
  /** Refused only without a test file by name: a folder, or a glob for every file, is the whole suite. */
  unless_files?: boolean
  /** No node can allow it, and Claude Code's own deny rules refuse it too, should the check break. */
  never?: boolean
}

/** What the sessions of a node may not run: the flow's list without what the node allows, and the node's own. */
export function listBlockedCommands(defaults: Defaults, node: CommandLimits): BlockedCommands[] {
  return [...(defaults.blocked_commands ?? []).filter(({ id }) => !node.allowed_commands?.includes(id)), ...node.blocked_commands ?? []]
}

/** `claude`'s settings with the check before each Bash command. A hook also runs under `-p` and `bypassPermissions`, but not under `--bare`. */
export function buildCheckSettings(listPath: string, logPath: string): string {
  const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`
  const check = [process.execPath, '--no-warnings', join(import.meta.dirname, 'check-command.ts'), listPath, logPath].map(quote).join(' ')
  // Only a refusal on stdout stops a command, so one goes through when the check can't even start.
  const command = `${check} || echo '{"error":"the check did not start"}' >> ${quote(logPath)}`
  return JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command, timeout: 60 }] }] } })
}

/**
 * Claude Code's own deny rules for what is `never` allowed, should the check break. They say no more than
 * that a command is denied, and a `*` in them also spans arguments, so only commands without one are listed.
 */
export function listDenyRules(list: BlockedCommands[]): string[] {
  return list.filter(({ never }) => never).flatMap(({ commands }) => commands)
    .filter((command) => !command.includes('*')).flatMap((command) => [`Bash(${command})`, `Bash(${command} *)`])
}

/** Claude Code's own rules that refuse a change to a locked file, by its editing tools and by the shell commands it knows to write. */
export function listLockRules(defaults: Defaults, scope: Record<string, unknown>): string[] {
  return (defaults.locked_files ?? []).map((file) => {
    const path = render(file, scope)
    if (!path.ok) throw new Error(path.error)
    return `Edit(/${path.text})`
  })
}

export interface Refusal { id: string, reason: string }

/** Why a session may not run this shell line; null when it may. */
export function findRefusal(line: string, list: BlockedCommands[]): Refusal | null {
  for (const { words, isFed } of readCommands(line)) {
    for (const { id, commands, unless_files: isForWholeSuite, instead } of list) {
      for (const command of commands) {
        const isBlocked = listReadings(words).some((reading) => {
          const args = matchStart(reading, listReadings(command.split(/\s+/))[0])
          return args !== null && !(isForWholeSuite && (isFed || reading.some((word) => ONLY_TELLS.includes(word)) || args.some(isNamedFile)))
        })
        if (isBlocked) return { id, reason: `\`${command}\` is blocked here${isForWholeSuite ? ' without a test file by name' : ''}. ${instead}` }
      }
    }
  }
  return null
}

/** Options with which a test runner runs nothing. */
const ONLY_TELLS = ['--help', '--version', '--listTests']

/** Options of node and the test runners whose next word is their value, not a file to run. */
const VALUED = ['-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '-C', '--conditions', '--test-name-pattern', '--test-skip-pattern',
  '--test-reporter', '--test-reporter-destination', '--test-concurrency', '-c', '--config', '--reporter', '--reporters', '--outputFile', '--root', '--rootDir',
  '-t', '--testNamePattern', '--exclude', '--project', '--setupFilesAfterEnv', '--globalSetup']

/** Package managers, and their own options that take a value. */
const PACKAGE_MANAGERS: Record<string, string[]> = {
  npm: ['-w', '--workspace', '--prefix'],
  pnpm: ['-F', '--filter', '-C', '--dir'],
  yarn: ['--cwd'],
  bun: ['--cwd', '--filter'],
}

/** The ways to read a command, each in one spelling: `yarn jest` is the package's `jest` script or the program. */
function listReadings([first, ...rest]: string[]): string[][] {
  if (first === undefined) return []
  const name = readName(first).replace(/(?<=.)@[^/@]*$/, '')
  if (name === 'npx' || name === 'bunx') return listReadings(skipOptions(rest, ['-p', '--package']))
  if (name === 'node') {
    const script = listPositions(rest)[0]
    if (script === undefined || rest.slice(0, script).includes('--test')) return [[name, ...rest]]
    const file = readName(rest[script])
    // A program run by its file, as in `node node_modules/jest/bin/jest.js`.
    return [[name, file, ...rest.slice(script + 1)], [file.replace(/\.\w+$/, ''), ...rest.slice(script + 1)]]
  }
  if (!Object.hasOwn(PACKAGE_MANAGERS, name)) return [[name, ...rest]]
  const [verb, ...args] = skipOptions(rest, PACKAGE_MANAGERS[name])
  if (verb === undefined) return [[name]]
  if (['run', 'run-script'].includes(verb)) return [['npm', 'run', ...skipOptions(args, PACKAGE_MANAGERS[name])]]
  if (['test', 't', 'tst'].includes(verb)) return [['npm', 'run', 'test', ...args]]
  if (['exec', 'x', 'dlx'].includes(verb)) return listReadings(skipOptions(args, PACKAGE_MANAGERS[name]))
  if (name === 'yarn' && verb === 'workspace') return listReadings([name, ...args.slice(1)])
  return name === 'npm' ? [[name, verb, ...args]] : [['npm', 'run', verb, ...args], ...listReadings([verb, ...args])]
}

/** Where the arguments are that are neither an option nor an option's value. */
function listPositions(words: string[]): number[] {
  return words.flatMap((word, i) => word.startsWith('-') || VALUED.includes(words[i - 1]) ? [] : [i])
}

/** The arguments after the start of a command that `pattern` describes; null when it begins otherwise. */
function matchStart([name, ...words]: string[], [program, ...pattern]: string[]): string[] | null {
  if (name === undefined || !isLike(name, program)) return null
  const positions = listPositions(words)
  const named = pattern.filter((word) => !word.startsWith('-'))
  if (!pattern.filter((word) => word.startsWith('-')).every((option) => words.slice(0, positions[0]).includes(option))) return null
  if (!named.every((word, i) => positions[i] !== undefined && isLike(words[positions[i]], word))) return null
  return positions.slice(named.length).map((i) => words[i])
}

const isLike = (word: string, pattern: string): boolean =>
  new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's').test(word)

/** Whether an argument names files, and not all of them: `src/a.test.ts` or `login*.test.ts`, but not `src` or `*.test.ts`. */
function isNamedFile(word: string): boolean {
  // Only the shell knows what it stands for.
  if (word.includes('$')) return true
  const [stem, ...extension] = word.slice(word.lastIndexOf('/') + 1).split('.')
  if (!stem || !extension.join('')) return false
  return !stem.includes('*') || !/^_?(tests?|spec)?_?$/.test(stem.replace(/\W/g, ''))
}
