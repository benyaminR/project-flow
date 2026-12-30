// The Time screen of a run: how long it took in all, then a list from its phases down to the timed steps of
// each node; clicking a line shows what is in it. Every number comes from the helper in words; the app only
// keeps which lines are open.
import SwiftUI

/** The times of one run, ready to draw, as the helper sends them. */
struct RunTime: Decodable, Equatable {
  let repo, id: String; let isLive: Bool
  /** Its work time, and beside it how long it waited for you, was not running, and took from start to end. */
  let work, waiting, off, total: String
  let highlights: [TimeHighlight]
  /** The same time with the nodes of a phase first, or its items; null for a run without items. */
  let byNode: [TimeLine]; let byItem: [TimeLine]?
}

/** The slowest node, item or step, or all of the testing; clicking it opens the lines `opens` names. */
struct TimeHighlight: Decodable, Equatable, Identifiable {
  let title, label, time, grouping: String; let opens: [String]
  var id: String { title }
}

/** One line: a phase, a node, an item, a run of a node or a timed step. */
struct TimeLine: Decodable, Equatable, Identifiable {
  let key, label, kind, time, waiting: String; let share: Double; let runs, count: Int
  let hasFailed, isRunning: Bool; let note: String?; let children: [TimeLine]
  var id: String { key }
  /** What VoiceOver says of the line. */
  var spoken: String {
    [label, time.isEmpty ? "no work time" : time, waiting.isEmpty ? nil : "waited for you for \(waiting)", runs > 1 ? "\(runs) runs" : nil,
     count > 1 ? "ran \(count) times" : nil, hasFailed ? "failed" : nil, isRunning ? "running" : nil].compactMap { $0 }.joined(separator: ", ")
  }
}

/** AI sessions, automated checks, testing in the app, scripts, waiting for you and waiting for its turn. */
func timeColor(_ kind: String) -> Color {
  switch kind {
  case "agent": .blue
  case "checks": .purple
  case "test": .teal
  case "you": .orange
  default: .gray
  }
}

struct TimeScreen: View {
  let helper: Helper; let repo: String; let run: String
  @State private var open: Set<String> = []; @State private var isByItem = false

  var body: some View {
    Group {
      if let t = helper.time, t.repo == repo, t.id == run { content(t) }
      else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
    }
    .onAppear { helper.showTime(repo: repo, run: run) }
    .onDisappear { helper.hideTime(repo: repo, run: run) }
  }

  private func content(_ t: RunTime) -> some View {
    ScrollViewReader { scroll in
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          totals(t)
          if !t.highlights.isEmpty {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 190), spacing: 10, alignment: .top)], spacing: 10) {
              ForEach(t.highlights) { h in HighlightCard(highlight: h) { show(h, scroll) } }
            }
          }
          HStack {
            Text("Click a line to see what is in it").foregroundStyle(.secondary)
            Spacer()
            if t.byItem != nil {
              Picker("List", selection: $isByItem) { Text("By node").tag(false); Text("By item").tag(true) }.pickerStyle(.segmented).labelsHidden().fixedSize()
            }
          }
          LazyVStack(spacing: 0) {
            ForEach(rows(isByItem ? t.byItem ?? t.byNode : t.byNode, 0)) { row in
              if let line = row.line { TimeRow(line: line, depth: row.depth, isOpen: open.contains(line.key)) { if !line.children.isEmpty { toggle(line.key) } } }
              else { Text(row.note).font(.callout).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, Double(row.depth) * 20 + 26).padding(.vertical, 6) }
            }
          }
        }.padding(.horizontal, 28).padding(.vertical, 20)
      }
    }
  }

  private func totals(_ t: RunTime) -> some View {
    HStack(alignment: .lastTextBaseline, spacing: 34) {
      VStack(alignment: .leading, spacing: 2) {
        Text(t.work).font(.system(size: 34, weight: .semibold)).monospacedDigit()
        Text(t.isLive ? "at work so far" : "at work").foregroundStyle(.secondary)
      }
      total(t.waiting, "waiting for you", .orange); total(t.off, "not running", .primary); total(t.total, "in all", .primary)
    }.lineLimit(1).minimumScaleFactor(0.7)
  }

  private func total(_ time: String, _ what: String, _ color: Color) -> some View {
    VStack(alignment: .leading, spacing: 2) { Text(time).font(.title3.weight(.medium)).monospacedDigit().foregroundStyle(color); Text(what).foregroundStyle(.secondary) }
  }

  private func toggle(_ key: String) {
    withAnimation(.snappy(duration: 0.2)) { if open.contains(key) { open.remove(key) } else { open.insert(key) } }
  }

  private func show(_ h: TimeHighlight, _ scroll: ScrollViewProxy) {
    withAnimation(.snappy(duration: 0.25)) { isByItem = h.grouping == "item"; open = Set(h.opens) }
    // The first of the innermost lines; it is in the list only once the ones around it are open.
    guard let line = h.opens.first(where: { key in !h.opens.contains { $0.hasPrefix(key + "|") } }) else { return }
    Task { withAnimation(.snappy(duration: 0.25)) { scroll.scrollTo(line, anchor: .center) } }
  }

  /** The lines on screen, from top to bottom: under each open one its own, and what to know about them. */
  private struct Row: Identifiable { let id: String; let line: TimeLine?; let depth: Int; var note = "" }
  private func rows(_ lines: [TimeLine], _ depth: Int) -> [Row] {
    lines.flatMap { line -> [Row] in
      let own = Row(id: line.key, line: line, depth: depth)
      guard open.contains(line.key), !line.children.isEmpty else { return [own] }
      return [own] + rows(line.children, depth + 1) + (line.note.map { [Row(id: "\(line.key) note", line: nil, depth: depth + 1, note: $0)] } ?? [])
    }
  }
}

private struct HighlightCard: View {
  let highlight: TimeHighlight; let action: () -> Void; @State private var hover = false
  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
    Button(action: action) {
      VStack(alignment: .leading, spacing: 2) {
        Text(highlight.title).font(.callout).foregroundStyle(.secondary)
        Text(highlight.label).fontWeight(.semibold).lineLimit(1).truncationMode(.tail)
        Text(highlight.time).monospacedDigit()
      }
      .padding(.horizontal, 13).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
      .background(Color(nsColor: .quaternarySystemFill), in: shape).overlay { shape.strokeBorder(hover ? Color.secondary : .clear) }.contentShape(shape)
    }.buttonStyle(.plain).onHover { hover = $0 }.help("\(highlight.label): show it in the list")
  }
}

/** One line: its name, its time beside the longest one next to it, and how long it waited for you. */
private struct TimeRow: View {
  let line: TimeLine; let depth: Int; let isOpen: Bool; let toggle: () -> Void; @State private var hover = false
  var body: some View {
    let isLeaf = line.children.isEmpty
    Button(action: toggle) {
      HStack(spacing: 14) {
        HStack(spacing: 7) {
          Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(.tertiary).rotationEffect(.degrees(isOpen ? 90 : 0)).opacity(isLeaf ? 0 : 1).frame(width: 12)
          Text(line.label).lineLimit(1).truncationMode(.tail).help(line.label)
          if line.runs > 1 { tag("\(line.runs) runs", .secondary) }
          if line.count > 1 { tag("\(line.count)×", .secondary) }
          if line.hasFailed { tag("failed", .orange) }
          if line.isRunning { tag("running", .accentColor) }
          Spacer(minLength: 0)
        }.padding(.leading, Double(depth) * 20).frame(maxWidth: .infinity)
        GeometryReader { g in
          ZStack(alignment: .leading) {
            Capsule().fill(Color(nsColor: .quaternarySystemFill))
            if line.share > 0 { Capsule().fill(depth == 0 ? Color.secondary : timeColor(line.kind)).frame(width: max(3, g.size.width * line.share)) }
          }
        }.frame(height: depth == 0 ? 10 : 7).frame(maxWidth: 260)
        Text(line.time.isEmpty ? "–" : line.time).monospacedDigit().frame(width: 92, alignment: .trailing)
        Text(line.waiting.isEmpty ? "" : "+ \(line.waiting)").font(.callout).foregroundStyle(.orange).monospacedDigit().frame(width: 100, alignment: .trailing)
          .help(line.waiting.isEmpty ? "" : "Waited for you for \(line.waiting)")
      }
      .font(.system(size: depth == 0 ? 15 : 13, weight: depth == 0 ? .semibold : .regular)).lineLimit(1)
      .padding(.horizontal, 8).padding(.vertical, depth == 0 ? 10 : 6)
      .background(hover && !isLeaf ? Color(nsColor: .quaternarySystemFill) : .clear, in: .rect(cornerRadius: 7)).contentShape(.rect)
    }
    .buttonStyle(.plain).onHover { hover = $0 }
    .accessibilityLabel(line.spoken).accessibilityValue(isLeaf ? "" : isOpen ? "open" : "closed")
    .overlay(alignment: .top) { if depth == 0 { Divider() } }
  }

  private func tag(_ text: String, _ color: Color) -> some View {
    Text(text).font(.system(size: 11)).foregroundStyle(color).padding(.horizontal, 5).overlay { RoundedRectangle(cornerRadius: 5).strokeBorder(color.opacity(0.4)) }.fixedSize()
  }
}
