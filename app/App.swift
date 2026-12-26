// The project-flow app: the runs by repo in a sidebar, the selected run on the right. It draws what
// the helper sends and holds no rules; closing the window leaves it in the Dock.
import SwiftUI
import UserNotifications

@main struct ProjectFlowApp: App {
  @NSApplicationDelegateAdaptor private var delegate: Delegate
  var body: some Scene {
    // Wide enough for the sidebar and the panel at their widest with the run between them: with less
    // room than its columns need, the window lays itself out over and over, until macOS ends the app.
    Window("project-flow", id: "main") {
      MainView(helper: delegate.helper).frame(minWidth: 960, minHeight: 440)
        // SwiftUI does nothing when a file:// link in a text is clicked, such as a prototype's, so the app opens it itself.
        .environment(\.openURL, OpenURLAction { url in
          guard url.isFileURL else { return .systemAction }
          return NSWorkspace.shared.open(url) ? .handled : .discarded
        })
    }
  }
}

@MainActor final class Delegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  let helper = Helper()
  // The notification delegate is set before launching ends, so a click that launched the app reaches it.
  func applicationWillFinishLaunching(_ n: Notification) { UNUserNotificationCenter.current().delegate = self }
  func applicationDidFinishLaunching(_ n: Notification) {
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { false }

  /** A notification also shows while the app is in front. */
  nonisolated func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification) async -> UNNotificationPresentationOptions { [.banner, .sound] }

  /** Clicking a notification opens the app on its run, and the window again if it was closed. */
  nonisolated func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse) async {
    let info = r.notification.request.content.userInfo
    guard let run = info["run"] as? String else { return }
    let repo = info["repo"] as? String
    await MainActor.run {
      helper.opened = Opened(repo: repo, run: run)
      NSApp.activate()
      // Opening the running app again makes SwiftUI reopen its window, as a click on the Dock icon does.
      if !NSApp.windows.contains(where: { $0.isVisible && $0.canBecomeMain }) {
        NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: .init())
      }
    }
  }
}

/** A run picked in the sidebar: runs are kept apart by their repo. */
struct Picked: Hashable { let repo: String; let run: String }

struct MainView: View {
  let helper: Helper; @State private var picked: Picked?; @State private var choosing = false
  var body: some View {
    NavigationSplitView {
      List(selection: $picked) {
        ForEach(helper.repos) { repo in
          Section(repo.name) {
            if repo.runs.isEmpty { Text("No runs yet").font(.callout).foregroundStyle(.tertiary) }
            ForEach(repo.runs, id: \.id) { run in RunRowView(run: run).tag(Picked(repo: repo.id, run: run.id)) }
          }
        }
      }
      .safeAreaInset(edge: .top) {
        Button { picked = nil } label: { Label("New", systemImage: "plus").frame(maxWidth: .infinity, alignment: .leading) }
          .controlSize(.large).keyboardShortcut("n").padding(.horizontal, 12).padding(.bottom, 4)
      }
      .safeAreaInset(edge: .bottom) {
        VStack(alignment: .leading, spacing: 10) {
          if let limit = helper.usageLimit { UsageLimitView(helper: helper, limit: limit) }
          Button("Add a project…", systemImage: "folder.badge.plus") { choosing = true }.buttonStyle(.borderless)
        }.frame(maxWidth: .infinity, alignment: .leading).padding(12)
      }
      .navigationSplitViewColumnWidth(min: 220, ideal: 260, max: 280)
    } detail: {
      if let failure = helper.failure { HelperFailureView(helper: helper, failure: failure) }
      else if helper.isGone { ContentUnavailableView("The helper stopped", systemImage: "bolt.slash", description: Text("Quit and open project-flow again. Your runs go on without it.")) }
      else if let picked, let repo = helper.repos.first(where: { $0.id == picked.repo }), let run = repo.runs.first(where: { $0.id == picked.run }) {
        RunViewScreen(helper: helper, repo: repo.id, run: run.id, status: run.status).id(Picked(repo: repo.id, run: run.id)).navigationTitle(run.id).navigationSubtitle(repo.name)
      } else { StartView(helper: helper) { choosing = true }.navigationTitle("New").navigationSubtitle("") }
    }
    .fileImporter(isPresented: $choosing, allowedContentTypes: [.folder]) { if case .success(let url) = $0 { helper.addRepo(url) } }
    .onChange(of: helper.opened, initial: true) { showOpened() }
    // A click that launched the app comes before the first run list; the run is shown once the list is here.
    .onChange(of: helper.repos.map(\.id)) { showOpened() }
  }

  /** Selects the run a clicked notification or a Start asks for, once the helper has sent the runs. A run
   * just started may not be listed yet: it is selected all the same and shows once it is. */
  private func showOpened() {
    guard let opened = helper.opened, !helper.repos.isEmpty else { return }
    helper.opened = nil
    if let repo = helper.repos.first(where: { $0.path == opened.repo }) {
      picked = Picked(repo: repo.id, run: opened.run)
    }
  }
}

struct RunRowView: View {
  let run: RunRow
  var body: some View {
    HStack(spacing: 9) {
      Mark(run: run)
      VStack(alignment: .leading, spacing: 1) {
        Text(run.id).lineLimit(1)
        Text(run.line).font(.caption).foregroundStyle(run.needsYou ? .orange : .secondary).lineLimit(1)
      }
    }.padding(.vertical, 3)
  }
}

/** The usage limit, said once for every run it stopped, and the checkbox that keeps them from continuing by themselves. */
struct UsageLimitView: View {
  let helper: Helper; let limit: UsageLimit
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Label(limit.line, systemImage: "hourglass").font(.callout).foregroundStyle(.secondary)
      Toggle("Continue after the reset", isOn: Binding(get: { limit.isContinuedAfterReset }, set: { helper.setContinueAfterReset($0) }))
        .toggleStyle(.checkbox).font(.caption)
    }
  }
}

/** A run's state at a glance; only what needs you is orange. */
struct Mark: View {
  let run: RunRow; @State private var spin = false; @Environment(\.accessibilityReduceMotion) private var still
  var body: some View {
    Group {
      if run.needsYou { Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange).font(.system(size: 15)) }
      else {
        switch run.status {
        case "finished": Image(systemName: "checkmark").foregroundStyle(.green).fontWeight(.medium)
        case "running":
          Circle().trim(from: 0, to: 0.75).stroke(Color.accentColor, style: .init(lineWidth: 1.75, lineCap: .round)).padding(1.5)
            .rotationEffect(.degrees(spin ? 360 : 0))
            .animation(still ? nil : .linear(duration: 1.4).repeatForever(autoreverses: false), value: spin).onAppear { spin = true }
        default: Image(systemName: "pause.circle").foregroundStyle(.secondary).font(.system(size: 15))
        }
      }
    }.frame(width: 18, height: 18)
  }
}

/** A missing or logged-out tool in one sentence, a command to copy and "Check again". */
struct ToolProblemView: View {
  let problem: ToolProblem; let isChecking: Bool; let checkAgain: () -> Void
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(problem.sentence).fontWeight(.semibold).fixedSize(horizontal: false, vertical: true)
      if let command = problem.command { CommandToCopy(command: command) }
      Button("Check again", action: checkAgain).disabled(isChecking)
    }.padding(14).frame(maxWidth: .infinity, alignment: .leading).background(.orange.opacity(0.08), in: .rect(cornerRadius: 10))
  }
}

/** A command in monospace with a button that copies it. */
struct CommandToCopy: View {
  let command: String
  var body: some View {
    HStack {
      Text(command).font(.system(.body, design: .monospaced)).textSelection(.enabled)
      Button("Copy", systemImage: "doc.on.doc") { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(command, forType: .string) }.labelStyle(.iconOnly)
    }.padding(10).background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 8))
  }
}

/** Why the helper couldn't start in one sentence, a command to copy and "Check again". */
struct HelperFailureView: View {
  let helper: Helper; let failure: HelperFailure
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(failure.sentence).font(.system(size: 17, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
      if let command = failure.command { CommandToCopy(command: command) }
      Button("Check again") { Task { await helper.start() } }.controlSize(.large).disabled(helper.isStarting)
    }.frame(maxWidth: 520, alignment: .leading).padding(30).frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}
