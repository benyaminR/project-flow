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
}

/** An open question of the run, as an ask node wrote it: answered by its `id`. */
struct OpenQuestion: Decodable, Equatable, Identifiable {
  let id, item, node, label: String; let isApproval: Bool; let questions: [AskedQuestion]
  /** `gaps` are decided one at a time, on a screen of their own. */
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

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      ForEach(Array(open.questions.enumerated()), id: \.offset) { k, q in question(k, q) }
      if open.isApproval && drafts.first?.picked == ["No"] {
        VStack(alignment: .leading, spacing: 4) {
          Text("What should change? All of the work goes back, and you are asked again.").foregroundStyle(.secondary)
          TextField("Your comment", text: $comment, axis: .vertical).lineLimit(2...6).textFieldStyle(.roundedBorder)
        }
      }
      if let refused = helper.answerErrors, refused.question == open.id { Text(refused.errors.joined(separator: "\n")).foregroundStyle(.orange) }
      HStack { Spacer(); Button("Send") { send() }.keyboardShortcut(.return, modifiers: .command).buttonStyle(.borderedProminent).disabled(!isComplete) }
    }
    .padding(16).background(.orange.opacity(0.08), in: .rect(cornerRadius: 12))
    .onAppear { if drafts.count != open.questions.count { drafts = Array(repeating: Draft(), count: open.questions.count) } }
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
    helper.answer(repo: repo, run: run, question: open.id, answers: answers, comment: open.isApproval && drafts.first?.picked == ["No"] ? comment : nil)
  }

  private func openAttachment(_ f: String) {
    if let url = URL(string: f), url.scheme?.hasPrefix("http") == true { NSWorkspace.shared.open(url) } else { NSWorkspace.shared.open(URL(filePath: f)) }
  }
}
