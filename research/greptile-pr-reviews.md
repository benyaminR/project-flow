# What to copy from Greptile's PR reviews

Research for issue #39. It answers: how does Greptile present a PR review, and which parts are worth copying for (a) project-flow's PR description and (b) the screen that walks a user through gaps one at a time?

**The short answer.** Copy the shape of Greptile's summary: a verdict sentence first, then a numbered list of gaps by plain-language title, with everything else folded or linked. Copy the way it words a finding: a five-word title naming the consequence, then the scenario, then the fix. Skip the 0–5 score, which contradicts its own text in real PRs. Greptile has no documented screen for deciding on findings one at a time. That screen has to be assembled from its Tour, its test-results view, and CodeRabbit's labels.

## How this was checked

All sources were read on 2026-12-22.

- **[seen]**: read directly in a public PR through the GitHub API, or in a screenshot.
- **[docs]**: the vendor's documentation says so. The product screens sit behind a login and were not opened.
- **[claim]**: a vendor statement about results or quality that nothing here confirms.
- **[opinion]**: one named user's public comment.

**The sample.** I took the 60 most recently updated public PRs with a Greptile comment and removed one owner whose dependency bumps dominated the list. That left 47 PRs, 34 of which had a Greptile summary comment, across 30 repos. Counts below come from those 34 unless stated. It is a snapshot of recent PRs, not a random sample, and several have been re-reviewed since they opened, so their counts show the latest state.

## Today's output, for contrast

[PR 37](https://github.com/benyaminR/project-flow/pull/37)'s description **[seen]**:

- It is about 3,500 words. A Greptile summary has a median of 73 visible words (range 27–174), leaving out folded prompts and diagrams.
- It opens with 16 sub-issue links. The most serious finding comes after them, in the middle of a paragraph that starts by describing what the reviewer did.
- The nine gaps have no severity, and a gap that leaves processes running sits level with an unused status value.
- Each gap opens with a quote from the spec, so the reader must work out the consequence.
- The naming audit runs from line 143 to the end of the 377-line body, more than half of it.
- About 260 `file:line` references sit in the main text.
- Nothing can be ticked, copied or answered.

## The PR summary

Greptile posts one top-level comment and edits it on each re-review, rather than adding a new one. **[seen]**: [one PR](https://github.com/LUC4N3X/Levyra-deepsound/pull/1664) had eight reviews behind a single summary comment. An option writes to the PR description instead ([config reference](https://www.greptile.com/docs/code-review/greptile-config-reference.md)) **[docs]**.

The current layout, top to bottom **[seen]** ([example with every part](https://github.com/hyperlocalise/hyperlocalise/pull/4222)):

1. A heading with the score out of 5, and buttons to re-run or open in Greptile.
2. An impact label in bold (Low, Medium, High or Critical) with one sentence on what the change reaches.
3. **One verdict sentence**: safe to merge, or what to fix first and why.
4. A numbered findings list. Each line is a severity badge, a short bold title and a link to the inline comment. There is no explanation here.
5. A folded prompt that covers every listed finding.
6. A summary: one sentence, then up to seven bullets, each saying what a user or caller can now do. It rarely mentions files.
7. Sometimes a diagram, folded in some repos and open in others.
8. A small footer with the review count and the last reviewed commit.

Three details matter:

- **Only open findings are listed.** The docs define the section as unresolved findings ([anatomy](https://www.greptile.com/docs/code-review/first-pr-review.md)) **[docs]**. PRs whose findings were all resolved show no findings section **[seen]** ([example](https://github.com/raycast/extensions/pull/35384)).
- **No findings means no empty section.** 23 of the 34 summaries had none **[seen]**.
- **It can admit limits and history.** One summary says tests were not run ([example](https://github.com/VenusProtocol/venus-protocol-interface/pull/5972)). Another lists a disputed finding that was withdrawn and one that was fixed ([example](https://github.com/arkorlab/upwind/pull/790)) **[seen]**.

## Scores

**Confidence, 0–5.** The docs map 5 to merge, 4 to small fixes, 3 to address feedback first, and lower scores to rework ([anatomy](https://www.greptile.com/docs/code-review/first-pr-review.md)) **[docs]**. In the sample, 21 PRs scored 5, eight scored 4, two scored 3, one scored 0, and two showed no score **[seen]**.

The number and the words disagree. Two PRs scored 4/5 while the verdict said they were not safe to merge ([dimos](https://github.com/dimensionalOS/dimos/pull/6080), [raycast](https://github.com/raycast/extensions/pull/35703)) **[seen]**. Others with 4/5 said the PR was safe ([deck.gl](https://github.com/visgl/deck.gl/pull/11815)). The verdict sentence was the reliable part.

The score also invites automation. Greptile's auto-approve requires 5/5 ([auto-approve](https://www.greptile.com/docs/code-review/auto-approve-prs.md)) **[docs]**, and one user says their company skips human review at 5/5 ([comment](https://news.ycombinator.com/item?id=50898366)) **[opinion]**. In project-flow a gate, never an agent, decides whether work passes (`GLOSSARY.md`), so an agent's score would send the wrong signal.

**Impact** is separate: how much the change touches, not how good it is. A PR can have critical impact and no blocking defect ([example](https://github.com/corsairdev/corsair/pull/4163)) **[seen]**. That split is useful.

**Severity per finding** is P0 (must fix), P1 (should fix) or P2 (consider) ([anatomy](https://www.greptile.com/docs/code-review/first-pr-review.md)) **[docs]**. The sample's 68 inline comments were 32 P1 and 36 P2, with no P0 **[seen]**. The badge doesn't say whether a finding blocks: some P2s had to be fixed before merging because they broke a repo rule ([example](https://github.com/VenusProtocol/venus-protocol-interface/pull/5972)) **[seen]**.

## How one finding is worded

The pattern was consistent across the inline comments I read **[seen]**:

1. **A bold title**, median five words, saying what goes wrong for someone, not which code is wrong. Example: "Radio ignores the sleep timer" ([source](https://github.com/LUC4N3X/Levyra-deepsound/pull/1664)).
2. **A scenario**: when X happens, Y follows, so the user sees Z. Code names appear here as evidence.
3. **The fix**, in one or two sentences.
4. Sometimes the **basis**: the repo rule or document used (23 of 68), or how it was checked (2 of 68).

The visible text has a median of 67 words and never passed 94 in the sample. Only 5 of 68 had a one-click code suggestion, although the docs say most do ([anatomy](https://www.greptile.com/docs/code-review/first-pr-review.md)).

The weak spot is the scenario, which still assumes the reader knows the code. The titles would work for our reader; the bodies mostly would not. Greptile also gives **one** fix, never a choice, so options are something we have to design ourselves.

## Diagrams

The docs say the type follows the change (sequence, entity relation, class or flow), and trivial changes get none ([anatomy](https://www.greptile.com/docs/code-review/first-pr-review.md)) **[docs]**. 11 of 34 summaries had one, written in Mermaid, which GitHub renders **[seen]**.

The most useful one drew **the bug**, not the architecture: six boxes from the user's action to the wrong result ([example](https://github.com/hyperlocalise/hyperlocalise/pull/4222)) **[seen]**. The others I read were pipelines that mostly repeated the summary.

## "Fix with AI" prompts

- **Where they are.** Inline comments can carry a folded prompt, and the summary can carry one for all findings **[seen]**. It is a setting ([config reference](https://www.greptile.com/docs/code-review/greptile-config-reference.md)) **[docs]**; 4 of the 11 summaries with findings had it.
- **What they contain** **[seen]**: file and lines, the finding text unchanged, then an instruction to first decide whether the issue is valid and only then fix it. That last line guards against wrong findings.
- **Buttons.** "Fix in Claude Code" and similar open the user's own agent. The docs admit that without a helper app, Claude Code's native link cuts off long prompts ([fix with your agent](https://www.greptile.com/docs/integrations/fix-with-your-agent.md)) **[docs]**. We start `claude` ourselves, so we avoid that problem.
- **The loop.** An open-source skill fixes, pushes and re-reviews until 5/5 with nothing unresolved, for at most five rounds ([skills](https://www.greptile.com/docs/mcp/skills.md)) **[docs]**. The cap is worth copying.

CodeRabbit's prompt goes further. It tells the agent to treat the finding as untrusted data, skip anything no longer valid with a reason, keep changes minimal, and validate ([example](https://github.com/RentnerKev/RentnerPDF/pull/438#discussion_r5012683896)) **[seen]**.

## Checklists and resolved states

Greptile has **no checklist** in the summaries I read. State lives in GitHub's review threads **[seen]**:

- Of 105 Greptile threads across the 47 PRs, 82 were resolved: 42 by Greptile itself and 40 by someone else.
- Authors usually reply with what changed and the commit, then the thread is closed ([example](https://github.com/tetherto/qvac/pull/6186)).
- **Disagreeing works.** An author showed that the reference behaviour was the same, and Greptile withdrew the finding and resolved the thread ([example](https://github.com/arkorlab/upwind/pull/790)).
- **A fix can cause a new finding.** One fix introduced a regression that the next review caught ([example](https://github.com/LUC4N3X/Levyra-deepsound/pull/1664)).

So "resolved" covers at least three outcomes: fixed, withdrawn and accepted as is. GitHub shows them all the same way. Our screen should not.

One trap: Greptile's docs say comments are marked addressed when a push touches the flagged files ([fix with your agent](https://www.greptile.com/docs/integrations/fix-with-your-agent.md)) **[docs]**. Touching a file is not proof of a fix.

## How it limits noise

- A strictness level from 1 to 3, filters by comment type, and ignored paths ([nitpickiness](https://www.greptile.com/docs/code-review/controlling-nitpickiness.md)) **[docs]**.
- Learning from 👍/👎 and from which comments get fixed. A non-critical type is suppressed after being ignored three or more times; security and crash bugs never are ([nitpicks](https://www.greptile.com/docs/how-greptile-works/nitpicks.md)) **[docs]**.
- Greptile's own post says 79% of its early comments were nits. Prompting didn't fix it, and neither did asking a model to rate severity. Filtering by similarity to downvoted comments raised the share of comments addressed from 19% to over 55% ([post](https://www.greptile.com/blog/make-llms-shut-up)) **[claim]**.

For one developer there is too little feedback to learn from. Structure is the lever we have: a naming audit shouldn't share a list with behaviour gaps at all. Their experience also warns against trusting an agent's severity rating, so severity should follow from a question with a checkable answer, such as "does the software do something the spec forbids?"

## Views Greptile has beyond GitHub

- **Tour** walks through a PR in steps. Each step groups related changes with an explanation beside the code; ← and → move between steps, and a toggle switches to the full diff ([review interface](https://www.greptile.com/docs/code-review/review-interface.md)) **[docs]**. It explains *changes*. The docs describe no equivalent for findings.
- **Chat** can take a selected piece of code or explanation as context, and it proposes actions that wait for approval ([review interface](https://www.greptile.com/docs/code-review/review-interface.md)) **[docs]**.
- **TREX**, its testing agent, is the closest match to our later tester. The [documented screenshot](https://www.greptile.com/docs/trex/results.md) shows one row per user flow with a pass tick or severity badge. The open row has numbered steps on the left, each check with one line on what was observed, and the recording on the right **[seen, screenshot only]**. Selecting a check jumps to that moment in the video. "Couldn't test" is listed separately from "failed", and testing nothing is explicitly not a pass **[docs]**.

## What users say

All **[opinion]**, from Hacker News. Many of the complaints predate the current layout.

**Praise**
- It catches real issues before a human looks, though it can be overzealous ([Aug 2025](https://news.ycombinator.com/item?id=44792491)).
- Few false positives compared with static analysis tools ([Jun 2026](https://news.ycombinator.com/item?id=48550125)).
- Good at repo rules and at spotting bugs ([Dec 2026](https://news.ycombinator.com/item?id=50898465)).

**Complaints**
- **Volume.** Reading polished text costs more than the occasional useful point is worth ([Sep 2025](https://news.ycombinator.com/item?id=45339025), [Apr 2026](https://news.ycombinator.com/item?id=47601931)).
- **Nits and noise**: one user gave up after three PRs, another prefers a competitor ([Jan 2026](https://news.ycombinator.com/item?id=46777079), [Jan 2026](https://news.ycombinator.com/item?id=46775082)).
- **Intentional changes flagged as bugs** ([Dec 2026](https://news.ycombinator.com/item?id=50898465)).
- **Overwriting the author's PR description**, and arguing with itself in comments ([Jan 2026](https://news.ycombinator.com/item?id=46770441)).
- **Giving in too easily** when challenged ([Jan 2026](https://news.ycombinator.com/item?id=46777079)).

Benchmarks comparing these tools mostly come from vendors or blogs and conflict with each other, so none are used here.

## Where similar tools do better

**CodeRabbit**
- **Effort next to severity.** A real finding opens with severity, area and a "quick win" label ([example](https://github.com/RentnerKev/RentnerPDF/pull/438#discussion_r5012683896)) **[seen]**. Effort helps someone decide between "now" and "later".
- **Sorting by what stops the merge**: Blockers, High priority, Pending, Advisory ([findings](https://docs.coderabbit.ai/explain/findings.md)) **[docs]**.
- **Honest states**: open, addressed, superseded, not relevant ([findings](https://docs.coderabbit.ai/explain/findings.md)) **[docs]**.
- **"Can it merge?" kept apart from "should it merge?"** ([findings](https://docs.coderabbit.ai/explain/findings.md)) **[docs]**.
- **Reading order by meaning**: numbered layers, foundations first ([Explain](https://docs.coderabbit.ai/explain/index.md)) **[docs]**.
- Its GitHub comment is the example to avoid: run settings, file lists, share links and nested folds surround the content ([example](https://github.com/tangency-labs/solidcraft/pull/36354)) **[seen]**.

**Devin Review**
- It groups related changes with explanations, and a finding shows a short form with "Learn more" for the failure scenario and fix. Its copy button includes the location, explanation and suggested edit ([docs](https://docs.devin.ai/work-with-devin/devin-review.md)) **[docs]**.
- A banner names the last reviewed commit and counts the commits since ([docs](https://docs.devin.ai/work-with-devin/devin-review.md)) **[docs]**.

## For the prototypes

These are recommendations built on the findings above, not things any one tool does.

### (a) The PR description

Aim for under 150 visible words plus one line per gap. The gap text below is adapted from PR 37's first three gaps; severity and options are illustrative.

````markdown
**Not ready to merge: 2 of 3 gaps need a decision.** Crashing can leave agents running.

## What this does
Runs a flow from a YAML file, from the first node to a merged branch.
- You can stop a run and resume it later.
- Items that don't depend on each other run at the same time.

## Gaps
- [ ] **1. A crash leaves agents running** · must fix
- [ ] **2. A second Ctrl-C doesn't stop agents at once** · must fix
- [ ] **3. Some timeouts are ignored** · can wait

<details><summary>Prompt for gap 1</summary>

```
Check that this gap is still real before changing anything. If it isn't, say why and stop.
Gap: ...  Where: ...  Expected (spec): ...  Decision: ...
Keep the change minimal, then run the gates.
```
</details>

<details><summary>Checked and not checked</summary> ... </details>
<details><summary>Sub-issues (16)</summary> ... </details>

Reviewed at `abc1234`. Closes #19
````

- Spec quotes and `file:line` go in the prompt, where the agent needs them.
- The naming audit goes in a separate file or comment, with at most a one-line count here.
- Ticking a box in GitHub only changes the text. The app should tick it when a gap is settled, and record how.
- Write to the description only between our own markers, so an author's edits survive.

### (b) The gap screen

One gap fills the screen:

1. **Position**: "Gap 2 of 5", with blockers first and ← / → to move.
2. **Title**: the consequence in about five words.
3. **What happens**: two or three sentences with no code names. Add a small diagram of the failure only when the order of events is the point.
4. **What was asked for**: one plain line, with the spec quote behind a click.
5. **Options**: two or three, each with its result and its effort, and one marked as recommended. Always include "leave it as is" and "this isn't a gap", both asking for a short reason.
6. **Ask a question** about this gap, with the gap already attached as context.
7. **Details**, folded: files, lines, evidence and the prompt.

Then:

- **Collect decisions first, change code after.** One batch gives one re-check, which matters because fixes can cause new gaps.
- **End on a summary**: fixed, left as is, not a gap, still open, and new since the fixes. Offer the merge there.
- **Mark a gap fixed only after a gate or a re-review confirms it.**
- **Say when the review is out of date**: name the commit it covers.

### Questions for the prototype to settle

- Is "must fix / can wait" enough, or is a third level needed?
- Do decisions apply in one batch at the end, or one at a time in the background while the user continues?
- Does a gap left as is stay in the PR description?
- "Gap" is not in `GLOSSARY.md` yet. It and its end states need names.

## Ranked list

**Copy**
1. A verdict sentence first: can it merge, and if not, what stops it.
2. Gap titles that name the consequence in about five words.
3. A numbered list of titles only, with details one step away.
4. One summary, updated in place, showing only what is open and the commit it covers.
5. Prompts that check the gap is real before fixing it, one per gap and one for all.
6. No empty sections, and a plain statement of what was not checked.

**Adapt**
1. Tour's one-step-at-a-time navigation, used for gaps instead of code changes.
2. P0–P2 severity, reduced to "must fix" and "can wait", plus CodeRabbit's effort label.
3. The single suggested fix, turned into two or three options with one recommended.
4. "Resolved", split into fixed, left as is, and not a gap.
5. Diagrams, only when they show how a failure happens.
6. The fix-and-review loop, with a cap on rounds and gates deciding instead of a score.
7. TREX's steps-beside-recording layout, saved for the iOS tester slice.

**Skip**
1. The 0–5 confidence score.
2. Learning from reactions, strictness levels and other tuning settings.
3. Marking a gap fixed because its file changed.
4. Badge images, marketing links, run settings and nested folds.
5. Style and naming findings in the same list as gaps.
6. "Open in agent" buttons, since the app runs the agent itself.

## Not verified

- Greptile's logged-in app. Tour and Chat are known only from the docs, whose one Tour image shows just the toggle. TREX is known from the docs and one screenshot.
- CodeRabbit Explain and Devin Review as products, beyond their docs and the public GitHub comments linked above.
- Whether Greptile's learning reduces noise, and every vendor percentage.
- Why some summaries have no prompt, diagram or score. Settings are the likely reason, but the repos' dashboards aren't public.
- How representative the sample or the Hacker News comments are.
