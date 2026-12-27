// Reads a shell line as far as it takes to know which programs it runs: a mention in a quoted text, a comment
// or a file's contents is no command. It never runs or expands anything.

/** One program with its arguments, quotes taken off; what only the shell can know, such as `$(…)`, keeps its `$`. */
export interface Command {
  words: string[]
  /** What a heredoc hands it, which for a shell is a script. */
  stdin: string
  /** Its last arguments come from `xargs`, so they can't be read here. */
  isFed?: boolean
}

/** Every command a script runs, also in a pipe, a subshell, a substitution, or a script given to another shell. */
export function readCommands(script: string): Command[] {
  return splitCommands(script).flatMap(unwrap)
}

function splitCommands(text: string): Command[] {
  const commands: Command[] = []
  let at = 0

  /** Reads up to `end`, which is left behind, or to the end of the text. */
  const readList = (end?: ')' | '`'): void => {
    let command: Command = { words: [], stdin: '' }
    let word: string | undefined
    /** What the next word is instead of an argument: where a redirection goes, or the end of a heredoc. */
    let next: 'redirection' | 'heredoc' | undefined
    let heredocs: { end: string, command: Command }[] = []
    const endWord = (): void => {
      if (word === undefined) return
      if (next === 'heredoc') heredocs.push({ end: word, command })
      else if (next === undefined) command.words.push(word)
      next = word = undefined
    }
    const endCommand = (): void => {
      endWord()
      next = undefined
      if (command.words.length) commands.push(command)
      command = { words: [], stdin: '' }
    }
    /** `$(…)`, `<(…)` or a backtick pair, whose commands run too; the word keeps a `$` in its place. */
    const readSubstitution = (length: number, close: ')' | '`'): void => {
      at += length
      readList(close)
      word = `${word ?? ''}$()`
    }
    /** `${…}`, kept as `$`. */
    const readParameter = (): void => {
      let depth = 0
      do {
        if (text[at] === '{') depth++
        else if (text[at] === '}') depth--
        at++
      } while (at < text.length && (depth > 0 || text[at - 1] === '$'))
      word = `${word ?? ''}$`
    }
    const readDoubleQuotes = (): void => {
      word ??= ''
      at++
      while (at < text.length && text[at] !== '"') {
        if (text[at] === '\\') {
          word += text[at + 1] === '\n' ? '' : text[at + 1] ?? ''
          at += 2
        } else if (text.startsWith('$(', at)) readSubstitution(2, ')')
        else if (text.startsWith('${', at)) readParameter()
        else if (text[at] === '`') readSubstitution(1, '`')
        else word += text[at++]
      }
      at++
    }
    const readHeredocs = (): void => {
      for (const heredoc of heredocs) {
        while (at < text.length) {
          const lineEnd = text.indexOf('\n', at)
          const line = text.slice(at, lineEnd === -1 ? text.length : lineEnd)
          at = lineEnd === -1 ? text.length : lineEnd + 1
          if (line.trim() === heredoc.end) break
          heredoc.command.stdin += `${line}\n`
        }
      }
      heredocs = []
    }
    while (at < text.length) {
      const c = text[at]
      if (c === end) {
        at++
        break
      }
      if (c === '\\') {
        if (text[at + 1] !== '\n') word = `${word ?? ''}${text[at + 1] ?? ''}`
        at += 2
      } else if (c === "'") {
        const close = text.indexOf("'", at + 1)
        word = `${word ?? ''}${text.slice(at + 1, close === -1 ? text.length : close)}`
        at = close === -1 ? text.length : close + 1
      } else if (c === '"') readDoubleQuotes()
      else if (text.startsWith('$(', at)) readSubstitution(2, ')')
      else if (text.startsWith('${', at)) readParameter()
      else if (c === '`') readSubstitution(1, '`')
      else if (/^[<>]\(/.test(text.slice(at, at + 2))) readSubstitution(2, ')')
      else if (c === '<' || c === '>' || text.startsWith('&>', at)) {
        // The 2 of `2>` belongs to the redirection.
        if (word !== undefined && /^\d+$/.test(word)) word = undefined
        endWord()
        const operator = /^(<<<|<<-?|&>>?|[<>]&|>>|>\||<>|[<>])/.exec(text.slice(at))![0]
        next = operator === '<<' || operator === '<<-' ? 'heredoc' : 'redirection'
        at += operator.length
      } else if (c === '#' && word === undefined) {
        const lineEnd = text.indexOf('\n', at)
        at = lineEnd === -1 ? text.length : lineEnd
      } else if (/[\n;|&()]/.test(c)) {
        endCommand()
        at++
        if (c === '(') readList(')')
        if (c === '\n') readHeredocs()
      } else if (/\s/.test(c)) {
        endWord()
        at++
      } else {
        word = `${word ?? ''}${c}`
        at++
      }
    }
    endCommand()
  }

  while (at < text.length) readList()
  return commands
}

const KEYWORDS = ['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', 'time']
const SHELLS = ['sh', 'bash', 'zsh', 'dash']
/** Programs that run the command they are given: their options that take a value, and how many arguments come before it. */
const WRAPPERS: Record<string, { valued: string[], leading?: number }> = {
  env: { valued: ['-u', '--unset', '-C'] },
  sudo: { valued: ['-u', '-g'] },
  timeout: { valued: ['-k', '-s', '--kill-after', '--signal'], leading: 1 },
  gtimeout: { valued: ['-k', '-s', '--kill-after', '--signal'], leading: 1 },
  nice: { valued: ['-n'] },
  xargs: { valued: ['-n', '-P', '-I', '-L', '-s', '-E', '-d'] },
  caffeinate: { valued: ['-t', '-w'] },
  stdbuf: { valued: ['-i', '-o', '-e'] },
  nohup: { valued: [] },
  exec: { valued: [] },
  command: { valued: [] },
}

/** Drops the options a command line begins with, and their values. */
export function skipOptions(words: string[], valued: string[]): string[] {
  let i = 0
  while (words[i]?.startsWith('-')) i += valued.includes(words[i]) ? 2 : 1
  return words.slice(i)
}

/** A program's name without its folder; a package such as `@scope/name` stays whole. */
export const readName = (word: string): string => word.startsWith('@') ? word : word.slice(word.lastIndexOf('/') + 1)

/** The command itself, without keywords, variables and wrappers in front of it; a shell's script is read in turn. */
function unwrap({ words, stdin, isFed }: Command): Command[] {
  if (!words.length) return []
  const [first, ...rest] = words
  const name = readName(first)
  if (KEYWORDS.includes(first) || /^\w+\+?=/.test(first)) return unwrap({ words: rest, stdin, isFed })
  if (name === 'command' && /^-[vV]$/.test(rest[0] ?? '')) return []
  if (name === 'eval') return readCommands(rest.join(' '))
  if (Object.hasOwn(WRAPPERS, name)) {
    const { valued, leading = 0 } = WRAPPERS[name]
    return unwrap({ words: skipOptions(rest, valued).slice(leading), stdin, isFed: isFed || name === 'xargs' })
  }
  if (SHELLS.includes(name)) {
    if (rest.some((word) => /^-\w*c$/.test(word))) return readCommands(skipOptions(rest, [])[0] ?? '')
    if (stdin) return readCommands(stdin)
  }
  return [{ words, stdin, isFed }]
}
