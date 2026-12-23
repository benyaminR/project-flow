// The run view: one sentence on how the run is doing, a strip of the flow's top-level nodes, and
// the items as a dependency graph with a panel for the one you click. Everything here is drawn
// from what the helper sends, laid out already; the app only decides where to scroll.
import AppKit
import SwiftUI

/** One run, ready to draw, as the helper sends it. */
struct RunView: Decodable, Equatable {
  let repo, id, sentence, detail: String; let needsYou: Bool; let nodes: [TopNode]; let graph: ItemGraph?
  /** The questions the run asks you that you haven't answered yet. */
  let questions: [OpenQuestion]
  /** While the AI makes the changes for your gaps: your decisions. */
  let changes: ChangesAtWork?
}

/** A top-level node: a node of the strip, and a box of the chain. A for-each counts its items. */
struct TopNode: Decodable, Equatable, Identifiable {
  let id, label, status: String; let items: Count?; let output: String?; let runs: Int; let time: String; let logs: [String]
  /** For a node whose result is a test report: what the tester did, ready to draw. */
  let testReport: TestReportView?
}
struct Count: Decodable, Equatable { let done, total: Int }

struct ItemNode: Decodable, Equatable, Identifiable { let id, label, status: String; let runs: Int; let time: String; let logs: [String] }
struct GraphItem: Decodable, Equatable, Identifiable {
  let id, title, status, now: String; let x, y: Double; let nodes: [ItemNode]; let waitsFor, then, near: [String]
  /** What kind of item it is, such as a planning session's, and once it is done what was decided. */
  let kind, decided: String?

  /** What the box says under its name: what was decided, else what kind of session it is and where it is. */
  var small: String {
    if let decided { return decided }
    let kinds = ["grilling": "Questions", "prototype": "Something to try", "research": "The AI looks this up", "task": "Something to do first"]
    return [kind.map { kinds[$0] ?? $0 }, now.isEmpty ? nil : now].compactMap { $0 }.joined(separator: " · ")
  }
}
struct GraphEdge: Decodable, Equatable { let from, to: String; let x1, y1, x2, y2: Double; let gaveUp: Bool }
struct Focus: Decodable, Equatable { let x, y, width, height: Double }
struct ItemGraph: Decodable, Equatable { let width, height: Double; let items: [GraphItem]; let edges: [GraphEdge]; let focus: Focus? }

/** Done is quiet, running is blue, and only what needs you is orange. */
func statusColor(_ status: String) -> Color { status == "running" ? .accentColor : ["gaveUp", "asking"].contains(status) ? .orange : status == "done" ? .green : .secondary }

struct StatusMark: View {
  let status: String; @State private var spin = false; @Environment(\.accessibilityReduceMotion) private var still
  var body: some View {
    Group {
      switch status {
      case "done": Image(systemName: "checkmark").foregroundStyle(.green).fontWeight(.medium)
      case "gaveUp": Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange).font(.system(size: 17))
      case "asking": Image(systemName: "questionmark.circle.fill").foregroundStyle(.orange).font(.system(size: 17))
      case "interrupted": Image(systemName: "pause.circle").foregroundStyle(.secondary).font(.system(size: 15))
      case "skipped": Image(systemName: "minus").foregroundStyle(.tertiary)
      case "running":
        Circle().trim(from: 0, to: 0.75).stroke(Color.accentColor, style: .init(lineWidth: 1.75, lineCap: .round)).padding(1.5)
          .rotationEffect(.degrees(spin ? 360 : 0))
          .animation(still ? nil : .linear(duration: 1.4).repeatForever(autoreverses: false), value: spin).onAppear { spin = true }.onDisappear { spin = false }
      default: Circle().strokeBorder(.tertiary, style: .init(lineWidth: 1.5, dash: status == "held" ? [3, 2] : [])).padding(1)
      }
    }.frame(width: 18, height: 18).accessibilityLabel(status)
  }
}

/** A named box of the graph or the chain; an item held back has a dashed outline. */
struct Box: View {
  let name, status, small: String; var width = 182.0, selected = false; @State private var hover = false
  var body: some View {
    let quiet = ["done", "pending", "held", "skipped", "interrupted"].contains(status), loud = ["running", "gaveUp", "asking"].contains(status)
    let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
    HStack(spacing: 9) {
      StatusMark(status: status)
      VStack(alignment: .leading, spacing: 1) {
        Text(name).foregroundStyle(quiet ? .secondary : .primary)
        if !small.isEmpty { Text(small).font(.system(size: 12)).foregroundStyle(loud ? statusColor(status) : Color.secondary).monospacedDigit() }
      }.lineLimit(1)
      Spacer(minLength: 0)
    }
    .font(.system(size: 13)).padding(.horizontal, 11).frame(width: width, height: 48)
    .background { shape.fill(Color(nsColor: status == "done" ? .windowBackgroundColor : .controlBackgroundColor)); if loud { shape.fill(statusColor(status).opacity(0.12)) } }
    .overlay {
      shape.strokeBorder(loud ? statusColor(status) : hover ? Color.secondary : Color(nsColor: status == "held" ? .tertiaryLabelColor : .separatorColor),
                         style: .init(lineWidth: 1, dash: status == "held" ? [4, 3] : []))
    }
    .overlay { if selected { shape.inset(by: -1.5).stroke(.primary, lineWidth: 2) } }
    .contentShape(shape).onHover { hover = $0 }
  }
}

/** What the panel shows: an item of the graph, or a top-level node. */
enum PanelPick: Hashable { case item(String), node(String) }

struct RunViewScreen: View {
  let helper: Helper; let repo: String; let run: String; let status: String
  @State private var picked: PanelPick?; @State private var zoom = 1.0; @State private var pinchFrom: Double?
  @State private var scroll = ScrollPosition(); @State private var room = CGSize.zero; @State private var arrived = false
  /** The node whose test report fills the screen, as picked on the strip; "" for none, nil for the one the tester works on. */
  @State private var report: String?
  /** Opened from a gap: what the tester did, at that gap's mismatch. */
  @State private var testerAt: (node: String, place: ReportPlace)?
  /** The gap to open when the gaps come back from what the tester did. */
  @State private var gapJump: Int?

  var body: some View {
    Group {
      if let r = helper.run, r.repo == repo, r.id == run { content(r) } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
    }
    .onAppear { helper.showRun(repo: repo, run: run) }
    .onDisappear { helper.hideRun(repo: repo, run: run) }
  }

  @ViewBuilder func content(_ r: RunView) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 8) {
          if r.needsYou { Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange) }
          Text(r.sentence).font(.system(size: 22, weight: .semibold))
        }
        Text(r.detail).foregroundStyle(.secondary)
        // A Continue that found a tool problem says so here; the run stays as it is.
        if status != "running", helper.continued == Picked(repo: repo, run: run), let problem = helper.toolProblem { ToolProblemView(problem: problem, isChecking: helper.isCheckingTools) { helper.checkTools() }.padding(.top, 8) }
      }.padding(.horizontal, 28).padding(.top, 20)
      // Gaps fill the screen, one at a time; the strip and the graph come back once they are sent.
      if let gaps = r.questions.first(where: { $0.kind == "gaps" }) {
        if let at = testerAt, let shown = r.nodes.first(where: { $0.id == at.node })?.testReport {
          Button("Back to the gaps", systemImage: "chevron.left") { testerAt = nil }.buttonStyle(.link).padding(.horizontal, 28).padding(.top, 12)
          TestReportScreen(report: shown, opensAt: at.place) { gap in gapJump = gap.index; testerAt = nil }.id("\(at.node) \(at.place.path) \(at.place.at)")
        } else {
          GapsView(helper: helper, repo: repo, run: run, open: gaps, jump: $gapJump) { m in testerAt = place(of: m, in: r) }.id(gaps.id)
        }
      } else if let approval = r.questions.first(where: { $0.kind == "changes" }) {
        MergeApprovalView(helper: helper, repo: repo, run: run, open: approval).id(approval.id)
      } else if let plan = r.questions.first(where: { $0.kind == "plan" }) {
        PlanApprovalView(helper: helper, repo: repo, run: run, open: plan).id(plan.id)
      } else if let changes = r.changes {
        ChangesAtWorkView(changes: changes)
      } else if let g = r.graph, !r.questions.isEmpty {
        // The graph, such as a map, stays in view while you answer in a panel beside it.
        HStack(spacing: 0) {
          VStack(alignment: .leading, spacing: 0) { strip(r); progress(g); canvas(r) }
          Divider()
          ScrollView {
            VStack(alignment: .leading, spacing: 12) {
              ForEach(r.questions) { q in QuestionsView(helper: helper, repo: repo, run: run, open: q).id(q.id) }
            }.padding(.horizontal, 26).padding(.vertical, 20)
          }.frame(width: 430).background(Color(nsColor: .controlBackgroundColor))
        }
      } else {
        if !r.questions.isEmpty {
          ScrollView {
            VStack(alignment: .leading, spacing: 12) {
              ForEach(r.questions) { q in QuestionsView(helper: helper, repo: repo, run: run, open: q).id(q.id) }
            }.padding(.horizontal, 28).padding(.top, 14)
          }.frame(maxHeight: 420)
        }
        strip(r)
        if let shown = reportNode(r), let tested = shown.testReport { TestReportScreen(report: tested).id(shown.id) }
        else {
          if let g = r.graph { progress(g) }
          canvas(r)
        }
      }
    }
    // Without a least width of its own: one that is wider than the room the sidebar and the panel leave
    // has the window lay itself out over and over, until macOS ends the app.
    .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .inspector(isPresented: Binding(get: { picked != nil }, set: { if !$0 { picked = nil } })) {
      Group { panel(r) }.inspectorColumnWidth(min: 260, ideal: 320, max: 360)
    }
    .toolbar {
      ToolbarItem {
        if status == "running" { Button("Stop", systemImage: "stop.fill") { helper.stopRun(repo: repo, run: run) }.help("Stop the run; Continue goes on from here") }
        else if status != "finished" { Button("Continue", systemImage: "play.fill") { helper.continueRun(repo: repo, run: run) }.help("Continue the run from where it stopped") }
      }
      ToolbarItem {
        Button("Fit", systemImage: "arrow.up.left.and.arrow.down.right") { fit(r) }.keyboardShortcut("0")
          .help("Show the whole graph, or go back to full size (⌘0)").disabled(r.graph?.items.isEmpty ?? true)
      }
    }
    .onExitCommand { picked = nil }
    .alert("The flow changed since this run started", isPresented: Binding(get: { helper.flowChanged == Picked(repo: repo, run: run) }, set: { if !$0 { helper.flowChanged = nil } })) {
      Button("Continue with the changed flow") { helper.continueRun(repo: repo, run: run, acceptFlowChanges: true) }
      Button("Cancel", role: .cancel) {}
    } message: { Text("The run goes on with the flow file as it is now.") }
    .alert("The run couldn't continue", isPresented: Binding(get: { helper.continueErrors?.run == Picked(repo: repo, run: run) }, set: { if !$0 { helper.continueErrors = nil } })) {
      Button("OK", role: .cancel) {}
    } message: { Text(helper.continueErrors?.errors.joined(separator: "\n") ?? "") }
  }

  /** The graph, or the chain of a flow without a for-each, scrolled to what is running. */
  func canvas(_ r: RunView) -> some View {
    ScrollView([.horizontal, .vertical]) {
      Group { if let g = r.graph { graph(g) } else { chain(r.nodes) } }
        .padding(.horizontal, 28).padding(.vertical, 22).frame(minWidth: room.width, minHeight: room.height, alignment: .topLeading)
    }
    .scrollPosition($scroll)
    .onGeometryChange(for: CGSize.self) { $0.size } action: { room = $0; arrive(r) }
    .onChange(of: r.graph?.focus) { arrive(r) }
    .gesture(MagnifyGesture().onChanged { g in let from = pinchFrom ?? zoom; pinchFrom = from; zoom = min(2, max(0.3, from * g.magnification)) }.onEnded { _ in pinchFrom = nil })
  }

  /** How far the items are: one segment per item, green once it is done, blue while it is at work. */
  func progress(_ g: ItemGraph) -> some View {
    HStack(spacing: 4) {
      ForEach(g.items) { i in
        Capsule().fill(i.status == "done" ? Color.green : ["running", "asking"].contains(i.status) ? Color.accentColor : Color(nsColor: .separatorColor)).frame(height: 5)
      }
    }
    .frame(maxWidth: 640).padding(.horizontal, 28).padding(.top, 14)
    .accessibilityElement().accessibilityLabel("\(g.items.filter { $0.status == "done" }.count) of \(g.items.count) done")
  }

  /** The flow's top-level nodes; clicking one that ran shows what came out of it. A long flow is wider
  than the window, so the strip scrolls by itself, and follows the node the run is at. */
  func strip(_ r: RunView) -> some View {
    let at = (r.nodes.last { ["running", "asking", "gaveUp"].contains($0.status) } ?? r.nodes.last { $0.runs > 0 })?.id
    return ScrollViewReader { reader in
      ScrollView(.horizontal) {
        HStack(spacing: 18) {
          ForEach(r.nodes) { n in
            let now = ["running", "asking", "gaveUp"].contains(n.status)
            Button { if n.testReport != nil { report = reportNode(r)?.id == n.id ? "" : n.id } else { pick(.node(n.id)) } } label: {
              HStack(spacing: 6) {
                StatusMark(status: n.status)
                Text(n.items.map { "\(n.label) \($0.done)/\($0.total)" } ?? n.label).fontWeight(now ? .semibold : .regular).foregroundStyle(now ? .primary : .secondary)
              }.fixedSize()
            }.buttonStyle(.plain).disabled(n.testReport == nil && (n.items != nil || n.runs == 0)).id(n.id)
          }
        }.font(.system(size: 13)).padding(.horizontal, 28).padding(.vertical, 8)
      }
      .scrollIndicators(.never).fixedSize(horizontal: false, vertical: true).padding(.top, 8)
      // Also once the strip and what is in it have their widths, and when those change: before that there is nowhere to scroll.
      .onScrollGeometryChange(for: [CGFloat].self) { [$0.contentSize.width, $0.containerSize.width] } action: { _, _ in follow(at, in: reader) }
      .onChange(of: at) { follow(at, in: reader) }
    }
  }

  private func follow(_ node: String?, in reader: ScrollViewProxy) {
    if let node { DispatchQueue.main.async { reader.scrollTo(node, anchor: .center) } }
  }

  /** The node whose test report fills the screen: the one picked on the strip, else the one the tester works on now. */
  func reportNode(_ r: RunView) -> TopNode? {
    if let report { return r.nodes.first { $0.id == report && $0.testReport != nil } }
    return r.nodes.first { $0.status == "running" && $0.testReport != nil }
  }

  /** Where a gap's mismatch is in a test report: its node, its path and the second of its video. */
  func place(of m: GapMismatch, in r: RunView) -> (node: String, place: ReportPlace)? {
    for n in r.nodes {
      if let k = n.testReport?.paths.firstIndex(where: { $0.id == m.pathId }) { return (n.id, ReportPlace(path: k, at: m.at ?? 0)) }
    }
    return nil
  }

  /** A flow without a for-each: its top-level nodes as a vertical chain. */
  func chain(_ nodes: [TopNode]) -> some View {
    VStack(spacing: 0) {
      ForEach(Array(nodes.enumerated()), id: \.element.id) { k, n in
        if k > 0 { Rectangle().fill(.tertiary).frame(width: 1.5, height: 20) }
        Button { pick(.node(n.id)) } label: {
          Box(name: n.label, status: n.status, small: n.status == "running" ? n.time : "", width: 220, selected: picked == .node(n.id))
        }.buttonStyle(.plain).disabled(n.runs == 0)
      }
    }
  }

  /** The items as boxes where the helper placed them; picking one fades everything not next to it. */
  func graph(_ g: ItemGraph) -> some View {
    let selected: String? = if case .item(let id) = picked { id } else { nil }
    let near = g.items.first { $0.id == selected }.map { Set($0.near) }
    return ZStack(alignment: .topLeading) {
      if g.items.isEmpty { Text("The items show here once the run has found them.").foregroundStyle(.secondary) }
      ForEach([false, true], id: \.self) { bad in
        ForEach([false, true], id: \.self) { dim in
          Path { p in
            for e in g.edges where e.gaveUp == bad && (selected != nil && e.from != selected && e.to != selected) == dim {
              let m = (e.x1 + e.x2) / 2
              p.move(to: .init(x: e.x1, y: e.y1)); p.addCurve(to: .init(x: e.x2, y: e.y2), control1: .init(x: m, y: e.y1), control2: .init(x: m, y: e.y2))
            }
          }.stroke(bad ? Color.orange : Color(nsColor: .tertiaryLabelColor), lineWidth: 1.5).opacity(dim ? 0.25 : 1)
        }
      }
      ForEach(g.items) { i in
        Button { pick(.item(i.id)) } label: { Box(name: i.title, status: i.status, small: i.small, selected: selected == i.id) }
          .buttonStyle(.plain).opacity(near.map { $0.contains(i.id) } ?? true ? 1 : 0.25).offset(x: i.x, y: i.y)
      }
    }
    .frame(width: g.width, height: g.height, alignment: .topLeading)
    .scaleEffect(zoom, anchor: .topLeading)
    .frame(width: g.width * zoom, height: g.height * zoom, alignment: .topLeading)
  }

  @ViewBuilder func panel(_ r: RunView) -> some View {
    switch picked {
    case .item(let id): if let i = r.graph?.items.first(where: { $0.id == id }) { ItemPanel(item: i) }
    case .node(let id): if let n = r.nodes.first(where: { $0.id == id }) { NodePanel(node: n) }
    case nil: EmptyView()
    }
  }

  func pick(_ p: PanelPick) { withAnimation(.snappy(duration: 0.2)) { picked = picked == p ? nil : p } }

  /** A large graph opens centred on what is running or has given up. */
  func arrive(_ r: RunView) {
    guard !arrived, room.width > 0, let g = r.graph, !g.items.isEmpty else { return }
    arrived = true
    DispatchQueue.main.async { center(g) }
  }

  func center(_ g: ItemGraph) {
    guard let f = g.focus else { scroll.scrollTo(point: .zero); return }
    let x = (f.x + f.width / 2) * zoom + 28, y = (f.y + f.height / 2) * zoom + 22
    scroll.scrollTo(point: .init(x: max(0, min(x - room.width / 2, g.width * zoom + 56 - room.width)),
                                y: max(0, min(y - room.height / 2, g.height * zoom + 44 - room.height))))
  }

  /** Fit shows all of the graph; pressed again, it goes back to full size, centred on what is running. */
  func fit(_ r: RunView) {
    guard let g = r.graph, g.width > 0, g.height > 0 else { return }
    let all = min(1, max(0.3, min((room.width - 56) / g.width, (room.height - 44) / g.height)))
    if abs(zoom - all) < 0.001 && zoom != 1 { zoom = 1; DispatchQueue.main.async { center(g) } }
    else { withAnimation(.snappy) { zoom = all }; scroll.scrollTo(point: .zero) }
  }
}

/** Opens a log folder in Finder. */
func openLogs(_ folder: String) { NSWorkspace.shared.open(URL(filePath: folder, directoryHint: .isDirectory)) }

/** An item's nodes, how often and how long each ran, what it waits for and what comes after it. */
struct ItemPanel: View {
  let item: GraphItem
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        VStack(alignment: .leading, spacing: 2) {
          Text(item.title).font(.title3.weight(.semibold))
          if let decided = item.decided { Text(decided) }
          if !item.now.isEmpty { Text(item.now).foregroundStyle(["running", "gaveUp"].contains(item.status) ? statusColor(item.status) : Color.secondary) }
        }
        VStack(spacing: 8) {
          ForEach(item.nodes) { n in
            HStack(spacing: 8) {
              StatusMark(status: n.status); Text(n.label).foregroundStyle(n.status == "pending" ? .tertiary : .primary)
              if n.runs > 0 { Text(n.runs == 1 ? "ran once" : "ran \(n.runs) times").foregroundStyle(.secondary) }
              Spacer(); Text(n.time).foregroundStyle(.secondary).monospacedDigit()
              if let last = n.logs.last { Button("Logs", systemImage: "folder") { openLogs(last) }.labelStyle(.iconOnly).buttonStyle(.borderless).help("Open this node's log files") }
            }
          }
        }
        Grid(alignment: .topLeading, horizontalSpacing: 14, verticalSpacing: 6) {
          if !item.waitsFor.isEmpty { GridRow { Text("Waits for").foregroundStyle(.secondary); Text(item.waitsFor.joined(separator: ", ")) } }
          if !item.then.isEmpty { GridRow { Text("Then").foregroundStyle(.secondary); Text(item.then.joined(separator: ", ")) } }
        }
      }.padding(20).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
    }
  }
}

/** A top-level node: what came out of it, and its log files. */
struct NodePanel: View {
  let node: TopNode
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        VStack(alignment: .leading, spacing: 2) {
          Text(node.label).font(.title3.weight(.semibold))
          Text([node.runs > 0 ? (node.runs == 1 ? "ran once" : "ran \(node.runs) times") : nil, node.time.isEmpty ? nil : node.time].compactMap { $0 }.joined(separator: " · ")).foregroundStyle(.secondary)
        }
        if let output = node.output, !output.isEmpty {
          Text(output).font(.system(size: 12, design: .monospaced)).frame(maxWidth: .infinity, alignment: .leading)
            .padding(10).background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 8))
        } else { Text("Nothing came out of it.").foregroundStyle(.secondary) }
        ForEach(Array(node.logs.enumerated()), id: \.offset) { k, folder in
          Button(node.logs.count > 1 ? "Open the logs of run \(k + 1)" : "Open the logs", systemImage: "folder") { openLogs(folder) }
        }
      }.padding(20).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
    }
  }
}
