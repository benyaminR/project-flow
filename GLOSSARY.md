# project-flow

A deterministic dev-harness builder: developers describe software factories as YAML flows, and project-flow runs them with Claude doing the work inside individual steps. ("project-flow" is a working name.)

## Language

**Flow**:
A YAML definition of a harness: the nodes to run and the deterministic rules for ordering, branching, retrying and running for-each groups between them.
_Avoid_: Workflow, pipeline, profile

**Node**:
One building block of a flow; either agentic (a Claude session does the work) or deterministic (shell, gate, merge, approval).
_Avoid_: Step, stage, task

**Agent node**:
A node whose work is done by one Claude Code session, using the developer's Claude subscription.
_Avoid_: Prompt node, AI step

**Gate**:
A deterministic check whose verdict alone decides whether work passes; an agent never decides its own success.
_Avoid_: Validation, test step

**Run**:
One execution of a flow, with its own state, logs and lifecycle (started, stopped, resumed, finished).
_Avoid_: Job, execution

**Dry run**:
A run that walks the flow's logic without invoking Claude or making changes, to test the flow itself.
_Avoid_: Simulation, preview

**Orchestrator**:
The project-flow engine that executes a run; it alone sequences nodes, commits, and acts on gate verdicts.
_Avoid_: Runner, engine, harness

**Invariant**:
A rule the orchestrator always enforces and no flow can configure away, such as "only the orchestrator commits".
_Avoid_: Built-in, hard-coded behaviour

**Retry target**:
The node a failing node sends work back to; it holds the budget of how many times it may run per item.
_Avoid_: Attempt, retry step

**For-each**:
A group of nodes that runs once per item of a list, items in parallel where their dependencies allow.
_Avoid_: Fan-out, loop, map

**Run branch**:
The one branch per run that every item's work is merged into, and from which the run's pull request is opened.
_Avoid_: Spec branch, integration branch, target branch

**Item branch**:
The branch a single for-each item's work happens on before it is merged into the run branch.
_Avoid_: Unit branch, feature branch

**Lock**:
A named key that lets only one item at a time through a node or block of nodes, so that items don't interfere on shared state such as the run branch.
_Avoid_: Mutex, merge slot, queue

**Last green commit**:
The newest commit on the run branch that is known to have passed its checks; new items start from it.
_Avoid_: Green SHA, bookmark, base
