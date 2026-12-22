// The questions a run asks you: each with its options and attachments, answered in your own words or
// by picking, and sent together. Nothing is sent until you press Send, so an answer can change until then.
import AppKit
import SwiftUI

/** Text that may hold inline Markdown, as an agent writes it; plain text if it can't be read. */
func markdown(_ text: String) -> AttributedString {
  (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
}

/** One option of a question. */
struct AskedOption: Decodable, Equatable {
  let label: String; let explanation: String?
  /** What choosing it would do, step by step; and whether choosing it changes nothing. */
  let diagram: [String]?; let needs_no_work: Bool?
}

/** A recommendation: one option's label, or several when several can be picked. */
enum Recommended: Decodable, Equatable {
  case one(String), several([String])
  init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if let list = try? c.decode([String].self) { self = .several(list) } else { self = .one(try c.decode(String.self)) }
  }
  var labels: [String] { switch self { case .one(let l): [l]; case .several(let l): l } }
}

/** One question, in the question format. */
struct AskedQuestion: Decodable, Equatable {
  let title, question: String; let options: [AskedOption]?; let recommended: Recommended?; let why: String?
  let pick_several: Bool?; let attachments: [String]?
  /** What happens today, step by step; the longer explanation; a tag such as "fix before merging"; whether it may wait. */
  let diagram: [String]?; let explain_more: String?; let label: String?; let can_skip: Bool?
  /** The merge approval's question carries the changes it shows. */
  let changes: CheckedChanges?
  /** A merge approval that merges: its pull request, why the last Merge failed, and why Merge is off. */
  let merge: MergeStatus?
  /** A plan approval's question carries the plan it shows. */
  let plan: PlanShown?
}

/** An open question of the run, as an ask node or an agent's round wrote it: answered by its `id`. A round
 * may carry the small things the agent decided by itself, which you can change. */
struct OpenQuestion: Decodable, Equatable, Identifiable {
  let id, item, node, label: String; let isApproval: Bool; let isRound: Bool?; let questions: [AskedQuestion]; let decided: [String]?
  /** `gaps` are decided one at a time, on a screen of their own; `changes` is the merge approval, and `plan` the plan approval, each on its own screen too. */
  let kind: String?
  /** Half-made decisions, as the app last saved them in the run home. */
  let draft: [GapDraft?]?
}

/** What you have picked or written for one question, until you send it. */
private struct Draft: Equatable { var picked: [String] = []; var words = "" }

struct QuestionsView: View {
  let helper: Helper; let repo: String; let run: String; let open: OpenQuestion
  @State private var drafts: [Draft] = []
  @State private var comment = ""
  /** The small things the agent decided, as you keep or change them, and the one you are changing. */
  @State private var decided: [String] = []
  @State private var changing: Int?
  @State private var files: [URL] = []

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      ForEach(Array(open.questions.enumerated()), id: \.offset) { k, q in question(k, q) }
      if open.isApproval && drafts.first?.picked == ["No"] {
        VStack(alignment: .leading, spacing: 4) {
          Text("What should change? All of the work goes back, and you are asked again.").foregroundStyle(.secondary)
          TextField("Your comment", text: $comment, axis: .vertical).lineLimit(2...6).textFieldStyle(.roundedBorder)
        }
      }
      if !decided.isEmpty { decidedList }
      if let refused = helper.answerErrors, refused.question == open.id { Text(refused.errors.joined(separator: "\n")).foregroundStyle(.orange) }
      if !files.isEmpty {
        HStack { ForEach(files, id: \.self) { f in Button(f.lastPathComponent, systemImage: "xmark.circle") { files.removeAll { $0 == f } }.help("Remove") } }
      }
      HStack {
        if open.isRound == true { Button("Attach a file", systemImage: "paperclip") { attach() } }
        Spacer()
        if open.questions.count > 1 && hasRecommendationLeft { Button("Take your recommendation for the rest") { takeRecommendations() } }
        Button(open.questions.count > 1 ? "Send all \(open.questions.count) answers" : "Send") { send() }
          .keyboardShortcut(.return, modifiers: .command).buttonStyle(.borderedProminent).disabled(!isComplete)
      }
    }
    .padding(16).background(.orange.opacity(0.08), in: .rect(cornerRadius: 12))
    .onAppear {
      if drafts.count != open.questions.count { drafts = Array(repeating: Draft(), count: open.questions.count) }
      if decided.count != (open.decided?.count ?? 0) { decided = open.decided ?? [] }
    }
  }

  /** The small things the agent decided by itself: listed, each with Change. */
  private var decidedList: some View {
    DisclosureGroup("\(decided.count) small \(decided.count == 1 ? "thing" : "things") decided for you") {
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(decided.enumerated()), id: \.offset) { k, d in
          if changing == k {
            TextField("What should it be instead?", text: Binding(get: { decided[k] }, set: { decided[k] = $0 }), axis: .vertical)
              .lineLimit(1...4).textFieldStyle(.roundedBorder).onSubmit { changing = nil }
          } else {
            HStack(alignment: .top) {
              Text(d).fontWeight(d == open.decided?[k] ? .regular : .semibold)
              Spacer()
              Button("Change") { changing = k }.buttonStyle(.link)
            }
          }
        }
      }.padding(.top, 4)
    }
  }

  /** Questions you haven't answered yet that have a recommendation. */
  private var hasRecommendationLeft: Bool {
    zip(drafts, open.questions).contains { d, q in isEmpty(d) && !(q.recommended?.labels.isEmpty ?? true) }
  }

  /** Takes the recommendation for every question you haven't answered; you send them yourself. */
  private func takeRecommendations() {
    for (k, q) in open.questions.enumerated() where k < drafts.count && isEmpty(drafts[k]) {
      if let labels = q.recommended?.labels, !labels.isEmpty { drafts[k].picked = q.pick_several == true ? labels : [labels[0]] }
    }
  }

  private func isEmpty(_ d: Draft) -> Bool { d.picked.isEmpty && d.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

  private func attach() {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = true; panel.canChooseDirectories = false
    if panel.runModal() == .OK { files += panel.urls.filter { !files.contains($0) } }
  }

  @ViewBuilder private func question(_ k: Int, _ q: AskedQuestion) -> some View {
    let draft = Binding(get: { k < drafts.count ? drafts[k] : Draft() }, set: { if k < drafts.count { drafts[k] = $0 } })
    VStack(alignment: .leading, spacing: 8) {
      Text(q.title).font(.headline)
      Text(markdown(q.question))
      if let files = q.attachments, !files.isEmpty {
        HStack { ForEach(files, id: \.self) { f in Button(URL(string: f)?.scheme?.hasPrefix("http") == true ? f : URL(filePath: f).lastPathComponent, systemImage: "paperclip") { openAttachment(f) } } }
      }
      ForEach(q.options ?? [], id: \.label) { o in
        let isPicked = draft.wrappedValue.picked.contains(o.label)
        Button {
          var d = draft.wrappedValue
          if q.pick_several == true { d.picked = isPicked ? d.picked.filter { $0 != o.label } : d.picked + [o.label] } else { d.picked = isPicked ? [] : [o.label] }
          d.words = ""; draft.wrappedValue = d
        } label: {
          HStack(alignment: .top, spacing: 8) {
            Image(systemName: isPicked ? (q.pick_several == true ? "checkmark.square.fill" : "largecircle.fill.circle") : (q.pick_several == true ? "square" : "circle"))
            VStack(alignment: .leading, spacing: 2) {
              HStack { Text(o.label).fontWeight(.medium); if q.recommended?.labels.contains(o.label) == true { Text("Recommended").font(.caption).foregroundStyle(.secondary) } }
              if let e = o.explanation { Text(e).foregroundStyle(.secondary) }
            }
          }.frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
        }.buttonStyle(.plain)
      }
      if let why = q.why, q.recommended != nil { Text(why).font(.callout).foregroundStyle(.secondary) }
      // Your own words are always an answer, also where there are options.
      TextField(q.options?.isEmpty == false ? "Or answer in your own words" : "Your answer", text: Binding(get: { draft.wrappedValue.words }, set: { var d = draft.wrappedValue; d.words = $0; if !$0.isEmpty { d.picked = [] }; draft.wrappedValue = d }), axis: .vertical)
        .lineLimit(1...6).textFieldStyle(.roundedBorder)
    }
  }

  private var isComplete: Bool {
    drafts.count == open.questions.count && drafts.allSatisfy { !$0.picked.isEmpty || !$0.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
      && !(open.isApproval && drafts.first?.picked == ["No"] && comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
  }

  private func send() {
    let answers: [Any] = zip(drafts, open.questions).map { d, q in
      if !d.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return d.words }
      return q.pick_several == true ? d.picked : d.picked.first ?? ""
    }
    let kept = decided.enumerated().map { k, d in d.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? open.decided?[k] ?? d : d }
    helper.answer(repo: repo, run: run, question: open.id, answers: answers, comment: open.isApproval && drafts.first?.picked == ["No"] ? comment : nil,
                  decided: open.decided == nil ? nil : kept, attachments: files.map(\.path))
  }

  private func openAttachment(_ f: String) {
    if let url = URL(string: f), url.scheme?.hasPrefix("http") == true { NSWorkspace.shared.open(url) } else { NSWorkspace.shared.open(URL(filePath: f)) }
  }
}
