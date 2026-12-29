// The plan screen: the spec, what you get once it is merged, the plan's issues as a graph, its design, and your
// answers and the small things decided for you during planning. You approve and start, approve and
// start later, or say what to change: in one issue, in the whole plan, or in an earlier answer.
// Nothing is built before you approve; the spec and its issues are already on GitHub.
import SwiftUI

/** One issue of the plan, as the planning agent wrote it. */
struct PlanIssue: Decodable, Equatable { let id: PlanId; let number: Int?; let title: String; let body: String? }

/** The plan's spec issue: its number once it is on GitHub, and its title. */
struct PlanSpec: Decodable, Equatable { let number: Int?; let title: String? }

/** An issue's id: a number for an issue that exists, a short name for a new one. */
enum PlanId: Codable, Equatable, CustomStringConvertible {
  case number(Int), name(String)
  init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if let n = try? c.decode(Int.self) { self = .number(n) } else { self = .name(try c.decode(String.self)) }
  }
  func encode(to encoder: Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self { case .number(let n): try c.encode(n); case .name(let s): try c.encode(s) }
  }
  var description: String { switch self { case .number(let n): String(n); case .name(let s): s } }
}

/** One step of a test path: what to do, and what you should see. */
struct TestStep: Codable, Equatable { var `do`: String; var see: String }

/** A way through the app the tester walks: what it needs to start, its steps, and what it needs that is missing. */
struct TestPath: Codable, Equatable, Identifiable {
  var id: String; var title: String; var needs: String; var steps: [TestStep]; var missing: [String]?
  /** The issue it is walked with before that one is merged, and the sound file its test mic hears: kept as the plan has them. */
  var issue: PlanId? = nil; var mic_file: String? = nil
  /** The test path as the answer sends it. */
  var answerFields: [String: Any] {
    var path: [String: Any] = ["id": id, "title": title, "needs": needs, "steps": steps.map { ["do": $0.do, "see": $0.see] }]
    if let missing, !missing.isEmpty { path["missing"] = missing }
    if let issue { path["issue"] = issue.description }
    if let mic_file { path["mic_file"] = mic_file }
    return path
  }
}

/** The test setup the plan wrote, the first time something is to be tested: approved with the plan. */
struct TestSetup: Decodable, Equatable { let file: String; let text: String }

/** A screen the plan changes, and the page in the run home that shows how it looks; no page when the agents decide. */
struct DesignedScreen: Decodable, Equatable, Identifiable { let id: String; let title: String; let file: String?; let from: String? }

/** How the screens the plan changes look: approved with the plan. */
struct PlanDesign: Decodable, Equatable { let screens: [DesignedScreen] }

/** A plan approval's plan: what you get, its issues, and the issues laid out as a graph by the helper; its design; its test paths, or why it has none, and a new test setup. */
struct PlanShown: Decodable, Equatable {
  let summary: String; let issues: [PlanIssue]; let graph: ItemGraph?; let spec: PlanSpec?
  let design: PlanDesign?
  let test_paths: [TestPath]?; let no_test_paths: String?; let test_setup: TestSetup?
  /** Small things the planning agent decided after its last round. */
  let decided: [String]?
}

struct PlanApprovalView: View {
  let helper: Helper; let repo: String; let run: String; let open: OpenQuestion
  /** The issue a change is asked for, or "" for the whole plan; nil while no change is being asked for. */
  @State private var changing: String?
  @State private var words = ""
  @State private var picked: String?
  /** The test paths as they are being changed here; nil until the first change, so that the plan's own go unchanged. */
  @State private var paths: [TestPath]?
  /** Earlier answers and small things decided you changed here, by their question's title or the decided sentence. */
  @State private var changes: [String: String] = [:]

  private var plan: PlanShown? { open.questions.first?.plan }
  private var shownPaths: [TestPath] { paths ?? plan?.test_paths ?? [] }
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
          if let design = plan.design, !design.screens.isEmpty { designPanel(design) }
          testPaths(plan)
          if let setup = plan.test_setup { testSetup(setup) }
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

  /** How each changed screen looks: open its page in the browser. A suggested design is approved with the plan, and a
   * screen left to the agents says that nobody can check it. */
  private func designPanel(_ design: PlanDesign) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("Design").font(.title3.weight(.semibold))
      if design.screens.contains(where: { $0.from == "suggested" }) {
        Text("Suggested with the plan: approving the plan approves it.").font(.callout).foregroundStyle(.secondary)
      }
      ForEach(design.screens) { screen in
        HStack(alignment: .firstTextBaseline) {
          Text(screen.title).font(.headline)
          if let file = screen.file {
            Button("Open in the browser", systemImage: "safari") { NSWorkspace.shared.open(URL(filePath: file)) }.buttonStyle(.link)
          } else {
            Text("Left to the agents: they decide how it looks, and the tester can't check it.").font(.callout).foregroundStyle(.orange)
          }
        }
      }
    }.padding(14).frame(maxWidth: .infinity, alignment: .leading).background(.quaternary.opacity(0.4), in: .rect(cornerRadius: 10))
  }

  /** What will be tested, in plain steps, under the issue it is tested with: change, add or remove test paths here, and
   * they are approved with the plan. */
  @ViewBuilder private func testPaths(_ plan: PlanShown) -> some View {
    Text("What will be tested").font(.title3.weight(.semibold))
    if shownPaths.isEmpty {
      Text(plan.no_test_paths ?? "Nothing will be tested.").foregroundStyle(.secondary)
    }
    let isWith = { (path: TestPath, issue: PlanIssue) in path.issue.map { [issue.id.description, issue.number.map(String.init)].contains($0.description) } ?? false }
    if !shownPaths.isEmpty {
      Text("Each issue is tested in the app before it joins the rest, and everything is tested again at the end.").foregroundStyle(.secondary)
      ForEach(plan.issues, id: \.id.description) { issue in
        pathGroup(issue.number.map { "#\($0) \(issue.title)" } ?? issue.title, empty: "No test in the app of its own.") { isWith($0, issue) }
      }
      pathGroup("Only at the end, once everything is built", empty: nil) { path in !plan.issues.contains { isWith(path, $0) } }
    }
    Button("Add a test path") {
      var all = shownPaths
      all.append(TestPath(id: "added-\(UUID().uuidString.prefix(8).lowercased())", title: "", needs: "", steps: [TestStep(do: "", see: "")], missing: nil))
      paths = all
    }
  }

  /** The test paths that belong together, under a heading; without any, `empty` says so, or nothing is shown. */
  @ViewBuilder private func pathGroup(_ title: String, empty: String?, isIn: (TestPath) -> Bool) -> some View {
    let paths = Array(shownPaths.enumerated()).filter { isIn($0.element) }
    if !paths.isEmpty || empty != nil {
      Text(title).font(.headline).padding(.top, 8)
      if paths.isEmpty, let empty { Text(empty).font(.callout).foregroundStyle(.secondary) }
      ForEach(paths, id: \.element.id) { i, path in pathPanel(i, path) }
    }
  }

  private func pathPanel(_ i: Int, _ path: TestPath) -> some View {
    let edit = { (change: (inout TestPath) -> Void) in var all = shownPaths; change(&all[i]); paths = all }
    let text = { (value: String, set: @escaping (inout TestPath, String) -> Void) in Binding(get: { value }, set: { v in edit { set(&$0, v) } }) }
    return VStack(alignment: .leading, spacing: 8) {
      HStack {
        TextField("What the user does", text: text(path.title) { $0.title = $1 }).font(.headline).textFieldStyle(.plain)
        Spacer()
        Button("Remove") { var all = shownPaths; all.remove(at: i); paths = all }
      }
      TextField("What it needs to start", text: text(path.needs) { $0.needs = $1 }).foregroundStyle(.secondary).textFieldStyle(.plain)
      ForEach(Array(path.steps.enumerated()), id: \.offset) { s, step in
        HStack(alignment: .firstTextBaseline) {
          Text("\(s + 1).").foregroundStyle(.secondary)
          TextField("Do", text: text(step.do) { $0.steps[s].do = $1 }).textFieldStyle(.roundedBorder)
          Text("→").foregroundStyle(.secondary)
          TextField("You see", text: text(step.see) { $0.steps[s].see = $1 }).textFieldStyle(.roundedBorder)
          Button { edit { $0.steps.remove(at: s) } } label: { Image(systemName: "minus.circle") }.buttonStyle(.plain).disabled(path.steps.count == 1)
        }
      }
      Button("Add a step") { edit { $0.steps.append(TestStep(do: "", see: "")) } }.buttonStyle(.link)
      if let missing = path.missing, !missing.isEmpty {
        Text("Needs what is missing: \(missing.joined(separator: ", ")). You can approve anyway; this test path is then not tested.").font(.callout).foregroundStyle(.orange)
      }
      if let mic_file = path.mic_file {
        Text("The app hears the file \(mic_file) instead of the microphone. The real microphone is yours to try, on an iPhone.").font(.callout).foregroundStyle(.secondary)
      }
    }.padding(14).background(.quaternary.opacity(0.4), in: .rect(cornerRadius: 10))
  }

  /** The test setup the plan wrote: how the app starts on this Mac, approved once, with this plan. */
  private func testSetup(_ setup: TestSetup) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("Test setup").font(.title3.weight(.semibold))
      Text("Written for this repo as \(setup.file). Approving the plan approves it; later runs use it without asking.").font(.callout).foregroundStyle(.secondary)
      Text(setup.text).font(.callout.monospaced()).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        .padding(12).frame(maxWidth: .infinity, alignment: .leading).background(.quaternary.opacity(0.4), in: .rect(cornerRadius: 10))
    }
  }

  /** Approves the plan; test paths changed here go with it. */
  private func answer(_ label: String) {
    helper.answer(repo: repo, run: run, question: open.id, answers: [label], comment: nil, testPaths: paths?.map(\.answerFields))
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
}
