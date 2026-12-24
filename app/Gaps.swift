// The gaps of a run, one at a time: what goes wrong in plain words, a diagram of today and of the
// option you pick, "Explain more", and Next or Skip for now. After the last gap, one page lists every
// decision with "Change"; only "Make these changes" sends them on. Every step is kept in the run home,
// so that half-made decisions survive quitting the app. The helper orders the options already.
import SwiftUI

/** One gap's half-made decision, as kept in the run home: an answer, or skipped for now. */
struct GapDraft: Decodable, Equatable {
  let answer: Recommended?; let skipped: Bool?
  var json: Any {
    if skipped == true { return ["skipped": true] }
    guard let answer else { return NSNull() }
    switch answer { case .one(let a): return ["answer": a]; case .several(let a): return ["answer": a] }
  }
  static func decided(_ answer: String) -> GapDraft { GapDraft(answer: .one(answer), skipped: nil) }
  static let skip = GapDraft(answer: nil, skipped: true)
}

struct GapsView: View {
  let helper: Helper; let repo: String; let run: String; let open: OpenQuestion
  /** The gap to open, as a mismatch in what the tester did asked; cleared once it is open. */
  @Binding var jump: Int?
  /** Shows what the tester did, at a gap's mismatch. */
  let showTester: (GapMismatch) -> Void
  /** One entry per gap: nil until you reach a decision or skip it. */
  @State private var decisions: [GapDraft?] = []
  @State private var at = 0
  @State private var isOnSummary = false
  /** What you picked on the gap you look at, before Next: an option's label, or your own words. */
  @State private var picked: String?
  @State private var isOwnWords = false
  @State private var words = ""
  @State private var isExplained = false

  private var gaps: [AskedQuestion] { open.questions }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        dots
        if isOnSummary { summary } else if at < gaps.count { gap(gaps[at]) }
      }.frame(maxWidth: 680, alignment: .leading).padding(.horizontal, 28).padding(.vertical, 20).frame(maxWidth: .infinity)
    }
    .onAppear { restore(); if let k = jump, gaps.indices.contains(k) { go(to: k) }; jump = nil }
  }

  /** The numbers on top: what is decided, and a way back to any gap. */
  private var dots: some View {
    HStack(spacing: 6) {
      ForEach(gaps.indices, id: \.self) { k in
        let isDecided = decisions.indices.contains(k) && decisions[k]?.answer != nil
        Button { go(to: k) } label: {
          Text(isDecided ? "✓" : "\(k + 1)").font(.callout.weight(.semibold)).frame(width: 26, height: 26)
            .background(k == at && !isOnSummary ? Color.accentColor.opacity(0.2) : isDecided ? Color.green.opacity(0.15) : Color.secondary.opacity(0.1), in: .circle)
        }.buttonStyle(.plain).accessibilityLabel("Gap \(k + 1)")
      }
      Spacer()
      Text("\(decidedCount) of \(gaps.count) decided").font(.callout).foregroundStyle(.secondary)
    }
  }

  @ViewBuilder private func gap(_ g: AskedQuestion) -> some View {
    if let tag = g.label { Text(tag.prefix(1).uppercased() + tag.dropFirst()).font(.caption.weight(.semibold)).padding(.horizontal, 8).padding(.vertical, 2)
      .background((tag.lowercased().contains("before") ? Color.orange : Color.secondary).opacity(0.15), in: .capsule) }
    if g.architecture != nil { Text("Strong architecture finding").font(.caption.weight(.semibold)).padding(.horizontal, 8).padding(.vertical, 2).background(Color.purple.opacity(0.15), in: .capsule) }
    Text(g.title).font(.system(size: 23, weight: .semibold))
    Text(markdown(g.question))
    if let m = g.mismatch { GapMismatchView(mismatch: m) { showTester(m) }.id("\(at)") }
    diagram(g)
    if let more = g.explain_more {
      if isExplained { Text(markdown(more)).padding(12).frame(maxWidth: .infinity, alignment: .leading).background(.secondary.opacity(0.08), in: .rect(cornerRadius: 10)) }
      else { Button("Explain more") { isExplained = true }.buttonStyle(.link) }
    }
    VStack(alignment: .leading, spacing: 8) {
      ForEach(g.options ?? [], id: \.label) { o in
        option(isOn: !isOwnWords && picked == o.label, title: o.label, detail: o.explanation, isRecommended: g.recommended?.labels.contains(o.label) == true) {
          isOwnWords = false; picked = o.label
        }
      }
      // Your own words are always an answer.
      option(isOn: isOwnWords, title: "Something else", detail: "Say it in your own words.", isRecommended: false) { isOwnWords = true; picked = nil }
      if isOwnWords { TextField("What should happen instead?", text: $words, axis: .vertical).lineLimit(2...6).textFieldStyle(.roundedBorder) }
    }
    if let why = g.why, g.recommended != nil { Text(why).font(.callout).foregroundStyle(.secondary) }
    HStack(spacing: 12) {
      Button("Next") { decide() }.buttonStyle(.borderedProminent).keyboardShortcut(.return, modifiers: .command).disabled(answer == nil)
      if g.can_skip == true { Button("Skip for now") { record(.skip) } }
    }
  }

  /** Today, and once you pick an option, what would happen then. */
  @ViewBuilder private func diagram(_ g: AskedQuestion) -> some View {
    let option = g.options?.first { $0.label == picked }
    Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 10) {
      if let today = g.diagram, !today.isEmpty { GridRow { Text("Today").fontWeight(.semibold); chain(today) } }
      if isOwnWords { GridRow { Text("Your way").fontWeight(.semibold); Text("The AI works out how, from your words.").foregroundStyle(.secondary) } }
      else if let option {
        if option.needs_no_work == true { GridRow { Text("Then").fontWeight(.semibold); Text("Stays like this.").foregroundStyle(.secondary) } }
        else if let then = option.diagram, !then.isEmpty { GridRow { Text("Then").fontWeight(.semibold); chain(then) } }
      }
    }.padding(14).frame(maxWidth: .infinity, alignment: .leading).background(.secondary.opacity(0.06), in: .rect(cornerRadius: 10))
  }

  private func chain(_ steps: [String]) -> some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 6) { chainSteps(steps) }
      VStack(alignment: .leading, spacing: 4) { chainSteps(steps) }
    }
  }

  @ViewBuilder private func chainSteps(_ steps: [String]) -> some View {
    ForEach(Array(steps.enumerated()), id: \.offset) { k, step in
      HStack(spacing: 6) {
        if k > 0 { Image(systemName: "arrow.right").font(.caption).foregroundStyle(.secondary) }
        Text(step).padding(.horizontal, 8).padding(.vertical, 3).background(.background, in: .rect(cornerRadius: 6))
          .overlay(RoundedRectangle(cornerRadius: 6).stroke(.separator))
      }
    }
  }

  private func option(isOn: Bool, title: String, detail: String?, isRecommended: Bool, pick: @escaping () -> Void) -> some View {
    Button(action: pick) {
      HStack(alignment: .top, spacing: 10) {
        Image(systemName: isOn ? "largecircle.fill.circle" : "circle").foregroundStyle(isOn ? Color.accentColor : .secondary)
        VStack(alignment: .leading, spacing: 2) {
          HStack { Text(title).fontWeight(.medium); if isRecommended { Text("Recommended").font(.caption).foregroundStyle(.green) } }
          if let detail { Text(detail).foregroundStyle(.secondary) }
        }
        Spacer(minLength: 0)
      }.padding(10).contentShape(.rect)
        .background(isOn ? Color.accentColor.opacity(0.08) : .clear, in: .rect(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(isOn ? Color.accentColor : Color.secondary.opacity(0.3)))
    }.buttonStyle(.plain)
  }

  /** Every decision on one page, each with "Change"; nothing is sent until "Make these changes". */
  @ViewBuilder private var summary: some View {
    Text("Your decisions").font(.system(size: 23, weight: .semibold))
    Text(changeCount == 0 ? "Nothing to change." : changeCount == 1 ? "The AI makes one change." : "The AI makes \(changeCount) changes together.").foregroundStyle(.secondary)
    ForEach(gaps.indices, id: \.self) { k in
      let answer = decisions.indices.contains(k) ? decisions[k]?.answer?.labels.joined(separator: ", ") : nil
      VStack(alignment: .leading, spacing: 4) {
        HStack { Text(gaps[k].title).fontWeight(.semibold); Spacer(); Button(answer == nil ? "Decide" : "Change") { go(to: k) }.buttonStyle(.link) }
        if let answer { Text(gaps[k].options?.contains { $0.label == answer } == true ? answer : "“\(answer)”").foregroundStyle(.secondary) }
        else { Text(gaps[k].can_skip == true ? "Skipped, stays open on the PR" : "Needs a decision").foregroundStyle(.orange) }
      }.padding(12).frame(maxWidth: .infinity, alignment: .leading).background(.secondary.opacity(0.06), in: .rect(cornerRadius: 10))
    }
    if let refused = helper.answerErrors, refused.question == open.id { Text(refused.errors.joined(separator: "\n")).foregroundStyle(.orange) }
    HStack(spacing: 12) {
      Button("Make these changes") { send() }.buttonStyle(.borderedProminent).disabled(!isSendable)
      let skipped = gaps.indices.filter { !decisions.indices.contains($0) || decisions[$0]?.answer == nil }.count
      if skipped > 0 { Text("You can still decide the skipped \(skipped == 1 ? "one" : "ones") before you merge.").font(.callout).foregroundStyle(.secondary) }
    }
  }

  private var decidedCount: Int { decisions.filter { $0?.answer != nil }.count }

  /** Decisions that change something: your own words, or an option that needs work. */
  private var changeCount: Int {
    gaps.indices.filter { k in
      guard decisions.indices.contains(k), let answer = decisions[k]?.answer?.labels.first else { return false }
      return gaps[k].options?.first { $0.label == answer }?.needs_no_work != true
    }.count
  }

  /** A gap that can't be skipped needs a decision before anything is sent. */
  private var isSendable: Bool {
    gaps.indices.allSatisfy { k in gaps[k].can_skip == true || (decisions.indices.contains(k) && decisions[k]?.answer != nil) }
  }

  /** What Next decides: the option you picked, or your own words. */
  private var answer: String? {
    if isOwnWords { let w = words.trimmingCharacters(in: .whitespacesAndNewlines); return w.isEmpty ? nil : w }
    return picked
  }

  private func decide() { if let answer { record(.decided(answer)) } }

  /** Keeps the decision or the skip, saves it in the run home, and goes to the next gap not yet reached, or the summary. */
  private func record(_ entry: GapDraft) {
    decisions[at] = entry
    save()
    if let next = (at + 1 ..< gaps.count).first(where: { decisions[$0] == nil }) ?? (0 ..< at).first(where: { decisions[$0] == nil }) { show(next) }
    else { isOnSummary = true }
  }

  private func go(to k: Int) { show(k); isOnSummary = false }

  /** Opens gap `k` with its decision, if it has one, already picked. */
  private func show(_ k: Int) {
    at = k; isExplained = false
    let earlier = decisions[k]?.answer?.labels.first
    if let earlier, gaps[k].options?.contains(where: { $0.label == earlier }) != true { isOwnWords = true; words = earlier; picked = nil }
    else { isOwnWords = false; words = ""; picked = earlier }
  }

  private func restore() {
    guard decisions.count != gaps.count || gaps.isEmpty else { return }
    let draft = open.draft ?? []
    decisions = gaps.indices.map { draft.indices.contains($0) ? draft[$0] : nil }
    // An empty list has nothing to decide: its page sends it on.
    if let first = decisions.firstIndex(where: { $0 == nil }) { show(first) } else if gaps.isEmpty { isOnSummary = true } else { show(0); isOnSummary = true }
  }

  private func save() { helper.draft(repo: repo, run: run, question: open.id, draft: decisions.map { $0?.json ?? NSNull() }) }

  private func send() {
    let answers: [Any] = gaps.indices.map { k in decisions[k]?.answer?.labels.first.map { $0 as Any } ?? NSNull() }
    helper.answer(repo: repo, run: run, question: open.id, answers: answers, comment: nil)
  }
}

/** How the code is built today and how it would be, as `mermaid` drawings; the pull request draws them. */
struct ArchitectureDrawings: Decodable, Equatable { let before, after: String? }
