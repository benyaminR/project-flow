// The flows that come with project-flow, and where a flow named in the app or on the command line is.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NAMES } from './names.ts'

/** The guided flow, which runs from here in every repo: no repo has a copy of it. */
export const GUIDED_NAME = 'guided'
const GUIDED_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'guided', 'flows', `${GUIDED_NAME}.yaml`)

/** The flow file a name stands for: the guided flow is always project-flow's own, any other flow is the repo's. */
export function findFlowPath(repo: string, name: string): string {
  return name === GUIDED_NAME ? GUIDED_PATH : join(repo, NAMES.flowsFolder, `${name}.yaml`)
}

/** Whether a run's flow file comes with project-flow: such a run goes on with the version that is installed. */
export function isShipped(flowPath: string): boolean {
  return flowPath === GUIDED_PATH
}
