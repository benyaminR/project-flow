// The changes for your gaps: while the AI makes them, the decisions it works on and that nothing needs
// you; then the merge approval, with each change, its diagram before and after, how it was checked
// and a link to the code, and below it the gaps left as they are and those without a decision.
// "This isn't right", deciding a gap here or changing a decision sends it all back to the same session.
// Merge is off while the gates are red; a Merge that failed comes back here with its error.
import AppKit
import SwiftUI

/** While the AI makes the changes: every decision and how far it is, and the steps up to the merge approval. */
struct ChangesAtWork: Decodable, Equatable {
  /** `progress` is waiting, working or done. */
  struct Decision: Decodable, Equatable { let title: String; let decision: String?; let needsWork: Bool; let progress: String }
  struct Step: Decodable, Equatable { let label, status, time: String }
  let decisions: [Decision]; let done, total: Int; let steps: [Step]
}

/** What the merge approval shows of the changes, as the run wrote it with the question. */
struct CheckedChanges: Decodable, Equatable {
  struct Made: Decodable, Equatable {
    let title, decision: String; let before: [String]; let after: [String]?; let checked: String?; let code: String?
    let inApp: SeenInApp?
  }
  /** How the change looked when the tester walked the app again: works, mismatch or not-tested. */
  struct SeenInApp: Decodable, Equatable { let result, text: String }
  /** The walk after the changes, and what it saw that belongs to no decided gap. */
  struct Retest: Decodable, Equatable {
    struct Other: Decodable, Equatable { let path: String; let step: Int; let expected, seen: String }
    let passed, total: Int; let others: [Other]; let notWalked: String?
  }
  struct Left: Decodable, Equatable { let title, decision: String }
  struct Undecided: Decodable, Equatable { let title: String }
  let made: [Made]; let left: [Left]; let undecided: [Undecided]
  /** Every gap as it was asked, with its decision now: null for one without a decision. */
  let gaps: [AskedQuestion]; let decisions: [Recommended?]
  let retest: Retest?
}

/** How Merge stands: the pull request's address, the error of the last Merge, and why Merge is off while the gates are red. */
struct MergeStatus: Decodable, Equatable { let pr: String?; let error: String?; let offBecause: String? }

struct ChangesAtWorkView: View {
  let changes: ChangesAtWork

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 10) {
        if changes.total > 0 {
          ProgressView(value: Double(changes.done), total: Double(changes.total)) { Text("\(changes.done) of \(changes.total) done").fontWeight(.semibold) }
        }
        ForEach(Array(changes.decisions.filter(\.needsWork).enumerated()), id: \.offset) { _, d in
          card {
            HStack { Text(d.title).fontWeight(.semibold); Spacer(); progress(d.progress) }
            if let decision = d.decision { Text(decision).foregroundStyle(.secondary) }
          }
        }
        if !changes.steps.isEmpty { Text("Until you can merge").font(.title3.weight(.semibold)).padding(.top, 8) }
        ForEach(Array(changes.steps.enumerated()), id: \.offset) { _, s in
          card {
            HStack {
              Text(s.label).fontWeight(.medium); Spacer()
              switch s.status {
              case "done": Text(s.time.isEmpty ? "Done" : "Done · \(s.time)").font(.callout).foregroundStyle(.green)
              case "running": ProgressView().controlSize(.small); Text(s.time).font(.callout).foregroundStyle(.secondary)
              case "skipped": Text("Not needed").font(.callout).foregroundStyle(.secondary)
              case "gaveUp", "interrupted": Text("Stopped").font(.callout).foregroundStyle(.orange)
              default: Text("Next").font(.callout).foregroundStyle(.secondary)
              }
            }
          }
        }
      }.frame(maxWidth: 680, alignment: .leading).padding(.horizontal, 28).padding(.vertical, 16).frame(maxWidth: .infinity)
    }
  }

  @ViewBuilder private func progress(_ progress: String) -> some View {
    switch progress {
    case "done": Label("Done", systemImage: "checkmark.circle.fill").font(.callout).foregroundStyle(.green)
    case "working": ProgressView().controlSize(.small); Text("Working on it…").font(.callout).foregroundStyle(.secondary)
    default: Text("Waiting").font(.callout).foregroundStyle(.secondary)
    }
  }
}

struct MergeApprovalView: View {
  let helper: Helper; let repo: String; let run: String; let open: OpenQuestion
  /** The change you say isn't right, and what is wrong with it. */
  @State private var wrong: String?
  @State private var words = ""
  /** The gap you decide or change here, and what you pick or write. */
  @State private var deciding: Int?
  @State private var picked: String?
  @State private var ownWords = ""
  /** Gaps without a decision are listed once before Merge. */
  @State private var isListingUndecided = false

  private var changes: CheckedChanges? { open.questions.first?.changes }
  private var merge: MergeStatus? { open.questions.first?.merge }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        if let changes {
          if let error = merge?.error { mergeError(error) }
          HStack(spacing: 12) {
            if merge != nil {
              Button("Merge") { changes.undecided.isEmpty ? approve() : (isListingUndecided = true) }
                .buttonStyle(.borderedProminent).disabled(merge?.offBecause != nil)
            } else {
              Button("These are right") { approve() }.buttonStyle(.borderedProminent)
            }
            Button("Something else isn't right") { wrong = ""; words = "" }
          }
          if let offBecause = merge?.offBecause { Text("Merge is off while the gates are red: \(offBecause).").font(.callout).foregroundStyle(.orange) }
          if isListingUndecided { undecidedNotice(changes.undecided) }
          if wrong == "" { sendBack(placeholder: "What is wrong?") }
          if let refused = helper.answerErrors, refused.question == open.id { Text(refused.errors.joined(separator: "\n")).foregroundStyle(.orange) }
          if let retest = changes.retest { retested(retest) }
          Text("What changed").font(.title3.weight(.semibold))
          if changes.made.isEmpty { Text("Nothing.").foregroundStyle(.secondary) }
          ForEach(Array(changes.made.enumerated()), id: \.offset) { _, m in made(m) }
          if !changes.left.isEmpty {
            Text("Left as it is").font(.title3.weight(.semibold))
            ForEach(Array(changes.left.enumerated()), id: \.offset) { _, l in gapRow(l.title, detail: l.decision, button: "Change") }
          }
          if !changes.undecided.isEmpty {
            Text("No decision yet").font(.title3.weight(.semibold))
            ForEach(Array(changes.undecided.enumerated()), id: \.offset) { _, u in gapRow(u.title, detail: nil, button: "Decide") }
          }
        }
      }.frame(maxWidth: 680, alignment: .leading).padding(.horizontal, 28).padding(.vertical, 16).frame(maxWidth: .infinity)
    }
  }

  private func approve() {
    isListingUndecided = false
    helper.answer(repo: repo, run: run, question: open.id, answers: ["Yes"], comment: nil)
  }

  /** Why the last Merge failed, with the pull request to fix it on; Merge again repeats it. */
  @ViewBuilder private func mergeError(_ error: String) -> some View {
    card {
      Text("The merge didn't go through").fontWeight(.semibold)
      Text(error).font(.callout).textSelection(.enabled)
      if let pr = merge?.pr, let url = URL(string: pr) { Link("Open the pull request", destination: url).font(.callout) }
    }
  }

  /** The one notice before merging gaps that have no decision; gaps left as they are get none. */
  @ViewBuilder private func undecidedNotice(_ undecided: [CheckedChanges.Undecided]) -> some View {
    card {
      Text(undecided.count == 1 ? "This gap has no decision:" : "These \(undecided.count) gaps have no decision:").fontWeight(.semibold)
      ForEach(Array(undecided.enumerated()), id: \.offset) { _, u in Text("• \(u.title)") }
      HStack(spacing: 12) {
        Button("Merge anyway") { approve() }.buttonStyle(.borderedProminent)
        Button("Cancel") { isListingUndecided = false }
      }
    }
  }

  @ViewBuilder private func made(_ m: CheckedChanges.Made) -> some View {
    card {
      HStack {
        Text(m.title).fontWeight(.semibold)
        let (tag, color): (String, Color) = switch m.inApp?.result {
        case "mismatch": ("Still not right", .red)
        case "not-tested": ("Changed, not seen in the app", .orange)
        default: ("Fixed", .green)
        }
        Text(tag).font(.caption.weight(.semibold)).padding(.horizontal, 8).padding(.vertical, 2).background(color.opacity(0.15), in: .capsule)
        Spacer()
      }
      Text(markdown(m.decision)).foregroundStyle(.secondary)
      Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 10) {
        if !m.before.isEmpty { GridRow { Text("Before").fontWeight(.semibold); steps(m.before) } }
        if let after = m.after, !after.isEmpty { GridRow { Text("After").fontWeight(.semibold); steps(after) } }
      }
      Text("**How it was checked:** \(m.checked ?? "The AI didn't say.")").font(.callout)
      if let seen = m.inApp { Text(seen.result == "works" ? "**Seen working in the app:** \(seen.text)" : seen.result == "mismatch" ? "**Seen in the app:** \(seen.text)" : "**Not seen in the app:** \(seen.text)").font(.callout) }
      HStack(spacing: 14) {
        if let code = m.code, let url = URL(string: code) { Link("See the code", destination: url) }
        Button("This isn't right") { wrong = m.title; words = "" }.buttonStyle(.link)
        if let k = gapIndex(m.title) { Button("Change") { decide(k) }.buttonStyle(.link) }
      }.font(.callout)
      if wrong == m.title { sendBack(placeholder: "What is wrong with it?") }
      if let k = gapIndex(m.title), deciding == k { decision(k) }
    }
  }

  /** What the tester saw when it walked the app again after the changes. */
  @ViewBuilder private func retested(_ r: CheckedChanges.Retest) -> some View {
    card {
      Text(r.notWalked ?? "\(r.passed) of \(r.total) test \(r.total == 1 ? "path" : "paths") passed when the app was tested again.").fontWeight(.semibold)
      if !r.others.isEmpty { Text("Also seen, and not one of your gaps:").foregroundStyle(.secondary) }
      ForEach(Array(r.others.enumerated()), id: \.offset) { _, o in
        Text("**\(o.path), step \(o.step).** Expected: \(o.expected) Seen: \(o.seen)").font(.callout)
      }
    }
  }

  @ViewBuilder private func gapRow(_ title: String, detail: String?, button: String) -> some View {
    card {
      HStack { Text(title).fontWeight(.medium); Spacer(); if let k = gapIndex(title) { Button(button) { decide(k) }.buttonStyle(.link) } }
      if let detail { Text(detail).foregroundStyle(.secondary) }
      if let k = gapIndex(title), deciding == k { decision(k) }
    }
  }

  /** Your words go back to the session that made the changes, and the gate runs again. */
  @ViewBuilder private func sendBack(placeholder: String) -> some View {
    TextField(placeholder, text: $words, axis: .vertical).lineLimit(2...6).textFieldStyle(.roundedBorder)
    Button("Change it again") {
      let about = wrong.flatMap { $0.isEmpty ? nil : "About \"\($0)\": " } ?? ""
      helper.answer(repo: repo, run: run, question: open.id, answers: ["No"], comment: about + words)
    }.disabled(words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
  }

  /** A gap decided or changed here: its options, or your own words; it goes back as the changes do. */
  @ViewBuilder private func decision(_ k: Int) -> some View {
    let gap = changes!.gaps[k]
    VStack(alignment: .leading, spacing: 6) {
      Text(markdown(gap.question))
      ForEach(gap.options ?? [], id: \.label) { o in
        Button { picked = o.label } label: {
          HStack { Image(systemName: picked == o.label ? "largecircle.fill.circle" : "circle"); Text(o.label); Spacer() }.contentShape(.rect)
        }.buttonStyle(.plain)
      }
      TextField("Or say it in your own words", text: $ownWords, axis: .vertical).lineLimit(1...4).textFieldStyle(.roundedBorder)
      Button("Make this change") { send(k) }.disabled(chosen == nil)
    }.padding(.top, 6)
  }

  private var chosen: String? {
    let w = ownWords.trimmingCharacters(in: .whitespacesAndNewlines)
    return w.isEmpty ? picked : w
  }

  private func gapIndex(_ title: String) -> Int? { changes?.gaps.firstIndex { $0.title == title } }

  private func decide(_ k: Int) {
    deciding = k; ownWords = ""
    picked = changes?.decisions[k]?.labels.first
  }

  private func send(_ k: Int) {
    guard let changes, let chosen else { return }
    var decisions: [Any] = changes.decisions.map { d -> Any in
      switch d { case .one(let a): a; case .several(let a): a; case nil: NSNull() }
    }
    decisions[k] = chosen
    helper.answer(repo: repo, run: run, question: open.id, answers: ["No"], comment: nil, decisions: decisions)
  }
}

private func steps(_ steps: [String]) -> some View {
  ViewThatFits(in: .horizontal) {
    HStack(spacing: 6) { stepList(steps) }
    VStack(alignment: .leading, spacing: 4) { stepList(steps) }
  }
}

@ViewBuilder private func stepList(_ steps: [String]) -> some View {
  ForEach(Array(steps.enumerated()), id: \.offset) { k, step in
    HStack(spacing: 6) {
      if k > 0 { Image(systemName: "arrow.right").font(.caption).foregroundStyle(.secondary) }
      Text(step).padding(.horizontal, 8).padding(.vertical, 3).background(.background, in: .rect(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(.separator))
    }
  }
}

private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
  VStack(alignment: .leading, spacing: 6, content: content).padding(12).frame(maxWidth: .infinity, alignment: .leading)
    .background(.secondary.opacity(0.06), in: .rect(cornerRadius: 10))
}
