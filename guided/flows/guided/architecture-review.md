Review the architecture of the code that spec #{{publish.output.spec}} changed on `{{run.branch}}`.

**Report only**: change no code, commit nothing, file no issues, and leave no file in this worktree. Read the
spec with `gh issue view {{publish.output.spec}}`.

Follow steps 1 and 2 of the `improve-codebase-architecture` skill, with these changes:

- Look at the code this spec changed (`git diff --name-only {{run.base}}...{{run.branch}}`) and the modules it
  calls. Let a sub-agent walk it. You are done when every changed module was opened, not only listed.
- **Look at the whole before the parts.** Compare the folders, and what imports what, with the layout the repo
  says it has: in its `CLAUDE.md`, or for an app this run began, in "Where the code goes" of
  `{{flow.dir}}/guided/stack.md`. Code that all lies in one folder, or a skipped layer, is a finding.
- Write no report file, don't ask which one to explore, and don't start step 3.

## What to return

Markdown for the pull request, starting with `## Architecture`: **every `Strong`** recommendation, then at most
five others, strongest first. Each has a title, its strength (`Strong`, `Worth exploring` or `Speculative`), the
files, and two or three sentences on the problem and the change. If nothing is worth a change, say so.

Each `Strong` one also has two drawings, `**Before**` and `**After**`: `mermaid` blocks with a `flowchart LR` of
at most eight boxes, every label in double quotes. Both show the same modules and who calls whom, so that the
difference is the change.
