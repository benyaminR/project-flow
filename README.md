# project-flow

**Describe an app. Answer its questions. Get a pull request you can merge.**

project-flow is a local Mac app that takes an idea to a merged pull request. Claude does the work inside each step. A plain YAML file decides which step comes next, what has to pass, and where it stops to ask you.

[![project-flow taking an idea to a merged pull request](docs/media/project-flow-demo.gif)](docs/media/project-flow-demo.mp4)

<p align="center"><a href="docs/media/project-flow-demo.mp4">Watch the full-quality video</a> (40 seconds, no sound). It replays the run that built <a href="https://github.com/benyaminR/fretwork">Fretwork</a>.</p>

## Why

A coding agent is good at a single task. A whole app is harder: the agent forgets a step, marks its own work as done, or builds the wrong thing for an hour before you notice.

project-flow splits the job in two:

- **Code decides the order.** Steps, retries, checks and merges follow the flow file, the same way every time. An agent can't skip the tests or declare itself finished.
- **Claude does the thinking.** Planning, writing code, reviewing and testing each run in a session of their own, with one clear job.

You make the decisions that shape the product, and nothing is built before you approve the plan.

## How it works

The built-in **guided flow** has four phases:

```mermaid
flowchart LR
  idea([Your idea]) --> plan
  subgraph plan [Plan]
    direction TB
    q[Questions] --> d[Design] --> s[Spec and issues]
  end
  plan --> ok{You approve}
  ok --> build
  subgraph build [Build]
    direction TB
    c[Code, test-first] --> g[Checks] --> r[Review] --> t[Try it in the app]
  end
  build --> review
  subgraph review [Review]
    direction TB
    w[Reviews and a full app test] --> f[Findings checked]
  end
  review --> gaps{You decide the gaps}
  gaps --> merge([Merged pull request])
```

1. **Plan.** It asks until nothing that changes the product is open, and offers three designs to try in the simulator. Then it writes a spec and its issues on GitHub.
2. **Build.** Each issue is built test-first in its own git worktree, up to three at a time. It has to pass your checks, a review and a try in the real app before it joins the rest.
3. **Review.** The whole branch is compared with the plan and its structure is reviewed, while a tester walks every approved path in an iPhone simulator, on video.
4. **Merge.** You get a draft pull request and decide on each gap that was found, one at a time. It makes your changes, checks them again, and merges when you say so.

Runs survive a restart: stop one, close the app, and continue later from the same step. The **Time** view shows how long each phase, node and step took, during a run or after it.

## Built with it: Fretwork

[Fretwork](https://github.com/benyaminR/fretwork) is a guitar practice app for iPhone, with a metronome, chord-change detection, scales, play-along songs and a tuner. It started from one paragraph.

| | |
| --- | --- |
| Questions asked while planning | 58 |
| Issues built | 10 |
| Test paths walked in the simulator | 17 |
| Gaps left for a person to decide | 9 |
| Time at work | 7 h 13 min |
| From start to merge | 51 h 12 min, most of it waiting for answers or not running |

## Get started

You need a Mac with **macOS 26** and:

- Xcode, for building the app and for the iPhone simulator
- Node 22.18 or newer
- [GitHub CLI](https://cli.github.com) 2.99 or newer, logged in (`gh auth login`)
- [Claude Code](https://claude.com/claude-code), logged in (`claude auth login`)
- `agent-device`, which the tester uses to control the simulator (`npm install -g agent-device`)

Then build and install the app:

```bash
git clone https://github.com/benyaminR/project-flow.git
cd project-flow
npm ci
npm run app
```

This puts project-flow in `/Applications` and opens it. Keep the folder where it is, because the app runs from it.

Pick a project, write what you want to build, and press **Start**. A new project gets its GitHub repo from the same screen.

> [!NOTE]
> project-flow runs Claude Code sessions on your Mac with your own login, so runs count towards your Claude usage. If a run reaches the usage limit, it can continue by itself after the reset.

## Write your own flow

A flow is a YAML file in your repo, under `.project-flow/flows/`. This one writes code, runs the tests, and asks you before it finishes:

```yaml
inputs:
  task: { type: string, description: "What to change" }

gates:
  checks:
    checks:
      - { id: test, run: "npm test" }

nodes:
  - id: implement
    label: Write the code
    agent: implement.md        # a prompt file next to the flow
    max_runs: 3
  - id: gate
    label: Run the checks
    gate: checks
    retry_from: implement      # red tests go back to the agent
  - id: approve
    label: Your approval
    ask:
      question: Keep this change?
    retry_from: implement      # so does a No, with your comment
```

Your flow shows up in the app next to the guided one. To see a larger flow, look at the [guided flow](guided/README.md) or the [Stone example](examples/stone/README.md). The words used in them are explained in the [glossary](GLOSSARY.md).

You can also run flows from a terminal, inside your repo:

```bash
node /path/to/project-flow/bin/project-flow.js start my-flow --task "Add a dark mode" --dry-run
```

`--dry-run` shows what would run without calling Claude. Leave it out to start the run, and use `resume` and `stop` to control it.

## Coming next

These are planned and **not built yet**:

- **Deployment.** Take the merged app live as part of the same run.
- **Monitoring after deployment.** Watch the live app, and turn what goes wrong into work for the next run.
- **Human-in-the-loop review.** A fuller review process, where people review the work at set points along the way. Today you approve the plan, decide the gaps and approve the merge.
- **Setup wizard.** Walks you through the tools to install and the accounts to create for your app, one step at a time.

## Limits today

- It runs on a Mac only, and the tester only knows iPhone apps in the simulator.
- A new project gets one fixed stack: Expo, Fastify and TypeScript. An existing repo keeps its own.
- One run makes one spec and one pull request.
- The tester can't hear, so sound still needs your ears.

## Development

```bash
npm test
npm run typecheck
npm run lint
```

| Folder | What is in it |
| --- | --- |
| `src/` | The engine: flows, runs, git worktrees, checks, the tester |
| `app/` | The Mac app, in SwiftUI |
| `guided/` | The guided flow, with its prompts and scripts |
| `examples/` | A flow from another project |
| `test/` | The tests |
