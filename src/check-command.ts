// The check before each Bash command of an agent session, as a PreToolUse hook of Claude Code:
//   node check-command.ts <the blocked commands, a JSON file> <the log, one JSON line each>   < the hook's input
// It refuses with a reason, or says nothing. When it breaks itself, the command goes through, and the log says so.
import { appendFileSync, readFileSync } from 'node:fs'
import { findRefusal } from './blocked-commands.ts'

const [listPath, logPath] = process.argv.slice(2)
const log = (entry: Record<string, string>): void => appendFileSync(logPath, JSON.stringify(entry) + '\n')
try {
  const { tool_input: { command } } = JSON.parse(readFileSync(0, 'utf8')) as { tool_input: { command: string } }
  const refusal = findRefusal(command, JSON.parse(readFileSync(listPath, 'utf8')))
  if (refusal !== null) {
    log({ id: refusal.id, command })
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal.reason } }))
  }
} catch (err) {
  log({ error: (err as Error).message })
}
