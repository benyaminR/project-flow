# PROTOTYPE: where the time of a run is shown

Throwaway. Answers "How should the app show how long a run took, by phase, node and step?" with the real times of the guitar3 run.

**Verdict: A, the list.** The flow's own phases, with a total for testing beside them. The large number is the work time; waiting for you and not running stand next to it. The steps of an AI session are worked out from its commands and marked as approximate. Only in the app, and nothing is worked out afterwards for older runs.

Build it (below), then open `time-view.html`. The bar at the bottom belongs to the prototype: it switches between the designs, and between the run while it builds and at its end.

- **A, List**: phases as lines that open in place, down to single steps
- **B, Timeline**: when everything ran, and what ran side by side
- **C, On the graph**: the run view as it is, with times on its boxes

To build it from a run: `node extract.mjs <run home> && node graph.mjs <run home> && node build.mjs`. The names, dates and the "while it builds" moment are guitar3's. The run's data and the built page stay out of git.
