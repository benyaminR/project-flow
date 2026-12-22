// The plan screen: the spec, what you get once it is merged, the plan's issues as a graph, and your
// answers and the small things decided for you during planning. You approve and start, approve and
// start later, or say what to change: in one issue, in the whole plan, or in an earlier answer.
// Nothing is built before you approve; the spec and its issues are already on GitHub.
import SwiftUI

/** One issue of the plan, as the planning agent wrote it. */
struct PlanIssue: Decodable, Equatable { let id: PlanId; let number: Int?; let title: String; let body: String? }

/** The plan's spec issue: its number once it is on GitHub, and its title. */
struct PlanSpec: Decodable, Equatable { let number: Int?; let title: String? }

/** An issue's id: a number for an issue that exists, a short name for a new one. */
enum PlanId: Decodable, Equatable, CustomStringConvertible {
  case number(Int), name(String)
  init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if let n = try? c.decode(Int.self) { self = .number(n) } else { self = .name(try c.decode(String.self)) }
  }
  var description: String { switch self { case .number(let n): String(n); case .name(let s): s } }
}

/** A plan approval's plan: what you get, its issues, and the issues laid out as a graph by the helper. */
struct PlanShown: Decodable, Equatable {
  let summary: String; let issues: [PlanIssue]; let graph: ItemGraph?; let spec: PlanSpec?
  /** Small things the planning agent decided after its last round. */
  let decided: [String]?
}

struct PlanApprovalView: View {
  let helper: Helper; let repo: String; let run: String; let open: OpenQuestion
  /** The issue a change is asked for, or "" for the whole plan; nil while no change is being asked for. */
  @State private var changing: String?
  @State private var words = ""
  @State private var picked: String?
  /** Earlier answers and small things decided you changed here, by their question's title or the decided sentence. */
  @State private var changes: [String: String] = [:]

  private var plan: PlanShown? { open.questions.first?.plan }
  /** The planning's answers and what was decided, with what the planning agent decided after its last round. */
  private var planning: Planning? {
    let shown = open.questions.first?.planning
    let all = Planning(answers: shown?.answers ?? [], decided: (shown?.decided ?? []) + (plan?.decided ?? []))
    return all.isEmpty ? nil : all
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        if let plan {
          if let spec = plan.spec, let title = spec.title {
            Text(spec.number.map { "Spec #\($0): \(title)" } ?? title).font(.headline).foregroundStyle(.secondary)
          }
          Text("What you get").font(.title3.weight(.semibold))
          Text(markdown(plan.summary)).fixedSize(horizontal: false, vertical: true)
          Text("\(plan.issues.count) \(plan.issues.count == 1 ? "issue" : "issues")").font(.title3.weight(.semibold))
          if let g = plan.graph { graph(g) }
          if let id = picked, let issue = plan.issues.first(where: { $0.id.description == id }) { issuePanel(issue) }
          if let planning {
            EarlierAnswersView(planning: planning, changes: $changes)
            if !changedAnswers(changes, of: planning).isEmpty {
              Button("Work these changes into the plan") { sendNo() }
            }
          }
        } else {
          Text("The plan couldn't be read.").foregroundStyle(.orange)
        }
        if let refused = helper.answerErrors, refused.question == open.id { Text(refused.errors.joined(separator: "\n")).foregroundStyle(.orange) }
        if let changing { changeField(changing) }
        HStack(spacing: 12) {
          Button("Approve and start") { answer("Yes") }.buttonStyle(.borderedProminent).keyboardShortcut(.return, modifiers: .command)
          Button("Approve and start later") { answer("Later") }
          Button("Change the plan…") { changing = ""; words = "" }
        }
        Text("Nothing is built before you approve.").font(.callout).foregroundStyle(.secondary)
      }.padding(.horizontal, 28).padding(.vertical, 18).frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  /** The issues as boxes, each after what it waits for; click one to read it and to ask for a change to it. */
  private func graph(_ g: ItemGraph) -> some View {
    ZStack(alignment: .topLeading) {
      Path { p in
        for e in g.edges {
          let m = (e.x1 + e.x2) / 2
          p.move(to: .init(x: e.x1, y: e.y1)); p.addCurve(to: .init(x: e.x2, y: e.y2), control1: .init(x: m, y: e.y1), control2: .init(x: m, y: e.y2))
        }
      }.stroke(Color(nsColor: .tertiaryLabelColor), lineWidth: 1.5)
      ForEach(g.items) { i in
        Button { picked = picked == i.id ? nil : i.id } label: { Box(name: i.title, status: "pending", small: i.id, selected: picked == i.id) }
          .buttonStyle(.plain).offset(x: i.x, y: i.y)
      }
    }.frame(width: g.width, height: g.height, alignment: .topLeading)
  }

  private func issuePanel(_ issue: PlanIssue) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Text(issue.number.map { "#\($0) \(issue.title)" } ?? issue.title).font(.headline)
        Spacer()
        Button("Change this issue…") { changing = issue.title; words = "" }
      }
      if let body = issue.body { Text(markdown(body)).font(.callout).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) }
    }.padding(14).background(.quaternary.opacity(0.4), in: .rect(cornerRadius: 10))
  }

  /** What to change, in one issue or in the whole plan: it goes back to the plan, which is shown again. */
  private func changeField(_ issue: String) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(issue.isEmpty ? "What should change in the plan?" : "What should change in \u{201C}\(issue)\u{201D}?").foregroundStyle(.secondary)
      TextField("Your words", text: $words, axis: .vertical).lineLimit(2...6).textFieldStyle(.roundedBorder)
      HStack {
        Button("Send") { sendNo() }.disabled(words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        Button("Cancel") { changing = nil }
      }
    }
  }

  /** The No that sends the plan back, with everything asked for on this screen at once: what to change in an issue
   * or the whole plan, and earlier answers changed here, which go back to the planning session; a small thing the
   * planning agent decided after its last round goes back in words. */
  private func sendNo() {
    let late = Set(plan?.decided ?? [])
    let all = planning.map { changedAnswers(changes, of: $0) } ?? []
    let inRounds = all.filter { !late.contains($0["title"] as? String ?? "") }
    var lines = all.filter { late.contains($0["title"] as? String ?? "") }.map { "Change \u{201C}\($0["title"] ?? "")\u{201D} to \u{201C}\($0["answer"] ?? "")\u{201D}." }
    if let changing, !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      lines.insert(changing.isEmpty ? words : "\(changing): \(words)", at: 0)
    }
    helper.answer(repo: repo, run: run, question: open.id, answers: ["No"], comment: lines.isEmpty ? nil : lines.joined(separator: "\n"), changed: inRounds)
    changes = [:]
    changing = nil
  }

  private func answer(_ label: String) { helper.answer(repo: repo, run: run, question: open.id, answers: [label], comment: nil) }
}
