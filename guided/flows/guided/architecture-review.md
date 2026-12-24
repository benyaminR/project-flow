Review the architecture of the code that spec #{{publish.output.spec}} changed on `{{run.branch}}`.

**Change no code.** Do not commit, do not push, do not file issues. This is a report only. Read the
spec with `gh issue view {{publish.output.spec}}`.

Use the `improve-codebase-architecture` skill, and follow its steps 1 and 2 with these changes:

- The direction is the code that this spec changed: `git diff --name-only {{run.base}}...{{run.branch}}`.
  Look there first, and at the modules it calls.
- **Look at the whole before the parts.** Compare the folders, and what imports what, with the layout the
  repo says it has: in its `CLAUDE.md`, or for an app this run began, in the section "Where the code goes" of
  `{{flow.dir}}/guided/stack.md`. Code that all lies in one folder, or a layer that is skipped, is a finding.
- Let a sub-agent walk the code, as step 1 of the skill says. You are done when every module the spec
  changed was opened, and not only listed.
- Write no report file: everything you have to say goes in your answer. Any file you leave in this
  worktree is committed to the run branch.
- Do not ask "Which of these would you like to explore?", and do not start step 3.

## What to return

Markdown, for the pull request body. Start with `## Architecture`. Give **every `Strong`** recommendation,
then the others, at most five of them, strongest first. For each: a title, its strength (`Strong`, `Worth exploring` or
`Speculative`), the files, and two or three sentences on the problem and the change.

Each `Strong` one also has two drawings, `**Before**` and `**After**`, each a `mermaid` block GitHub can draw:
a `flowchart LR` of at most eight boxes, with every label in double quotes. They show the same modules and
who calls whom, so that the difference between the two is the change.

If you find
nothing worth a change, say so plainly.
