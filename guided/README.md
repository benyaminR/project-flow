# The guided flow

[`flows/guided.yaml`](flows/guided.yaml) takes an idea, a file, a link, a map or a spec issue to a merged
pull request in one run, and stops only where you have to decide something. project-flow ships it; the start screen offers it
first.

It runs from here, in every repo: nothing of it is copied into yours. What happens at the start depends on the repo:

- **It has no code yet**: the stack is settled in [`stack.md`](flows/guided/stack.md) (an Expo app, a
  Fastify backend, TypeScript), so planning doesn't ask about it. The first issue builds the skeleton that
  makes the gates work, `npm ci` and `npm run gate`, and every later issue adds its tests.
- **It has a `gate` script in `package.json` and a `package-lock.json`**: the same gates, with the repo's own stack.
- **Anything else**: an agent finds the commands that check the code, and you confirm them once. They are
  kept in the repo as `.project-flow/checks.json`, and the gates run them from then on.

The run writes two files into a repo, on its run branch: `.project-flow/checks.json`, only in that last
case, and `.project-flow/test-setup.md`, the first time something is to be tested.

The app draws the nodes that have a `label`, in the phases that begin at a `phase` (Plan, Build, Review,
Merge), and shows a node's `description` when you click it. A node without a label is plumbing, and shows
only if it fails.

| Step | Nodes |
| --- | --- |
| What you start from: an idea, a file (its text), a link, a map, or a spec issue with its open issues from GitHub | `read_start` → [`read-start.mjs`](scripts/guided/read-start.mjs) |
| A design attached at the start (`design`: pictures, PDFs, web pages, links) is kept in the run home, and every planning session reads it before it asks anything | `keep_design` → [`keep-design.mjs`](scripts/guided/keep-design.mjs) |
| In a repo with checks of its own and no checks file: find them, and let you confirm them once | `needs_checks` → [`needs-checks.mjs`](scripts/guided/needs-checks.mjs), `find_checks` (`can_ask`, [prompt](flows/guided/checks.md)), `read_checks` and, once the plan is approved, `keep_checks` → [`keep-checks.mjs`](scripts/guided/keep-checks.mjs) |
| Without a spec or a map: the AI suggests a map or plain grilling, and you choose with a button | `suggest` ([prompt](flows/guided/suggest.md)), `choose_planning` |
| Plain grilling: one session asks until nothing that changes the product is open; it can end by suggesting a map | `grill` (`can_ask`, [prompt](flows/guided/grill.md)), [`planning.mjs`](scripts/guided/planning.mjs) |
| On a map: one session charts it with `wayfinder`, then each open ticket that nothing blocks gets a new session, up to five at work at once, not counting those that wait for your answer; the map is read again from GitHub whenever one ends, and the tickets it unblocked or added start by themselves | `chart` ([prompt](flows/guided/chart.md)), `read_map` → [`read-map.mjs`](scripts/guided/read-map.mjs), `tickets` (`session`, [prompt](flows/guided/session.md)), which changes the map through [`update-map.mjs`](scripts/guided/update-map.mjs) |
| Before the plan, so that the spec and its issues are written from it: which screens are needed, and how they look: attach a design, pick one of three directions built in the app's own framework with the [`prototype-in-app`](skills/prototype-in-app/SKILL.md) skill, which you try in the simulator (say what to change for another round; earlier rounds stay), or leave it to the agents, with a warning that the tester can't check it. Nothing is asked when no screen changes. For a new app the directions are made without asking first. A design attached at the start covers the screens it shows, and only those. A prototype picked on a map counts too; a spec issue without a design gets one suggested version, drawn from its issues and approved with the plan. Designs live in the run home, in `designs/` and `design.json`, never in the repo, and the agents that build those screens read them from there | `design` (`can_ask`, [prompt](flows/guided/design.md)) |
| Ask with `grilling` until nothing that changes the product is open, after the grilling or the map, deciding the small things itself, and fill in what is missing: the spec, when there is none, and its issues, written from the design, with their dependencies; the test paths, and the test setup the first time something is to be tested. Builds nothing | `plan` (`can_ask`, [prompt](flows/guided/plan.md)), writes `plan.json` in the run home |
| Put the design on the plan, for the screens it changes, so that it is approved with it | `attach_design` → [`attach-design.mjs`](scripts/guided/attach-design.mjs) |
| Put the spec and its new issues on GitHub, each issue with `## Parent` and `## Blocked by`; after a change, edit what the run created and close what left the plan | `publish` → [`publish-plan.mjs`](scripts/guided/publish-plan.mjs) |
| The plan screen, with your answers and the small things decided: approve and start, approve and start later, or ask for a change, also to an earlier answer | `approve_plan` (`kind: plan`), `is_started_later`, `start_build` |
| The test setup the plan wrote goes into the repo, and the approved test paths are kept in the run home | `test_setup` → [`write-test-setup.mjs`](scripts/guided/write-test-setup.mjs), `keep_test_paths` → [`keep-test-paths.mjs`](scripts/guided/keep-test-paths.mjs) |
| Bring in the latest main, and run the gates before the first issue, unless the repo has no code yet | `latest_main`, `has_code` → [`has-code.mjs`](scripts/guided/has-code.mjs), `baseline` |
| Each issue: implement test-first, gate, review, gate, merge one at a time, full gate | `build` |
| In the gate after an issue is built and reviewed, beside the repo's own checks: mutation testing of the lines that changed, in each workspace with a `stryker.config.json` that lists what to `mutate`, and a `mutation` script. Small mistakes are put into the code, and when the tests notice fewer than the workspace's own bar (`thresholds.break`), the session that wrote the code gets the list and writes the missing tests. Of fewer than 10 mistakes, one may go unnoticed. Never on the run branch, where what changed can be most of the app: not once an issue is merged, nor after your decisions, nor at Merge; and in a repo with a checks file only if you list it there | the `mutation` check of the gate `unit` → [`check-mutation.mjs`](scripts/guided/check-mutation.mjs) |
| A plan that can't work as written, found while an issue is built: its agent decides, without asking, and corrects the spec and its issues; the PR lists it, and what you get less than planned becomes a gap | `implement`, `correct_plan` → [`correct-plan.mjs`](scripts/guided/correct-plan.mjs) |
| Before an issue joins the rest, the tester walks the test paths the plan gave it, in the real app. A mismatch sends the issue back; from the third time on you are asked whether it goes on as it is. What can't be tested holds nothing up | `pick_issue_paths` → [`pick-issue-paths.mjs`](scripts/guided/pick-issue-paths.mjs), `test_issue`, `check_issue_test` → [`check-issue-paths.mjs`](scripts/guided/check-issue-paths.mjs), `go_on_red` |
| Test paths the plan changed during the build are marked as changed | `changed_test_paths` |
| Fix the names, then the spec review, the architecture review and the tester, all three at the same time (`together: reviews`) | `naming_fix` … `test` |
| The tester walks every approved test path in the real app on an iPhone simulator, on video, and fixes nothing: a Release build of the run branch, started as the test setup says, one session per test path, each from the same test data and a freshly installed app without a saved login. Test paths that use sound are walked one at a time: the Mac plays the sounds and the simulator listens, for which Simulator needs the microphone in System Settings, Privacy & Security. Three lanes at a time, or as many as you choose at the start (`lanes`, 1 to 5), each with its own simulator, backend and test data; one lane when the app can't be told its backend's address when it opens. Skipped when there is nothing to test; one run at a time on a Mac | `test` ([prompt](flows/guided/test.md), [reading the test setup](flows/guided/start-app.md)) |
| Check every finding: each tester mismatch is a gap, and so is every `Strong` architecture finding that is real; what was not tested goes under Evidence | `check_findings`, `describe` |
| The draft PR, with every mismatch spelled out (expected, seen), and the gaps one at a time | `pr` → [`open-pr.mjs`](scripts/guided/open-pr.mjs), `decide` |
| The changes, one gap per commit, while the app shows how many are made; then the gates, and a review with a reader per decision, all at the same time, that fixes what they find | `changes` ([prompt](flows/guided/changes.md)), `changes_gate`, `review_changes` ([prompt](flows/guided/review-changes.md)), `review_changes_gate` |
| The tester walks the test paths the changes touch again, knowing what you decided; the PR says how it stands now, and leaves draft | `pick_retest` → [`pick-retest.mjs`](scripts/guided/pick-retest.mjs), `retest`, `push_changes` → [`push-changes.mjs`](scripts/guided/push-changes.mjs) |
| The merge approval, with how each change looked in the app, and Merge | `merge_approval` |
| Close the spec and its issues | `close_spec` |

A map is an issue labelled `wayfinder:map`, as the `wayfinder` skill charts it: its tickets are its
sub-issues, one decision each, blocked by others with GitHub's own blocking. Starting from a map's link
or number goes on with its open tickets; a closed ticket is done, with what the map's `## Decisions
so far` says was decided. While the app shows a run waiting on its map, it asks GitHub once a minute,
in one request, whether the map changed ([`map-version.mjs`](scripts/guided/map-version.mjs), as `list_version`),
and reads the map again only then. When no ticket is open, the plan writes the spec from the map.

Nothing is built before the plan is approved, but the spec and its issues are on GitHub before the
plan is shown. A change asked for at the plan, also to an earlier answer or a small thing decided, goes back
to the same planning session, and the plan is shown again. The run branch is `project-flow/<run id>`,
where a long start, such as an idea, is shortened to its first words and a short hash.

**What sessions may not run** is listed in the flow's `blocked_commands`: mutation testing, the gate, a whole test suite, and
`pkill` or `killall`, which would stop another session's processes. A session that tries gets told what to do instead, and
the refusal is in the run's `events.log`. Test files by name are fine, and the gates run everything after each session.
Only the session that finds a repo's checks may run the gate and the whole suite, as it has to try them.

**The build never asks you anything.** When an issue's agent finds that the plan can't work as written, it
chooses what best reaches the plan's goal and goes on, without waiting for you or for another issue. It
writes a plan correction and applies it at once with `correct-plan.mjs` (`correct_plan` applies
what is left after it): the spec and the issues not yet built
get the new text on GitHub, where their agents read it. No issue is added during the build: one
already merged is never rewound, and the agent that decided makes its change in its own issue. The pull
request says what was decided and why, and where you get less than you approved, you decide about it
with the other gaps, before the merge.

**An issue that is given up stops the run after the build.** You are told at once, while the other issues
are still built. The reviews, the tester and the pull request wait: Continue tries that issue again, then
the ones that depend on it, and then goes on.
