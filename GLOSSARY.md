# project-flow

A deterministic dev-harness builder: developers describe software factories as YAML flows, and project-flow runs them with Claude doing the work inside individual steps. ("project-flow" is a working name.)

## Language

**Flow**:
A YAML definition of a harness: the nodes to run and the deterministic rules for ordering, branching, retrying and running for-each groups between them.
_Avoid_: Workflow, pipeline, profile

**Guided flow**:
The flow that comes with the app and takes work from an idea to a merged pull request, in one run. project-flow ships it in `guided/` as an ordinary flow with its prompts and scripts; the start screen offers it first, and it runs from there in every repo: no repo has a copy, and an old copy is ignored. Its gates run `npm ci` and `npm run gate`, or what the repo's checks file says. A repo without code gets the stack in `guided/stack.md`, which planning never asks about, and its first issue builds the skeleton. Its first field (`start`) takes an idea in the user's own words, a file (its path, or the file dropped on the start screen; the run reads its text), a link, which the planning session reads, a map, by its link or its number, whose open tickets planning goes on with, or a spec issue, by its link or its number; a link to an open pull request a run opened opens that run; any other pull request, and a link to another repo than the repo's `origin`, is refused. Its second (`design`) takes the design the app should follow, and then nothing about its look is asked. Its run branch is `project-flow/<run id>`.
_Avoid_: Default flow, main flow, wizard

**Spec**:
A GitHub issue that says what to build as a whole; its issues are the GitHub issues whose `## Parent` names it, each with the issues it is blocked by, and each becomes an item of the build. The guided flow writes the spec when a run starts without one, gives a spec without issues its issues, and puts both on GitHub before the plan is shown; a change asked for at the plan edits what the run created and closes an issue taken out of the plan as not planned, and never touches what existed before the run.
_Avoid_: Epic, PRD, story

**Map**:
A plan worked out as the `wayfinder` skill charts it: an issue labelled `wayfinder:map` whose sub-issues are its tickets, one decision each, with GitHub's own blocking between them. A ticket's `wayfinder:` label says its kind: questions (`grilling`), something to try (`prototype`), something the AI looks up alone (`research`), or something to do first (`task`), which is a short checklist when only the user can do it. For an idea started without a spec, the guided flow asks first whether to plan on a map or in plain grilling, with the AI's suggestion recommended; a map is charted by one session, then each open ticket gets a new session, in a for-each that starts every ticket nothing blocks at once, at most five at work, and reads the map again from GitHub whenever a session ends. Sessions change the map one at a time, through a script that holds the run's map lock. A closed ticket is done, with what was decided as the map's `## Decisions so far` says it. When no ticket is open, the plan writes the spec from the map; a ticket still open when the last session ended is settled by the plan first.
_Avoid_: Roadmap, board, planning graph

**Ticket**:
One sub-issue of a map: one decision, worked out in its own session, as an item of the guided flow's `tickets` for-each. It is open until it is settled; then its answer is a comment on it, it is closed, and the map's `## Decisions so far` has a line for it.
_Avoid_: Card, subtask

**Plain grilling**:
Planning in one session that asks, with the `grilling` skill, until nothing that changes the product is open; the plan is then written from what it settled. It can end by suggesting a map: told yes, the run charts one and plans on it.
_Avoid_: Interview, Q&A session

**Plan approval**:
The approval of a plan before anything is built: an ask node with `kind: plan`, `retry_from` naming the node that makes the plan, and `plan:` naming its JSON file (`{ spec?: { number?, title, body }, summary, decided?, issues: [{ id, number?, title, body, depends_on }], screens?, design?, test_paths?, no_test_paths?, test_setup? }`, where an issue that exists has its `number` and a new one gets it once the run creates it). It shows the spec, what you get, the issues as a graph, the design, whose pages must be in the run home, the test paths, or why there are none, a new test setup, and the planning: every question the `retry_from` agent asked in its rounds with the user's answer, and the small things it decided, as kept or changed (`planning`). It offers Yes (approve and start), Later (approve and start later; its output is `later`) and No, whose comment, about one issue or the whole plan, goes back to the plan, which is shown again; a No may instead, or as well, change earlier answers or small things decided (`changed`), which the planning agent is told and the next plan shows. Test paths changed, added or removed on the plan screen go with a Yes or Later (`test_paths` in the answer) and are written into the plan file. A plan whose test paths have no steps, that has none and doesn't say why, or whose test setup names an address that is not on this Mac, is not shown, and goes back to the plan like any failure.
_Avoid_: Plan review, sign-off

**Design**:
How the screens a plan changes look, settled before the plan is written, and kept in the run home, never in the repo: the pages in `designs/` and, per screen, the page or picture that shows it in `design.json` (`{ screens: [{ id, title, file, from }] }`, `from` being `attached`, `picked`, `drawn`, `suggested` or `agents`, whose `file` is null). The guided flow settles it after the questions and before the plan, so that the spec and its issues are written from it: its session works out which screens are needed, and asks nothing when none changes. Otherwise you attach one, pick one of three directions the AI built in the app's own framework (saying what to change makes another round, and earlier rounds stay), or say it isn't needed, which leaves it to the agents and warns that the tester can't check it. For a new app the directions are made without asking first. A design attached at the start covers only the screens it shows; a prototype picked while planning covers its screens; a spec issue without a design gets one suggested version. It goes on the plan as `design`, is approved with it, and the agents that build those screens read it from the run home. A round may attach a design by its full path in the run home.
_Avoid_: Mockup, wireframe, prototype (a prototype is what was approved before a spec)

**Plan correction**:
What an issue's agent in the guided flow decides, once the build has started, where the plan can't work as written. It never asks and never waits for another issue: it takes the way that best reaches the plan's goal, and writes why, what the user gets less than planned (`less`), and the spec's and the changed issues' new text to `plan-corrections/<item>.json` in the run home. `correct-plan.mjs` takes the text to GitHub and to `plan.json`: the agent runs it as soon as it has written the file, and the node `correct_plan` after it applies whatever is left. Not a correction, which sends a malformed turn back to its session. The pull request lists each one under "Decided during the build", and each `less` that is still true becomes a gap. An issue not yet built gets the new text, keeping its `## Parent` and `## Blocked by`; an issue already merged into the run branch is never rewound, and the agent that decided makes its change in its own issue: no issue is added during the build.
_Avoid_: Replan, plan change, plan update

**Tester**:
The part of the guided flow that walks the test paths in the real app on a simulator and reports what does not work or does not look like the design; it never fixes anything. It is a `test` node (`test:` the prompt of each test path's session, `start_app:` that of the session that reads the test setup, `test_paths:` and `design:` their files, `lanes:` how many lanes, 1 to 5 or a number input, 3 when it has none), skipped when there are no test paths. In the guided flow it runs once after the whole-branch review, on every test path, and before that once per issue, inside the for-each, on the test paths walked with that issue (see Issue test). The orchestrator owns the simulators: it waits while another run, or another issue of this one, holds the tester claim, copies in the git-ignored files the test setup names, makes one Release build of the branch it tests in a worktree of its own, and walks the test paths in its lanes. In each lane it makes one iPhone on the newest installed iOS in light mode, starts the backend, fills in the test data, installs the app, before each further test path puts the test data back, deletes the app, clears the keychain, where iOS keeps an app's login after the app is deleted, and installs the app afresh, shows that a tap arrives before the first test path (restarting the simulator once if not), and gives each test path one session with its own `agent-device` state folder and video, which it starts and finishes itself. The build keeps code signing on, also when the start session's command turns it off, as iOS refuses an unsigned app the keychain. A step on the simulator that fails or hangs (making it, starting it with its light mode, installing or opening the app, starting a video) is tried up to three times. When any of that still fails, the other lanes take the lane's test paths; only when no lane works are they not tested, with the reason. When a session reports that the app itself does not open (`app_did_not_open`) before any step has passed, no further test path begins, unless one being walked in another lane shows that it does open. After every session, also a killed one, and after the last, nothing it started keeps running, in any lane; what a killed attempt left is cleaned by the next one. A session at its usage limit stops the run, which tests again once it is resumed. How long the build, and in each lane the simulator, the test data, the install and each walk took is in the event log and in `timings.json` beside the report. Its test report is the node's output and `tests/<node>-<n>/report.json` in the run home, or `tests/items/<item>/<node>-<n>/report.json` for an issue, which it writes before and after each test path too, always in the approved order, with the paths still to come (`to_come`, each with its `place` and whether a lane walks it now, `is_walking`), so that finished paths can be watched while it works. Each video gets a copy for the pull request, under 10 MB, H.264 and 1280 pixels high, made by `project-flow-video`, which the app's install builds in the clone's `app/build/`, at the recording's full length; the guided flow's pull request lists every test path with its result under Evidence, each folded with its copy, which `gh` itself uploads (2.99 or newer), and the times of its steps, and shows a gap that differs from its design with the app next to the design. A file `gh` refuses is left out and said to be only in the app; the pull request is still posted, once.
_Avoid_: Test agent, QA, design reviewer

**Test mic**:
The sound file an app hears in the tester instead of the microphone: its test path names it (`mic_file`), and the tester opens the app with it (`-testMicFile <file>`). The issue the path is walked with says so under `## Test mic`, which the run writes. It works only in the simulator. The real microphone is not tested.
_Avoid_: Mock mic, fake microphone

**Lane**:
One place in the tester where test paths are walked, with its own simulator, backend, test data and `agent-device` state, so that several paths are walked at the same time; a free lane takes the next path. There are never more lanes than test paths. The start session writes the commands of the backend with the lane's port, database and folder (`$PROJECT_FLOW_LANE_PORT`, `$PROJECT_FLOW_LANE_DATABASE`, `$PROJECT_FLOW_LANE_FOLDER`) and the launch arguments that tell the app its backend's address (`launch_args`). An app that takes that address only at build time, or whose backend can't be started twice, is tested in one lane, and the event log says why; an app without a backend can use every lane.
_Avoid_: Worker, shard, slot

**Issue test**:
The walk, before an issue of the guided flow joins the rest, of the test paths that name it (`issue`, set by the plan: the first issue with which everything on the path works). The tester is told the issue's text and which issues may not be on its branch yet, so that a part not built yet is no mismatch. A mismatch, or an app that can't be built, sends the issue back to its implement session with what was seen (`check-issue-paths.mjs`); the third time, and each time after it, the user is asked whether it goes on as it is. What could not be tested holds nothing up. A test path with no `issue` is walked only at the end, where all of them are walked again.
_Avoid_: Early test, smoke test

**Test report**:
What the tester reports, per test path: its result, `passed` only if every step passed and it has no mismatch, `mismatch`, or `not-tested` with the reason; per step its result, whether it needed a second try (`retried`), why it wasn't tested, the second of the video at which it starts (`video_at`), and the design of the screen it leads to (`design`); and per mismatch its kind (`does-not-work`, `differs-from-design` or `broken-on-the-way`), what was expected and seen, a screenshot, the session's picture of the design (`design_screenshot`) and where the difference is in both pictures (`where`); its video (`video`), which stays in the run home, and the video's copy for the pull request (`pr_video`); and what failed because of `agent-device` or the simulator, not the app (`tool_failures`). Every mismatch becomes a gap, the same problem on several test paths one; what was not tested is named under Evidence on the pull request and is never a gap. A node with `result: test-report` says that its output is one, in any flow, and the app shows it on its own screen, from the strip or while the tester works: one sentence on how many test paths work, have a mismatch or weren't tested, then every test path, the video of the one picked with the design of the step being played and its steps beside it, that step highlighted, where the app differs outlined on the design, and each mismatch a dot on the video's bar. It opens at the first mismatch, or on the first test path when none has one.
_Avoid_: Test results, QA report

**Mismatch**:
What a tester session saw that is not as a test path's step says, does not look like its design, or is clearly broken on the way, such as a crash or cut-off text (`does-not-work`, `differs-from-design`, `broken-on-the-way`). It is reported only after a second try; a step that fails because of an earlier mismatch is not tested, never a second mismatch. A mismatch that goes against a decision, on the walk after the changes, names the decided gap (`gap`). Every other mismatch becomes a gap, which names it by its test path's id and step (`mismatches: [{ path, step }]`); the two link to each other in the app. On the gap's screen, a mismatch that differs from the design shows the app next to the design with the difference outlined; any other shows the video at that moment, with what should have happened and what did.
_Avoid_: Test failure, bug, defect

**Tester claim**:
The `tester-claim` file in `~/.project-flow` holding the pid of the orchestrator whose run is testing, so that only one run, and one issue of it, tests at a time on a Mac; the next one waits until it is let go. A claim whose orchestrator died blocks nothing: the next tester takes it over, as with the run claim.
_Avoid_: Tester lock, simulator lock

**Test path**:
A way through the app that the user approves with the plan: what it needs to start, and plain steps, each with what to do and what should be seen, never naming a button id; a plan has one for each new thing a user can do and one for a failure the spec describes, and none when it changes no screen or the repo is not an iOS app, which it then says (`no_test_paths`). A test path lists what it needs that is missing (`missing`), and can be approved anyway. The guided flow keeps the approved paths in the run home as `test-paths.json`, where no session can change them. The tester walks it once per run and it is not kept as a test suite.
_Avoid_: Path, test case, scenario, journey, end-to-end test

**Test setup**:
The plain text file in a repo, `.project-flow/test-setup.md` in the guided flow, that says how to start the backend and the app on the developer's Mac, the test logins, how to fill in test data, and which git-ignored files such as `.env` to copy from the developer's checkout; it names only a backend on the Mac. The plan writes it (`test_setup`) the first time something is to be tested, the user approves it with the plan, the run then puts it in the repo, and later runs use it without asking.
_Avoid_: Repo config, test environment, profile

**Question**:
Something a run asks the user, either fixed in the flow by an `ask` node, written by an earlier agent as a question list the `ask` node shows, or asked by a `can_ask` agent in a round; work that doesn't need the answer continues. The ask node writes it to the run home as `questions/<item>/<node>-<n>.json`, and a round as `questions/<item>/<node>-<n>.<round>.json`, removing any answer left there from an earlier pass; while it is open the node is `asking`, its item gives up its place, items that depend on it wait without being quarantined, and a lock it holds is kept. When nothing else can run, the run is `waiting` with the reason `question`. Time an item spends asking counts towards no for-each `timeout`.
_Avoid_: Prompt, dialog, request

**Answer**:
What the user says to a question, one per question: their own words, the options they picked, or `null` for a question that can be skipped (`can_skip`) and was. The app sends it to the helper, which saves it in the run home as `answers/<item>/<node>-<n>.json`; a live run picks it up there, and a run waiting for it is continued. Until its session has taken it up, what asked shows "Continuing…"; if the run can't be continued, the answer stays saved and the app says why, with "Try again". It is the ask node's output; a round's answer goes to the agent's own session instead. An answer to a round also says what the user kept or changed of what the agent decided, may change an answer of an earlier round or a small thing decided there (`changed`: `[{ title, answer }]`, by the question's title or the decided sentence), and lists the files attached to it (only a round's answer takes files), which the helper copies into the run home under `attachments/<item>/<node>-<n>.<round>/`. Until it is sent, the app keeps the half-made answers in the run home as `drafts/<item>/<node>-<n>.json`, so that they survive quitting the app; a draft sends nothing on. A dry run takes a stub as the answer.
_Avoid_: Response, reply, decision

**Approval**:
A yes or no question about work the run has made: an `ask` node with `retry_from`. Yes goes on; a No needs a comment, which goes back to the `retry_from` node with all of the work, never single items of it, and then the question is asked again. It costs no budget, and an agent sent back this way continues its earlier session, or starts fresh with the earlier questions and answers when that session is gone.
_Avoid_: Sign-off, checkpoint, confirmation

**Finding**:
Something a review or the tester reports, before anyone has checked that it is real or worth a decision.
_Avoid_: Issue, problem, comment

**Gap**:
A finding from the final reviews or the tester that was checked and needs the user's decision before the merge: a user would notice it, it could lose data, leak something or cost money, it is hard to change after release, or it makes the next change clearly harder.
_Avoid_: Issue, defect, violation

**Minor point**:
A finding that is real but not worth a decision; it is written down with the pull request and never asked about.
_Avoid_: Nitpick, small gap, warning

**Decision**:
The user's answer to a gap: one of its options, or their own words. A skipped gap has no decision and stays open. An ask node with `kind: gaps` shows its gaps one at a time, each with its recommended option first and "Leave it as it is" always there, then every decision on one page; only "Make these changes" sends them on. A decision needs work unless it is an option with `needs_no_work`, such as "Leave it as it is"; the ask says whether any does as `{{<ask>.needs_work}}`, and lists those that do as `{{<ask>.work}}`.
_Avoid_: Resolution, verdict, choice

**Changes**:
What the run makes for the decisions that need work, after "Make these changes": one agent session gets all of them, followed by one gate whose `retry_from` gives the session its tries. The session commits each gap on its own and writes `start <number>` and `done <number>` to `changes-progress.txt` in the run home, so that while it works the app says how many are made and which one it is on, and lists them in the panel of the node that makes them, in the run's graph. In the guided flow a review of the changes, with a reader per decision, follows the gate, then a second walk of the tester (`retest`) over the test paths the changes touch, with every decision given to it. When no decision needs work, no session starts and the merge approval comes next.
_Avoid_: Fixes, resolution, follow-up

**Merge approval**:
The approval after the changes, an ask node with `kind: changes` that names its gaps' ask (`gaps:`): each change with its diagram before and after, how it was checked (what the session wrote under the gap's `## <number>.` heading) and a link to the pull request's code, then the gaps left as they are and those without a decision. Where a `test` node stands between the gaps and the approval, it also says how each change looked in the app. Asking it marks the changed gaps Fixed on the PR checklist, except one that the tester still saw wrong or could not see, which says its decision; a gap whose decision changes there says its new decision instead, until it is asked again. "This isn't right" is its No; a gap decided or a decision changed there is a No too, with the new decisions in its answer (`decisions`), which become the gaps' decisions. Either goes to the same session as any approval's No, without using up its tries, and the gate runs again. With `pr_merge: <gate>` its Yes is **Merge**.
_Avoid_: Check, review, verification

**Merge**:
The Yes of a merge approval with `pr_merge`: in the run worktree it takes in what was pushed to the pull request's branch, brings in the latest base from `origin`, runs the named gate again, pushes, and calls `gh pr merge` with a merge commit, or a squash or rebase when the repo allows only those; never with admin rights, never with an AI resolving a conflict, and never reading or waiting for GitHub's checks. If a step fails, the half-done merge is undone and the merge approval is asked again (`<node>-<n+1>`) with the error and a link to the pull request (`merge`); when the gate was red it also says why Merge is off (`offBecause`), and the helper refuses a Merge until "This isn't right" has had it fixed. Gaps never turn it off; the app lists the gaps without a decision once, before Merge. While the run waits there, the helper looks at the pull request every 30 seconds: merged on GitHub goes on as if merged, closed there stops the run with the reason `pr-closed` and deletes nothing.
_Avoid_: Land, ship, accept

**PR checklist**:
The list of gaps in the pull request's description, one box per gap with its decision under it, which says **Fixed** once the change is on the pull request. An ask node with `kind: gaps` and `pr_checklist: true` keeps it: plain code, without AI, ticks a decided gap on the run branch's pull request with its decision under it as soon as the decision is made, also while it is only a draft, changes the text when the decision changes, and leaves a skipped gap unticked. Only the gaps' own lines are touched; every other edit to the description stays. It is only ever written, never read back: what the run home holds is written over whatever a gap's lines say on GitHub. A decision GitHub can't take yet waits in the run home as `checklists/<item>/<node>-<n>.json` and is written later, by the helper; the run never waits for GitHub. A dry run never touches a pull request.
_Avoid_: To-do list, task list

**First comment**:
The pull request's first comment, written for the agent that settles the gaps: each gap's evidence under its number, the minor points, the disproved findings and the full reports, folded; it continues in further comments when it is too long for GitHub.
_Avoid_: Details comment, report comment

**Merge Danger**:
The part of the pull request's description that says whether the merge can be undone with one revert (its door) and what it could affect if it is wrong (its blast radius).
_Avoid_: Risk, impact

**Flow error**:
A rule of the flow file the loader refuses before anything runs; `start` prints every flow error and exits 2, and the run is refused.
_Avoid_: Validation error, schema error, config error

**Node**:
One building block of a flow; either agentic (a Claude session does the work), deterministic (shell, gate, merge), or a question to the user.
_Avoid_: Step, stage, task

**Top-level node**:
A node or for-each listed directly under the flow's `nodes`; top-level nodes run in list order, in the run worktree; those next to each other with the same `together` run at the same time, and the run goes on once all of them have ended.
_Avoid_: Root node, main step, stage

**Label**:
A node's readable name, given in the flow with `label:`; the app shows it instead of the node's id. When there is none it shows the id, or, in a flow with phases, leaves the node out until it fails.
_Avoid_: Title, display name, stage name

**Description**:
What a node does, in a sentence or two for the user, given in the flow with `description:`; the run view shows it when the node is clicked, before the node's result.
_Avoid_: Help text, tooltip, summary

**Phase**:
A part of a flow with a name for the user, such as Plan or Build: it begins at the top-level node with `phase:` and goes on until the next one. A flow that names none is a single phase without a name.
_Avoid_: Stage, section, milestone

**Path**:
One of several ways through a phase, given with `path:` on neighbouring top-level nodes; the run view draws the ways side by side. It only says how the nodes are drawn: `when` decides which of them run.
_Avoid_: Branch, lane, route

**Run view**:
What the app shows for the selected run: one sentence on how it is doing and whether anything needs you, and the flow as a graph, one row per phase, the phase the run is in large and the others small until they are clicked. The items of a for-each are boxes in their for-each's place, each saying what kind of item it is (`kind`) and, once done, what was decided (`decided`), as its list says. Any box opens a panel at the side, with its description, its result and, folded, its output and logs. The helper sends it ready to draw.
_Avoid_: Dashboard, run page, detail view

**Time view**:
What the app shows of where a run's time went, at any moment during or after the run: its work time, the time it waited for the user and the time it was not running, then its phases, which open to their nodes, items, runs and timed steps. It names what took longest, and how long testing took over all phases.
_Avoid_: Report, statistics, dashboard, timeline

**Work time**:
How long something was being worked on, without the time it waited for the user, waited for another part of the run, or the run was not running. For a run or a phase it is time on the clock, so work done side by side counts once; for a node or an item it is added up over its runs.
_Avoid_: Duration, elapsed time

**Timed step**:
A part of one run of a node that has its own time in the time view: a check of a gate, a test path or a preparation of the tester, or a kind of work in an agent session, such as writing files, which is worked out from the session's commands and so approximate.
_Avoid_: Step (a test path has steps), task, activity

**Ticket list**:
What the app shows at the side of a run that is in a growing list, such as a map: every ticket, each working, ready for the user, waiting or done, or with why it is stuck. A ticket that is ready opens its own questions. The helper sends it with the run view.
_Avoid_: Task list, queue

**Question sheet**:
Where the user answers a run's open questions: one at a time, centred over the graph, those of several items together, each saying which item it is about; a ticket's questions are opened from the ticket list, and shown and sent on their own. Once sent, the sheet stays until the helper says the answer is saved, and an answer that is refused stays in it with the reason. It opens by itself when the user comes to a run that asks something outside of a ticket; for a question that comes up while they are there, a button says how many are open. The plan approval, the gaps and the merge approval have screens of their own.
_Avoid_: Dialog, form, question panel

**Held back**:
An item that never started because something it depends on gave up; the orchestrator quarantines it too, but the run view draws it with a dashed outline and never in orange, since what needs you is the item that gave up.
_Avoid_: Blocked, skipped, waiting

**Agent node**:
A node whose work is done by one Claude Code session, using the developer's Claude subscription.
_Avoid_: Prompt node, AI step

**Session**:
One run of the developer's own `claude` CLI for an agent node; its technical result (success, failure, timeout or usage limit) is all the orchestrator takes from it.
_Avoid_: Conversation, agent run, chat

**Blocked commands**:
Bash commands the flow refuses to agent sessions, each entry with what to do instead (`blocked_commands`, in the flow's `defaults` for every session, or on a node for its own). A check before each command refuses it and tells the session what to do instead; a refusal is an event of the run and goes into the log folder. A node that needs one names it in `allowed_commands`, unless it is `never` allowed. Shells and gates are not sessions, so they may run them.
_Avoid_: Denylist, forbidden commands, permissions

**Locked file**:
A file that no agent session may change (`locked_files`, in the flow's `defaults`), such as the approved test paths. Shells of the flow may.
_Avoid_: Protected file, read-only file

**Preamble**:
The fixed instructions the orchestrator appends to every session's system prompt (whether and how it may ask questions, don't commit, don't push, don't defer work, the worktree path); a flow can only choose whether the agent may ask (`can_ask`), or whether it writes a list of questions (`writes_questions`), and then the preamble teaches the question format. Every other agent is told never to ask.
_Avoid_: System prompt, header

**Question list**:
The JSON array of questions an agent node with `writes_questions` ends its turn with, between a `<questions>` line and a `</questions>` line; once it reads, it is the node's output, and an empty list is valid.
_Avoid_: Questions block, question batch

**Round**:
The questions a `can_ask` agent asks at once, by ending its turn with a `<questions>` block; it may carry the small things the agent decided by itself (`decided`), which the user can change, and a later round carries the earlier rounds' answers and decided things (`earlier`), which the user can change with its answer. All of a round is shown and answered together, and the answers go to the same session as its next message; a session that is gone starts fresh with every earlier round. A turn that ends with `<finished/>` instead ends the node, and what comes before the marker is its output: the rounds stay with the agent, and later nodes never see them.
_Avoid_: Batch, interview, conversation

**Correction**:
The message that sends an unreadable question list, or a `can_ask` turn that ends with neither a round nor `<finished/>`, back to the same session with what was wrong; after two corrections the node fails.
_Avoid_: Retry, repair, reprompt

**Gate**:
A deterministic check whose verdict alone decides whether work passes; an agent never decides its own success.
_Avoid_: Validation, test step

**Check**:
One command of a gate, with its own id and log file; checks run in order or together in groups, and the first failing check fails the gate. Each gets `PROJECT_FLOW_FLOW_DIR`, `PROJECT_FLOW_RUN_HOME`, `PROJECT_FLOW_LOG_FOLDER` (this gate's logs) and `PROJECT_FLOW_CHANGED_SINCE`: the last green commit the worktree holds, so the changes since then are this item's, or the run branch's since its last green gate; empty at Merge.
_Avoid_: Gate step, job

**Mutation testing**:
The check of the guided flow's `unit` gate, which runs only for one issue at a time, that puts small mistakes into the lines the issue changed and fails when the tests notice fewer than the repo's bar; the session that wrote the code then gets the list and writes the missing tests. It works in a copy, beside the repo's own checks.
_Avoid_: Mutant score, test strength

**Checks file**:
The file in a repo, `.project-flow/checks.json` in the guided flow, with the checks a gate runs instead of its own, which the gate names with `checks_file:`; it is read from the worktree when the gate runs. The guided flow writes it once, from what an agent found and the user confirmed, in a repo its gates don't fit.
_Avoid_: Gate config, CI file

**Path filter**:
A gate with `changed_only: true` skipping each check or group whose `paths` globs match none of the files its item changed since the item started; an item that changed nothing runs every check.
_Avoid_: Change detection, affected checks

**Run**:
One execution of a flow, with its own state, logs and lifecycle (started, stopped, resumed, finished).
_Avoid_: Job, execution

**Dry run**:
A run that walks the flow's logic without invoking Claude or making changes, to test the flow itself. Its `dry_run: run` shells run in the developer's own checkout, on whatever is checked out there, so that local changes to the flow's scripts can be tried before they are committed; they are read-only by contract.
_Avoid_: Simulation, preview

**Stub**:
What a dry run puts in place of a node it doesn't run for real: the node passes with stub output, which every template path into it renders as `<dry run: path>`; a for-each over a stubbed node iterates over one stub item. Only a `shell` with `dry_run: run` runs for real.
_Avoid_: Placeholder, mock, fake

**Trace**:
What a dry run prints in the terminal, instead of writing a run home: each node and item with its rendered prompt or command, tagged STUBBED, RUN (a `dry_run: run` shell), SKIPPED or FAILED.
_Avoid_: Plan, preview

**Orchestrator**:
The project-flow engine that executes a run; it alone sequences nodes, commits, and acts on gate verdicts. While it works it keeps the Mac awake (`caffeinate` tied to its pid), so the Mac may sleep again once the run waits, stops or finishes.
_Avoid_: Runner, engine, harness

**Helper**:
The process beside the app that starts and stops runs for it and tells it what they are doing; it closes with the app, while the runs go on. It continues a run as soon as an answer to it is saved, without asking GitHub first. While the run the app shows waits for the user inside a growing list, such as a map, the helper asks once a minute for the list's version (`list_version`), and continues the run, which reads the list again, only when it changed since the run last read it; not while an item of that list was given up, which continuing would start again.
_Avoid_: Server, daemon, backend

**Added repo**:
A repo the user chose by one of its folders in the app, or a folder without a repo, whose GitHub repo can then be made from the start screen; the helper keeps the list in `~/.project-flow/repos.json`, and the sidebar shows an added repo even before it has runs.
_Avoid_: Project, saved repo

**Start screen**:
What the app shows with no run selected: "What do you want to build?", with one box for the idea, the project, the design to attach, and Start. A project that isn't on GitHub gets its repo from here with one button, private unless the user says otherwise, and none of its files is committed; a new project gets its folder too. A repo with flows of its own also shows a menu of them, and what else the chosen flow takes as fields. A Start of something that already has a run opens that run.
_Avoid_: New run form, launcher, home screen

**Tool problem**:
One of `node`, `git`, `gh` or `claude` missing, too old (`gh` before 2.99, which can't upload test videos) or logged out in the developer's shell, said in one sentence with a command to copy and "Check again"; it keeps new runs from starting, never the runs already there from being looked at. Not a finding.
_Avoid_: Missing dependency, setup error

**Needs you**:
What the helper says of a run only the user can move on: a run with an open question or an item that gave up, also while the rest of it still works, a run that waits because something broke, or one that stopped unexpectedly. The sidebar marks it in orange, the Dock icon counts it, and the app sends one notification, which opens the run, each time a run starts to need you, or needs you for something more, while the app is open: an item that gives up is told at once, by its name, and not again when the run then waits because of it.
_Avoid_: Attention, alert, blocked

**Debug command**:
The `project-flow` terminal command, for automated tests, debugging and developers trying out their own flow: `start` (the plain stream until the run ends; Ctrl-C stops it), `start --dry-run` (its trace), `resume` and `stop`. It can't answer questions; everyone else uses the app.
_Avoid_: CLI, terminal app

**Invariant**:
A rule the orchestrator always enforces and no flow can configure away, such as "only the orchestrator commits".
_Avoid_: Built-in, hard-coded behaviour

**Retry target**:
The node a failing node sends work back to; it holds the budget of how many times it may run per item.
_Avoid_: Attempt, retry step

**Budget**:
A retry target's `max_runs` (default 1): how many times it may run per item, shared by every failure that sends work back to it. Only charged runs count: an interrupted run, a run cut short by a usage limit and a run after the user sent work back from an approval are uncharged, and resume gives a quarantined item a fresh budget.
_Avoid_: Retry count, attempts left

**Last failure**:
The failure a retry target or handler is given as `{{last_failure}}`: the failing check id and the tail of its log for a gate, or the tail of the output for any other node.
_Avoid_: Error message, previous error

**Handler**:
A node that never runs in the flow's sequence, only when a failure names it, such as resolving a merge conflict or resetting the run branch.
_Avoid_: Hook, callback, cleanup step

**Caller**:
Where a node runs, and so where a handler runs in its place: the item and its worktree, or the run and the run worktree for a top-level node, with the template values seen there.
_Avoid_: Place, context, scope

**For-each**:
A group of nodes that runs once per item of a list, items in parallel where their dependencies allow. Its list is read once and saved, unless it has `reread: true`: then it is a growing list, read again after each item so that work added while it runs is picked up.
_Avoid_: Fan-out, loop, map

**Body**:
The nodes and lock blocks of a for-each, run once per item in list order.
_Avoid_: Children, steps, pipeline

**Item**:
One entry of a for-each's list: an object with an `id` and an optional `depends_on` list of other items' ids, its other fields readable as `item.*`; an entry with `done: true`, such as a closed ticket of a map, starts done and never runs. An item is `pending`, `running`, `done` or `quarantined`; `when` skips a for-each as a whole, never one item. When a growing list is read again, new items are added, an item that never started takes its new fields and dependencies or is dropped when it is gone from the list, and an item that started is kept; one that is done takes its new fields, such as what was decided, and keeps its dependencies.
_Avoid_: Unit, task, entry

**Growing list**:
The list of a for-each with `reread: true`: the node that made it runs once more after each item ends, done or quarantined, also while others wait for an answer, and again on resume, beside the items that had already started, which go on at once: a read that fails stops none of them. An item that asks stops asking once the list says it is done. With `list_version`, a cheap command that prints a version of the list, such as a hash of it, the helper finds out whether it changed while the run waits for the user; a command that fails is asked again later. An item given up before it started is looked at again whenever the list changes; the for-each ends when nothing is running and the last read added nothing to run.
_Avoid_: Live list, dynamic list, refresh

**Discovery**:
The node that prints the JSON list a for-each runs over, such as Stone's `discover`; read-only, so a dry run runs it for real with `dry_run: run`.
_Avoid_: Scan, planning step

**Run branch**:
The one branch per run that every item's work is merged into, and from which the run's pull request is opened.
_Avoid_: Spec branch, integration branch, target branch

**Input**:
A typed value (string, number, boolean, or files: files and links, one per line) a flow declares and the developer gives as a CLI flag when starting a run; an input without a default is required and is part of the run id.
_Avoid_: Parameter, argument, option

**Template**:
A `{{ dotted.path }}` in a flow value, rendered before the value is used against the inputs, the run and the nodes that have already run; no expressions, filters or defaults.
_Avoid_: Variable, placeholder, interpolation

**Run id**:
The name a run is addressed by: the flow name, followed by the run's required input values. A value that is longer than 40 characters or not safe in a path, such as an idea or a file's path, is shortened to its first words (a file's: its name's) in lower case, joined by `-`, and the first six characters of a hash of the whole value, so that the run id stays readable and two values that start alike stay apart.
_Avoid_: Job id, run name

**Run home**:
The folder that holds everything about one run outside the repo (`~/.project-flow/<repo key>/<run-id>/`): its state, event log, log folders, flow snapshot, run claim, its questions and answers, and the PR checklists GitHub doesn't have yet. A flow refers to it as `{{run.home}}`, to keep files that must never reach the repo, such as a checking session's minor points. Every run of every repo can be listed and looked up there, which is how the helper finds them. A run home from before repo keys, under `~/.project-flow/<repo>/`, is still listed, looked up and resumed where it is. `state.json` carries a version: a state from before versions is still read, and one written by a newer project-flow is refused with a message to update. `start` refuses a run id that already has a run home, whatever its status, and prints the commands that remove it; the run branch may hold merges not yet pushed, so nothing removes it automatically.
_Avoid_: Run dir, cache

**Repo key**:
The name of a repo's folder of run homes: the repo's folder name and a short hash of its full path, the same from its main checkout and its linked worktrees, so two repos with the same folder name stay apart.
_Avoid_: Repo id, repo hash

**Flow snapshot**:
The copy of the flow file a run started with, kept in its run home as `flow.yaml`; resume refuses a flow that changed since, unless told to accept it, and the run view is drawn from it.
_Avoid_: Flow copy, saved flow

**Run worktree**:
The git worktree, owned by the orchestrator, where top-level nodes run on the run branch; the developer's own working copy is never touched.
_Avoid_: Checkout, sandbox

**Workspace**:
The git side of the orchestrator: the run worktree and item worktrees, their branches, orchestrator commits, merges, catch-ups and the last green commit.
_Avoid_: Repo layer, git module

**Log folder**:
The folder that holds one node's command and combined output each time the node runs (`logs/<item>/<node>-<n>/`).
_Avoid_: Execution dir, attempt dir

**Event**:
One line of a run's `events.log`: the UTC time, the item (`run` for top-level nodes), `node#n`, a mark and a text, in fixed columns. The marks are `start`, `ok`, `fail`, `wait`, `skip`, `stop` and `tool`, one line per tool call of an agent session. `start` prints each event as it is written.
_Avoid_: Log entry, message

**Tool call summary**:
One line naming an agent session's tool call and what it works on, such as `Read src/x.ts`; written as a `tool` event.
_Avoid_: Tool log, activity

**Item branch**:
The branch a single for-each item's work happens on before it is merged into the run branch.
_Avoid_: Unit branch, feature branch

**Item worktree**:
The git worktree, owned by the orchestrator, where one for-each item's nodes run on its item branch, started from the last green commit; removed when the item is done, kept when it is quarantined.
_Avoid_: Unit worktree, item checkout, sandbox

**Lock**:
A named key that lets only one item at a time through a node or block of nodes, so that items don't interfere on shared state such as the run branch. A node with `lock:` runs in the item worktree; the nodes of a lock block run in the run worktree, on what was merged there, and a `changed_only` gate among them still filters on the item's own changes.
_Avoid_: Mutex, merge slot, queue

**Lock holder**:
The item that holds a lock; the items behind it wait first come, first served, and an item stopped while holding it takes it back first on resume.
_Avoid_: Lock owner, current item

**Locked section**:
The node or lock block an item goes through holding a lock; it ends green when every node of it passed on its last run, and only then does the last green commit move. A lock block takes only `id`, `lock` and `nodes`; no block takes `retry_from`, which must name a node.
_Avoid_: Critical section, merge window

**Rescue**:
A merge node's `on_failure` handlers, run on a conflict in the run worktree with the merge still in progress; if no conflict markers remain the orchestrator commits the merge and the node passes.
_Avoid_: Conflict hook, recovery step

**Catch-up**:
A for-each with `catch_up: true` merging the last green commit into an item branch before its retry target runs again; a conflict runs the `catch_up_on_failure` handlers in the item worktree, and one they don't clear is undone and uses up a run of the retry target's budget.
_Avoid_: Rebase, sync, refresh

**Last green commit**:
The newest commit on the run branch that is known to have passed its checks; new items start from it.
_Avoid_: Green SHA, bookmark, base

**Quarantined**:
An item that has given up: it failed with no retries left, or something it depends on can't complete. Its work is kept for a human, and the items that depend on it don't run; the others still finish. Then the run waits, and no later top-level node runs, whatever its `continue_on_error`, unless the for-each itself has it. A resume runs the item again, then those that depend on it, then the later nodes.
_Avoid_: Failed, blocked, dead

**Waiting**:
A run that can't go further until a human acts, such as answering a question (the reason `question`) or fixing quarantined work (`needs-you`). Its orchestrator has ended, so waiting counts towards neither a timeout nor a budget.
_Avoid_: Paused, blocked, stopped

**Stopped**:
A run that was interrupted (by the user, a usage limit, a crash, or its pull request closed on GitHub while it waited at the merge) with nothing for a human to fix; resuming it is enough.
_Avoid_: Cancelled, aborted, paused

**Reason**:
Why a run is not running (`question`, `needs-you`, `user`, `usage-limit`, `crashed`, `pr-closed`), or why an item is quarantined (its failed node, `budget used up`, a quarantined dependency, a missing dependency, a deadlock).
_Avoid_: Cause, status message

**Usage limit**:
The cap on the developer's Claude subscription, refusing sessions until a reset time; hitting it commits the worktree, stops every running session and the run (exit 75) until the limit resets, and never uses up a retry target's budget. The app says it once, under the runs, with its reset time; after the reset the helper continues those runs while the app is open, or when it next opens, unless that is turned off in `~/.project-flow/settings.json` (the checkbox "Continue after the reset"). An overage status alone is not a usage limit.
_Avoid_: Rate limit, quota, overage

**Interrupted**:
A node whose process was killed because its run stopped; it runs again on resume without charging its budget. Its changes stay uncommitted in the worktree, except after a usage limit, when the orchestrator commits them.
_Avoid_: Cancelled, killed, aborted

**Supervisor**:
The part of the orchestrator that runs every child process (shell nodes, gate checks and agent sessions) in its own process group, records it in the run's `run.json`, and kills it TERM-then-KILL on stop or timeout.
_Avoid_: Process manager, watchdog

**Live run**:
A run whose orchestrator is still alive: another process holds its run claim, or it is running under the pid in its `run.json`. A second `start` or `resume` on it is refused with exit 2.
_Avoid_: Active run, locked run

**Run claim**:
The `claim` file in the run home holding the pid of the orchestrator driving the run, taken before it reads the run and let go when it ends, so that two `resume`s at the same moment start one orchestrator. A claim whose orchestrator died blocks nothing: the next `resume` takes it over.
_Avoid_: Run lock, run mutex

**Stray**:
A child process left behind by an orchestrator that died; it is killed before the run continues.
_Avoid_: Orphan, zombie, leftover

**Resume**:
Continuing an unfinished run from where it left off, reusing everything that already completed.
_Avoid_: Restart, retry, rerun

**Continue**:
The app's button for a resume: it does what `resume` does, after reading the shell environment again and running the tool check. It says first if the flow file changed since the run started; a run of the guided flow goes on with the installed version of it without asking.
_Avoid_: Restart, retry, rerun

**Continue hint**:
The note added to the prompt of an interrupted agent node when it runs again on resume, telling the fresh session to read `git log` and `git status` and finish the work it finds.
_Avoid_: Resume prompt, recovery note

**Plain stream**:
The `events.log` lines printed one after another as they happen, with no redraw; what `start` prints until the run ends, on a terminal or not.
_Avoid_: Raw output, log tail

**Exit summary**:
The block `start` and `resume` print when they end: the run's status and reason, the next command to type, and where the logs are.
_Avoid_: Report, footer, result
