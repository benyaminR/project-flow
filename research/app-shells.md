# What a native or a web-based app would cost on top of this engine

Answers issue #42. Checked **2026-12-22** against the engine at `6f92cea`, macOS 27, Electron 45.8.2, Tauri 2.13.1 and Node 22/24/26.

Labels: **[measured]** means I ran it on one Apple silicon Mac (macOS 27.0.1, Node 22.22.2) or read it from published file metadata. **[inference]** means reasoning, not a source. Nothing was installed and no app was built, so no option's window has been seen running here.

## Summary

The native-or-web choice is left to the prototypes. The facts that shape it:

- **Most of the work is the same for every option.** Each needs a Node process beside the UI, an engine process that outlives the window, a way to stop a run and answer its questions, and the developer's shell environment.
- **Strongest native option: SwiftUI with a Node helper.** It has the best Mac feel and video playback. The cost is a hand-built graph, a second language, and types kept in step across a process boundary.
- **Strongest web option: a local page served by Node, opened by a small launcher.** It is the least to build and stays in TypeScript. The cost is that it lives in a browser. The same UI can move into **Electron** later if it needs its own window.
- **Tauri** gives a small web-based app with its own window, but its size advantage mostly goes once Node is bundled, and it adds Rust.
- **Nothing rules an option out for one developer on their own Mac.** The Mac App Store is effectively ruled out for all of them.

| | SwiftUI + Node helper | Tauri 2 | Electron | Local page + launcher |
|---|---|---|---|---|
| Languages | Swift + TypeScript | Rust + TypeScript | TypeScript | TypeScript |
| Node | Bundle or find | Bundle or find | Built in (24.24.0) | Bundle or find |
| Size without Node | No official figure; small | 2.85 MB hello world | 271 MB unpacked | Launcher and page assets only |
| Size with Node 24 bundled (+185 MB) | About 185 MB + app | About 188 MB | Not needed | About 185 MB |
| Start time | No comparable figure | No comparable figure | No comparable figure | No comparable figure |
| Graph | Build it, or embed a web view | React Flow | React Flow | React Flow |
| Recordings | AVKit | WebKit | Chromium | The user's browser |
| Own window, Dock icon | Yes | Yes | Yes | Not by default |
| UI checks by an agent | Xcode tools, XCTest | WebdriverIO | Playwright (experimental) | Any browser automation |

## 1. What an app has to attach to

### What already works

- **The engine can be imported.** `startRun` and `resumeRun` are plain exported functions that take a flow, a repo, inputs and a `SessionLauncher`, plus callbacks for each event line and for the run home (`src/orchestrator.ts:26`, `:199`). `src/cli.ts` is a thin layer over them.
- **A run can be watched from outside.** The run home, `~/.project-flow/<repo>/<run-id>/`, holds:

| File | Contents | How it is written |
|---|---|---|
| `state.json` | Every node and item: status, times, output, failure | Whole file, temp file then rename (`src/store.ts:173`) |
| `events.log` | One text line per event, including each tool call | Appended (`src/store.ts:159`) |
| `run.json` | The engine's pid and its children's process groups | Temp file then rename (`src/supervisor.ts:81`) |
| `flow.yaml` | Snapshot of the flow, enough to draw the graph | At start and resume |
| `logs/<item>/<node>-<n>/` | Prompt, transcript, output, command logs | As the node runs |

- **Runs survive a crash of the engine.** A dead run is marked `stopped / crashed` and can be resumed (`src/orchestrator.ts:1136`).

### What is missing, whichever shell is chosen

1. **Nothing can answer a question.** Each session is told that nobody will answer and never to ask (`src/agent.ts:46`). A run that needs a human ends its process with `waiting / needs-you` (`src/orchestrator.ts:171`), and continuing means `resume`. The map makes asking a human a flow capability, so this is engine work.
2. **The engine should be its own process, one per run.**
   - Stopping works only by signal, and `drive` listens on the whole process (`src/orchestrator.ts:90-96`). Two runs in one process would both stop.
   - Git calls use `spawnSync`, and so does the login check, which may take up to 30 seconds (`src/git.ts:8`, `src/agent.ts:59`). A UI server in the same process would freeze during them.
   - Runs are long, so closing the window should not end them.
3. **A detached engine must not write to the app's pipe.** Node says a detached child keeps running after its parent only if its stdio isn't connected to the parent ([Node: `options.detached`](https://nodejs.org/api/child_process.html#optionsdetached)). Send its output to a file or ignore it; the run home already has the events.
4. **Watch the folder, not `state.json`.** Each rename gives the file a new inode, and `fs.watch` on a file keeps following the old one ([Node: inodes](https://nodejs.org/api/fs.html#inodes)). Polling also works: `logs --follow` polls every 200 ms.
5. **Reading runs has side effects.** `listRuns` and `resolveRun` kill the leftover processes of a crashed run and rewrite its state (`src/orchestrator.ts:1136-1166`). A UI should call this code, not reimplement it in Swift or Rust.
6. **There is no contract for another language.** `state.json` has no version field, and its types exist only in TypeScript. Drawing a flow needs `parseFlow`. A Swift UI should get ready-made JSON from the Node helper.
7. **Resume has no lock.** It checks for a live process and then starts (`src/orchestrator.ts:206`), so two quick clicks could start two engines on one run.
8. **There is no list of repos.** Runs are looked up per repo, under the repo's folder name. The app must keep its own list, and two repos with the same folder name share a runs folder.

**The common shape [inference]:** the UI talks to a small Node process (the helper or server), which starts one detached engine process per run and reads the run homes. Only the UI differs between options.

## 2. Finding Node and the command-line tools

**The problem is real for all four.** The engine starts `git` and `claude` by name, runs shell nodes and gates with `sh -c`, and passes on its whole environment (`src/supervisor.ts:101-111`). `gh` is called by flow scripts and agents rather than by the engine. A repo's gates may need any other tool, such as `npm` or `dotnet`.

- VS Code documents the same problem: started from the Dock, it lacks the shell's environment ([VS Code FAQ](https://code.visualstudio.com/docs/supporting/faq)). Tauri's `fix-path-env` crate exists for it ([README](https://github.com/tauri-apps/fix-path-env-rs)).
- With only the system path (`/usr/bin:/bin:/usr/sbin:/sbin`), `git` was found, but `node`, `gh` and `claude` were not **[measured]**.
- Claude Code's native installer puts `claude` in `~/.local/bin` ([setup docs](https://code.claude.com/docs/en/setup)), which is not on that path.

**The usual fix is to ask the login shell once.** VS Code starts a small process to read the shell's environment, with a 10-second limit by default (same FAQ). Doing this once, before starting an engine, covers `git`, `gh`, `claude` and the gates together. It took about 25 ms on the test Mac **[measured]**; a slow shell profile can take far longer. Hard-coded paths would find `claude` but not a repo's own tools.

Two things to watch:

- An `ANTHROPIC_API_KEY` in the shell is always used under `claude -p`, ahead of the subscription ([authentication docs](https://code.claude.com/docs/en/authentication)). Importing the shell's environment imports that too, as the CLI does today.
- On macOS, Claude's login is in the Keychain (same page). An app opened by the logged-in user should be able to reach it **[inference]**. Test this early.

### Bundling Node or using the installed one

| Route | Cost | Notes |
|---|---|---|
| Use the developer's Node | 0 MB | Needs 22.18 or later. Works while it's one developer; breaks if Node is missing or old. |
| Copy a Node binary into the app | About 173 MB (v22), 185 MB (v24), 210 MB (v26) unpacked | npm's published sizes for [`node-bin-darwin-arm64`](https://registry.npmjs.org/node-bin-darwin-arm64). The full downloads are 50, 53 and 58 MB compressed ([nodejs.org/dist](https://nodejs.org/dist/)). |
| Build a single executable | About the same, since it contains Node | Still "Active development" in Node 26 ([docs](https://nodejs.org/docs/latest-v26.x/api/single-executable-applications.html)). The engine must first be bundled to JavaScript. |
| Electron's built-in Node | Part of Electron | 45.8.2 has Node 24.24.0 ([release data](https://releases.electronjs.org/releases.json)). |

- **The engine can ship as `.ts` files.** Node 22.18 and later runs them directly, except under `node_modules` ([Node docs](https://nodejs.org/docs/latest-v22.x/api/typescript.html)). Copy `src/` and the one dependency, `yaml`, into the app; don't install the engine as a package.
- **Node 22 reaches end of life on 2027-04-30**, Node 24 on 2028-04-30 and Node 26 on 2029-04-30 ([release schedule](https://github.com/nodejs/Release)). Bundle 24 or 26.

## 3. The options

### SwiftUI with a Node helper

**How it fits.** A Swift app starts the Node helper and exchanges JSON with it over stdin/stdout or localhost. Apple's `Process` starts it; [`swift-subprocess`](https://github.com/swiftlang/swift-subprocess/releases) reached 1.0 in August 2026.

- **Graph: the main cost.** SwiftUI's `Canvas` draws freely, but it "doesn't offer interactivity or accessibility for individual elements" ([Apple](https://developer.apple.com/documentation/swiftui/canvas)). Clickable nodes would be ordinary views with lines drawn behind them. Layout must be written, or computed in the Node helper with dagre. I found no widely used Swift equivalent of React Flow: AudioKit's [Flow](https://github.com/AudioKit/Flow) has about 400 stars and was last pushed in April 2024.
- **Escape hatch.** SwiftUI has had a built-in `WebView` since macOS 26 ([Apple](https://developer.apple.com/documentation/webkit/webview-swift.struct)), so only the graph could be web. That brings back a web toolchain.
- **Recordings: the simplest case.** AVKit's [`VideoPlayer`](https://developer.apple.com/documentation/avkit/videoplayer) plays local files and needs no server.
- **Sandbox.** New Xcode apps get the App Sandbox by default ([Apple](https://developer.apple.com/documentation/security/protecting-user-data-with-app-sandbox)). It must be turned off, or the app can't freely reach repos, `~/.project-flow` or the developer's tools.
- **Localhost.** If the UI talks HTTP, use `localhost` and set `NSAllowsLocalNetworking`: since macOS 14, connections to bare IP addresses are blocked by default ([Apple](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking)).

### Tauri

**How it fits.** A Rust shell shows the UI in macOS's own WebKit and starts the Node part as a "sidecar".

- **Size.** Tauri says a minimal app can be under 600 KB ([docs](https://v2.tauri.app/start/)). Its own macOS benchmark shows 2.85 MB for hello world ([data](https://github.com/tauri-apps/benchmark_results/blob/gh-pages/tauri-recent-macos.json), 2026-12-22). A bundled Node then adds about 185 MB. Tauri's guide packages the Node code with `pkg` so that users don't need Node ([guide](https://v2.tauri.app/learn/sidecar-nodejs/)).
- **Toolchain.** Needs Rust as well as Xcode or its command-line tools ([prerequisites](https://v2.tauri.app/start/prerequisites/)). Simple uses need little Rust.
- **Sidecar cleanup.** An open issue reports that sidecars and their children aren't killed on exit ([#14360](https://github.com/tauri-apps/tauri/issues/14360)). A maintainer says the fix was reverted for v2 and is in the v3 alpha. We want engines to survive, but the helper needs explicit cleanup.
- **Video.** An issue about large local videos failing on macOS through its asset protocol was closed in January 2024 ([#8589](https://github.com/tauri-apps/tauri/issues/8589)). Retest, or serve recordings from the Node process.
- **Moving target.** v3 is in alpha and adds an optional bundled Chromium ([releases](https://github.com/tauri-apps/tauri/releases)). Build on v2.

### Electron

**How it fits.** One language and one download containing Chromium and Node. The main process can do the helper's job.

- **Size.** 45.8.2 for Apple silicon is a 121 MB download ([release](https://github.com/electron/electron/releases/tag/v45.8.2)) and 271 MB unpacked **[measured from the zip's index]**. Electron's docs still say zipped apps are "usually around 80 to 100 Megabytes" ([Why Electron](https://www.electronjs.org/docs/latest/why-electron)).
- **Running the engine.** Electron can act as plain Node through `ELECTRON_RUN_AS_NODE`, unless the `runAsNode` fuse is off ([fuses](https://www.electronjs.org/docs/latest/tutorial/fuses)). Its notes for v46 say type stripping is still on by default ([breaking changes](https://www.electronjs.org/docs/latest/breaking-changes)). Whether the engine runs unchanged this way is untested. `utilityProcess` children can't be given stdin ([docs](https://www.electronjs.org/docs/latest/api/utility-process)).
- **Upkeep.** Three release lines (43, 44, 45) got updates in the same week of December 2026 ([releases](https://github.com/electron/electron/releases)). Chromium security fixes arrive only by updating the app.

### Local page with a small launcher

**How it fits.** A small `.app` starts the Node server if it isn't running, then opens the page. The server reads run homes, starts engines, and pushes changes to the page.

- **Least to build.** No app framework and nothing to compile, except perhaps the launcher.
- **It is less of an app.** It is a browser tab, with no Dock icon or window of its own. Safari can add a site to the Dock as a separate web app with its own icon and notifications ([Apple](https://support.apple.com/en-us/104996)). I found no source saying whether that works for a `localhost` address, and opening it would not start the server.
- **Someone has to own the server.** Decide what starts it, what stops it, and what the page shows when it is gone.
- **Security: required work, not polish.** The server can start agents that run with `bypassPermissions` (`src/agent.ts:75`), so another website must not be able to reach it. Listen on `127.0.0.1` only, check the `Host` and `Origin` headers, and require a secret token. Vite documents this attack, DNS rebinding, against local servers ([Vite](https://vite.dev/config/server-options.html#server-allowedhosts)), and the MCP spec sets similar rules for local servers ([MCP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)). Any other option that opens a local port needs the same; stdin/stdout or built-in messaging avoids it.
- **Live updates.** Server-sent events are enough and reconnect on their own, but over HTTP/1.1 a browser allows only 6 per site across all tabs ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)). Use one connection per tab, not one per run.
- **Notifications.** They need a secure context, and `localhost` counts as one ([MDN](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts)). Don't rely on them when the tab is closed; the server would have to notify another way.

## 4. Comparison by question

### Size and start time

| Part | Size | Source |
|---|---|---|
| Electron 45.8.2, arm64 | 121 MB zip, 271 MB unpacked | GitHub release; zip index |
| Tauri hello world, macOS | 2.85 MB | Tauri benchmark data |
| Node 24.24.0 | 53 MB full download; 185 MB binary package unpacked | nodejs.org; npm |
| React Flow 13.1.0 | 1.3 MB npm package, before bundling | npm |
| dagre / ELK for layout | 40 KB / 1.46 MB bundled | [React Flow](https://reactflow.dev/learn/layouting/layouting) |

**Start time has no fair published comparison.**

- Tauri's macOS hello world averaged 1.59 s, ranging from 0.82 to 2.17 s, on a shared GitHub runner (same data file).
- The Electron figure in that repo, 0.48 s, is from September 2023 and a different benchmark set. Don't compare the two.
- Electron 45 says it improved cold starts on macOS but gives no figure ([blog](https://www.electronjs.org/blog/electron-45-0)). I found no official SwiftUI figure.
- Node itself started in 36 ms, and in 44 ms with an HTTP server listening (median of 15) **[measured]**. The Node part is not the bottleneck.

Measure start time in the prototypes, on the Mac that will run them.

### Drawing a live graph

- **Web options:** [React Flow](https://reactflow.dev) (MIT) provides nodes, edges, panning and zooming. It has no layout of its own. Its docs recommend dagre for trees, but dagre fails when a node inside a group connects to one outside. ELK handles groups and edge routing but is more complex ([comparison](https://reactflow.dev/learn/layouting/layouting)).
- **This engine's graphs are simple.** Top-level nodes run in list order, a for-each holds items, and retries point backwards. A plain column with nested items may do without a layout library **[inference]**. That narrows the web's lead over SwiftUI, so prototype the hardest real flow, with several items running and a retry.
- **Update rate is low.** Changes come from node transitions and tool calls, so any option can keep up **[inference]**.

### Playing recordings

- `simctl io recordVideo` writes a QuickTime file in **HEVC by default**; `--codec=h264` is available (its help text, Xcode 27.3). H.264 is the safer choice for web views and for putting a recording on a PR.
- Chromium decodes HEVC only where the hardware supports it ([Chrome status](https://chromestatus.com/feature/5186511939567616)).
- WebKit-based options need a server that supports byte-range requests. Apple documents this for iOS ([Apple](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariWebContent/CreatingVideoforSafarioniPhone/CreatingVideoforSafarioniPhone.html)); seeking needs it in any browser. Node's built-in server doesn't do it for you.
- I did not test a simulator `.mov` in any browser. Check this in the web prototype.

### Running unsigned on your own Mac

- **Apple silicon requires a signature, but an ad-hoc one is enough**, and Apple's build tools add it automatically ([Big Sur notes](https://developer.apple.com/documentation/macos-release-notes/macos-big-sur-11_0_1-universal-apps-release-notes)). No paid account is needed for an app built and run on the same Mac.
- **Ad-hoc signing makes macOS forget permissions.** Its identity is tied to one exact build, so permission prompts return after each rebuild ([TN3127](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)). This matters if repos are in Desktop, Documents or Downloads. Signing with an Apple-issued development certificate avoids it; Tauri's docs say a free account covers development and testing ([Tauri signing](https://v2.tauri.app/distribute/sign/macos/)).
- **Child processes may count as the app.** Electron has a `disclaim` option so that a child's permission requests aren't attributed to the parent ([docs](https://www.electronjs.org/docs/latest/api/utility-process)). Expect prompts caused by `claude` or a gate to name the app **[inference]**.
- **Notifications need signing in Electron**: unsigned apps get a `failed` event ([docs](https://www.electronjs.org/docs/latest/tutorial/notifications)). I couldn't confirm whether ad-hoc signing is enough, there or in SwiftUI.
- The local page mostly avoids all this, since it uses an installed browser and Node.

### Building it with AI agents

I found no trustworthy figures comparing agent speed on SwiftUI and web UIs. What the tools allow:

- **Local page:** an agent can open it, click, read the DOM and take screenshots with ordinary browser automation, and edits show without a native build. This is the shortest loop.
- **Electron:** Playwright can drive it, but the support is labelled experimental ([docs](https://playwright.dev/docs/api/class-electron)). Most UI work can happen in a normal browser.
- **Tauri:** WebdriverIO drives it on macOS through a server embedded in the app, and a browser mode tests the UI alone ([docs](https://v2.tauri.app/develop/tests/webdriver/)).
- **SwiftUI:** since 26.3, Xcode has offered its tools to outside agents over MCP ([release notes](https://developer.apple.com/documentation/xcode-release-notes/xcode-26_3-release-notes)). Xcode must have the project open ([setup](https://developer.apple.com/documentation/xcode/giving-external-agents-access-to-xcode)). Each change needs a build, and I couldn't confirm from Apple's docs that agents can see rendered previews.
- **Shared types:** the web options can import `RunState` and `Flow` directly. SwiftUI needs matching Swift types, a place for silent drift.

### What would block sharing it later

| | Effect |
|---|---|
| **Mac App Store** | Effectively out for every option. It requires the App Sandbox ([Apple](https://developer.apple.com/documentation/security/protecting-user-data-with-app-sandbox)), and embedded tools must inherit it, which conflicts with running a developer's own tools on any repo. |
| **Direct download** | Works for all, with a Developer ID certificate ($99 a year, [Tauri docs](https://v2.tauri.app/distribute/sign/macos/)) and notarization. Without it, each user must approve the app in Privacy & Security ([Apple](https://support.apple.com/en-us/102445)). |
| **Bundled Node** | Every executable in the app must be signed with the hardened runtime ([Apple](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)). Node declares JIT entitlements ([its list](https://github.com/nodejs/node/blob/main/tools/osx-entitlements.plist)), which re-signing must keep. That list also has `get-task-allow`, which notarization rejects, so don't copy it as is. |
| **Claude** | Each user needs their own Claude Code and login. Anthropic doesn't let other products offer Claude.ai login or route requests through users' plan credentials, but does allow users to sign in to the unmodified Claude Code themselves ([terms](https://code.claude.com/docs/en/legal-and-compliance)). Preinstalling or running it in a product brings the Commercial Terms into play. Read these again before sharing. |
| **Windows or Linux** | SwiftUI would need a new UI. The web options could move, but the engine relies on `sh` and Unix process groups. |

A local page can also be shared as an npm package, with no app signing, by anyone who already has Node.

## 5. What would rule an option out

| Finding | Rules out |
|---|---|
| It must be in the Mac App Store | All four |
| It must have its own window and Dock icon | The local page, unless wrapped |
| A 271 MB app is unacceptable | Electron, and little is saved elsewhere if Node is bundled |
| No Rust in the project | Tauri |
| No Swift in the project | SwiftUI |
| The SwiftUI graph is poor or slow to change | SwiftUI, or it embeds a web graph |
| Simulator recordings don't play in the browser, even as H.264 | The local page |

None of these has been shown to apply yet.

## 6. What to prototype

**Native: SwiftUI with a Node helper.** It is the only truly native option here. Test what is in doubt: the graph, and how quickly an agent can change it.

**Web: the local page.** Of the web options it has the fewest parts, and it tests the same thing the others would: whether a web UI feels right. If it does but a tab doesn't, the next step is a wrapper. Electron fits this engine more directly (one language, Node included). Tauri suits a case where a small download matters and Node needn't be bundled.

To make the comparison fair:

1. Give both the same Node helper and the same run homes, with made-up content.
2. Draw the same demanding flow: a for-each with several items, a retry, and a quarantined item.
3. Play the same H.264 simulator recording and seek in it.
4. Launch from Finder, not a terminal, and confirm that `claude auth status`, `gh auth status` and a repo gate all work.
5. Close the window during a run, reopen it, and confirm the run carried on.
6. Record the start time, and how long an agent takes over the same small UI change.

Steps 4 and 5 test the shared Node layer, so what they find applies whichever UI is chosen.

## Not verified

- Start time of any option, and SwiftUI app size.
- The exact environment of a Finder-launched app. The `PATH` result above simulates the system default.
- Keychain access by `claude` when started from an app.
- Playback of simulator `.mov` files in browsers, WebKit views or Electron.
- Notifications from ad-hoc-signed apps, and Safari's Add to Dock with `localhost`.
- The engine running under Electron's Node.
- Any measured difference in how fast agents build SwiftUI and web UIs.
