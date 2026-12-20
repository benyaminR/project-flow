// Workspace (git): the run worktree, the run branch and orchestrator commits.
// The user's working copy is never touched.
import { spawnSync } from 'node:child_process'
import { basename, dirname } from 'node:path'

export function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`)
  return r.stdout.trim()
}

export function repoRoot(cwd: string): string {
  return git(cwd, 'rev-parse', '--show-toplevel')
}

/** The repo's name, the same from its main checkout and from any linked worktree. */
export function repoName(repo: string): string {
  const commonDir = git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir')
  return basename(commonDir) === '.git' ? basename(dirname(commonDir)) : basename(commonDir, '.git')
}

export function addRunWorktree(repo: string, worktree: string, branch: string, base: string): void {
  git(repo, 'worktree', 'add', '-q', '-b', branch, worktree, base)
}

/** An item's worktree on its own item branch, started from `startSha`. */
export function addItemWorktree(repo: string, worktree: string, branch: string, startSha: string): void {
  git(repo, 'worktree', 'add', '-q', '-b', branch, worktree, startSha)
}

/** Removes a finished item's worktree and its item branch. */
export function removeItemWorktree(repo: string, worktree: string, branch: string): void {
  git(repo, 'worktree', 'remove', '--force', worktree)
  git(repo, 'branch', '-D', '-q', branch)
}

/** Commits everything the node left behind, if anything. Returns the new sha, or null. */
export function commitIfChanged(worktree: string, message: string): string | null {
  git(worktree, 'add', '-A')
  if (git(worktree, 'status', '--porcelain') === '') return null
  git(worktree, 'commit', '-q', '-m', message)
  return git(worktree, 'rev-parse', 'HEAD')
}

function refExists(repo: string, ref: string): boolean {
  return spawnSync('git', ['rev-parse', '--verify', '-q', `${ref}^{commit}`], { cwd: repo }).status === 0
}

/** The repo's default branch: origin's HEAD if known, else `main` or `master`, else HEAD. */
export function defaultBranch(repo: string): string {
  const r = spawnSync('git', ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { cwd: repo, encoding: 'utf8' })
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().replace(/^origin\//, '')
  for (const name of ['main', 'master']) if (refExists(repo, `refs/heads/${name}`)) return name
  return 'HEAD'
}

/** Undoes a merge caught halfway (`git merge --abort`), so the branch is left clean. Returns whether there was one. */
export function undoHalfwayMerge(worktree: string): boolean {
  if (spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: worktree }).status !== 0) return false
  git(worktree, 'merge', '--abort')
  return true
}

/**
 * Every file changed in `worktree` since `sha`: committed, uncommitted and untracked. A moved
 * file counts at both its old and its new path.
 */
export function changedFiles(worktree: string, sha: string): string[] {
  const tracked = git(worktree, 'diff', '--name-only', '--no-renames', sha)
  const untracked = git(worktree, 'ls-files', '--others', '--exclude-standard')
  return [...new Set([...tracked.split('\n'), ...untracked.split('\n')].filter(Boolean))]
}
