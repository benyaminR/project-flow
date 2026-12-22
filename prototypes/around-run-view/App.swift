// PROTOTYPE, throwaway. "What does the app look like around the run view?" (issue 59).
// Three apps around the same run view, switched in the bar at the bottom. They disagree on where home is,
// how you move between runs, and how the nine stages sit around the graph:
//   A Sidebar:      runs by repo on the left, stages as a strip on top
//   B Home page:    one page sorted by what needs you, a run fills the window, stages as a story on the left
//   C Menu bar:     home is a small list that also hangs in the menu bar, one window per run, stages as one line
import SwiftUI
import UserNotifications

// ---------- fake world ----------
let STAGES = ["Start", "Planning", "Design", "Spec", "Build", "Review and test", "Gaps", "Changes", "Merge"]
let LATER = ["", "Questions until nothing is open.", "Pick how the screens look.", "You approve the plan here, and that starts the build.", "The issues are built, side by side.",
  "The AI reviews everything and walks through the app. It only reports.", "You decide on each thing it found.", "The AI makes the changes you approved.", "You merge the pull request."]
struct Run: Identifiable, Hashable {
  let id: Int; var name, repo: String; var stage: Int?      // no stage: a flow of the developer's own
  var status: String                                        // needs, working, limit, finished
  var line: String; var scene: Int?; var past: [String] = []
  var mark: String { ["needs": "asking", "working": "running", "limit": "paused", "finished": "done"][status]! }
  var place: String { stage.map { STAGES[$0] } ?? "Own flow" }
}
let PAST = ["“Friends plan a potluck together”", "14 answers in 5 sessions", "Picked “By dish”", "17 issues, 3 paths to test", "17 of 17 built", "3 of 3 paths work", "4 found: 3 to fix, 1 left as it is", "3 changes made"]
let POTLUCK = Run(id: 1, name: "Potluck", repo: "supper-club", stage: 4, status: "working", line: "3 items in progress, nothing needs you", scene: 1, past: Array(PAST.prefix(4)))
let DAY = [
  Run(id: 2, name: "Shopping list for two", repo: "supper-club", stage: 1, status: "needs", line: "3 questions about sharing", past: ["“Two people shop from one list”"]),
  Run(id: 3, name: "Dark mode", repo: "field-notes", stage: 8, status: "needs", line: "Ready to merge", past: ["Issue “Dark mode”", "Skipped, there was a spec", "Picked “Warm dark”", "4 issues, 2 paths to test", "4 of 4 built", "2 of 2 paths work", "2 found: both fixed", "2 changes made"]),
  POTLUCK,
  Run(id: 4, name: "Idea to spec", repo: "field-notes", stage: nil, status: "working", line: "Research", scene: 6),
  Run(id: 5, name: "Profile pages", repo: "supper-club", stage: 8, status: "finished", line: "Merged yesterday", past: PAST),
  Run(id: 6, name: "Faster search", repo: "field-notes", stage: 8, status: "finished", line: "Merged on Friday", past: PAST)]
let SCENES = ["A normal day", "Nothing needs you", "Usage limit", "First time open"], VARIANTS = ["A  Sidebar", "B  Home page", "C  Menu bar"]

@MainActor @Observable final class World {
  static let it = World()
  var variant = UserDefaults.standard.integer(forKey: "variant"); var scene = 0; var runs = DAY; var repos = ["supper-club", "field-notes"]
  var open: Int?; var toOpen: Int?; var limit = false; var auto = true; var note = ""; @ObservationIgnored var nextID = 10
  @ObservationIgnored private var helpers: [Int: Helper] = [:]
  init() { let d = UserDefaults.standard; if let o = d.object(forKey: "open") as? String { open = Int(o) }; set(scene: d.integer(forKey: "scene"), keep: true) }
  var needs: [Run] { runs.filter { $0.status == "needs" } }
  var busy: [Run] { runs.filter { $0.status == "working" || $0.status == "limit" } }
  var old: [Run] { runs.filter { $0.status == "finished" } }
  var sum: String { needs.isEmpty ? (limit ? "Paused until 15:20" : busy.isEmpty ? "Nothing is running" : "Nothing needs you") : needs.count == 1 ? "1 run needs you" : "\(needs.count) runs need you" }
  func set(scene n: Int, keep: Bool = false) {
    scene = n; limit = n == 2; runs = n == 3 ? [] : DAY; repos = n == 3 ? [] : ["supper-club", "field-notes"]; if !keep { open = nil }; note = ""
    if n == 1 { runs = DAY.map { var r = $0; if r.id == 2 { r.status = "working"; r.line = "Working your answers in" }; if r.id == 3 { r.status = "finished"; r.line = "Merged just now" }; return r } }
    if limit { runs = runs.map { var r = $0; if r.status == "working" { r.status = "limit"; r.line = "Paused until 15:20" }; return r } }
    badge()
  }
  func helper(_ scene: Int) -> Helper { if let h = helpers[scene] { return h }; let h = Helper(); h.send(["scene": scene]); helpers[scene] = h; return h }
  func badge() { DispatchQueue.main.async { NSApp?.dockTile.badgeLabel = self.needs.isEmpty ? nil : "\(self.needs.count)" } }
  func change(_ id: Int, _ f: (inout Run) -> Void) { guard let k = runs.firstIndex(where: { $0.id == id }) else { return }; withAnimation(.snappy) { f(&runs[k]) }; badge() }
  func done(_ r: Run) { // the user acted on what the run needed
    change(r.id) { x in
      if x.stage == 8 { x.status = "finished"; x.line = "Merged just now"; x.past.append("Merged") }
      else { x.status = limit ? "limit" : "working"; x.line = limit ? "Paused until 15:20" : "Working your answers in" } }
  }
  func start(_ text: String, repo: String, own: Bool) {
    let r = Run(id: nextID, name: own ? "Idea to spec" : text.count > 34 ? text.prefix(32) + "…" : text, repo: repo, stage: own ? nil : 1, status: limit ? "limit" : "working", line: limit ? "Starts at 15:20" : own ? "Reading the repo" : "Reading the repo, questions come next", scene: own ? 6 : nil, past: ["“\(text)”"])
    nextID += 1; withAnimation(.snappy) { runs.insert(r, at: 0); show(r.id) }
  }
  func show(_ id: Int) { if variant == 2 { toOpen = id } else { withAnimation(.snappy(duration: 0.2)) { open = id } } }
  func somethingHappens() {
    let c = UNUserNotificationCenter.current(); note = "Asking for permission…"
    c.requestAuthorization(options: [.alert, .sound, .badge]) { ok, err in Task { @MainActor in
      self.note = ok ? "In 5 seconds. Switch to another app now." : "Notifications are off for this app (System Settings)."
      try? await Task.sleep(for: .seconds(5)); self.note = ""
      if self.runs.contains(where: { $0.id == 1 }) == false { self.runs.append(POTLUCK) }
      self.change(1) { $0.status = "needs"; $0.line = "“Push notifications” gave up"; $0.scene = 3 }
      let n = UNMutableNotificationContent(); n.title = "Potluck needs you"; n.body = "“Push notifications” gave up after 3 tries. Everything else is done."; n.sound = .default; n.userInfo = ["run": 1]
      try? await c.add(UNNotificationRequest(identifier: UUID().uuidString, content: n, trigger: nil))
    } }
  }
}

final class Delegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  func applicationDidFinishLaunching(_ n: Notification) { UNUserNotificationCenter.current().delegate = self; Task { @MainActor in World.it.badge() }
    if let to = UserDefaults.standard.string(forKey: "shot") { Task { @MainActor in // for checking it without a screen recording permission
      try? await Task.sleep(for: .seconds(4)); if let r = UserDefaults.standard.string(forKey: "window") { World.it.toOpen = Int(r); try? await Task.sleep(for: .seconds(4)) }
      for (k, win) in NSApp.windows.enumerated() where win.isVisible && win.frame.width > 300 { if let v = win.contentView?.superview, let b = v.bitmapImageRepForCachingDisplay(in: v.bounds) { v.cacheDisplay(in: v.bounds, to: b); try? b.representation(using: .png, properties: [:])?.write(to: URL(filePath: "\(to)-\(k).png")) } }
      exit(0)
    } } }
  func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { false }
  func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse) async {
    let id = r.notification.request.content.userInfo["run"] as? Int ?? 1
    await MainActor.run { NSApp.activate(); World.it.show(id) }
  }
}

// ---------- shared pieces ----------
struct Dot: View { let r: Run; var body: some View { if r.status == "limit" { Image(systemName: "pause.circle").foregroundStyle(.secondary).font(.system(size: 15)).frame(width: 18, height: 18) } else { Mark(status: r.mark) } } }

struct Starter: View { // "start something": one field that takes an idea, a link or a file
  let w: World; var big = true; @State private var text = ""; @State private var repo = ""; @State private var own = false; @State private var picking = false; @State private var file: String?; @State private var forFile = false
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if big { Text(w.repos.isEmpty ? "What do you want to build first?" : "What do you want to build?").font(.system(size: 26, weight: .semibold)) }
      TextField(own ? "What should the spec be about?" : "An idea, or a link to an issue or a map", text: $text, axis: .vertical).textFieldStyle(.plain).font(.system(size: 15)).lineLimit(big ? 3...8 : 1...6)
        .padding(12).background(Color(nsColor: .controlBackgroundColor), in: .rect(cornerRadius: 10)).overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(.separator) }
      if let file { Label(file, systemImage: "doc").font(.callout).foregroundStyle(.secondary) }
      HStack(spacing: 10) {
        if w.repos.isEmpty { Button("Choose a repo…", systemImage: "folder") { forFile = false; picking = true } }
        else { Menu { ForEach(w.repos, id: \.self) { r in Button(r) { repo = r } }; Divider(); Button("Another folder…") { forFile = false; picking = true } } label: { Label(now, systemImage: "folder") }.fixedSize() }
        Menu { Button("Guided: idea to merged PR") { own = false }; Section("From this repo") { Button("idea-to-spec") { own = true } } } label: { Text(own ? "idea-to-spec" : "Guided") }.fixedSize().help("Which flow runs").disabled(w.repos.isEmpty)
        Button("Attach", systemImage: "paperclip") { forFile = true; picking = true }.labelStyle(.iconOnly).help("Attach a file or a design")
        Spacer()
        Button("Start") { w.start(text.isEmpty ? file ?? "" : text, repo: now, own: own); text = ""; file = nil }.buttonStyle(.borderedProminent).disabled((text.isEmpty && file == nil) || w.repos.isEmpty).keyboardShortcut(.return)
      }.controlSize(big ? .large : .regular)
    }
    .fileImporter(isPresented: $picking, allowedContentTypes: forFile ? [.item] : [.folder]) { if case .success(let u) = $0 { if forFile { file = u.lastPathComponent } else { if !w.repos.contains(u.lastPathComponent) { w.repos.append(u.lastPathComponent) }; repo = u.lastPathComponent } } }
  }
  var now: String { w.repos.contains(repo) ? repo : w.repos.first ?? "" }
}

struct LimitNote: View { // one limit stops every run, so it is said once
  @Bindable var w: World; var short = false
  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: "pause.circle").font(.system(size: 17)).foregroundStyle(.secondary)
      VStack(alignment: .leading, spacing: 4) {
        Text("Claude usage limit reached").fontWeight(.medium)
        Text(w.auto ? "Everything continues by itself at 15:20.\(short ? "" : " Nothing is lost, and you can still answer and merge.")" : "Resets at 15:20. Then you continue each run yourself.").foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        Toggle("Continue by itself", isOn: $w.auto).toggleStyle(.checkbox).font(.callout)
      }
      if !short { Spacer(minLength: 0) }
    }.font(.system(size: 13)).padding(12).background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 10))
  }
}

struct GraphPane: View { // the picked run view, without the window around it
  let w: World; let run: Run; @State private var selected: Int?; @State private var zoom = 1.0; @State private var room = CGSize.zero; @State private var place = ScrollPosition(); @State private var shown = -1
  var body: some View {
    let h = w.helper(run.scene ?? 4)
    if h.gone { ContentUnavailableView("The helper is not running", systemImage: "bolt.slash") }
    else if let raw = h.s, raw.scene == run.scene ?? 4 {
      let s = run.status == "limit" ? paused(raw) : raw, item = s.items.first { $0.id == selected }
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .top) {
          VStack(alignment: .leading, spacing: 3) { Text(s.say).font(.system(size: 22, weight: .semibold)); Text(s.sub).foregroundStyle(.secondary) }
          Spacer()
          if let b = s.button { Button(b) { withAnimation(.snappy(duration: 0.2)) { selected = s.buttonItem } }.buttonStyle(.borderedProminent).tint(.orange).controlSize(.large) }
          if !s.items.isEmpty { Button("Fit", systemImage: "arrow.up.left.and.arrow.down.right") { zoom = zoom != 1 ? 1 : min(1, (room.width - 56) / s.w, (room.height - 44) / s.h) }.labelStyle(.iconOnly).controlSize(.large).help("Fit the graph, or go back to full size") }
        }.padding(.horizontal, 28).padding(.top, 20)
        HStack(spacing: 0) {
          ScrollView([.horizontal, .vertical]) { Graph(s: s, selected: $selected, zoom: zoom).padding(.horizontal, 28).padding(.vertical, 22).frame(minWidth: room.width, minHeight: room.height, alignment: .topLeading) }
            .scrollPosition($place).onGeometryChange(for: CGSize.self) { $0.size } action: { room = $0; if shown != s.scene { shown = s.scene; DispatchQueue.main.async { centre(s) } } }
          if let item { Divider(); Detail(i: item, waiting: s.state == "waiting").frame(width: 290).overlay(alignment: .topTrailing) { Button("Close", systemImage: "xmark") { selected = nil }.labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary).padding(16) } }
        }
      }.onAppear { h.send(["playing": run.status == "working"]) }.onChange(of: run.status) { h.send(["playing": run.status == "working"]) }
      .onExitCommand { selected = nil }
    } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
  }
  func paused(_ x: Snapshot) -> Snapshot {
    var s = x; s.say = "Paused by your usage limit"; s.sub = w.auto ? "Continues by itself at 15:20, from where it was." : "Resets at 15:20."; s.button = nil
    s.items = s.items.map { var i = $0; if i.status == "running" { i.status = "paused"; i.small = "paused at " + (i.small.components(separatedBy: " · ").first ?? ""); i.text = i.small }; return i }
    s.chain = s.chain.map { var n = $0; if n.status == "running" { n.status = "paused" }; return n }
    return s
  }
  func centre(_ s: Snapshot) {
    let r = s.items.filter { ["running", "gaveup"].contains($0.status) || $0.status == "paused" }; guard !r.isEmpty else { return }
    let x = (r.map(\.x).min()! + r.map(\.x).max()!) / 2 + 119, y = (r.map(\.y).min()! + r.map(\.y).max()!) / 2 + 46
    place.scrollTo(point: .init(x: max(0, min(x - room.width / 2, s.w + 56 - room.width)), y: max(0, min(y - room.height / 2, s.h + 44 - room.height))))
  }
}

struct StagePane: View { // what one stage shows; only Build is the graph
  let w: World; let run: Run; let look: Int?; @State private var pick = 0
  var body: some View {
    let now = run.stage ?? 4, at = look ?? now
    if run.stage == nil || (at == 4 && now >= 4) { GraphPane(w: w, run: run.stage == nil || now == 4 ? run : finishedBuild).id("\(run.id)-\(run.scene ?? 0)-\(now)") }
    else {
      ScrollView { VStack(alignment: .leading, spacing: 14) {
        if at < now || run.status == "finished" {
          head(at == 8 ? "Merged" : STAGES[at] + ": done", run.past.indices.contains(at) ? run.past[at] : "")
          placeholder(["What you typed or attached", "The map with every answer, which you can still change", "The design you picked", "The plan you approved", "", "The report, with a video of each path", "Each thing it found and what you decided", "What was changed", "The merged pull request"][at])
        } else if at > now { head(STAGES[at], LATER[at]); Text("Not there yet. Now: \(STAGES[now]).").foregroundStyle(.secondary) }
        else if run.status == "limit" { head("Paused by your usage limit", w.auto ? "Continues by itself at 15:20, from where it was." : "Resets at 15:20.") }
        else if run.status == "working" { HStack(spacing: 10) { ProgressView().controlSize(.small); head(run.line, "Nothing needs you. You can close this.") } }
        else if at == 1 {
          head("3 questions about sharing", "Your answers decide what gets built.")
          Text("Who can change the list?").font(.title3.weight(.semibold)).padding(.top, 8)
          Picker("", selection: $pick) { Text("Everyone on it (recommended)").tag(0); Text("Only the one who made it").tag(1) }.pickerStyle(.radioGroup).labelsHidden()
          placeholder("Here is the map with the questions beside it, as picked before. This stands in for it.")
          Button("Send answers") { w.done(run) }.buttonStyle(.borderedProminent).controlSize(.large)
        } else if at == 8 {
          head("Ready to merge", "Everything you approved is built, and both paths work.")
          placeholder("The short summary of the pull request")
          HStack { Button("Merge") { w.done(run) }.buttonStyle(.borderedProminent).controlSize(.large); Button("Open on GitHub") {}.controlSize(.large) }
        }
      }.padding(28).frame(maxWidth: 680, alignment: .leading) }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }
  var finishedBuild: Run { var r = run; r.scene = 4; r.status = "finished"; return r }
  func head(_ a: String, _ b: String) -> some View { VStack(alignment: .leading, spacing: 3) { Text(a).font(.system(size: 22, weight: .semibold)); Text(b).foregroundStyle(.secondary) } }
  func placeholder(_ t: String) -> some View { Text(t).font(.callout).foregroundStyle(.secondary).padding(14).frame(maxWidth: .infinity, minHeight: 70, alignment: .leading).overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(.tertiary, style: .init(lineWidth: 1, dash: [4, 4])) } }
}
func stageMark(_ r: Run, _ k: Int) -> String { let n = r.stage ?? 0; return r.status == "finished" || k < n ? "done" : k == n ? (r.status == "limit" ? "held" : r.mark) : "pending" }

// ---------- A: sidebar ----------
struct VariantA: View {
  @Bindable var w: World; @State private var look: Int?
  var body: some View {
    NavigationSplitView {
      List(selection: $w.open) {
        ForEach(w.repos, id: \.self) { repo in Section(repo) { ForEach(w.runs.filter { $0.repo == repo }) { r in
          HStack(spacing: 9) { Dot(r: r); VStack(alignment: .leading, spacing: 1) { Text(r.name).lineLimit(1); Text(r.status == "finished" ? r.line : "\(r.place) · \(r.line)").font(.caption).foregroundStyle(r.status == "needs" ? .orange : .secondary).lineLimit(1) } }.padding(.vertical, 3).tag(r.id)
        } } }
      }
      .safeAreaInset(edge: .top) { Button { w.open = nil } label: { Label("New", systemImage: "plus").frame(maxWidth: .infinity, alignment: .leading) }.controlSize(.large).keyboardShortcut("n").padding(.horizontal, 12).padding(.bottom, 4) }
      .contentMargins(.bottom, w.limit ? 170 : 0, for: .scrollContent)
      .overlay(alignment: .bottom) { if w.limit { LimitNote(w: w, short: true).background(.background, in: .rect(cornerRadius: 10)).padding(10).padding(.bottom, 48) } }
      .navigationSplitViewColumnWidth(min: 220, ideal: 260)
    } detail: {
      if let r = w.runs.first(where: { $0.id == w.open }) {
        VStack(spacing: 0) {
          if r.stage != nil {
            ScrollView(.horizontal, showsIndicators: false) { HStack(spacing: 4) { ForEach(STAGES.indices, id: \.self) { k in
              let on = (look ?? r.stage) == k
              Button { look = k == r.stage ? nil : k } label: { HStack(spacing: 5) { Mark(status: stageMark(r, k)).scaleEffect(0.8); Text(STAGES[k]).foregroundStyle(k > r.stage! ? .tertiary : on ? .primary : .secondary).fontWeight(on ? .semibold : .regular) }.fixedSize().padding(.horizontal, 7).padding(.vertical, 5).background(on ? AnyShapeStyle(.quaternary) : AnyShapeStyle(.clear), in: .rect(cornerRadius: 7)).contentShape(.rect) }.buttonStyle(.plain)
            } }.font(.system(size: 13)).padding(.horizontal, 20).padding(.vertical, 8) }
            Divider()
          }
          StagePane(w: w, run: r, look: look)
        }.navigationTitle(r.name).navigationSubtitle(r.repo).onChange(of: r.id) { look = nil }.onChange(of: r.stage) { look = nil }
      } else { Starter(w: w).frame(maxWidth: 580).padding(30).frame(maxWidth: .infinity, maxHeight: .infinity).navigationTitle("New").navigationSubtitle("") }
    }
  }
}

// ---------- B: home page ----------
struct VariantB: View {
  @Bindable var w: World; @State private var look: Int?
  var body: some View {
    Group {
      if let r = w.runs.first(where: { $0.id == w.open }) { page(r) } else { home.navigationTitle("Home").navigationSubtitle("") }
    }.toolbar { if w.open != nil {
      ToolbarItem(placement: .navigation) { Button("Home", systemImage: "chevron.left") { withAnimation(.snappy(duration: 0.2)) { w.open = nil } }.keyboardShortcut("[").help("Home (⌘[)") }
      ToolbarItem { if let n = w.needs.first(where: { $0.id != w.open }) { Button { w.show(n.id) } label: { Text("Next: \(n.name)").foregroundStyle(.orange) }.help("The next run that needs you") } }
    } }
  }
  var home: some View {
    ScrollView { VStack(alignment: .leading, spacing: 30) {
      if w.runs.isEmpty { Starter(w: w).padding(.top, 90) }
      else {
        Text(w.sum).font(.system(size: 28, weight: .semibold))
        if w.limit { LimitNote(w: w).padding(.top, -12) }
        if !w.needs.isEmpty { VStack(spacing: 10) { ForEach(w.needs) { r in
          HStack(spacing: 14) { VStack(alignment: .leading, spacing: 3) { Text(r.line).font(.system(size: 17, weight: .semibold)); Text("\(r.name), in \(r.repo)").foregroundStyle(.secondary) }; Spacer(); Button(r.stage == 8 ? "Look and merge" : r.stage == 1 ? "Answer" : "See the problem") { w.show(r.id) }.buttonStyle(.borderedProminent).tint(.orange).controlSize(.large) }
            .padding(16).background(.orange.opacity(0.1), in: .rect(cornerRadius: 12))
        } } }
        Starter(w: w, big: false)
        if !w.busy.isEmpty { section(w.limit ? "Paused" : "Working", w.busy) }
        if !w.old.isEmpty { section("Finished", w.old) }
      }
    }.frame(maxWidth: 680).padding(.horizontal, 30).padding(.vertical, 36).frame(maxWidth: .infinity) }
  }
  func section(_ t: String, _ l: [Run]) -> some View {
    VStack(alignment: .leading, spacing: 0) { Text(t).font(.headline).padding(.bottom, 6); ForEach(l) { r in
      Button { w.show(r.id) } label: { HStack(spacing: 12) { Dot(r: r); VStack(alignment: .leading, spacing: 1) { Text(r.name); Text("\(r.repo) · \(r.line)").font(.callout).foregroundStyle(.secondary) }; Spacer(); if r.status != "finished" { Text(r.place).foregroundStyle(.secondary); if r.stage != nil { Steps(r: r).frame(width: 110) } } }.padding(.vertical, 9).contentShape(.rect) }.buttonStyle(.plain); Divider()
    } }
  }
  func page(_ r: Run) -> some View {
    HStack(spacing: 0) {
      if r.stage != nil {
        ScrollView { VStack(alignment: .leading, spacing: 2) { ForEach(STAGES.indices, id: \.self) { k in
          let on = (look ?? r.stage) == k, past = k < r.stage! || r.status == "finished"
          Button { look = k == r.stage ? nil : k } label: { HStack(alignment: .top, spacing: 9) { Mark(status: stageMark(r, k)); VStack(alignment: .leading, spacing: 1) { Text(STAGES[k]).fontWeight(on ? .semibold : .regular).foregroundStyle(past || on ? .primary : .tertiary); if past, r.past.indices.contains(k) { Text(r.past[k]).font(.caption).foregroundStyle(.secondary) } else if k == r.stage { Text(r.line).font(.caption).foregroundStyle(r.status == "needs" ? .orange : .secondary) } }; Spacer(minLength: 0) }.padding(8).background(on ? AnyShapeStyle(.quaternary) : AnyShapeStyle(.clear), in: .rect(cornerRadius: 8)).contentShape(.rect) }.buttonStyle(.plain)
        } }.padding(12) }.frame(width: 230)
        Divider()
      }
      StagePane(w: w, run: r, look: look)
    }.navigationTitle(r.name).navigationSubtitle(r.repo).onChange(of: r.id) { look = nil }.onChange(of: r.stage) { look = nil }
  }
}
struct Steps: View { let r: Run; var body: some View { HStack(spacing: 3) { ForEach(STAGES.indices, id: \.self) { k in let m = stageMark(r, k); Capsule().fill(m == "done" ? Color.green.opacity(0.6) : m == "pending" ? Color.secondary.opacity(0.2) : m == "held" ? .secondary : hue(m)).frame(height: 4) } } } }

// ---------- C: menu bar, one window per run ----------
struct SmallHome: View {
  let w: World; @State private var starting = false; @Environment(\.openWindow) var openWindow
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if w.runs.isEmpty { Starter(w: w) }
      else {
        HStack { Text(w.sum).font(.headline); Spacer(); Button("New", systemImage: "plus") { withAnimation(.snappy) { starting.toggle() } }.labelStyle(.iconOnly).help("Start something") }
        if starting { Starter(w: w, big: false) }
        if w.limit { LimitNote(w: w, short: true).frame(maxWidth: .infinity, alignment: .leading) }
        VStack(spacing: 0) { ForEach(w.needs + w.busy + w.old) { r in
          Button { go(r.id) } label: { HStack(spacing: 10) { Dot(r: r); VStack(alignment: .leading, spacing: 1) { Text(r.name).lineLimit(1); Text(r.line).font(.caption).foregroundStyle(r.status == "needs" ? .orange : .secondary).lineLimit(1) }; Spacer(); Text(r.repo).font(.caption).foregroundStyle(.tertiary) }.padding(.vertical, 7).contentShape(.rect) }.buttonStyle(.plain)
        } }
      }
    }.padding(16).onChange(of: w.toOpen) { if let t = w.toOpen { w.toOpen = nil; starting = false; go(t) } }
  }
  func go(_ id: Int) { openWindow(id: "run", value: id); NSApp.activate() }
}
struct RunWindow: View {
  let w: World; let id: Int?; @State private var look: Int?; @State private var list = false
  var body: some View {
    if let r = w.runs.first(where: { $0.id == id }) {
      VStack(alignment: .leading, spacing: 0) {
        if let n = r.stage {
          Button { list.toggle() } label: { HStack(spacing: 10) { Text("\(STAGES[look ?? n]), \((look ?? n) + 1) of 9").fontWeight(.medium); Steps(r: r).frame(width: 180); Image(systemName: "chevron.down").font(.caption).foregroundStyle(.secondary) }.contentShape(.rect) }.buttonStyle(.plain).padding(.horizontal, 28).padding(.top, 14)
            .popover(isPresented: $list, arrowEdge: .bottom) { VStack(alignment: .leading, spacing: 0) { ForEach(STAGES.indices, id: \.self) { k in Button { look = k == n ? nil : k; list = false } label: { HStack { Mark(status: stageMark(r, k)); Text(STAGES[k]).foregroundStyle(k > n ? .secondary : .primary); Spacer(); Text(k < n && r.past.indices.contains(k) ? r.past[k] : "").foregroundStyle(.secondary) }.padding(.vertical, 5).contentShape(.rect) }.buttonStyle(.plain) } }.padding(14).frame(width: 400) }
        }
        StagePane(w: w, run: r, look: look)
      }.navigationTitle(r.name).navigationSubtitle(r.repo).onChange(of: r.stage) { look = nil }
    } else { ContentUnavailableView("This run is not in this scene", systemImage: "questionmark") }
  }
}

// ---------- the prototype's own bar ----------
struct Bar: View {
  @Bindable var w: World
  var body: some View {
    HStack(spacing: 10) {
      Button("Previous", systemImage: "chevron.left") { w.variant = (w.variant + 2) % 3 }.keyboardShortcut(.leftArrow, modifiers: [.command, .option])
      Text(VARIANTS[w.variant]).bold().frame(width: 92)
      Button("Next", systemImage: "chevron.right") { w.variant = (w.variant + 1) % 3 }.keyboardShortcut(.rightArrow, modifiers: [.command, .option])
      Picker("Scene", selection: Binding(get: { w.scene }, set: { w.set(scene: $0) })) { ForEach(SCENES.indices, id: \.self) { Text(SCENES[$0]).tag($0) } }.labelsHidden().fixedSize()
      Button("Send a notification") { w.somethingHappens() }.labelStyle(.titleOnly)
      if !w.note.isEmpty { Text(w.note).lineLimit(1) }
    }.labelStyle(.iconOnly).controlSize(.small).font(.caption).foregroundStyle(.white).padding(.horizontal, 12).padding(.vertical, 7).background(.black, in: .capsule).environment(\.colorScheme, .dark).padding(8)
  }
}
struct Root: View {
  let w = World.it
  var body: some View {
    Group { switch w.variant { case 0: VariantA(w: w); case 1: VariantB(w: w)
      default: ScrollView { SmallHome(w: w).frame(maxWidth: 440).frame(maxWidth: .infinity) }.navigationTitle("Runs").navigationSubtitle("") } }.frame(maxWidth: .infinity, maxHeight: .infinity)
    .safeAreaInset(edge: .bottom, spacing: 0) { Bar(w: w).frame(maxWidth: .infinity).background(Color(nsColor: .windowBackgroundColor)) }
    .background(Color(nsColor: .windowBackgroundColor))
  }
}
@main struct Prototype: App {
  @NSApplicationDelegateAdaptor(Delegate.self) var delegate; let w = World.it
  var body: some Scene {
    Window("Around the run view", id: "home") { Root().frame(minWidth: 560, minHeight: 440) }.defaultSize(width: 1200, height: 780)
    WindowGroup("Run", id: "run", for: Int.self) { $id in RunWindow(w: w, id: id).frame(minWidth: 560, minHeight: 400) }.defaultSize(width: 980, height: 660).restorationBehavior(.disabled).defaultLaunchBehavior(.suppressed)
    MenuBarExtra(isInserted: .init(get: { w.variant == 2 }, set: { _ in })) { SmallHome(w: w).frame(width: 360) } label: {
      Image(systemName: w.limit ? "pause.circle" : w.needs.isEmpty ? "circle.dotted" : "exclamationmark.circle.fill"); if !w.needs.isEmpty { Text("\(w.needs.count)") }
    }.menuBarExtraStyle(.window)
  }
}
