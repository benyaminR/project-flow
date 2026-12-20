// project-flow's spec-run Profile, used to build project-flow v1 (spec #19) until project-flow can build itself.
// Run it from this repo: `node ~/spec-run/run.mjs 19 --dry-run`.
import { implement, namingAudit, review, specReview } from 'spec-run/steps'

// The repo starts with no code: the first ticket (#20) sets up TypeScript, the tests and the npm scripts.
// Until then the gate has nothing to run, so every check is skipped while the script is missing.
async function gate(ctx) {
  const run = (script) => `[ ! -f package.json ] || npm run --if-present ${script}`
  await ctx.check('typecheck', run('typecheck'))
  await Promise.all([
    ctx.check('lint', run('lint')),
    ctx.check('test', run('test')),
  ])
}

export default {
  project: 'project-flow',
  gate,
  concurrency: 3,
  units: {
    issue: async (ctx) => {
      await implement(ctx)
      await ctx.gate()
      await review(ctx)
      await ctx.gate()
    },
    'spec review': { waitsOn: 'all', run: (ctx) => specReview(ctx) },
    'naming audit': { waitsOn: 'all', run: (ctx) => namingAudit(ctx) },
  },
}
