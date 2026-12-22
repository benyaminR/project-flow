// PROTOTYPE, throwaway. The web page of issue 47 in a window of its own instead of a browser tab.
import SwiftUI
import WebKit

@MainActor @Observable final class Server {
  let page = WebPage(); private let process = Process()
  init() {
    let output = Pipe()
    process.executableURL = URL(filePath: "/bin/zsh")
    process.arguments = ["-ilc", "exec node \"$0\" --http", Bundle.main.path(forResource: "helper", ofType: "mjs")!]
    process.standardOutput = output; process.standardError = FileHandle.nullDevice
    output.fileHandleForReading.readabilityHandler = { h in
      let d = h.availableData; if d.isEmpty { h.readabilityHandler = nil; return }
      // the user's shell may print terminal codes before the address
      guard let url = String(decoding: d, as: UTF8.self).firstMatch(of: #/http://127\.0\.0\.1:\d+/\?token=\w+/#).flatMap({ URL(string: String($0.output)) }) else { return }
      Task { @MainActor in _ = self.page.load(URLRequest(url: url)) }
    }
    try? process.run()
    NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: .main) { [process] _ in process.terminate() }
  }
}
@main struct WebWindowApp: App {
  @State private var server = Server()
  var body: some Scene {
    Window("Run view", id: "run") { WebView(server.page).navigationTitle(server.page.title.isEmpty ? "Run view" : server.page.title).frame(minWidth: 640, minHeight: 420) }.defaultSize(width: 1180, height: 760)
  }
}
