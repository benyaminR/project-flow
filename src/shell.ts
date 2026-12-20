// Shell node executor helpers: the failure tail of a command's combined output.

/** The last lines of combined output: what a failure records. */
export function tail(text: string, lines = 20): string {
  return text.trimEnd().split('\n').slice(-lines).join('\n')
}
