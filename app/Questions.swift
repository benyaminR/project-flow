// The questions a run asks you, one at a time in a sheet over its graph: each with its options and
// attachments, answered by picking or in your own words, and sent together. Nothing is sent until you
// press Send, so an answer can change until then. The sheet goes once the helper says the answers are saved.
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
  /** A plan approval's question carries the plan it shows, and the planning that led to it. */
  let plan: PlanShown?; let planning: Planning?
  /** A gap the tester saw: the mismatch, with its pictures and the second of its video. */
  let mismatch: GapMismatch?
  /** A gap from an architecture finding rated Strong, with its drawings for the pull request. */
  let architecture: ArchitectureDrawings?
}

/** An answer as it was given: your own words or one option, or several picked. */
enum GivenAnswer: Decodable, Equatable {
  case one(String), several([String])
  init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if let list = try? c.decode([String].self) { self = .several(list) } else { self = .one(try c.decode(String.self)) }
  }
  var shown: String { switch self { case .one(let a): a; case .several(let a): a.joined(separator: ", ") } }
}

/** The planning so far: every earlier question with its answer (nil when skipped), and the small things decided for you, as they stand now. */
struct Planning: Decodable, Equatable {
  struct Answered: Decodable, Equatable { let title, question: String; let answer: GivenAnswer? }
  let answers: [Answered]; let decided: [String]
  var isEmpty: Bool { answers.isEmpty && decided.isEmpty }
}

/** What you changed of the planning, as the helper takes it: each by its question's title or the decided sentence, with its new answer. */
func changedAnswers(_ changes: [String: String], of planning: Planning?) -> [[String: Any]] {
  let now = Dictionary((planning?.answers ?? []).map { ($0.title, $0.answer?.shown ?? "") } + (planning?.decided ?? []).map { ($0, $0) }, uniquingKeysWith: { $1 })
  return changes.sorted { $0.key < $1.key }.compactMap { key, value in
    let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return text.isEmpty || text == now[key] ? nil : ["title": key, "answer": text]
  }
}

/** Your earlier answers and the small things decided for you, each with Change; what you change goes with your next answer. */
struct EarlierAnswersView: View {
  let planning: Planning; @Binding var changes: [String: String]
  @State private var changing: String?

  var body: some View {
    DisclosureGroup("Your earlier answers, and \(planning.decided.count) small \(planning.decided.count == 1 ? "thing" : "things") decided for you") {
      VStack(alignment: .leading, spacing: 10) {
        ForEach(Array(planning.answers.enumerated()), id: \.offset) { _, a in row(a.title, title: a.title, question: a.question, now: a.answer?.shown ?? "Skipped") }
        ForEach(Array(planning.decided.enumerated()), id: \.offset) { _, d in row(d, title: nil, question: nil, now: d) }
      }.padding(.top, 4)
    }
  }

  @ViewBuilder private func row(_ key: String, title: String?, question: String?, now: String) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      if let title { Text(title).fontWeight(.medium) }
      if let question { Text(markdown(question)).font(.callout).foregroundStyle(.secondary) }
      if changing == key {
        TextField("What should it be instead?", text: Binding(get: { changes[key] ?? now }, set: { changes[key] = $0 }), axis: .vertical)
          .lineLimit(1...4).textFieldStyle(.roundedBorder).onSubmit { changing = nil }
      } else {
        HStack(alignment: .top) {
          Text(changes[key] ?? now).fontWeight(changes[key] == nil ? .regular : .semibold)
          Spacer()
          if changes[key] == nil { Button("Change") { changing = key }.buttonStyle(.link) } else { Button("Undo") { changes[key] = nil }.buttonStyle(.link) }
        }
      }
    }
  }
}

/** An open question of the run, as an ask node or an agent's round wrote it: answered by its `id`. A round
 * may carry the small things the agent decided by itself, which you can change. */
struct OpenQuestion: Decodable, Equatable, Identifiable {
  let id, item, node, label: String; let isApproval: Bool; let isRound: Bool?; let questions: [AskedQuestion]; let decided: [String]?
  /** A later round: the agent's earlier questions with your answers, and what it decided, which you can change with this answer. */
  let earlier: Planning?
  /** `gaps` are decided one at a time, on a screen of their own; `changes` is the merge approval, and `plan` the plan approval, each on its own screen too. */
  let kind: String?
  /** Half-made decisions, as the app last saved them in the run home. */
  let draft: [GapDraft?]?
}

/** What you have picked or written for one question, until you send it. */
struct Draft: Equatable {
  var picked: [String] = []; var words = ""
  var isEmpty: Bool { picked.isEmpty && words.isBlank }
}

/** What you have answered of one round so far; it stays while you look at the graph. */
struct RoundDraft: Equatable {
  var drafts: [Draft]; var comment = ""
  /** The small things the agent decided, as you keep or change them. */
  var decided: [String]
  var files: [URL] = []
  /** Earlier answers you changed, by their question's title or the decided sentence. */
  var changes: [String: String] = [:]

  init(_ open: OpenQuestion) { drafts = Array(repeating: Draft(), count: open.questions.count); decided = open.decided ?? [] }
}

extension String { var isBlank: Bool { trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } }

/** Open questions of the run, one at a time, centred over the graph: those of one ticket, or all others together. */
struct QuestionSheet: View {
  let helper: Helper; let repo, run: String; let open: [OpenQuestion]
  /** The part of the work each round is about, by its id; none for a question of the whole run. */
  let parts: [String: String]
  @Binding var rounds: [String: RoundDraft]
  let close: () -> Void
  /** Whether the helper still has to say that the answers are saved; until then nothing can change or be sent again. */
  private var isSending: Bool { open.contains { helper.isSending(repo: repo, run: run, question: $0.id) } }
  /** Why an answer of this sheet was refused; the sheet stays, with the answers in it. */
  private var refusal: String? { helper.answerErrors.flatMap { refused in open.contains { $0.id == refused.question } ? refused.errors.joined(separator: "\n") : nil } }
  @State private var at = 0; @State private var changing: Int?; @State private var tallest = CGSize.zero
  @FocusState private var isWriting: Bool

  /** One question of the sheet: which round it is in, and which question of that round. */
  private struct Page { let open: OpenQuestion; let index: Int; var question: AskedQuestion { open.questions[index] } }
  private var pages: [Page] { open.flatMap { o in o.questions.indices.map { Page(open: o, index: $0) } } }

  var body: some View {
    GeometryReader { room in
      ZStack {
        Rectangle().fill(.black.opacity(0.35)).contentShape(.rect).onTapGesture(perform: leave).accessibilityHidden(true)
        if let page = pages.indices.contains(at) ? pages[at] : pages.last {
          VStack(alignment: .leading, spacing: 0) {
            header(page).padding(.horizontal, 30).padding(.top, 24)
            ScrollView {
              content(page).disabled(isSending).padding(.horizontal, 30).padding(.vertical, 16)
                // The sheet never shrinks between questions, so that its buttons stay where they are.
                .onGeometryChange(for: CGSize.self) { $0.size } action: { tallest = .init(width: $0.width, height: $0.width == tallest.width ? max(tallest.height, $0.height) : $0.height) }
            }.frame(height: min(tallest.height, max(120, room.size.height - 210))).scrollBounceBehavior(.basedOnSize)
            footer(page).padding(.horizontal, 30).padding(.bottom, 24).padding(.top, 6)
          }
          .frame(width: max(0, min(680, room.size.width - 48)))
          .background(Color(nsColor: .windowBackgroundColor), in: .rect(cornerRadius: 20))
          .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(Color(nsColor: .separatorColor)) }
          .compositingGroup().shadow(color: .black.opacity(0.3), radius: 30, y: 12)
        }
      }
    }
    .onExitCommand(perform: leave)
    .onChange(of: isSending) { if !isSending && refusal == nil { close() } }
    .onChange(of: pages.count) { at = min(at, max(0, pages.count - 1)) }
  }

  private func header(_ page: Page) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text([pages.count > 1 ? "Question \(min(at, pages.count - 1) + 1) of \(pages.count)" : page.open.label, parts[page.open.id]].compactMap { $0 }.joined(separator: " · ")).foregroundStyle(.secondary)
        Spacer()
        Button("Look at the graph", action: leave).buttonStyle(.link).disabled(isSending)
      }
      if pages.count > 1 {
        HStack(spacing: 6) {
          ForEach(pages.indices, id: \.self) { k in
            Button { go(to: k) } label: {
              Capsule().fill(k == at ? Color.accentColor : isAnswered(pages[k]) ? Color.accentColor.opacity(0.45) : Color(nsColor: .separatorColor))
                .frame(maxWidth: 30).frame(height: 5).padding(.vertical, 5).contentShape(.rect)
            }.buttonStyle(.plain).accessibilityLabel("Question \(k + 1)\(isAnswered(pages[k]) ? ", answered" : "")")
          }
        }
      }
    }
  }

  @ViewBuilder private func content(_ page: Page) -> some View {
    let q = page.question, round = roundBinding(page.open), draft = draftBinding(page)
    VStack(alignment: .leading, spacing: 14) {
      Text(q.title).font(.system(size: 21, weight: .semibold))
      Text(markdown(q.question)).font(.system(size: 15)).fixedSize(horizontal: false, vertical: true)
      if let files = q.attachments, !files.isEmpty {
        FlowRow { ForEach(files, id: \.self) { f in Button(name(of: f), systemImage: "paperclip") { openAttachment(f) } } }
      }
      VStack(spacing: 10) { ForEach(q.options ?? [], id: \.label) { o in option(o, of: q, draft: draft) } }
      if let why = q.why, q.recommended != nil { Text(markdown(why)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
      // Your own words are always an answer, also where there are options.
      let hint = q.options?.isEmpty == false ? "Or answer in your own words" : "Your answer"
      TextField(hint, text: Binding(get: { draft.wrappedValue.words }, set: { draft.wrappedValue = Draft(picked: $0.isEmpty ? draft.wrappedValue.picked : [], words: $0) }),
                prompt: Text(hint).foregroundStyle(.tertiary), axis: .vertical)
        .lineLimit(1...6).textFieldStyle(.plain).padding(10).focused($isWriting)
        .background(Color(nsColor: .controlBackgroundColor), in: .rect(cornerRadius: 9))
        .overlay { RoundedRectangle(cornerRadius: 9).strokeBorder(isWriting ? Color.accentColor : Color(nsColor: .separatorColor)) }
      if page.open.isApproval && draft.wrappedValue.picked == ["No"] {
        VStack(alignment: .leading, spacing: 4) {
          Text("What should change? All of the work goes back, and you are asked again.").foregroundStyle(.secondary)
          TextField("Your comment", text: round.comment, axis: .vertical).lineLimit(2...6).textFieldStyle(.roundedBorder)
        }
      }
      // What belongs to the round as a whole comes with its last question.
      if page.index == page.open.questions.count - 1 {
        if !round.wrappedValue.decided.isEmpty { decidedList(page.open, round) }
        if let earlier = page.open.earlier, !earlier.isEmpty { EarlierAnswersView(planning: earlier, changes: round.changes) }
      }
      if !round.wrappedValue.files.isEmpty {
        FlowRow { ForEach(round.wrappedValue.files, id: \.self) { f in Button(f.lastPathComponent, systemImage: "xmark.circle") { round.wrappedValue.files.removeAll { $0 == f } }.help("Remove") } }
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  private func option(_ o: AskedOption, of q: AskedQuestion, draft: Binding<Draft>) -> some View {
    let isPicked = draft.wrappedValue.picked.contains(o.label), several = q.pick_several == true
    let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
    return Button {
      let picked = draft.wrappedValue.picked
      draft.wrappedValue = Draft(picked: several ? (isPicked ? picked.filter { $0 != o.label } : picked + [o.label]) : isPicked ? [] : [o.label])
    } label: {
      HStack(alignment: .top, spacing: 12) {
        Image(systemName: isPicked ? (several ? "checkmark.square.fill" : "largecircle.fill.circle") : (several ? "square" : "circle"))
          .font(.system(size: 16)).foregroundStyle(isPicked ? Color.accentColor : .secondary)
        VStack(alignment: .leading, spacing: 3) {
          HStack(alignment: .firstTextBaseline) {
            Text(o.label).fontWeight(.semibold)
            Spacer()
            if q.recommended?.labels.contains(o.label) == true { Text("Recommended").font(.caption.weight(.semibold)).foregroundStyle(.green) }
          }
          if let e = o.explanation { Text(markdown(e)).foregroundStyle(.secondary) }
        }.multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
      }
      .padding(14).frame(maxWidth: .infinity, alignment: .leading)
      .background(isPicked ? Color.accentColor.opacity(0.1) : Color(nsColor: .controlBackgroundColor), in: shape)
      .overlay { shape.strokeBorder(isPicked ? Color.accentColor : Color(nsColor: .separatorColor)) }.contentShape(shape)
    }.buttonStyle(.plain).accessibilityAddTraits(isPicked ? .isSelected : [])
  }

  private func footer(_ page: Page) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      // Beside the button, whichever question is shown.
      if let refusal, !isSending { Text(refusal).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true) }
      buttons(page).disabled(isSending)
    }
  }

  private func buttons(_ page: Page) -> some View {
    HStack {
      if page.open.isRound == true { Button("Attach a file", systemImage: "paperclip") { attach(to: page.open) }.labelStyle(.iconOnly).help("Attach a file to your answers") }
      if at > 0 { Button("Back") { go(to: at - 1) } }
      Spacer()
      if pages.count > 1 && pages.contains(where: { !isAnswered($0) && !($0.question.recommended?.labels.isEmpty ?? true) }) {
        Button("Take the recommendation for the rest", action: takeRecommendations)
      }
      // The last question sends; so does any other once every one is answered.
      if at < pages.count - 1 && !isComplete {
        Button("Next") { go(to: at + 1) }.keyboardShortcut(.return, modifiers: .command).buttonStyle(.borderedProminent).disabled(!isAnswered(page))
      } else {
        Button(isSending ? "Sending…" : pages.count > 1 ? "Send all \(pages.count) answers" : "Send", action: send).keyboardShortcut(.return, modifiers: .command).buttonStyle(.borderedProminent).disabled(!isComplete)
      }
    }.controlSize(.large)
  }

  /** The small things the agent decided by itself: listed, each with Change. */
  private func decidedList(_ open: OpenQuestion, _ round: Binding<RoundDraft>) -> some View {
    let decided = round.wrappedValue.decided
    return DisclosureGroup("\(decided.count) small \(decided.count == 1 ? "thing" : "things") decided for you") {
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(decided.enumerated()), id: \.offset) { k, d in
          if changing == k {
            TextField("What should it be instead?", text: Binding(get: { d }, set: { round.wrappedValue.decided[k] = $0 }), axis: .vertical)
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

  private func round(of open: OpenQuestion) -> RoundDraft { rounds[open.id] ?? RoundDraft(open) }
  private func roundBinding(_ open: OpenQuestion) -> Binding<RoundDraft> { Binding(get: { round(of: open) }, set: { rounds[open.id] = $0 }) }
  private func draftBinding(_ page: Page) -> Binding<Draft> {
    let round = roundBinding(page.open)
    return Binding(get: { round.wrappedValue.drafts[page.index] }, set: { round.wrappedValue.drafts[page.index] = $0 })
  }

  private func isAnswered(_ page: Page) -> Bool {
    let round = round(of: page.open), draft = round.drafts[page.index]
    return !draft.isEmpty && !(page.open.isApproval && draft.picked == ["No"] && round.comment.isBlank)
  }
  private var isComplete: Bool { pages.allSatisfy(isAnswered) }

  /** Closes the sheet, but not while its answers are being sent: a refusal would go unseen. */
  private func leave() { if !isSending { close() } }

  private func go(to page: Int) { isWriting = false; changing = nil; at = page }

  /** Takes the recommendation for every question you haven't answered, and shows the last one; you send them yourself. */
  private func takeRecommendations() {
    for page in pages where draftBinding(page).wrappedValue.isEmpty {
      if let labels = page.question.recommended?.labels, !labels.isEmpty { draftBinding(page).wrappedValue.picked = page.question.pick_several == true ? labels : [labels[0]] }
    }
    go(to: pages.firstIndex { !isAnswered($0) } ?? pages.count - 1)
  }

  private func attach(to open: OpenQuestion) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = true; panel.canChooseDirectories = false
    if panel.runModal() == .OK { var round = round(of: open); round.files += panel.urls.filter { !round.files.contains($0) }; rounds[open.id] = round }
  }

  /** Sends every round's answers; the run takes each up by itself, and the sheet goes once the helper saved them. */
  private func send() {
    if isSending { return }
    for o in open {
      let round = round(of: o)
      let answers: [Any] = zip(round.drafts, o.questions).map { d, q in
        if !d.words.isBlank { return d.words }
        return q.pick_several == true ? d.picked : d.picked.first ?? ""
      }
      let kept = round.decided.enumerated().map { k, d in d.isBlank ? o.decided?[k] ?? d : d }
      helper.answer(repo: repo, run: run, question: o.id, answers: answers, comment: o.isApproval && round.drafts.first?.picked == ["No"] ? round.comment : nil,
                    decided: o.decided == nil ? nil : kept, attachments: round.files.map(\.path), changed: changedAnswers(round.changes, of: o.earlier))
    }
  }

  private func name(of attachment: String) -> String { URL(string: attachment)?.scheme?.hasPrefix("http") == true ? attachment : URL(filePath: attachment).lastPathComponent }
  private func openAttachment(_ f: String) {
    if let url = URL(string: f), url.scheme?.hasPrefix("http") == true { NSWorkspace.shared.open(url) } else { NSWorkspace.shared.open(URL(filePath: f)) }
  }
}

/** Views in a row that goes on in the next line where it is full. */
struct FlowRow: Layout {
  var spacing = 8.0
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { place(subviews, in: proposal.width ?? .infinity).size }
  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    for (view, at) in zip(subviews, place(subviews, in: bounds.width).points) {
      view.place(at: .init(x: bounds.minX + at.x, y: bounds.minY + at.y), proposal: .init(width: min(bounds.width, view.sizeThatFits(.unspecified).width), height: nil))
    }
  }
  private func place(_ views: Subviews, in width: Double) -> (points: [CGPoint], size: CGSize) {
    var points: [CGPoint] = [], x = 0.0, y = 0.0, line = 0.0, widest = 0.0
    for view in views {
      let size = view.sizeThatFits(.unspecified), w = min(size.width, width)
      if x > 0 && x + w > width { x = 0; y += line + spacing; line = 0 }
      points.append(.init(x: x, y: y)); widest = max(widest, x + w); x += w + spacing; line = max(line, size.height)
    }
    return (points, .init(width: widest, height: y + line))
  }
}
