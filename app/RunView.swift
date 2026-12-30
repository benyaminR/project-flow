// The run view: one sentence on how the run is doing, and the flow as a graph, a row for each of its
// phases, the current one large and the others small. Any box opens a panel with what it does and what
// came out of it. Everything here is drawn from what the helper sends, laid out already; the app only
// decides which phase is large and where to scroll.
import AppKit
import SwiftUI

/** One run, ready to draw, as the helper sends it. */
struct RunView: Decodable, Equatable {
  let repo, id, sentence, detail: String; let needsYou: Bool; let nodes: [TopNode]
  /** The flow as graphs, one per phase, and the one the run is in. */
  let phases: [Phase]; let currentPhase: Int
  /** The questions the run asks you that you haven't answered yet. */
  let questions: [OpenQuestion]
  /** Why the run couldn't go on with an answer you sent. */
  let continueProblem: String?
  /** The tickets of the map the run is in, or the items of another list that grows; each is answered on its own. */
  let tickets: [Ticket]
}

/** One line of the ticket list: `ready` for you, `working`, `stuck` with an answer the run couldn't go on with, `waiting`, `gaveUp`, `stopped` or `done`. */
struct Ticket: Decodable, Equatable, Identifiable {
  let id, title, state, line, block: String; let questions: [String]
  var mark: String { ["ready": "asking", "working": "running", "stuck": "gaveUp", "waiting": "pending", "stopped": "interrupted"][state] ?? state }
}

/** A top-level node: a box of its phase. A for-each counts its items, which are boxes of their own. */
struct TopNode: Decodable, Equatable, Identifiable {
  let id, label, status: String; let description: String?; let items: Count?; let output, failure: String?; let runs: Int; let time: String; let logs: [String]
  /** For a node whose result is a test report: what the tester did, ready to draw. */
  let testReport: TestReportView?
  /** For the node that makes the changes for your gaps: your decisions, and how far each is. */
  let changes: MadeChanges?
}
struct Count: Decodable, Equatable { let done, total: Int }

struct ItemNode: Decodable, Equatable, Identifiable { let id, label, status: String; let runs: Int; let time: String; let logs: [String] }
struct GraphItem: Decodable, Equatable, Identifiable {
  let id, title, status, now: String; let x, y: Double; let nodes: [ItemNode]; let waitsFor, then: [String]
  /** The for-each it is an item of; none on the plan screen, which has no run yet. */
  let block: String?
  /** What kind of item it is, such as a planning session's, and once it is done what was decided. */
  let kind, decided: String?

  /** Its box in a phase, which edges name too: items of two lists may have the same id. */
  var key: String { block.map { "\($0)/\(id)" } ?? id }

  /** What the box says under its name: what was decided, else what kind of session it is and where it is. */
  var small: String {
    if let decided { return decided }
    let kinds = ["grilling": "Questions", "prototype": "Something to try", "research": "The AI looks this up", "task": "Something to do first"]
    return [kind.map { kinds[$0] ?? $0 }, now.isEmpty ? nil : now].compactMap { $0 }.joined(separator: " · ")
  }
}
struct GraphEdge: Decodable, Equatable { let from, to: String; let x1, y1, x2, y2: Double; let gaveUp: Bool }
struct Focus: Decodable, Equatable { let x, y, width, height: Double }
struct ItemGraph: Decodable, Equatable { let width, height: Double; let items: [GraphItem]; let edges: [GraphEdge] }

/** Where a top-level node's box is in its phase. */
struct NodePlace: Decodable, Equatable { let id: String; let x, y: Double }
/** One phase of the flow as a graph; a flow that names none is a single phase without a name. */
struct Phase: Decodable, Equatable {
  let name, status: String; let done, total: Int; let width, height: Double
  let nodes: [NodePlace]; let items: [GraphItem]; let edges: [GraphEdge]; let focus: Focus?
}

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
        // The titles of a plan's parts are long: they take the second line where nothing else is on it.
        Text(name).foregroundStyle(quiet ? .secondary : .primary).lineLimit(small.isEmpty ? 2 : 1)
        if !small.isEmpty { Text(small).font(.system(size: 12)).foregroundStyle(loud ? statusColor(status) : Color.secondary).monospacedDigit().lineLimit(1) }
      }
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
  @State private var scroll = ScrollPosition(); @State private var room = CGSize.zero; @State private var arrivedAt: Int?
  /** The phase you made large; nil for the one the run is in. */
  @State private var enlarged: Int?
  /** The node whose test report fills the screen. */
  @State private var report: String?
  /** Opened from a gap: what the tester did, at that gap's mismatch. */
  @State private var testerAt: (node: String, place: ReportPlace)?
  /** The gap to open when the gaps come back from what the tester did. */
  @State private var gapJump: Int?
  /** The questions are open by themselves when you come to a run that asks; later ones wait behind a button. */
  @State private var isAsking = false; @State private var hasOpened = false
  @State private var rounds: [String: RoundDraft] = [:]
  /** The ticket whose own questions are open. */
  @State private var askingTicket: String?
  /** You closed the ticket list; the button on the tickets ready for you brings it back. */
  @State private var isListClosed = false
  /** The Time screen is shown instead of the graph, or of what the run asks. */
  @State private var isTiming = false

  var body: some View {
    Group {
      if let r = helper.run, r.repo == repo, r.id == run {
        content(r)
          .onAppear { if !hasOpened { hasOpened = true; isAsking = !asked(r).isEmpty } }
          .onChange(of: asked(r).isEmpty) { if asked(r).isEmpty { isAsking = false } }
          // Answered, or taken up: a later round of the ticket waits for you to open it.
          .onChange(of: ticketAsks(r).isEmpty) { if ticketAsks(r).isEmpty { askingTicket = nil } }
          .onChange(of: r.currentPhase) { enlarged = nil }
      } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
    }
    .onAppear { helper.showRun(repo: repo, run: run) }
    .onDisappear { helper.hideRun(repo: repo, run: run) }
  }

  /** The questions the sheet asks together: all but those with a screen of their own, and those of a ticket. */
  private func asked(_ r: RunView) -> [OpenQuestion] {
    let own = Set(r.tickets.flatMap(\.questions))
    return r.questions.filter { !["gaps", "changes", "plan"].contains($0.kind) && !own.contains($0.id) }
  }

  /** The questions of the ticket you opened, and only those. */
  private func ticketAsks(_ r: RunView) -> [OpenQuestion] {
    let own = r.tickets.first { $0.id == askingTicket }?.questions ?? []
    return r.questions.filter { own.contains($0.id) }
  }

  private func tryAgain() { helper.continueRun(repo: repo, run: run) }

  @ViewBuilder func content(_ r: RunView) -> some View {
    let asked = asked(r), ticketAsks = ticketAsks(r), ready = r.tickets.count { $0.state == "ready" }
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top) {
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 8) {
            if r.needsYou { Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange) }
            Text(r.sentence).font(.system(size: 22, weight: .semibold))
          }
          Text(r.detail).foregroundStyle(.secondary)
          // A Continue that found a tool problem says so here; the run stays as it is.
          if status != "running", helper.continued == Picked(repo: repo, run: run), let problem = helper.toolProblem { ToolProblemView(problem: problem, isChecking: helper.isCheckingTools) { helper.checkTools() }.padding(.top, 8) }
        }
        Spacer()
        if r.continueProblem != nil { Button("Try again", systemImage: "arrow.clockwise", action: tryAgain).buttonStyle(.borderedProminent).controlSize(.large) }
        if ready > 0 {
          Button(ready == 1 ? "1 ticket is ready for you" : "\(ready) tickets are ready for you", systemImage: "questionmark.circle.fill") { picked = nil; isListClosed = false }
            .buttonStyle(.borderedProminent).tint(.orange).controlSize(.large)
        }
        if !asked.isEmpty {
          let count = asked.reduce(0) { $0 + $1.questions.count }
          Button(count == 1 ? "1 question" : "\(count) questions", systemImage: "questionmark.circle.fill") { isAsking = true }.buttonStyle(.borderedProminent).tint(.orange).controlSize(.large)
        }
      }.padding(.horizontal, 28).padding(.top, 20)
      if isTiming { TimeScreen(helper: helper, repo: repo, run: run) }
      // Gaps fill the screen, one at a time; the graph comes back once they are sent.
      else if let gaps = r.questions.first(where: { $0.kind == "gaps" }) {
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
      } else if let shown = r.nodes.first(where: { $0.id == report }), let tested = shown.testReport {
        Button("Back to the graph", systemImage: "chevron.left") { report = nil }.buttonStyle(.link).padding(.horizontal, 28).padding(.top, 12)
        TestReportScreen(report: tested).id(shown.id)
      } else { phases(r) }
    }
    // Without a least width of its own: one that is wider than the room the sidebar and the panel leave
    // has the window lay itself out over and over, until macOS ends the app.
    .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .overlay {
      if !ticketAsks.isEmpty {
        QuestionSheet(helper: helper, repo: repo, run: run, open: ticketAsks, parts: parts(of: ticketAsks, in: r), rounds: $rounds) { askingTicket = nil }.id(askingTicket)
      } else if isAsking && !asked.isEmpty { QuestionSheet(helper: helper, repo: repo, run: run, open: asked, parts: parts(of: asked, in: r), rounds: $rounds) { isAsking = false } }
    }
    // The panel of what you picked, else the ticket list while the run is in one.
    .inspector(isPresented: Binding(get: { !isTiming && (picked != nil || (!r.tickets.isEmpty && !isListClosed)) }, set: { if !$0 && !isTiming { if picked == nil { isListClosed = true } else { picked = nil } } })) {
      Group { panel(r) }.inspectorColumnWidth(min: 260, ideal: 320, max: 360)
    }
    .toolbar {
      ToolbarItem {
        Picker("Show", selection: $isTiming) { Text("Graph").tag(false); Text("Time").tag(true) }
          .pickerStyle(.segmented).help("Show the run as a graph, or how long everything took")
      }
      ToolbarItem {
        if status == "running" { Button("Stop", systemImage: "stop.fill") { helper.stopRun(repo: repo, run: run) }.help("Stop the run; Continue goes on from here") }
        else if status != "finished" { Button("Continue", systemImage: "play.fill") { helper.continueRun(repo: repo, run: run) }.help("Continue the run from where it stopped") }
      }
      ToolbarItem {
        Button("Fit", systemImage: "arrow.up.left.and.arrow.down.right") { fit(r) }.keyboardShortcut("0")
          .help("Show all of the large phase, or go back to full size (⌘0)").disabled(r.phases.isEmpty || isTiming)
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

  /** Which part of the work each question is about, by its title; a question of the whole run has none. */
  private func parts(of questions: [OpenQuestion], in r: RunView) -> [String: String] {
    let titles = Dictionary(r.phases.flatMap(\.items).map { ($0.id, $0.title) }, uniquingKeysWith: { a, _ in a })
    return Dictionary(questions.compactMap { q in titles[q.item].map { (q.id, $0) } }, uniquingKeysWith: { a, _ in a })
  }

  /** The phase shown large: the one you picked, else the one the run is in. */
  private func large(_ r: RunView) -> Int { min(enlarged ?? r.currentPhase, r.phases.count - 1) }

  /** The phases from top to bottom: the large one takes the room, and clicking a small one makes it large. */
  @ViewBuilder private func phases(_ r: RunView) -> some View {
    if r.phases.count <= 1 { if let only = r.phases.first { canvas(only, r) } }
    else {
      VStack(spacing: 8) {
        ForEach(Array(r.phases.enumerated()), id: \.offset) { k, phase in
          let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
          Group {
            if k == large(r) {
              VStack(alignment: .leading, spacing: 0) {
                PhaseTitle(phase: phase).padding(.horizontal, 16).padding(.top, 13)
                canvas(phase, r)
              }
            } else {
              Button { withAnimation(.snappy(duration: 0.25)) { enlarged = k; picked = nil; zoom = 1; arrivedAt = nil } } label: {
                HStack(spacing: 18) {
                  PhaseTitle(phase: phase).frame(width: 150, alignment: .leading)
                  MiniGraph(phase: phase, nodes: r.nodes).frame(maxWidth: .infinity, maxHeight: .infinity)
                }.padding(.horizontal, 16).padding(.vertical, 9).frame(height: 62).contentShape(shape)
              }.buttonStyle(.plain).help("Show \(phase.name) large")
            }
          }
          .background(Color(nsColor: .quaternarySystemFill), in: shape).clipShape(shape)
          .overlay { if ["asking", "gaveUp"].contains(phase.status) { shape.strokeBorder(.orange.opacity(0.6)) } }
        }
      }.padding(.horizontal, 20).padding(.vertical, 16)
    }
  }

  /** A phase at full size, scrolled to what is running; a small one stands in the middle. */
  func canvas(_ phase: Phase, _ r: RunView) -> some View {
    // Without scroll bars: in a short window each takes room from the other, so the graph is laid out over
    // and over, until macOS ends the app.
    ScrollView([.horizontal, .vertical], showsIndicators: false) {
      graph(phase, r).padding(.horizontal, 28).padding(.vertical, 22).frame(minWidth: room.width, minHeight: room.height)
    }
    .scrollPosition($scroll).scrollBounceBehavior(.basedOnSize, axes: [.horizontal, .vertical])
    .onGeometryChange(for: CGSize.self) { $0.size } action: { room = $0 }
    // Once the graph has its size, too: before that there is nowhere to scroll.
    .onScrollGeometryChange(for: [CGFloat].self) { [$0.contentSize.width, $0.contentSize.height, $0.containerSize.width] } action: { _, size in arrive(r, content: size[0]) }
    .onChange(of: phase.focus) { if arrivedAt == nil { arrive(r, content: .infinity) } }
    .gesture(MagnifyGesture().onChanged { g in let from = pinchFrom ?? zoom; pinchFrom = from; zoom = min(2, max(0.3, from * g.magnification)) }.onEnded { _ in pinchFrom = nil })
  }

  /** Where a gap's mismatch is in a test report: its node, its path and the second of its video. */
  func place(of m: GapMismatch, in r: RunView) -> (node: String, place: ReportPlace)? {
    for n in r.nodes {
      if let k = n.testReport?.paths.firstIndex(where: { $0.id == m.pathId }) { return (n.id, ReportPlace(path: k, at: m.at ?? 0)) }
    }
    return nil
  }

  /** The nodes and items of a phase as boxes where the helper placed them; picking one brings out the ways to and from it. */
  func graph(_ phase: Phase, _ r: RunView) -> some View {
    let selected: String? = switch picked { case .item(let key): key; case .node(let id): id; case nil: nil }
    return ZStack(alignment: .topLeading) {
      ForEach(["plain", "gaveUp", "selected"], id: \.self) { kind in
        Path { p in
          for e in phase.edges where (e.from == selected || e.to == selected ? "selected" : e.gaveUp ? "gaveUp" : "plain") == kind {
            let m = (e.x1 + e.x2) / 2
            p.move(to: .init(x: e.x1, y: e.y1)); p.addCurve(to: .init(x: e.x2, y: e.y2), control1: .init(x: m, y: e.y1), control2: .init(x: m, y: e.y2))
          }
        }.stroke(kind == "gaveUp" ? Color.orange : kind == "selected" ? Color.primary : Color(nsColor: .tertiaryLabelColor), lineWidth: 1.5)
      }
      ForEach(phase.nodes, id: \.id) { place in
        if let n = r.nodes.first(where: { $0.id == place.id }) {
          Button { pick(.node(n.id)) } label: { Box(name: n.label, status: n.status, small: small(n), selected: selected == n.id) }
            .buttonStyle(.plain).offset(x: place.x, y: place.y)
        }
      }
      ForEach(phase.items, id: \.key) { i in
        Button { pick(.item(i.key)) } label: { Box(name: i.title, status: i.status, small: i.small, selected: selected == i.key) }
          .buttonStyle(.plain).offset(x: i.x, y: i.y)
      }
    }
    .frame(width: phase.width, height: phase.height, alignment: .topLeading)
    .scaleEffect(zoom, anchor: .topLeading)
    .frame(width: phase.width * zoom, height: phase.height * zoom, alignment: .topLeading)
  }

  private func small(_ n: TopNode) -> String {
    switch n.status {
    case "running": n.changes.map { "\($0.done) of \($0.total) done" } ?? n.time
    case "asking": "needs your answer"
    case "gaveUp": "failed"
    case "skipped": "not needed"
    default: ""
    }
  }

  @ViewBuilder func panel(_ r: RunView) -> some View {
    switch picked {
    case .item(let key):
      if let i = r.phases.flatMap(\.items).first(where: { $0.key == key }) {
        let ticket = r.tickets.first { $0.block == i.block && $0.id == i.id }
        if ticket != nil { Button("All tickets", systemImage: "chevron.left") { picked = nil; isListClosed = false }.buttonStyle(.link).padding([.horizontal, .top], 20).frame(maxWidth: .infinity, alignment: .leading) }
        ItemPanel(item: i, about: r.nodes.first { $0.id == i.block }?.description,
                  problem: r.questions.contains { $0.item == i.id } ? nil : i.status == "asking" ? r.continueProblem : nil, tryAgain: tryAgain,
                  answer: r.questions.contains { $0.item == i.id } ? { if let ticket { askingTicket = ticket.id } else { isAsking = true } } : nil)
      }
    case .node(let id):
      if let n = r.nodes.first(where: { $0.id == id }) {
        NodePanel(node: n, answer: n.status == "asking" && !asked(r).isEmpty ? { isAsking = true } : nil, showReport: n.testReport == nil || report == id ? nil : { report = id })
      }
    case nil:
      if !r.tickets.isEmpty { TicketList(tickets: r.tickets, tryAgain: tryAgain) { t in if t.state == "ready" { askingTicket = t.id } else { pick(.item("\(t.block)/\(t.id)")) } } }
    }
  }

  func pick(_ p: PanelPick) { withAnimation(.snappy(duration: 0.2)) { picked = picked == p ? nil : p } }

  /** A phase that becomes large is centred on what is running or needs you, once. */
  func arrive(_ r: RunView, content: Double) {
    let k = large(r)
    guard arrivedAt != k, room.width > 0, r.phases.indices.contains(k), content >= r.phases[k].width * zoom + 55 else { return }
    arrivedAt = k
    DispatchQueue.main.async { center(r.phases[k]) }
  }

  func center(_ g: Phase) {
    guard let f = g.focus else { scroll.scrollTo(point: .zero); return }
    let x = (f.x + f.width / 2) * zoom + 28, y = (f.y + f.height / 2) * zoom + 22
    scroll.scrollTo(point: .init(x: max(0, min(x - room.width / 2, g.width * zoom + 56 - room.width)),
                                y: max(0, min(y - room.height / 2, g.height * zoom + 44 - room.height))))
  }

  /** Fit shows all of the large phase; pressed again, it goes back to full size, centred on what is running. */
  func fit(_ r: RunView) {
    guard r.phases.indices.contains(large(r)) else { return }
    let g = r.phases[large(r)]
    guard g.width > 0, g.height > 0 else { return }
    let all = min(1, max(0.3, min((room.width - 56) / g.width, (room.height - 44) / g.height)))
    if abs(zoom - all) < 0.001 && zoom != 1 { zoom = 1; DispatchQueue.main.async { center(g) } }
    else { withAnimation(.snappy) { zoom = all }; scroll.scrollTo(point: .zero) }
  }
}

/** A phase's name, how it is going and how much of it is done. */
struct PhaseTitle: View {
  let phase: Phase
  var body: some View {
    HStack(spacing: 8) {
      StatusMark(status: phase.status)
      Text(phase.name).fontWeight(.semibold).foregroundStyle(["pending", "skipped"].contains(phase.status) ? .secondary : .primary)
      Text("\(phase.done) of \(phase.total)").font(.callout).foregroundStyle(.secondary).monospacedDigit()
    }
  }
}

/** A phase's graph in small: its boxes without words, in the colour of how each is doing. */
struct MiniGraph: View {
  let phase: Phase; let nodes: [TopNode]
  var body: some View {
    Canvas { context, size in
      guard phase.width > 0, phase.height > 0 else { return }
      let scale = min(size.width / phase.width, size.height / phase.height, 0.42), top = (size.height - phase.height * scale) / 2
      context.translateBy(x: 0, y: top); context.scaleBy(x: scale, y: scale)
      var lines = Path()
      for e in phase.edges {
        let m = (e.x1 + e.x2) / 2
        lines.move(to: .init(x: e.x1, y: e.y1)); lines.addCurve(to: .init(x: e.x2, y: e.y2), control1: .init(x: m, y: e.y1), control2: .init(x: m, y: e.y2))
      }
      context.stroke(lines, with: .color(Color(nsColor: .tertiaryLabelColor)), lineWidth: 1 / scale)
      let status = Dictionary(nodes.map { ($0.id, $0.status) }, uniquingKeysWith: { a, _ in a })
      for (x, y, s) in phase.nodes.map({ ($0.x, $0.y, status[$0.id] ?? "pending") }) + phase.items.map({ ($0.x, $0.y, $0.status) }) {
        let box = Path(roundedRect: .init(x: x, y: y, width: 182, height: 48), cornerRadius: 12)
        context.fill(box, with: .color(Color(nsColor: .controlBackgroundColor)))
        let isQuiet = ["pending", "held", "skipped", "interrupted"].contains(s)
        if !isQuiet { context.fill(box, with: .color(statusColor(s).opacity(s == "done" ? 0.35 : 0.8))) }
        context.stroke(box, with: .color(isQuiet ? Color(nsColor: .separatorColor) : statusColor(s)), lineWidth: 1 / scale)
      }
    }.accessibilityHidden(true)
  }
}

/** Opens a log folder in Finder. */
func openLogs(_ folder: String) { NSWorkspace.shared.open(URL(filePath: folder, directoryHint: .isDirectory)) }

/** Every ticket of the map and how it is doing; one that is ready opens its own questions, any other its panel. */
struct TicketList: View {
  let tickets: [Ticket]; let tryAgain: () -> Void; let open: (Ticket) -> Void
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 4) {
        Text("Tickets").font(.title3.weight(.semibold)).padding(.bottom, 8)
        ForEach(tickets) { t in
          let isLoud = ["ready", "stuck", "gaveUp"].contains(t.state)
          VStack(alignment: .leading, spacing: 6) {
            Button { open(t) } label: {
              HStack(alignment: .top, spacing: 9) {
                StatusMark(status: t.mark)
                VStack(alignment: .leading, spacing: 1) {
                  Text(t.title).foregroundStyle(["waiting", "done"].contains(t.state) ? .secondary : .primary)
                  Text(t.line).font(.callout).foregroundStyle(isLoud ? Color.orange : Color.secondary)
                }.multilineTextAlignment(.leading)
                Spacer(minLength: 0)
              }.padding(.vertical, 7).contentShape(.rect)
            }.buttonStyle(.plain).help(t.state == "ready" ? "Answer this ticket's questions" : "Show this ticket")
            if t.state == "stuck" { Button("Try again", action: tryAgain).padding(.leading, 27) }
          }
          Divider()
        }
      }.padding(20).frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}

/** An item's nodes, how often and how long each ran, what it waits for and what comes after it. */
struct ItemPanel: View {
  let item: GraphItem; let about: String?
  /** Why the run couldn't go on with the answer it has. */
  let problem: String?; let tryAgain: () -> Void; let answer: (() -> Void)?
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        VStack(alignment: .leading, spacing: 2) {
          Text(item.title).font(.title3.weight(.semibold))
          if let decided = item.decided { Text(decided) }
          if !item.now.isEmpty { Text(item.now).foregroundStyle(["running", "gaveUp", "asking"].contains(item.status) ? statusColor(item.status) : Color.secondary) }
        }
        if let about { Text(about).foregroundStyle(.secondary) }
        if let answer { Button("Answer", action: answer).buttonStyle(.borderedProminent) }
        if let problem {
          Text("Your answer is saved. \(problem)").foregroundStyle(.orange)
          Button("Try again", action: tryAgain).buttonStyle(.borderedProminent)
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

/** A top-level node: what it does, how it went and, folded, what exactly came out of it. */
struct NodePanel: View {
  let node: TopNode; let answer, showReport: (() -> Void)?
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        Text(node.label).font(.title3.weight(.semibold))
        if let description = node.description { Text(description).foregroundStyle(.secondary) }
        HStack(spacing: 8) { StatusMark(status: node.status); Text(result) }
        if let answer { Button("Answer", action: answer).buttonStyle(.borderedProminent) }
        if let showReport { Button(node.status == "running" ? "Watch the test" : "See what was tested", action: showReport).buttonStyle(.borderedProminent) }
        if let changes = node.changes { ChangeList(changes: changes) }
        if let prose { Text(markdown(prose)) }
        if node.output?.isEmpty == false || node.failure != nil || !node.logs.isEmpty {
          DisclosureGroup("Details") {
            VStack(alignment: .leading, spacing: 10) {
              ForEach([node.failure, node.output].compactMap { $0 }.filter { !$0.isEmpty && $0 != prose }, id: \.self) { text in
                Text(text).font(.system(size: 12, design: .monospaced)).frame(maxWidth: .infinity, alignment: .leading)
                  .padding(10).background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 8))
              }
              ForEach(Array(node.logs.enumerated()), id: \.offset) { k, folder in
                Button(node.logs.count > 1 ? "Open the logs of run \(k + 1)" : "Open the logs", systemImage: "folder") { openLogs(folder) }
              }
            }.padding(.top, 6)
          }
        }
      }.padding(20).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
    }
  }

  private var result: String {
    let time = node.time.isEmpty ? "" : " \(node.status == "running" ? "for" : "in") \(node.time)"
    let runs = node.runs > 1 ? ", ran \(node.runs) times" : ""
    return switch node.status {
    case "done": "Done\(time)\(runs)"
    case "running": "Working\(time)\(runs)"
    case "asking": "Needs your answer"
    case "gaveUp": "Failed\(runs)"
    case "skipped": "Not needed in this run"
    case "interrupted": "Stopped; Continue goes on from here"
    default: "Not started yet"
    }
  }

  /** What an agent said in words; what a script printed for the next step is only in the details. */
  private var prose: String? {
    guard node.status == "done", let text = node.output?.trimmingCharacters(in: .whitespacesAndNewlines), text.count <= 1500, text.contains(" "),
          !["{", "[", "<"].contains(where: text.hasPrefix) else { return nil }
    return text
  }
}
