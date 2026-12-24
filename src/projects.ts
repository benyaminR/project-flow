// Projects: whether a folder is ready for runs, and making its GitHub repo when it isn't.
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readRepoRoot } from './git.ts'

/** What a folder is: no git repo at all, one without a remote to push to, or ready for runs. */
export type ProjectState = 'no-repo' | 'no-remote' | 'ready'

export function readProjectState(folder: string): ProjectState {
  try {
    readRepoRoot(folder)
  } catch {
    return 'no-repo'
  }
  try {
    execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: folder, stdio: 'ignore' })
    return 'ready'
  } catch {
    return 'no-remote'
  }
}

/** Runs a command without a shell; resolves with its output, or throws with what it said. */
function run(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd, env, timeout: 120_000, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message))
      else resolve(stdout.trim())
    })
  })
}

/** Who a repo can belong to: the developer first, then their organisations. */
export async function listOwners(cwd: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const [user, orgs] = await Promise.all([
    run('gh', ['api', 'user', '--jq', '.login'], cwd, env),
    // Someone whose login may not list organisations can still make repos of their own.
    run('gh', ['api', 'user/orgs', '--jq', '.[].login'], cwd, env).catch(() => ''),
  ])
  return [user, ...orgs.split('\n').filter(Boolean)]
}

/** GitHub turns any other character of a repo's name into "-", which would give it a name nobody chose. */
const NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/

export interface NewRepo { name: string, owner: string, isPrivate: boolean }

function checkName(name: string): void {
  if (!NAME.test(name)) throw new Error('A name may only have letters, digits, ".", "_" and "-", and no spaces.')
}

/** Makes the folder of a new project; one that is there already is used only when nothing is in it yet. */
export function makeProjectFolder(parent: string, name: string): string {
  checkName(name)
  if (!existsSync(parent) || !statSync(parent).isDirectory()) throw new Error(`There is no folder ${parent}.`)
  const folder = join(parent, name)
  if (existsSync(folder) && (!statSync(folder).isDirectory() || readdirSync(folder).some((f) => f !== '.git'))) throw new Error(`There is already something at ${folder}.`)
  mkdirSync(folder, { recursive: true })
  return folder
}

/** Gives a repo without a commit an empty one; what is staged stays staged, and out of it. Returns whether it did. */
async function makeFirstCommit(folder: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  if (await run('git', ['rev-parse', '-q', '--verify', 'HEAD^{commit}'], folder, env).then(() => true, () => false)) return false
  await run('git', ['commit', '-q', '--allow-empty', '--only', '-m', 'Start'], folder, env)
  return true
}

/** A repo made empty on GitHub and cloned has no commit a run could start from: it gets one, there too. */
export async function startHistory(folder: string, env: NodeJS.ProcessEnv): Promise<void> {
  if (await makeFirstCommit(folder, env)) await run('git', ['push', '-q', '-u', 'origin', 'HEAD'], folder, env)
}

/**
 * Makes the folder's GitHub repo, and the git repo first where there is none. The files in it stay as
 * they are: none is committed. A run starts from a commit, so a repo without one gets an empty first commit.
 * Trying again after a failure goes on from where it got to.
 */
export async function createRepo(folder: string, { name, owner, isPrivate }: NewRepo, env: NodeJS.ProcessEnv): Promise<void> {
  checkName(name)
  if (owner !== '' && !NAME.test(owner)) throw new Error(`"${owner}" is no GitHub account.`)
  // A new folder inside another repo is a project of its own.
  const isRoot = readProjectState(folder) !== 'no-repo' && readRepoRoot(folder) === folder
  const state = isRoot ? readProjectState(folder) : 'no-repo'
  if (state === 'ready') return
  if (state === 'no-repo') await run('git', ['init', '-q', '-b', 'main'], folder, env)
  await makeFirstCommit(folder, env)
  await run('gh', ['repo', 'create', owner === '' ? name : `${owner}/${name}`, isPrivate ? '--private' : '--public', '--source', folder, '--remote', 'origin', '--push'], folder, env)
  // Which branch runs start from; without it, `main` or `master` is taken.
  await run('git', ['remote', 'set-head', 'origin', '--auto'], folder, env).catch(() => '')
}
