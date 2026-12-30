// The app's side of the helper: finds Node through the developer's own shell, starts the helper
// from the clone, and exchanges one JSON message per line with it over stdin and stdout.
// The app reads no run home itself; everything it shows comes from the helper.
import AppKit
import UserNotifications

/** One run in the sidebar, as the helper sends it. */
struct RunRow: Decodable, Hashable {
  let id, status: String; let reason: String?; let needsYou: Bool; let line: String
}

/** The runs of one repo; `path` is null for an older run that doesn't say which repo it is from. */
struct RepoGroup: Decodable, Identifiable {
  let path: String?; let name: String; let runs: [RunRow]
  var id: String { path ?? name }
}

/** A default value of a flow's input: text, a number or a yes/no. */
enum InputValue: Decodable, Hashable {
  case text(String), number(Double), flag(Bool)
  init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if let b = try? c.decode(Bool.self) { self = .flag(b) } else if let n = try? c.decode(Double.self) { self = .number(n) } else { self = .text(try c.decode(String.self)) }
  }
  var shown: String {
    switch self {
    case .text(let t): t
    case .number(let n): n == n.rounded() ? String(Int(n)) : String(n)
    case .flag(let b): b ? "true" : "false"
    }
  }
}

/** One input of a flow, as a field on the start screen. */
struct FlowField: Decodable, Hashable {
  let name, type: String; let description: String?; let `default`: InputValue?
  var isFlag: Bool { type == "boolean" }
}

/** A flow the start screen offers: its inputs, or the flow errors that keep it from starting. */
struct FlowChoice: Decodable, Hashable, Identifiable { let name: String; let inputs: [FlowField]; let errors: [String]; var id: String { name } }

/** Where a new repo goes: a folder that is there already, or a new one in this folder. */
enum NewRepoPlace { case folder(String), new(parent: String) }

/** Whether a project is ready for runs: a folder without a git repo, a repo that isn't on GitHub, or ready. */
enum ProjectState: String, Decodable { case noRepo = "no-repo", noRemote = "no-remote", ready }

/** A run to show, by its repo's path (null for an older run) and its id: one a Start opened, new or
 * already there, or one a notification was clicked for. Each opening is new, also of the same run again. */
struct Opened: Equatable { let repo: String?; let run: String; let token = UUID() }

/** The usage limit, said once under the runs, and whether its runs continue by themselves after the reset. */
struct UsageLimit: Decodable, Equatable { let line: String; let isContinuedAfterReset: Bool }

/** Why new work can't start: a tool, in one sentence, and the command that fixes it. */
struct ToolProblem: Decodable, Equatable { let sentence: String; let command: String? }

/** One question of one run, as an answer names it. */
struct AnswerKey: Hashable { let repo, run, question: String }

private struct Message: Decodable {
  let type: String; let repos: [RepoGroup]?; let text: String?
  let repo: String?; let flows: [FlowChoice]?; let run: String?; let errors: [String]?; let problem: ToolProblem?
  let id: String?; let line: String?; let usageLimit: UsageLimit?; let question: String?
  let project: ProjectState?; let owners: [String]?; let projectsFolder: String?
}

/** The environment of the developer's login, interactive shell, or why it couldn't be read. */
enum ShellEnvironment {
  static let timeout: TimeInterval = 10
  private static let begin = "__PROJECT_FLOW_ENV_BEGIN__", end = "__PROJECT_FLOW_ENV_END__"

  /// Runs the shell as a terminal would, so that its PATH and tools are the developer's own. Its rc
  /// files may print terminal codes and greetings, so only what is between the markers counts.
  static func read() async -> Result<[String: String], HelperFailure> {
    let shell = ProcessInfo.processInfo.environment["SHELL"].flatMap { $0.isEmpty ? nil : $0 } ?? "/bin/zsh"
    let process = Process(), output = Pipe()
    process.executableURL = URL(filePath: shell)
    process.arguments = ["-ilc", "printf '\\n\(begin)\\n'; /usr/bin/env -0; printf '\\n\(end)\\n'"]
    process.standardInput = FileHandle.nullDevice; process.standardOutput = output; process.standardError = FileHandle.nullDevice
    let collected = Collected()
    output.fileHandleForReading.readabilityHandler = { h in
      let d = h.availableData
      // The end marker is enough: something the rc files started in the background may keep the pipe open.
      if d.isEmpty { h.readabilityHandler = nil; collected.finish() } else if collected.append(d, until: Data("\n\(end)\n".utf8)) { collected.finish() }
    }
    do { try process.run() } catch { return .failure(.notStarted(shell)) }
    let answered = await collected.wait(timeout: timeout)
    if !answered { process.terminate(); return .failure(.noAnswer(shell)) }
    return parse(collected.data).map { .success($0) } ?? .failure(.noEnvironment(shell))
  }

  private static func parse(_ data: Data) -> [String: String]? {
    guard let text = String(data: data, encoding: .utf8),
          let a = text.range(of: "\n\(begin)\n"), let b = text.range(of: "\n\(end)\n", range: a.upperBound..<text.endIndex) else { return nil }
    var env: [String: String] = [:]
    for pair in text[a.upperBound..<b.lowerBound].split(separator: "\0") {
      guard let eq = pair.firstIndex(of: "=") else { continue }
      env[String(pair[..<eq])] = String(pair[pair.index(after: eq)...])
    }
    return env
  }

  /** The first executable called `name` on the PATH of `env`. */
  static func find(_ name: String, in env: [String: String]) -> String? {
    (env["PATH"] ?? "").split(separator: ":").map { "\($0)/\(name)" }.first { FileManager.default.isExecutableFile(atPath: $0) }
  }
}

/** Why the helper couldn't be started: the shell, Node or the clone, in one sentence. */
enum HelperFailure: Error {
  case notStarted(String), noAnswer(String), noEnvironment(String), noNode, noClone
  var sentence: String {
    switch self {
    case .notStarted(let shell): "Your shell \(shell) could not be started."
    case .noAnswer(let shell): "Your shell \(shell) didn't answer within \(Int(ShellEnvironment.timeout)) seconds, so project-flow can't find Node."
    case .noEnvironment(let shell): "Your shell \(shell) ended without printing its environment, so project-flow can't find Node."
    case .noNode: "Node isn't installed in your shell. Install it, then check again."
    case .noClone: "This app doesn't know where its project-flow clone is. Install it again from the clone."
    }
  }
  var command: String? { if case .noNode = self { "brew install node" } else { nil } }
}

/** Collects a pipe's output until it closes, from any thread. */
private final class Collected: @unchecked Sendable {
  private let lock = NSLock(); private var buffer = Data(); private var done = false
  private var waiter: CheckedContinuation<Bool, Never>?
  var data: Data { lock.withLock { buffer } }
  /** Appends `d`, and says whether what was collected now holds `marker`. */
  func append(_ d: Data, until marker: Data) -> Bool { lock.withLock { buffer.append(d); return buffer.range(of: marker) != nil } }
  func finish() { resume(true) }
  func wait(timeout: TimeInterval) async -> Bool {
    await withCheckedContinuation { c in
      let isDone = lock.withLock { () -> Bool in if done { return true }; waiter = c; return false }
      if isDone { c.resume(returning: true); return }
      DispatchQueue.global().asyncAfter(deadline: .now() + timeout) { self.resume(false) }
    }
  }
  private func resume(_ answered: Bool) {
    let c = lock.withLock { () -> CheckedContinuation<Bool, Never>? in done = true; defer { waiter = nil }; return waiter }
    c?.resume(returning: answered)
  }
}

/** Splits a pipe's output into whole lines, from any thread; a line's end that hasn't come yet is kept. */
private final class Lines: @unchecked Sendable {
  private let lock = NSLock(); private var buffer = Data()
  func take(_ d: Data) -> [Data] {
    lock.withLock {
      buffer.append(d)
      var lines: [Data] = []
      while let nl = buffer.firstIndex(of: 10) { lines.append(buffer[buffer.startIndex..<nl]); buffer = Data(buffer[(nl + 1)...]) }
      return lines
    }
  }
}

/** The helper process, alive as long as the app: closing its stdin when the app ends ends it too. */
@MainActor @Observable final class Helper {
  var repos: [RepoGroup] = []
  /** The run the app shows, ready to draw; the helper sends it again whenever it changes. */
  var run: RunView?
  /** The times of the run whose Time screen is open; the helper sends them again while they grow. */
  var time: RunTime?
  /** The run whose times the app asked for, so a screen that goes away ends only its own. */
  private var timed: Picked?
  /** The run the app asked to see, so a screen that goes away clears only its own. */
  private var shown: Picked?
  /** Why there is no helper: the shell, Node or the clone, in one sentence. */
  var failure: HelperFailure?
  var isStarting = true
  var isGone = false
  /** The last thing the helper refused, such as a folder that is no repo. */
  var error: String?
  /** The flows of each repo the start screen asked about, by the repo's path. */
  var flows: [String: [FlowChoice]] = [:]
  /** Why the last Start was refused: flow errors or wrong inputs. */
  var startErrors: [String] = []
  /** Whether each of those projects is ready for runs, by its path. */
  var projects: [String: ProjectState] = [:]
  /** The project added or created last, until the start screen has picked it. */
  var added: String?
  /** Who a new repo can belong to, you first; and the folder new projects go into, once you picked it. */
  var owners: [String] = []
  var projectsFolder: String?
  var isCreating = false
  /** Why the last repo couldn't be created. */
  var createErrors: [String] = []
  /** A tool that is missing or logged out; it keeps new runs from starting, never the runs already there. */
  var toolProblem: ToolProblem?
  var isCheckingTools = false
  var isStartingRun = false
  /** The usage limit stopping runs, if one does. */
  var usageLimit: UsageLimit?
  /** A run whose flow file changed since it started, after a Continue: it goes on only once the user says so. */
  var flowChanged: Picked?
  /** The run the user last continued, so that a tool problem its Continue found is said in its view only. */
  var continued: Picked?
  /** Why the last Continue was refused, by the run it was for. */
  var continueErrors: (run: Picked, errors: [String])?
  /** Why the last answer was refused, by the question it was for. */
  var answerErrors: (question: String, errors: [String])?
  /** The answers sent that the helper hasn't confirmed yet, each with its sending, so that a late timeout ends only its own. */
  private(set) var sending: [AnswerKey: UUID] = [:]
  /** How long the helper may take to say that an answer is saved. */
  private static let answerTimeout = 15
  /** The run a Start opened or a clicked notification asks to show, until the window has shown it. */
  var opened: Opened?
  @ObservationIgnored private var process: Process?
  @ObservationIgnored private var input: FileHandle?

  init() { Task { await start() } }

  func start() async {
    isStarting = true; failure = nil; isGone = false
    defer { isStarting = false }
    guard let clone = Bundle.main.url(forResource: "clone-path", withExtension: nil).flatMap({ try? String(contentsOf: $0, encoding: .utf8) })?
      .trimmingCharacters(in: .whitespacesAndNewlines), !clone.isEmpty else { failure = .noClone; return }
    let env: [String: String]
    switch await ShellEnvironment.read() {
    case .failure(let f): failure = f; return
    case .success(let e): env = e
    }
    guard let node = ShellEnvironment.find("node", in: env) else { failure = .noNode; return }
    let process = Process(), stdin = Pipe(), stdout = Pipe()
    process.executableURL = URL(filePath: node)
    process.arguments = ["--no-warnings", "\(clone)/bin/project-flow-helper.js"]
    process.environment = env
    process.currentDirectoryURL = URL(filePath: clone)
    process.standardInput = stdin; process.standardOutput = stdout; process.standardError = FileHandle.standardError
    let lines = Lines()
    stdout.fileHandleForReading.readabilityHandler = { [weak self] h in
      let d = h.availableData
      if d.isEmpty { h.readabilityHandler = nil; Task { @MainActor in self?.end() }; return }
      for line in lines.take(d) {
        guard let m = try? JSONDecoder().decode(Message.self, from: line) else { continue }
        if m.type == "run" { if let r = try? JSONDecoder().decode(RunView.self, from: line) { Task { @MainActor in self?.run = r } } }
        else if m.type == "time" { if let t = try? JSONDecoder().decode(RunTime.self, from: line) { Task { @MainActor in self?.time = t } } }
        else { Task { @MainActor in self?.receive(m) } }
      }
    }
    do { try process.run() } catch { isGone = true; return }
    self.process = process; self.input = stdin.fileHandleForWriting
  }

  /** The helper ended: no answer that is still being sent will be confirmed. */
  private func end() {
    isGone = true; input = nil
    for key in sending.keys { refuse(key, "The helper stopped before it saved your answer. Open project-flow again and send it again.") }
  }

  private func refuse(_ key: AnswerKey, _ reason: String) { sending[key] = nil; answerErrors = (key.question, [reason]) }

  func isSending(repo: String, run: String, question: String) -> Bool { sending[AnswerKey(repo: repo, run: run, question: question)] != nil }

  private func receive(_ m: Message) {
    if m.type == "runs", let repos = m.repos {
      self.repos = repos
      usageLimit = m.usageLimit
      let count = repos.reduce(0) { $0 + $1.runs.filter(\.needsYou).count }
      NSApp.dockTile.badgeLabel = count > 0 ? String(count) : nil
    }
    if m.type == "needs-you", let id = m.id { notify(repo: m.repo, run: id, line: m.line ?? "") }
    if m.type == "error" { error = m.text }
    if m.type == "flows", let repo = m.repo, let flows = m.flows { self.flows[repo] = flows; projects[repo] = m.project }
    if m.type == "repo-added" { added = m.repo }
    if m.type == "owners" { owners = m.owners ?? []; projectsFolder = m.projectsFolder }
    if m.type == "repo-created" { isCreating = false; added = m.repo }
    if m.type == "create-refused" { isCreating = false; createErrors = m.errors ?? [] }
    if m.type == "start-refused" { startErrors = m.errors ?? []; isStartingRun = false }
    // A start that passed the tool check goes on starting; one that failed it stops here.
    if m.type == "tools" { toolProblem = m.problem; isCheckingTools = false; if m.problem != nil { isStartingRun = false } }
    if m.type == "flow-changed", let repo = m.repo, let run = m.run { flowChanged = Picked(repo: repo, run: run) }
    if m.type == "continue-refused", let repo = m.repo, let run = m.run { continueErrors = (Picked(repo: repo, run: run), m.errors ?? []) }
    if m.type == "opened", let repo = m.repo, let run = m.run { opened = Opened(repo: repo, run: run); isStartingRun = false }
    if m.type == "answer-saved" || m.type == "answer-refused", let repo = m.repo, let run = m.run, let question = m.question { sending[AnswerKey(repo: repo, run: run, question: question)] = nil }
    if m.type == "answer-refused" || m.type == "draft-refused", let question = m.question { answerErrors = (question, m.errors ?? []) }
  }

  /** The notification for something new a run needs you for; it replaces the run's last one, and clicking it opens the app on that run. */
  private func notify(repo: String?, run: String, line: String) {
    let content = UNMutableNotificationContent()
    content.title = run
    if let repo { content.subtitle = URL(filePath: repo).lastPathComponent }
    content.body = line
    content.sound = .default
    content.userInfo = ["repo": repo ?? NSNull(), "run": run]
    let key = "\(repo ?? "")\n\(run)"
    UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: key, content: content, trigger: nil))
  }

  /** Whether the message went out to the helper; what comes of it, the helper says. */
  @discardableResult func send(_ message: [String: Any]) -> Bool {
    guard let input, let data = try? JSONSerialization.data(withJSONObject: message) else { return false }
    do { try input.write(contentsOf: data + Data([10])); return true } catch { return false }
  }

  /** Asks for one run's view; the helper sends it again whenever it changes. */
  func showRun(repo: String, run: String) {
    shown = Picked(repo: repo, run: run); send(["type": "show-run", "repo": repo, "run": run])
  }

  /** Stops the view of this run, unless another run was asked for since. */
  func hideRun(repo: String, run: String) {
    guard shown == Picked(repo: repo, run: run) else { return }
    shown = nil; self.run = nil; send(["type": "show-run"])
  }

  /** Asks for one run's times; the helper sends them again whenever they change. */
  func showTime(repo: String, run: String) {
    timed = Picked(repo: repo, run: run); send(["type": "show-time", "repo": repo, "run": run])
  }

  /** Stops the times of this run, unless another run's were asked for since. */
  func hideTime(repo: String, run: String) {
    guard timed == Picked(repo: repo, run: run) else { return }
    timed = nil; time = nil; send(["type": "show-time"])
  }

  func addRepo(_ folder: URL) { error = nil; send(["type": "add-repo", "path": folder.path(percentEncoded: false)]) }
  func listFlows(_ repo: String) { send(["type": "list-flows", "repo": repo]) }
  func listOwners() { send(["type": "list-owners"]) }
  /** Makes the GitHub repo of a folder, or of a new project in the folder projects go into; the helper adds it. */
  func createRepo(_ place: NewRepoPlace, name: String, owner: String, isPrivate: Bool) {
    createErrors = []; isCreating = true
    var message: [String: Any] = ["type": "create-repo", "name": name, "owner": owner, "isPrivate": isPrivate]
    switch place {
    case .folder(let path): message["path"] = path
    case .new(let parent): message["parent"] = parent
    }
    send(message)
  }
  func checkTools() { isCheckingTools = true; send(["type": "check-tools"]) }
  func stopRun(repo: String, run: String) { send(["type": "stop", "repo": repo, "run": run]) }
  /** Continues a run as `resume` does; the helper reads the shell again and checks the tools first. */
  func continueRun(repo: String, run: String, acceptFlowChanges: Bool = false) {
    continueErrors = nil; flowChanged = nil; continued = Picked(repo: repo, run: run)
    send(["type": "continue", "repo": repo, "run": run, "acceptFlowChanges": acceptFlowChanges])
  }
  /** Sends the answers to one open question; the helper saves them in the run home, where the run picks them up, and says so. */
  /** Until then the answer is `sending`; one that can't be sent, or isn't confirmed in time, is refused here. */
  /** `decided`: the small things an agent decided by itself, kept or changed; `attachments`: files the helper copies into the run home. */
  /** `decisions`: at the merge approval, every gap's decision with one decided or changed there, null for one without. */
  /** `testPaths`: at the plan approval, the test paths as they were changed, added or removed there. */
  /** `changed`: earlier answers of the planning, or small things decided there, changed in a round or at the plan approval. */
  func answer(repo: String, run: String, question: String, answers: [Any], comment: String?, decided: [String]? = nil, attachments: [String] = [], decisions: [Any]? = nil, testPaths: [[String: Any]]? = nil, changed: [[String: Any]] = []) {
    answerErrors = nil
    var message: [String: Any] = ["type": "answer", "repo": repo, "run": run, "question": question, "answers": answers]
    if let comment { message["comment"] = comment }
    if let decisions { message["decisions"] = decisions }
    if let testPaths { message["test_paths"] = testPaths }
    if let decided { message["decided"] = decided }
    if !attachments.isEmpty { message["attachments"] = attachments }
    if !changed.isEmpty { message["changed"] = changed }
    let key = AnswerKey(repo: repo, run: run, question: question), token = UUID()
    guard send(message) else { refuse(key, "Your answer couldn't be sent: the helper isn't running. Open project-flow again."); return }
    sending[key] = token
    Task {
      try? await Task.sleep(for: .seconds(Self.answerTimeout))
      if sending[key] == token { refuse(key, "The helper didn't say within \(Self.answerTimeout) seconds that your answer is saved. Send it again.") }
    }
  }
  /** Keeps half-made answers in the run home, so that they survive quitting the app; nothing is sent on to the run. */
  func draft(repo: String, run: String, question: String, draft: [Any]) {
    send(["type": "draft", "repo": repo, "run": run, "question": question, "draft": draft])
  }
  func setContinueAfterReset(_ isOn: Bool) { send(["type": "set-continue-after-reset", "isOn": isOn]) }
  /** Starts a flow with the fields as they are; the helper checks them, the tools and the shell first. */
  func startRun(repo: String, flow: String, inputs: [String: Any]) {
    startErrors = []; isStartingRun = true
    send(["type": "start", "repo": repo, "flow": flow, "inputs": inputs])
  }
}
