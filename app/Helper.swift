// The app's side of the helper: finds Node through the developer's own shell, starts the helper
// from the clone, and exchanges one JSON message per line with it over stdin and stdout.
// The app reads no run home itself; everything it shows comes from the helper.
import Foundation

/** One run in the sidebar, as the helper sends it. */
struct RunRow: Decodable, Hashable {
  let id, status: String; let reason: String?; let needsYou: Bool; let line: String
}

/** The runs of one repo; `path` is null for an older run that doesn't say which repo it is from. */
struct RepoGroup: Decodable, Identifiable {
  let path: String?; let name: String; let runs: [RunRow]
  var id: String { path ?? name }
}

private struct Message: Decodable { let type: String; let repos: [RepoGroup]?; let text: String? }

/** The environment of the developer's login, interactive shell, or why it couldn't be read. */
enum ShellEnvironment {
  static let timeout: TimeInterval = 10
  private static let begin = "__PROJECT_FLOW_ENV_BEGIN__", end = "__PROJECT_FLOW_ENV_END__"

  /// Runs the shell as a terminal would, so that its PATH and tools are the developer's own. Its rc
  /// files may print terminal codes and greetings, so only what is between the markers counts.
  static func read() async -> Result<[String: String], ShellProblem> {
    let shell = ProcessInfo.processInfo.environment["SHELL"].flatMap { $0.isEmpty ? nil : $0 } ?? "/bin/zsh"
    let process = Process(), output = Pipe()
    process.executableURL = URL(filePath: shell)
    process.arguments = ["-ilc", "printf '\\n\(begin)\\n'; /usr/bin/env -0; printf '\\n\(end)\\n'"]
    process.standardInput = FileHandle.nullDevice; process.standardOutput = output; process.standardError = FileHandle.nullDevice
    let collected = Collected()
    output.fileHandleForReading.readabilityHandler = { h in
      let d = h.availableData
      if d.isEmpty { h.readabilityHandler = nil; collected.finish() } else { collected.append(d) }
    }
    do { try process.run() } catch { return .failure(.notStarted(shell)) }
    let answered = await collected.wait(timeout: timeout)
    if !answered { process.terminate(); return .failure(.noAnswer(shell)) }
    return parse(collected.data).map { .success($0) } ?? .failure(.noAnswer(shell))
  }

  private static func parse(_ data: Data) -> [String: String]? {
    guard let text = String(data: data, encoding: .utf8),
          let a = text.range(of: "\n\(begin)\n"), let b = text.range(of: "\n\(end)\n", range: a.upperBound..<text.endIndex) else { return nil }
    var env: [String: String] = [:]
    for entry in text[a.upperBound..<b.lowerBound].split(separator: "\0") {
      guard let eq = entry.firstIndex(of: "=") else { continue }
      env[String(entry[..<eq])] = String(entry[entry.index(after: eq)...])
    }
    return env
  }

  /** The first executable called `name` on the PATH of `env`. */
  static func find(_ name: String, in env: [String: String]) -> String? {
    (env["PATH"] ?? "").split(separator: ":").map { "\($0)/\(name)" }.first { FileManager.default.isExecutableFile(atPath: $0) }
  }
}

enum ShellProblem: Error {
  case notStarted(String), noAnswer(String), noNode, noClone
  var sentence: String {
    switch self {
    case .notStarted(let shell): "Your shell \(shell) could not be started."
    case .noAnswer(let shell): "Your shell \(shell) didn't answer within 10 seconds, so project-flow can't find Node."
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
  func append(_ d: Data) { lock.withLock { buffer.append(d) } }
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

/** The helper process, alive as long as the app: closing its stdin when the app ends ends it too. */
@MainActor @Observable final class Helper {
  var repos: [RepoGroup] = []
  /** Why there is no helper: the shell or Node, in one sentence. */
  var problem: ShellProblem?
  var isStarting = true
  var isGone = false
  /** The last thing the helper refused, such as a folder that is no repo. */
  var error: String?
  @ObservationIgnored private var process: Process?
  @ObservationIgnored private var input: FileHandle?

  init() { Task { await start() } }

  func start() async {
    isStarting = true; problem = nil; isGone = false
    defer { isStarting = false }
    guard let clone = Bundle.main.url(forResource: "clone-path", withExtension: nil).flatMap({ try? String(contentsOf: $0, encoding: .utf8) })?
      .trimmingCharacters(in: .whitespacesAndNewlines), !clone.isEmpty else { problem = .noClone; return }
    let env: [String: String]
    switch await ShellEnvironment.read() {
    case .failure(let p): problem = p; return
    case .success(let e): env = e
    }
    guard let node = ShellEnvironment.find("node", in: env) else { problem = .noNode; return }
    let process = Process(), stdin = Pipe(), stdout = Pipe()
    process.executableURL = URL(filePath: node)
    process.arguments = ["--no-warnings", "\(clone)/bin/project-flow-helper.js"]
    process.environment = env
    process.currentDirectoryURL = URL(filePath: clone)
    process.standardInput = stdin; process.standardOutput = stdout; process.standardError = FileHandle.standardError
    var buffer = Data()
    stdout.fileHandleForReading.readabilityHandler = { [weak self] h in
      let d = h.availableData
      if d.isEmpty { h.readabilityHandler = nil; Task { @MainActor in self?.isGone = true }; return }
      buffer.append(d)
      while let nl = buffer.firstIndex(of: 10) {
        let line = buffer[buffer.startIndex..<nl]; buffer = Data(buffer[(nl + 1)...])
        if let m = try? JSONDecoder().decode(Message.self, from: line) { Task { @MainActor in self?.receive(m) } }
      }
    }
    do { try process.run() } catch { isGone = true; return }
    self.process = process; self.input = stdin.fileHandleForWriting
  }

  private func receive(_ m: Message) {
    if m.type == "runs", let repos = m.repos { self.repos = repos }
    if m.type == "error" { error = m.text }
  }

  func send(_ message: [String: String]) {
    guard let input, let data = try? JSONSerialization.data(withJSONObject: message) else { return }
    try? input.write(contentsOf: data + Data([10]))
  }

  func addRepo(_ folder: URL) { error = nil; send(["type": "add-repo", "path": folder.path(percentEncoded: false)]) }
}
