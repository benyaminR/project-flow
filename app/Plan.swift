// The plan screen: what you get once it is merged, and the plan's issues as a graph. You approve and
// start, approve and start later, or say what to change, in one issue or in the whole plan; nothing is
// built before you approve.
import SwiftUI

/** One issue of the plan, as the planning agent wrote it. */
struct PlanIssue: Decodable, Equatable { let id: PlanId; let title: String; let body: String? }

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
struct PlanShown: Decodable, Equatable { let summary: String; let issues: [PlanIssue]; let graph: ItemGraph? }

struct PlanApprovalView: View {
  let helper: Helper; let repo: String; let run: String; let open: OpenQuestion
  /** The issue a change is asked for, or "" for the whole plan; nil while no change is being asked for. */
  @State private var changing: String?
  @State private var words = ""
  @State private var picked: String?

  private var plan: PlanShown? { open.questions.first?.plan }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        if let plan {
          Text("What you get").font(.title3.weight(.semibold))
          Text(markdown(plan.summary)).fixedSize(horizontal: false, vertical: true)
          Text("\(plan.issues.count) \(plan.issues.count == 1 ? "issue" : "issues")").font(.title3.weight(.semibold))
          if let g = plan.graph { graph(g) }
          if let id = picked, let issue = plan.issues.first(where: { $0.id.description == id }) { issuePanel(issue) }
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
        Text(issue.title).font(.headline)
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
        Button("Send") {
          let comment = issue.isEmpty ? words : "\(issue): \(words)"
          helper.answer(repo: repo, run: run, question: open.id, answers: ["No"], comment: comment)
          changing = nil
        }.disabled(words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        Button("Cancel") { changing = nil }
      }
    }
  }

  private func answer(_ label: String) { helper.answer(repo: repo, run: run, question: open.id, answers: [label], comment: nil) }
}
