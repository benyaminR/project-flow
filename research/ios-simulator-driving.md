# How an AI can drive and record an iOS simulator without Maestro

Answers issue #40. Checked **2026-12-22** on a Mac with **Xcode 27.3 (27C47)** and Claude Code **2.1.310**.

How to read the claims:

- **[ran]**: I ran a read-only command on this Mac and saw it.
- **[source]**: I read it in the tool's source, release files or binary.
- **[docs]**: its own docs, release notes or issue tracker say so. I did not try it.
- **[third party]**: someone other than the tool's owner says so.

Nothing was installed and no simulator was touched. **No tool below has been seen tapping an app here.**

## Recommendation

**Use [`agent-device`](https://github.com/callstack/agent-device) (Callstack, MIT) as a command-line tool, called through the session's Bash tool.** Pin an exact version. Keep `simctl` for what it does well: creating, booting and erasing simulators, and installing apps.

1. **It fits how we spawn sessions.** It is a plain CLI, so `--strict-mcp-config` with no servers can stay as it is in `src/agent.ts`.
2. **It is the only option examined where one CLI covers the whole loop we need**: open, read the screen as text, tap, type, scroll, screenshot, and record in separate start and stop commands.
3. **It is made for Expo / React Native as well as native apps**, and [Expo documents it](https://docs.expo.dev/agents/agent-device/).
4. **It handles parallel worktrees**: sessions are scoped to the git worktree, and a simulator claimed by one is refused to another.

**Fallback: Apple's own Xcode 27 MCP server plus `simctl io recordVideo`.** It is first-party, but it needs an MCP config, a permission grant, an Xcode project it can open, and separate recording. Its headless mode was introduced as a preview.

The main risk is churn: `agent-device` ships several releases a week and has open iOS bugs that affect React Native. See [What a trial must prove](#what-a-trial-must-prove).

## What changed in Xcode 27

Advice written for Xcode 26 is often wrong now.

- **Simulator.app is gone; Device Hub replaces it.** `DeviceHub.app` is inside this Xcode and there is no `Developer/Applications` folder [ran]. Tools that looked for Simulator.app or for SimulatorKit at its old path broke and needed fixes ([Argent #406](https://github.com/software-mansion/argent/issues/406), [MobileBuildMCP #453](https://github.com/getsentry/MobileBuildMCP/issues/453)) [docs].
- **Touch input changed**, and several tools reported taps as successful when nothing happened ([AXe #71](https://github.com/cameroncooke/AXe/issues/71), fixed in 2.0.0) [docs]. A tester must check the screen after every action, not trust an exit code.
- **Agents in Xcode can now "boot simulators, install and launch apps, synthesize touch events, and capture screenshots"** ([Xcode 27 release notes](https://developer.apple.com/documentation/xcode-release-notes/xcode-27-release-notes)) [docs].
- The [27.3 notes](https://developer.apple.com/documentation/xcode-release-notes/xcode-27_3-release-notes) mention nothing that obviously breaks these tools [docs]. That is not proof: I found no tool that states it was tested on 27.3.

This Mac has only the **iOS 26.4 and 26.5** simulator runtimes, not 27.x [ran]. So a trial here tests Xcode 27.3 with an iOS 26 simulator. Many of the reported bugs are specific to iOS 27, and would need that runtime.

## Limits set by how project-flow starts sessions

From `src/agent.ts` and `src/supervisor.ts` [source]:

| Fact | Consequence |
| - | - |
| `claude -p`, `bypassPermissions`, Bash available | Any CLI works with no change |
| `--strict-mcp-config`, no `--mcp-config` | An MCP option needs `--mcp-config <json>` for that node. The two flags work together: only the servers passed are loaded, and `-p` waits up to 30 s (`MCP_TIMEOUT`) for them ([CLI reference](https://code.claude.com/docs/en/cli-reference)) [docs] |
| `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` | Claude cannot use Bash's background option for a recorder or Metro. Recording needs start and stop commands that return, or the orchestrator must own it |
| Children are stopped with TERM, then KILL after 5 s | `simctl` documents **SIGINT** as the way to finalize a video [ran: `simctl help io`]. If the orchestrator runs the recorder itself, the supervisor needs a SIGINT stop |
| Only recorded process groups are killed | A tool's own detached daemon can outlive the run, so cleanup must be explicit |

Two Claude features do **not** help:

- **Claude desktop's simulator pane** belongs to the desktop app; the docs send CLI users to computer use instead ([docs](https://code.claude.com/docs/en/desktop-ios-simulator)) [docs].
- **Computer use** "isn't available in non-interactive mode with the `-p` flag" ([docs](https://code.claude.com/docs/en/computer-use)) [docs].

## Comparison

| Option | Tap, type, scroll | How the AI sees | Recording | Several simulators | Setup | Plain `claude -p` |
| - | - | - | - | - | - | - |
| **`simctl`** (Apple) | **No** | Screenshot only | `recordVideo`, H.264 or HEVC | Yes, by UDID | None | Yes, by Bash |
| **`agent-device`** 0.22.8 | Yes | Compact accessibility text with refs, plus screenshots | `record start` / `stop`, optional touch marks | Claims and per-worktree sessions | npm, Node 22.12+; builds an XCTest runner on first use | **Yes, by Bash**; MCP optional |
| **Xcode 27 MCP server** (Apple) | Yes | Screenshot and UI hierarchy files after each action | **No tool for it**; add `simctl` | Sessions per device; a device in use is refused | Comes with Xcode; needs a permission grant | Yes, with `--mcp-config` |
| **AXe** 2.3.0 | Yes | JSON tree, or compact refs with `--agent` | `record-video`, runs until Ctrl+C | Every command needs a UDID | Homebrew; GPL-3.0 | Yes, by Bash |
| **MobileBuildMCP** 2.7.1 (was XcodeBuildMCP) | Yes, through a bundled AXe | `snapshot_ui`, screenshots | `record_sim_video`, start and stop | Session defaults | npm or Homebrew | Yes, CLI or MCP |
| **`idb`** 1.8.0 (Meta) | Yes | JSON tree, screenshots | `idb video`, runs until stopped | One companion per target | Homebrew tap, Python client and companion | Yes, by Bash |
| **ios-simulator-mcp** 2.2.1 | Yes, through `idb` | Tree and screenshots | Yes, but stop uses `killall` | **Unsafe**, see below | `idb` first, then npm | With `--mcp-config` |
| **mobile-mcp** 1.0.23 | Yes, with an agent installed on the simulator | Tree, falls back to screenshots | Start and stop tools | By device | npm; telemetry on by default | With `--mcp-config` |
| **Argent** 0.39.0 (Software Mansion) | Yes | Tree and React components | Not checked in detail | Fixes for shared Macs landed recently | npm; **closed-source binaries**; telemetry on by default | CLI or MCP |
| **Appium / WebDriverAgent** | Yes | XML tree, screenshots | Not checked | Yes, one runner each | Heaviest: server, driver, runner build | Needs glue code |
| **Own XCUITest runner** | Yes | Whatever we build | We build it | We build it | We would maintain it | Yes, `xcodebuild` |

## The options

### `simctl`: necessary, not sufficient

`simctl help` on Xcode 27.3 lists boot, clone, create, erase, install, launch, `openurl`, `privacy`, `status_bar`, `io screenshot` and `io recordVideo`. **There is no tap, type, swipe or accessibility-tree command** [ran].

- It prints `Recording started` once the first frame is processed, and finalizes the file on SIGINT [ran: help text].
- The default codec is **HEVC** [ran: help text]. GitHub [recommends H.264](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/attaching-files) for videos on PRs, so pass `--codec=h264` when calling it directly.
- With several simulators booted, `booted` picks one of them [ran: help text]. Always pass a UDID.
- `agent-device` reports that `simctl pbcopy` silently writes nothing on Xcode 27 ([known limitations](https://agent-device.dev/docs/known-limitations)) [docs].

### `agent-device`: recommended

How it works, all [docs] unless marked:

- **Seeing.** `snapshot -i` prints lines such as `@e2 [button] "Get Started"`; `press @e2 --settle` acts and prints what changed. When the accessibility tree is too sparse, it takes a screenshot and returns the path ([snapshots](https://agent-device.dev/docs/snapshots)). Claude can open image paths with its Read tool.
- **Mechanism.** A local accessibility bridge reads the simulator and an XCTest runner performs the actions ([README](https://github.com/callstack/agent-device#how-it-works)). It is XCUITest underneath, without us writing one.
- **Recording.** `record start x.mp4` returns, and `record stop` finishes the file. On a simulator it wraps `simctl io recordVideo` [source: `simctl-facade.ts`] and can draw touch marks on the video ([commands](https://agent-device.dev/docs/commands#media-and-logs)). The wrapper passes no `--codec`, so the raw file should be HEVC [source]; check the final file.
- **Parallel runs.** Sessions are scoped to the git worktree. A second workspace gets `DEVICE_IN_USE`. `simctl` and `expo run:ios` ignore those claims, so reserve the simulator before using them ([sessions](https://agent-device.dev/docs/sessions)).
- **React Native.** It can point each simulator at its own Metro port, dismiss the red error overlay and reload JavaScript. No library goes into the app.
- **Cleanup.** `close` shuts down a simulator only if that session booted it. A per-user daemon keeps running after commands finish; stop it with `agent-device daemon stop`.
- **Network.** The device side listens on localhost only. The CLI may check npm for updates; `AGENT_DEVICE_NO_UPDATE_NOTIFIER=1` turns that off ([security](https://agent-device.dev/docs/security-trust)). I found no usage telemetry in its docs, but did not audit the source.

**On Xcode 27.3.** The project publishes a ready-made simulator runner, used only if the Xcode and SDK builds match exactly ([commands](https://agent-device.dev/docs/commands#prepare-apple-runner)). The one for 0.22.8 is for **Xcode 27.1 / iOS SDK 27.1** [source: [release manifest](https://github.com/callstack/agent-device/releases/tag/v0.22.8)]. So 27.3 has to build it locally on first use. `agent-device prepare ios-runner --build-only` does that ahead of a run. Whether it builds on 27.3 is unproven.

**Open bugs that matter to us** [docs]:

- [#5707](https://github.com/callstack/agent-device/issues/5707) and [#5533](https://github.com/callstack/agent-device/issues/5533): some React Native buttons are refused as "covered" by their own child or parent. The first was seen on an iOS 26.5 simulator, the runtime this Mac has. Tapping by coordinates may get around it; the trial should check.
- [#5114](https://github.com/callstack/agent-device/issues/5114): typing stops after one character on iPadOS 27.2, also in a React Native field. Reported on 0.21.41.
- [#5487](https://github.com/callstack/agent-device/issues/5487): the snapshot can be empty with a hidden web view and an empty overlay.
- [#5504](https://github.com/callstack/agent-device/issues/5504): filling a field failed while Device Hub or the Claude desktop simulator pane was attached. Fixed in 0.22.6, and a reason not to use an older version.

Its quick start installs a `nightly` tag. Do not do that: pin a stable version.

### Apple's Xcode MCP server: the fallback

`xcrun mcpbridge` is a stdio MCP bridge, and `xcrun mcp-server` manages a headless Xcode service [ran: help text].

- **Tools.** The device-interaction plug-in in Xcode 27.3 registers `DeviceInteractionStartSession`, `StartWorkspaceSession`, `InstallAndRun`, `Synthesize`, `EndSession` and `ListRunningApplications` [source]. A [published 27.3 headless tool list](https://github.com/artemnovichkov/xcode-tools-docs/blob/HEAD/tools-headless-27.3.json) has 51 tools including the first five. `Synthesize` taps, swipes, types or presses buttons, then returns paths to a screenshot, a hierarchy and logs [third party].
- **No recording tool** in that list. Run `simctl io recordVideo` beside it.
- **Headless.** Xcode 27 beta 5 introduced "a preview of a new MCP server experience that runs without requiring an open Xcode workspace", turned on with `sudo xcrun mcp-server enable` ([release notes](https://developer.apple.com/documentation/xcode-release-notes/xcode-27-release-notes)) [docs]. Apple's [setup page](https://developer.apple.com/documentation/xcode/giving-external-agents-access-to-xcode) still says to open the project in Xcode first [docs].
- **It works with Claude Code** with Xcode closed, in [one developer's write-up](https://artemnovichkov.com/blog/headless-xcode-from-prompt-to-simulator-with-mcp). That was not a `claude -p` run [third party].
- **Permissions are the catch.** Agents and folders must be approved, and approving from the terminal needs `sudo` [ran: help text]. An unanswered dialog would stall an unattended run. `allow-folder` could approve the worktree parent once. Avoid `--unsafe-always-allow-all-agents`: Apple advises against it for a Mac someone uses.
- **Expo.** Building through it needs an `.xcodeproj` or `.xcworkspace`, so `expo prebuild` first. A session without a workspace can drive a simulator but cannot install the app; `simctl install` can.

Revisit this choice when Apple drops the preview label or adds recording.

### AXe and MobileBuildMCP

**AXe** is the closest rival. It has a checked agent mode and supports Xcode 27, but its README names 27 **beta 3** as the validated build ([README](https://github.com/cameroncooke/AXe)) [docs]. Two reasons it is second:

- `record-video` runs until Ctrl+C, which fits our sessions badly.
- [#100](https://github.com/cameroncooke/AXe/issues/100) is an open report of scroll gestures failing on Xcode 27.2 with iOS 27.0.

It is GPL-3.0 since after 2.0.4. Its README says testing an app with it does not affect that app's licence; bundling it with project-flow would bring GPL duties.

**MobileBuildMCP** is XcodeBuildMCP renamed in 2.7.1. Its strength is building native Xcode projects. UI control comes from a bundled AXe that is pinned at **1.8.0**, in 2.7.1 and on main [source: `.axe-version`], older than the rewrite that fixed lost taps on Xcode 27. Reports of iOS 27 taps that "succeed" and do nothing ([#569](https://github.com/getsentry/MobileBuildMCP/issues/569), [#570](https://github.com/getsentry/MobileBuildMCP/issues/570)) were closed for inactivity, with no fix stated in the closing comment [docs]. It sends crash telemetry to Sentry unless turned off.

### `idb` and servers built on it

`idb` is active again: 1.8.0 came out on 2026-11-30, and CI builds on Xcode 27 [source: commit log]. It can do everything needed, but gives raw parts: verbose JSON, matching by label or coordinates, and no compact refs. It relies on Apple's private frameworks ([README](https://github.com/facebook/idb)) [docs].

**ios-simulator-mcp** adds MCP on top. Its [`stop_recording` uses `killall`](https://github.com/joshuayoes/ios-simulator-mcp#stop_recording) [docs], so stopping one recording could stop those of other runs. That rules it out for parallel work.

**mobile-mcp** is popular and cross-platform, but MCP-only, needs an agent installed on the simulator, and reports usage unless `MOBILEMCP_DISABLE_TELEMETRY=1` is set ([README](https://github.com/mobile-next/mobile-mcp)) [docs]. **Argent** is also [documented by Expo](https://docs.expo.dev/agents/argent/); its parts that touch the simulator are [proprietary binaries](https://github.com/software-mansion/argent#license) [docs].

### XCUITest-based drivers

XCUITest is Apple's supported way to drive an app. Raw XCUITest is a poor fit for an AI deciding step by step: tests are compiled, so each change means a rebuild. The fix is a long-lived runner that takes commands, which is what WebDriverAgent and `agent-device` are. **Appium** is mature but adds a server and a protocol meant for scripted suites. Writing our own would mean maintaining what `agent-device` already maintains.

## How it would fit project-flow

A sketch for the tester's spec, not a decision:

1. **Orchestrator, before the session:** pick or clone a simulator for the item, start Metro on a free port (Expo), build and install the app.
2. **Session:** gets the simulator's UDID, the approved path, the designs and the output folder. It runs `agent-device` through Bash: `open`, `record start`, walk the path, `screenshot` at each step, `record stop`, `close`.
3. **Orchestrator, after, even on failure or timeout:** `agent-device close`, stop Metro, stop the daemon if it is ours, remove the clone.

- For Expo, `expo run:ios --device <udid> --no-bundler` builds and installs without holding a dev server open ([Expo CLI](https://docs.expo.dev/more/expo-cli/)) [docs]. A Release build removes Metro, the dev menu and error overlays from the recording, but takes a full rebuild per change.
- `AgentRequest.env` can already carry `AGENT_DEVICE_STATE_DIR`, which would give each run its own daemon and make cleanup safe.
- Give each item its own simulator. Two copies of one app cannot run on one simulator.
- Label buttons in the app (`accessibilityLabel`, `testID`). All tree-based tools get more reliable with it.

## What a trial must prove

Use a simulator made for the trial, on Xcode 27.3, started by project-flow's exact `claude -p` flags. In order; stop at the first failure and try the fallback.

1. **The runner builds** on Xcode 27.3 and runs on an iOS 26.5 simulator, then on iOS 27.x once installed.
2. **The daemon works from `claude -p`**: it starts, survives between Bash calls, does not hang the session's exit, and can be cleaned up after a TERM or KILL.
3. **A real Expo screen can be walked**: tap a `Pressable`, type a whole word, scroll a list, go through a sheet or modal. Compare each step with a screenshot to catch false successes.
4. **The recording is usable**: it plays, covers the whole path, has a codec GitHub plays, and survives a session that dies mid-recording.
5. **Two at once**: two worktrees, two simulators, two Metro ports, two recordings. No crossed taps or videos, and acceptable load.
6. **It works while someone watches** in Device Hub.
7. **Repeatability**: the same path ten times, counting tool failures apart from app failures. No source here publishes a success rate.
8. **A native SwiftUI app** passes steps 3 and 4.

If 1 to 3 fail, run the same steps with Apple's MCP server. First find out whether one approval really covers all later `claude -p` sessions and new worktrees.

## Not verified

- Any tool's behaviour on Xcode 27.3, its speed, token use or success rate.
- That Apple's tools answer a `claude -p` session here. Listing them would have started the headless service, so I read the plug-in instead.
- Whether `agent-device` sends any telemetry. Only its docs were checked.
- Recording in Argent and Appium, and mobile-mcp's behaviour on Xcode 27.
