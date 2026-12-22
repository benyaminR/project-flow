# PROTOTYPE: what is around the run view?

**Verdict: A, the sidebar.**

Throwaway. Answers "What does the app look like around the run view?" (issue 59). All content is made up; nothing is started, saved or merged.

Run `./build.sh` (needs Xcode and Node 22+). It opens the app. The black bar at the bottom belongs to the prototype: it switches between the three versions, picks a scene, and sends a real notification.

- **A Sidebar**: runs by repo on the left, the nine stages as a strip on top.
- **B Home page**: one page sorted by what needs you; a run fills the window, its stages down the left with what came out of each.
- **C Menu bar**: a small list that also hangs in the menu bar, one window per run, the stages as one line.

`RunView.swift` is the run view picked in `../native-or-web`; the graph still comes from its `helper.mjs`.
