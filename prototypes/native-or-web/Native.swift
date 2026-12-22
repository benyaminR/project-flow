// PROTOTYPE, throwaway. The native version for "Native or web: which one feels right?" (issue 47).
import SwiftUI

struct Step: Decodable { let title, status, text: String }
struct NodeRow: Decodable { let title, status, time: String; let runs: Int }
struct Item: Decodable, Identifiable {
  let id: Int; let title, status, small, text, waitsFor, then: String; let x, y: Double; let near: [Int]; let steps: [NodeRow]
}
struct Edge: Decodable { let from, to: Int; let x1, y1, x2, y2: Double; let bad: Bool }
struct Snapshot: Decodable {
  let name, state, say, sub: String; let scenes: [String]; let scene: Int; let t, end, w, h: Double; let playing: Bool
  let button: String?; let buttonItem: Int?; let strip, chain: [Step]; let items: [Item]; let edges: [Edge]
}

@MainActor @Observable final class Helper {
  var s: Snapshot?; var gone = false
  private let process = Process(), input = Pipe()
  init() {
    let output = Pipe(); var buffer = Data()
    // An app opened from Finder has no shell PATH, so the login shell finds node.
    process.executableURL = URL(filePath: "/bin/zsh")
    process.arguments = ["-ilc", "exec node \"$0\"", Bundle.main.path(forResource: "helper", ofType: "mjs")!]
    process.standardInput = input; process.standardOutput = output; process.standardError = FileHandle.nullDevice
    output.fileHandleForReading.readabilityHandler = { h in
      let d = h.availableData
      if d.isEmpty { h.readabilityHandler = nil; Task { @MainActor in self.gone = true }; return }
      buffer.append(d)
      while let nl = buffer.firstIndex(of: 10) {
        let line = Data(buffer[buffer.startIndex..<nl].drop { $0 != UInt8(ascii: "{") }); buffer = Data(buffer[(nl + 1)...])
        if let v = try? JSONDecoder().decode(Snapshot.self, from: line) { Task { @MainActor in self.show(v) } }
      }
    }
    do { try process.run() } catch { gone = true }
  }
  private func show(_ v: Snapshot) { s = v; NSApp.dockTile.badgeLabel = v.state == "waiting" ? "1" : nil }
  func send(_ c: [String: Any]) {
    guard process.isRunning, let d = try? JSONSerialization.data(withJSONObject: c) else { return }
    try? input.fileHandleForWriting.write(contentsOf: d + [10])
  }
}

func hue(_ s: String) -> Color { s == "running" ? .accentColor : s == "gaveup" || s == "asking" ? .orange : s == "done" ? .green : .secondary }

struct Mark: View {
  let status: String; @State private var spin = false; @Environment(\.accessibilityReduceMotion) var still
  var body: some View {
    Group {
      switch status {
      case "done": Image(systemName: "checkmark").foregroundStyle(.green).fontWeight(.medium)
      case "gaveup": Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange).font(.system(size: 17))
      case "asking": Image(systemName: "questionmark.circle.fill").foregroundStyle(.orange).font(.system(size: 17))
      case "running":
        Circle().trim(from: 0, to: 0.75).stroke(Color.accentColor, style: .init(lineWidth: 1.75, lineCap: .round)).padding(1.5)
          .rotationEffect(.degrees(spin ? 360 : 0))
          .animation(still ? nil : .linear(duration: 1.4).repeatForever(autoreverses: false), value: spin).onAppear { spin = true }
      default: Circle().strokeBorder(.tertiary, style: .init(lineWidth: 1.5, dash: status == "held" ? [3, 2] : [])).padding(1)
      }
    }.frame(width: 18, height: 18).accessibilityLabel(status)
  }
}

struct Box: View {
  let title, status, small: String; var width = 182.0, selected = false; @State private var hover = false
  var body: some View {
    let quiet = ["done", "pending", "held"].contains(status), loud = ["running", "gaveup", "asking"].contains(status)
    let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
    HStack(spacing: 9) {
      Mark(status: status)
      VStack(alignment: .leading, spacing: 1) {
        Text(title).foregroundStyle(quiet ? .secondary : .primary)
        if !small.isEmpty { Text(small).font(.system(size: 12)).foregroundStyle(hue(status)).monospacedDigit() }
      }.lineLimit(1)
      Spacer(minLength: 0)
    }
    .font(.system(size: 13)).padding(.horizontal, 11).frame(width: width, height: 48)
    .background { shape.fill(Color(nsColor: status == "done" ? .windowBackgroundColor : .controlBackgroundColor)); if loud { shape.fill(hue(status).opacity(0.12)) } }
    .overlay { shape.strokeBorder(loud ? hue(status) : status == "held" ? .orange : hover ? Color.secondary : Color(nsColor: .separatorColor), style: .init(lineWidth: 1, dash: status == "held" ? [4, 3] : [])) }
    .overlay { if selected { shape.inset(by: -1.5).stroke(.primary, lineWidth: 2) } }
    .contentShape(shape).onHover { hover = $0 }
  }
}

struct Graph: View {
  let s: Snapshot; @Binding var selected: Int?; let zoom: Double
  var body: some View {
    let near = s.items.first { $0.id == selected }.map { Set($0.near) }
    ZStack(alignment: .topLeading) {
      if s.items.isEmpty {
        VStack(spacing: 0) {
          ForEach(Array(s.chain.enumerated()), id: \.offset) { k, n in
            if k > 0 { Rectangle().fill(.tertiary).frame(width: 1.5, height: 20) }
            Box(title: n.title, status: n.status, small: n.status == "running" || n.status == "asking" ? n.text : "", width: 220)
          }
        }
      } else {
        ForEach([false, true], id: \.self) { bad in
          ForEach([false, true], id: \.self) { dim in
            Path { p in
              for e in s.edges where e.bad == bad && (selected != nil && near != nil && e.from != selected && e.to != selected) == dim {
                let m = (e.x1 + e.x2) / 2
                p.move(to: .init(x: e.x1, y: e.y1)); p.addCurve(to: .init(x: e.x2, y: e.y2), control1: .init(x: m, y: e.y1), control2: .init(x: m, y: e.y2))
              }
            }.stroke(bad ? Color.orange : Color(nsColor: .tertiaryLabelColor), lineWidth: 1.5).opacity(dim ? 0.25 : 1)
          }
        }
        ForEach(s.items) { i in
          Button { withAnimation(.snappy(duration: 0.2)) { selected = selected == i.id ? nil : i.id } } label: {
            Box(title: i.title, status: i.status, small: i.small, selected: selected == i.id)
          }.buttonStyle(.plain).opacity(near.map { $0.contains(i.id) } ?? true ? 1 : 0.25).offset(x: i.x, y: i.y)
        }
      }
    }
    .frame(width: s.items.isEmpty ? 220 : s.w, height: s.items.isEmpty ? Double(s.chain.count) * 68 - 20 : s.h, alignment: .topLeading)
    .scaleEffect(zoom, anchor: .topLeading)
    .frame(width: (s.items.isEmpty ? 220 : s.w) * zoom, height: (s.items.isEmpty ? Double(s.chain.count) * 68 - 20 : s.h) * zoom, alignment: .topLeading)
  }
}

struct Detail: View {
  let i: Item, waiting: Bool
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        VStack(alignment: .leading, spacing: 2) {
          Text(i.title).font(.title3.weight(.semibold)); Text(i.text).foregroundStyle(["running", "gaveup"].contains(i.status) ? hue(i.status) : .primary)
        }
        if i.status == "gaveup" {
          VStack(alignment: .leading, spacing: 6) {
            Text("Tried 3 times. The last try failed **unit_tests**:"); Text("expected 1 notification, got 2 (invite accepted twice)").font(.system(size: 12, design: .monospaced))
          }.padding(12).frame(maxWidth: .infinity, alignment: .leading).background(.orange.opacity(0.12), in: .rect(cornerRadius: 8))
          if waiting { Button("Fix this") {}.buttonStyle(.borderedProminent).tint(.orange).disabled(true).help("Not part of this prototype") }
          else { Text("You can fix it once the run pauses.").foregroundStyle(.secondary) }
        }
        VStack(spacing: 8) {
          ForEach(i.steps, id: \.title) { n in
            HStack(spacing: 8) {
              Mark(status: n.status); Text(n.title).foregroundStyle(n.status == "pending" ? .tertiary : .primary)
              if n.runs > 1 { Text("ran \(n.runs) times").foregroundStyle(.secondary) }
              Spacer(); Text(n.time).foregroundStyle(.secondary).monospacedDigit()
            }
          }
        }
        Grid(alignment: .topLeading, horizontalSpacing: 14, verticalSpacing: 6) {
          if !i.waitsFor.isEmpty { GridRow { Text("Waits for").foregroundStyle(.secondary); Text(i.waitsFor) } }
          if !i.then.isEmpty { GridRow { Text("Then").foregroundStyle(.secondary); Text(i.then) } }
        }
      }.padding(20).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
    }
  }
}

struct RunView: View {
  @State private var helper = Helper(); @State private var selected: Int?; @State private var zoom = 1.0
  @State private var pinchFrom: Double?; @State private var place = ScrollPosition(); @State private var room = CGSize.zero; @State private var shown = -1
  var body: some View {
    if let s = helper.s, !helper.gone {
      let item = s.items.first { $0.id == selected }
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .top) {
          VStack(alignment: .leading, spacing: 3) { Text(s.say).font(.system(size: 22, weight: .semibold)); Text(s.sub).foregroundStyle(.secondary) }
          Spacer()
          if let b = s.button { Button(b) { withAnimation(.snappy(duration: 0.2)) { selected = s.buttonItem } }.buttonStyle(.borderedProminent).tint(.orange).controlSize(.large) }
        }.padding(.horizontal, 28).padding(.top, 20)
        if !s.strip.isEmpty {
          HStack(spacing: 18) {
            ForEach(Array(s.strip.enumerated()), id: \.offset) { _, n in
              let now = ["running", "asking", "gaveup"].contains(n.status)
              HStack(spacing: 6) { Mark(status: n.status); Text(n.title).fontWeight(now ? .semibold : .regular).foregroundStyle(now ? .primary : .secondary) }.fixedSize()
            }
          }.font(.system(size: 13)).padding(.horizontal, 28).padding(.top, 16)
        }
        ScrollView([.horizontal, .vertical]) {
          Graph(s: s, selected: $selected, zoom: zoom).padding(.horizontal, 28).padding(.vertical, 22)
            .frame(minWidth: room.width, minHeight: room.height, alignment: .topLeading)
        }
        .scrollPosition($place).onGeometryChange(for: CGSize.self) { $0.size } action: { room = $0; if shown != s.scene { arrive(s) } }
        .gesture(MagnifyGesture().onChanged { g in let from = pinchFrom ?? zoom; pinchFrom = from; zoom = min(2, max(0.3, from * g.magnification)) }.onEnded { _ in pinchFrom = nil })
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .safeAreaInset(edge: .bottom, spacing: 0) { bar(s) }
      .inspector(isPresented: Binding(get: { item != nil }, set: { if !$0 { selected = nil } })) {
        Group { if let item { Detail(i: item, waiting: s.state == "waiting") } }.inspectorColumnWidth(min: 260, ideal: 320, max: 460)
      }
      .toolbar { ToolbarItem { Button("Fit", systemImage: "arrow.up.left.and.arrow.down.right") { fit(s) }.keyboardShortcut("0").help("Fit the graph, or go back to full size (⌘0)").disabled(s.items.isEmpty) } }
      .navigationTitle(s.name).navigationSubtitle("PROTOTYPE")
      .onChange(of: s.scene) { arrive(s) }
      .onExitCommand { selected = nil }
      .background(Color(nsColor: .windowBackgroundColor))
    } else if helper.gone { ContentUnavailableView("The helper is not running", systemImage: "bolt.slash", description: Text("Quit and open the app again.")) }
    else { ProgressView() }
  }
  func bar(_ s: Snapshot) -> some View {
    HStack(spacing: 12) {
      Text("PROTOTYPE").bold()
      Picker("Scene", selection: Binding(get: { s.scene }, set: { selected = nil; helper.send(["scene": $0]) })) { ForEach(Array(s.scenes.enumerated()), id: \.offset) { Text($1).tag($0) } }.labelsHidden().fixedSize()
      Button(s.playing ? "Pause" : "Play") { helper.send(["playing": !s.playing]) }
      Slider(value: Binding(get: { s.t }, set: { helper.send(["t": $0]) }), in: 0...s.end)
    }.controlSize(.small).font(.caption).foregroundStyle(.secondary).padding(.horizontal, 14).padding(.vertical, 8).background(.bar)
  }
  func arrive(_ s: Snapshot) { guard room.width > 0 else { return }; shown = s.scene; zoom = 1; DispatchQueue.main.async { showRunning(s) } }
  func showRunning(_ s: Snapshot) {
    let r = s.items.filter { ["running", "gaveup"].contains($0.status) }
    guard !r.isEmpty else { place.scrollTo(point: .zero); return }
    let x = (r.map(\.x).min()! + r.map(\.x).max()!) / 2 + 119, y = (r.map(\.y).min()! + r.map(\.y).max()!) / 2 + 46
    place.scrollTo(point: .init(x: max(0, min(x - room.width / 2, s.w + 56 - room.width)), y: max(0, min(y - room.height / 2, s.h + 44 - room.height))))
  }
  func fit(_ s: Snapshot) {
    if zoom != 1 { zoom = 1; DispatchQueue.main.async { showRunning(s) } }
    else { withAnimation(.snappy) { zoom = min(1, (room.width - 56) / s.w, (room.height - 44) / s.h) } }
  }
}

@main struct NativeApp: App {
  var body: some Scene { Window("Run view", id: "run") { RunView().frame(minWidth: 640, minHeight: 420) }.defaultSize(width: 1180, height: 760) }
}
