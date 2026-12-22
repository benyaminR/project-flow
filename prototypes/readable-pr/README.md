# Prototype: a readable PR description

Throwaway prototype for [What does a readable PR look like?](https://github.com/benyaminR/project-flow/issues/44).

**Picked: E3.** See [the description](variants/e3-decisions.md) and [its first comment](variants/e3-first-comment.md), both reworked from [PR 37](variants/0-today.md). It builds on Matt Pocock's `pr` skill.

To flip through every variant, run `node prototypes/readable-pr/build.mjs`, then serve this folder and open `?variant=E3`.

## The format

The description, top to bottom:

1. **Verdict.** One line: can it merge, and if not, how many points still need a decision.
2. **Summary.** One sentence and a small picture of what changed, such as a before and after sketch. Name the parts mentioned later, one line each, if the reader won't know them.
3. **Evidence.** What shows that it works, and what was not seen working. Screenshots are folded.
4. **To do.** One checkbox per gap: a short title naming the consequence, and one plain sentence. Grouped by what the reader does: fix, decide, design differences, check on a phone, ideas for tidier code. A decided gap is ticked and shows the decision under it: fix it (later "fixed"), leave it as it is, or not a real gap. A visual gap shows a small close-up of the app next to the design.
5. **One folded prompt.** It has Claude read the PR, check each gap is still real, walk the user through them one at a time with options, write down each decision, and change code only after the last decision.
6. **Merge Danger.** Can the merge be undone, and how much could it affect.
7. **Footer.** The issue it closes, and what is in the first comment.

The first comment is for the agent. It is folded, and holds the evidence for each gap under the same number, then the full reports.

## Where each review goes

| Review | In the description | In the first comment |
|---|---|---|
| Spec | gaps in the to-do list | full report |
| Design | mismatches in the to-do list, screenshots under Evidence | full report |
| Architecture | suggestions in the to-do list, as the last group | full report |
| Naming | only names that are hard to change after release | full report |

Which findings count as gaps is decided in [What counts as a gap, and which ones reach the user?](https://github.com/benyaminR/project-flow/issues/45). The naming row is a suggestion for it. Architecture suggestions are gaps because of [What are the steps of the guided flow, from idea to merged PR?](https://github.com/benyaminR/project-flow/issues/43).

## Known limits

- The same problem can appear in several reviews. It must become one gap.
- A comment holds about 65,000 characters. The largest PRs may need a second one.
- The walkthrough prompt has not been run yet.
