// What the tester did: one sentence on how many test paths work, then every path, the video of the
// one you pick, the design of the step being played, and the steps beside them. Clicking a step jumps to
// it, the step being played is highlighted, and mismatches are dots on the video's bar. It opens where the
// helper says: at the first mismatch, or on the first path. A gap the tester saw shows the app next to the
// design, or the video at that moment. Everything is laid out by the helper; the app only plays the video.
import AVKit
import SwiftUI
import WebKit

/** A node's test report, ready to draw. */
struct TestReportView: Decodable, Equatable {
  let sentence: String; let paths: [ReportPath]; let open: ReportPlace
}
struct ReportPlace: Decodable, Equatable { let path: Int; let at: Double }

/** One test path; `testing` and `next` while the tester still works. */
struct ReportPath: Decodable, Equatable, Identifiable {
  let id, title, result: String; let notTestedBecause, video: String?; let steps: [ReportStep]; let dots: [Double]
}
struct ReportStep: Decodable, Equatable, Identifiable {
  let step: Int; let `do`, see, result: String; let retried: Bool; let notTestedBecause: String?; let at: Double?; let mismatches: [ReportMismatch]
  let design: StepDesign?
  var id: Int { step }
}
/** What the screen a step leads to should look like, and where the app differs, in the picture's own pixels. */
struct StepDesign: Decodable, Equatable { let file: String; let differences: [MismatchBox] }
struct ReportMismatch: Decodable, Equatable {
  let kind, expected, seen: String; let screenshot, design: String?; let `where`: MismatchPlace?; let at: Double?; let gap: GapLink?
}
/** Where the difference is, as a box in each picture. */
struct MismatchPlace: Decodable, Equatable { let app, design: MismatchBox? }
struct MismatchBox: Decodable, Equatable { let x, y, width, height: Double }
/** The gap a mismatch became: its ask, its place among the gaps, its number and title. */
struct GapLink: Decodable, Equatable { let question: String; let index, number: Int; let title: String }

/** A gap's mismatch, as the gap screen shows it. */
struct GapMismatch: Decodable, Equatable {
  let pathId, path, step, kind, expected, seen: String; let screenshot, design: String?; let `where`: MismatchPlace?; let video: String?; let at: Double?
}

/** How a result is said and drawn: works, mismatch, not tested, testing now or next. */
private func resultName(_ result: String) -> String {
  ["passed": "Works", "mismatch": "Mismatch", "not-tested": "Not tested", "testing": "Testing now…", "next": "Next"][result] ?? result
}

struct ResultMark: View {
  let result: String
  var body: some View {
    Group {
      switch result {
      case "passed": Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
      case "mismatch": Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
      case "testing": StatusMark(status: "running")
      case "next": Circle().strokeBorder(.tertiary, lineWidth: 1.5).padding(1)
      default: Circle().strokeBorder(.secondary, style: .init(lineWidth: 1.5, dash: [3, 2])).padding(1)
      }
    }.frame(width: 18, height: 18).accessibilityLabel(resultName(result))
  }
}

/** A video from the run home, with the second it is at, so that the steps beside it can follow. */
@MainActor @Observable final class VideoClock {
  let player = AVPlayer()
  var now = 0.0
  var length = 0.0
  var isPlaying = false
  @ObservationIgnored private var observer: Any?
  @ObservationIgnored private var file: String?

  init() {
    observer = player.addPeriodicTimeObserver(forInterval: .init(seconds: 0.2, preferredTimescale: 600), queue: .main) { [weak self] t in
      MainActor.assumeIsolated {
        guard let self else { return }
        self.now = t.seconds.isFinite ? t.seconds : 0
        self.isPlaying = self.player.rate != 0
        if let d = self.player.currentItem?.duration.seconds, d.isFinite { self.length = d }
      }
    }
  }

  /** Loads `file`, unless it is loaded already, and goes to `at`. */
  func load(_ file: String?, at: Double) {
    if file != self.file {
      self.file = file; length = 0
      player.replaceCurrentItem(with: file.map { AVPlayerItem(url: URL(filePath: $0)) })
    }
    seek(at)
  }

  func seek(_ at: Double) {
    now = at
    player.seek(to: .init(seconds: at, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
  }

  func toggle() { if player.rate != 0 { player.pause() } else { if length > 0 && now >= length - 0.1 { seek(0) }; player.play() }; isPlaying = player.rate != 0 }
}

/** The video with its controls: play, the video's bar with a dot per mismatch, and the time. */
struct ReportPlayer: View {
  let clock: VideoClock; let dots: [Double]; var width = 300.0
  var body: some View {
    VStack(alignment: .leading, spacing: 9) {
      VideoPlayer(player: clock.player).frame(width: width, height: width * 2.17).clipShape(.rect(cornerRadius: 18))
      HStack(spacing: 9) {
        Button { clock.toggle() } label: { Image(systemName: clock.isPlaying ? "pause.fill" : "play.fill").frame(width: 28, height: 28).background(.primary, in: .circle).foregroundStyle(Color(nsColor: .windowBackgroundColor)) }
          .buttonStyle(.plain).accessibilityLabel("Play or pause")
        bar
        Text("\(clockTime(clock.now)) / \(clockTime(clock.length))").font(.callout).foregroundStyle(.secondary).monospacedDigit()
      }.frame(width: width)
    }
  }

  private var bar: some View {
    GeometryReader { geo in
      let w = geo.size.width, span = max(clock.length, 0.001)
      ZStack(alignment: .leading) {
        Capsule().fill(Color(nsColor: .separatorColor)).frame(height: 4)
        Capsule().fill(Color.accentColor).frame(width: w * min(1, clock.now / span), height: 4)
        ForEach(Array(dots.enumerated()), id: \.offset) { _, at in
          Circle().fill(.red).overlay(Circle().stroke(Color(nsColor: .windowBackgroundColor), lineWidth: 2)).frame(width: 12, height: 12)
            .offset(x: w * min(1, at / span) - 6).help("Mismatch")
        }
      }.frame(height: 18).contentShape(.rect)
        .onTapGesture { p in clock.seek(min(0.999, max(0, p.x / w)) * clock.length) }
    }.frame(height: 18)
  }
}

func clockTime(_ s: Double) -> String { let t = Int(s.isFinite ? s : 0); return "\(t / 60):" + String(format: "%02d", t % 60) }

struct TestReportScreen: View {
  let report: TestReportView
  /** Where it opens, when not where the helper says: a gap's path and the second of its mismatch. */
  var opensAt: ReportPlace?
  /** Opens a gap a mismatch became; nil when the gaps aren't being decided now. */
  var seeGap: ((GapLink) -> Void)?
  @State private var picked = 0
  @State private var clock = VideoClock()
  @State private var opened = false
  @State private var room = 0.0
  /** The least width the paths, the video, the design and the steps fit in side by side; with less room they scroll sideways. */
  private static let leastWidth = 1126.0

  var body: some View {
    ScrollView([.horizontal, .vertical]) {
      VStack(alignment: .leading, spacing: 0) {
        Text(report.sentence).font(.system(size: 22, weight: .semibold)).padding(.bottom, 20)
        HStack(alignment: .top, spacing: 30) {
          paths.frame(width: 230)
          if report.paths.indices.contains(picked) {
            let p = report.paths[picked]
            if p.video != nil { ReportPlayer(clock: clock, dots: p.dots, width: 270); expected(p) }
            else { Text(p.notTestedBecause ?? (["testing", "next"].contains(p.result) ? "The video shows here once the tester has walked this test path." : "There is no video of this test path.")).foregroundStyle(.secondary).frame(width: 300, alignment: .leading) }
            steps(p).frame(minWidth: 240, maxWidth: .infinity, alignment: .leading)
          }
        }
      }.padding(.horizontal, 28).padding(.vertical, 20).frame(width: max(room, Self.leastWidth), alignment: .leading)
    }
    .onGeometryChange(for: Double.self) { $0.size.width } action: { room = $0 }
    .onAppear { guard !opened else { return }; opened = true; let place = opensAt ?? report.open; show(place.path, at: place.at) }
    .onDisappear { clock.player.pause() }
  }

  private var paths: some View {
    VStack(alignment: .leading, spacing: 2) {
      ForEach(Array(report.paths.enumerated()), id: \.element.id) { k, p in
        Button { show(k, at: firstMismatch(p)) } label: {
          HStack(alignment: .top, spacing: 10) {
            ResultMark(result: p.result)
            VStack(alignment: .leading, spacing: 1) {
              Text(p.title)
              Text(resultName(p.result)).font(.callout).foregroundStyle(p.result == "mismatch" ? .red : p.result == "passed" ? .green : .secondary)
            }
            Spacer(minLength: 0)
          }.padding(.horizontal, 10).padding(.vertical, 8).contentShape(.rect)
            .background(k == picked ? Color.accentColor.opacity(0.12) : .clear, in: .rect(cornerRadius: 9))
        }.buttonStyle(.plain).disabled(p.result == "next").opacity(p.result == "next" ? 0.55 : 1)
      }
    }
  }

  /** The steps of a path; the one being played is highlighted, and clicking one that was reached jumps to it. */
  private func steps(_ p: ReportPath) -> some View {
    let playing = playing(p)
    return VStack(alignment: .leading, spacing: 2) {
      Text(p.title).font(.headline).padding(.horizontal, 10).padding(.bottom, 6)
      ForEach(Array(p.steps.enumerated()), id: \.element.id) { k, s in
        Button { if let at = s.at { clock.seek(at); if !clock.isPlaying { clock.toggle() } } } label: {
          HStack(alignment: .top, spacing: 10) {
            ResultMark(result: s.result)
            VStack(alignment: .leading, spacing: 2) {
              Text(s.do)
              if s.mismatches.isEmpty && s.result != "not-tested" { Text(s.see).font(.callout).foregroundStyle(.secondary) }
              ForEach(Array(s.mismatches.enumerated()), id: \.offset) { _, m in
                Text("Expected \(m.expected). Seen: \(m.seen)").font(.callout).foregroundStyle(.red)
                if let gap = m.gap {
                  if let seeGap { Button("See gap \(gap.number): \(gap.title)") { seeGap(gap) }.buttonStyle(.link).font(.callout) }
                  else { Text("Gap \(gap.number): \(gap.title)").font(.callout).foregroundStyle(.secondary) }
                }
              }
              if let why = s.notTestedBecause { Text("Not tested: \(why)").font(.callout).foregroundStyle(.secondary) }
              if s.retried { Text("Needed a second try.").font(.callout).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 0)
          }.padding(.horizontal, 10).padding(.vertical, 8).contentShape(.rect)
            .background(k == playing && p.video != nil ? Color.accentColor.opacity(0.12) : .clear, in: .rect(cornerRadius: 9))
        }.buttonStyle(.plain).disabled(s.at == nil)
      }
      if p.steps.isEmpty { Text(resultName(p.result)).foregroundStyle(.secondary).padding(.horizontal, 10) }
    }
  }

  /** The step being played: the last one that has begun. */
  private func playing(_ p: ReportPath) -> Int? { p.steps.lastIndex { ($0.at ?? .infinity) <= clock.now + 0.05 } }

  /** The design of the step being played, the size of the video beside it. A path without any design gets no room for one. */
  @ViewBuilder private func expected(_ p: ReportPath) -> some View {
    if p.steps.contains(where: { $0.design != nil }) {
      let design = playing(p).flatMap { p.steps[$0].design }
      VStack(alignment: .leading, spacing: 9) {
        Group {
          if let design { OutlinedPicture(file: design.file, boxes: design.differences).id(design.file) }
          else { Text("This step has no design.").foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity) }
        }.frame(width: 270, height: 270 * 2.17).clipShape(.rect(cornerRadius: 18)).overlay(RoundedRectangle(cornerRadius: 18).stroke(.separator))
        Text("The design").font(.callout).foregroundStyle(.secondary).frame(height: 28)
      }
    }
  }

  private func firstMismatch(_ p: ReportPath) -> Double { p.dots.first ?? 0 }

  private func show(_ k: Int, at: Double) {
    guard report.paths.indices.contains(k) else { return }
    picked = k; clock.player.pause()
    clock.load(report.paths[k].video, at: at)
  }
}

/** A gap the tester saw: the app next to the design with the difference outlined, or the video at that moment. */
struct GapMismatchView: View {
  let mismatch: GapMismatch
  /** Opens what the tester did, at this mismatch. */
  var showTester: (() -> Void)?
  @State private var clock = VideoClock()
  @State private var isWatching = false

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if mismatch.kind == "differs-from-design", let shot = mismatch.screenshot {
        HStack(alignment: .top, spacing: 26) {
          picture("The app", file: shot, box: mismatch.where?.app)
          if let design = mismatch.design { picture("The design", file: design, box: mismatch.where?.design) }
        }
        if mismatch.video != nil {
          if isWatching { ReportPlayer(clock: clock, dots: mismatch.at.map { [$0] } ?? [], width: 260) }
          else { Button("Watch it happen", systemImage: "play.fill") { isWatching = true; clock.load(mismatch.video, at: mismatch.at ?? 0); clock.toggle() }.buttonStyle(.link) }
        }
      } else {
        HStack(alignment: .top, spacing: 26) {
          if mismatch.video != nil { ReportPlayer(clock: clock, dots: mismatch.at.map { [$0] } ?? [], width: 260) }
          else if let shot = mismatch.screenshot { picture("The app", file: shot, box: mismatch.where?.app) }
          VStack(alignment: .leading, spacing: 4) {
            Text("What the tester did").font(.callout).foregroundStyle(.secondary)
            Text(mismatch.step).fontWeight(.semibold)
            Text("What should happen").font(.callout).foregroundStyle(.secondary).padding(.top, 10)
            Text(mismatch.expected)
            Text("What happened").font(.callout).foregroundStyle(.secondary).padding(.top, 10)
            Text(mismatch.seen).foregroundStyle(.red)
          }.frame(maxWidth: 340, alignment: .leading)
        }
        .onAppear { clock.load(mismatch.video, at: mismatch.at ?? 0) }
      }
      if let showTester { Button("What the tester did") { clock.player.pause(); showTester() } }
    }
    .onDisappear { clock.player.pause() }
  }

  /** A picture of the app or the design, with where the difference is outlined. A design that is a web page is shown as one. */
  private func picture(_ caption: String, file: String, box: MismatchBox?) -> some View {
    VStack(alignment: .leading, spacing: 7) {
      Text(caption).font(.callout.weight(.semibold))
      OutlinedPicture(file: file, boxes: box.map { [$0] } ?? []).frame(width: 240, height: 520).clipShape(.rect(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(.separator))
    }
  }
}

/** An image or a web page, scaled to fit, with `boxes` (in the picture's own pixels or points) outlined. */
private struct OutlinedPicture: View {
  let file: String; let boxes: [MismatchBox]
  /** The width a design page is laid out at: an iPhone's, in points. */
  private static let pageSize = CGSize(width: 393, height: 852)

  var body: some View {
    GeometryReader { geo in
      let isPage = ["html", "htm"].contains(URL(filePath: file).pathExtension.lowercased())
      let image = isPage ? nil : NSImage(contentsOf: URL(filePath: file))
      let natural = image.map { pixelSize($0) } ?? Self.pageSize
      let scale = min(geo.size.width / natural.width, geo.size.height / natural.height)
      ZStack(alignment: .topLeading) {
        if let image { Image(nsImage: image).resizable().frame(width: natural.width * scale, height: natural.height * scale) }
        else if isPage { DesignPage(file: file).frame(width: natural.width, height: natural.height).scaleEffect(scale, anchor: .topLeading).frame(width: natural.width * scale, height: natural.height * scale, alignment: .topLeading) }
        else { Text("The picture is missing.").foregroundStyle(.secondary) }
        ForEach(Array(boxes.enumerated()), id: \.offset) { _, box in
          RoundedRectangle(cornerRadius: 6).stroke(.red, lineWidth: 2.5)
            .frame(width: box.width * scale + 8, height: box.height * scale + 8).offset(x: box.x * scale - 4, y: box.y * scale - 4)
        }
      }
    }
  }

  /** The image's size in pixels, which is what the tester's boxes count in. */
  private func pixelSize(_ image: NSImage) -> CGSize {
    guard let rep = image.representations.first, rep.pixelsWide > 0 else { return image.size }
    return CGSize(width: rep.pixelsWide, height: rep.pixelsHigh)
  }
}

/** A design's web page from the run home, as it looks on an iPhone. */
private struct DesignPage: NSViewRepresentable {
  let file: String
  func makeNSView(context: Context) -> WKWebView {
    let view = WKWebView()
    let url = URL(filePath: file)
    view.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
    return view
  }
  func updateNSView(_ view: WKWebView, context: Context) {}
}
