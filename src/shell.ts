// The failure tail of a command's output. Every command itself runs through the supervisor.

/** The last lines of combined output: what a failure records. */
export function readLastLines(text: string, lines = 20): string {
  return text.trimEnd().split('\n').slice(-lines).join('\n')
}
