// The start screen: one box with your idea, the project it is for and the design it should follow. A
// project that isn't on GitHub yet gets its repo from here, with one button.
import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct StartView: View {
  let helper: Helper; let choose: () -> Void
  @State private var repo: String?; @State private var flow: String?
  @State private var fields: [String: String] = [:]; @State private var flags: [String: Bool] = [:]
  /** The attached design: paths of files, and links. */
  @State private var design: [String] = []
  @State private var link: String?; @State private var isNewProject = false; @State private var isDropping = false
  private var repos: [String] { helper.repos.compactMap(\.path) }
  private var flows: [FlowChoice] { repo.flatMap { helper.flows[$0] } ?? [] }
  private var choice: FlowChoice? { flows.first { $0.name == flow } }
  private var project: ProjectState { repo.flatMap { helper.projects[$0] } ?? .ready }
  /** The input the box is for: the first text the flow needs. */
  private var idea: FlowField? { choice?.inputs.first { $0.type == "string" && $0.default == nil } ?? choice?.inputs.first { $0.type == "string" } }
  private var designField: FlowField? { choice?.inputs.first { $0.type == "files" } }
  /** What else the flow takes; a flow of the project's own may take anything. */
  private var others: [FlowField] { choice?.inputs.filter { $0 != idea && $0 != designField } ?? [] }
  private var ideaText: Binding<String> { Binding(get: { fields[idea?.name ?? ""] ?? "" }, set: { if let idea { fields[idea.name] = $0 } }) }

  var body: some View {
    GeometryReader { room in
      ScrollView {
        VStack(spacing: 18) {
          Text("What do you want to build?").font(.system(size: 28, weight: .semibold))
          if let problem = helper.toolProblem { ToolProblemView(problem: problem, isChecking: helper.isCheckingTools) { helper.checkTools() } }
          if helper.isStarting { HStack(spacing: 8) { ProgressView().controlSize(.small); Text("Finding Node in your shell…").foregroundStyle(.secondary) } }
          box
          if isNewProject { NewRepoView(helper: helper, folder: nil) { isNewProject = false } }
          else if let repo, project != .ready { NewRepoView(helper: helper, folder: repo, cancel: nil).id(repo) }
          problems
          if !others.isEmpty { VStack(alignment: .leading, spacing: 14) { ForEach(others, id: \.name) { fieldView($0) } }.frame(maxWidth: .infinity, alignment: .leading) }
          Text(designField == nil ? "You can also drop a file anywhere." : "You can also paste a link or an issue number, or drop files anywhere.").font(.callout).foregroundStyle(.secondary)
        }
        .frame(maxWidth: 720).padding(30).frame(maxWidth: .infinity, minHeight: room.size.height)
      }.scrollBounceBehavior(.basedOnSize)
    }
    .overlay { if isDropping { RoundedRectangle(cornerRadius: 14).strokeBorder(Color.accentColor, style: .init(lineWidth: 2, dash: [8, 5])).padding(10).allowsHitTesting(false) } }
    .dropDestination(for: URL.self) { urls, _ in take(urls); return !urls.isEmpty } isTargeted: { isDropping = $0 }
    .onAppear { repo = repo ?? repos.first; helper.checkTools(); helper.listOwners(); if let repo { helper.listFlows(repo) }; showAdded() }
    .onChange(of: helper.isStarting) { if !helper.isStarting { helper.listOwners() } }
    .onChange(of: repos) { if repo == nil { repo = repos.first }; showAdded() }
    .onChange(of: helper.added) { showAdded() }
    .onChange(of: repo) { flow = flows.first?.name; helper.startErrors = []; helper.createErrors = []; if let repo { helper.listFlows(repo) } }
    .onChange(of: flows) { if choice == nil { flow = flows.first?.name } }
    .onChange(of: flow) { helper.startErrors = [] }
  }

  private var box: some View {
    VStack(alignment: .leading, spacing: 14) {
      TextField("", text: ideaText, prompt: Text("A small dashboard that shows my calories for the day…").foregroundStyle(.tertiary), axis: .vertical)
        .labelsHidden().textFieldStyle(.plain).font(.system(size: 17)).lineLimit(4...12).disabled(choice != nil && idea == nil).accessibilityLabel("Your idea")
      if !design.isEmpty {
        FlowRow { ForEach(design, id: \.self) { d in
          Button { design.removeAll { $0 == d } } label: { Label(shown(d), systemImage: "xmark").lineLimit(1) }.help("Remove \(d)")
        } }
      }
      if let link {
        HStack {
          TextField("https://…", text: Binding(get: { link }, set: { self.link = $0 })).textFieldStyle(.roundedBorder).onSubmit(addLink)
          Button("Add", action: addLink).disabled(!isLink(link))
          Button("Cancel") { self.link = nil }
        }
      }
      HStack(spacing: 10) {
        projectMenu
        // Only a project with flows of its own has something to choose.
        if flows.count > 1 { Picker("Flow", selection: $flow) { ForEach(flows) { Text($0.name).tag(Optional($0.name)) } }.labelsHidden().fixedSize() }
        if designField != nil {
          Menu("Attach a design") {
            Button("Pictures, PDFs or web pages…", action: pickDesign)
            Button("A link…") { link = "" }
          }.fixedSize().help("The app is built to look like it, and you aren't asked about its look")
        }
        Spacer()
        Button(helper.isStartingRun ? "Starting…" : "Start", action: start).buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction).disabled(!canStart)
      }.controlSize(.large)
    }
    .padding(18).background(Color(nsColor: .controlBackgroundColor), in: .rect(cornerRadius: 18))
    .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(Color(nsColor: .separatorColor)) }
    .compositingGroup().shadow(color: .black.opacity(0.12), radius: 18, y: 6)
  }

  private var projectMenu: some View {
    Menu(isNewProject ? "New project" : repo.map { URL(filePath: $0).lastPathComponent } ?? "Choose a project") {
      ForEach(repos, id: \.self) { r in Button(URL(filePath: r).lastPathComponent) { repo = r; isNewProject = false } }
      if !repos.isEmpty { Divider() }
      Button("New project…") { helper.createErrors = []; isNewProject = true }
      Button("Choose a folder…") { isNewProject = false; choose() }
    }.fixedSize()
  }

  @ViewBuilder private var problems: some View {
    let errors = (helper.error.map { [$0] } ?? []) + helper.startErrors
    if let choice, !choice.errors.isEmpty {
      VStack(alignment: .leading, spacing: 4) {
        Text("This flow has errors, so it can't start:").fontWeight(.medium)
        ForEach(choice.errors, id: \.self) { Text("• \($0)").font(.callout).textSelection(.enabled) }
      }.foregroundStyle(.orange).frame(maxWidth: .infinity, alignment: .leading)
    }
    ForEach(errors, id: \.self) { Text($0).foregroundStyle(.orange).textSelection(.enabled) }
  }

  @ViewBuilder private func fieldView(_ field: FlowField) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      if field.isFlag { Toggle(field.name, isOn: Binding(get: { flag(field) }, set: { flags[field.name] = $0 })) }
      else {
        Text(field.name).fontWeight(.medium)
        TextField(field.default?.shown ?? "Required", text: Binding(get: { fields[field.name] ?? "" }, set: { fields[field.name] = $0 }), axis: .vertical).lineLimit(1...6).textFieldStyle(.roundedBorder)
      }
      if let description = field.description { Text(description).font(.callout).foregroundStyle(.secondary) }
    }
  }

  /** A yes/no field as its toggle shows it: as the user set it, or else its default. */
  private func flag(_ field: FlowField) -> Bool { flags[field.name] ?? (field.default == .flag(true)) }

  /** The guided flow works with GitHub; a flow of the project's own may do without. */
  private var canStart: Bool {
    guard let choice, choice.errors.isEmpty, repo != nil, !isNewProject, project == .ready || (project == .noRemote && choice.name != "guided") else { return false }
    return !helper.isStartingRun && !helper.isStarting && !(idea.map { $0.default == nil && ideaText.wrappedValue.isBlank } ?? false)
  }

  /** Sends the fields as they are: an empty one takes the input's default, and the helper checks every one. */
  private func start() {
    guard let repo, let choice, canStart else { return }
    var inputs: [String: Any] = [:]
    for field in choice.inputs where field != designField {
      if field.isFlag { inputs[field.name] = flag(field) }
      else if let text = fields[field.name], !text.isEmpty { inputs[field.name] = text }
    }
    if let designField, !design.isEmpty { inputs[designField.name] = design }
    helper.startRun(repo: repo, flow: choice.name, inputs: inputs)
  }

  /** Picks the project just added or created, once it is listed. */
  private func showAdded() {
    guard let added = helper.added, repos.contains(added) else { return }
    helper.added = nil; isNewProject = false; repo = added
  }

  /** Pictures, PDFs and web pages are the design; any other file is what you start from. */
  private func take(_ urls: [URL]) {
    for url in urls {
      let text = url.isFileURL ? url.path(percentEncoded: false) : url.absoluteString
      let type = UTType(filenameExtension: url.pathExtension)
      let isDesign = !url.isFileURL || [UTType.image, .pdf, .html].contains { type?.conforms(to: $0) == true }
      if designField != nil && isDesign { attach(text) } else { ideaText.wrappedValue = text }
    }
  }
  private func attach(_ text: String) { if !design.contains(text) { design.append(text) } }

  private func pickDesign() {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = true; panel.canChooseDirectories = false; panel.allowedContentTypes = [.image, .pdf, .html]
    if panel.runModal() == .OK { panel.urls.forEach { attach($0.path(percentEncoded: false)) } }
  }

  private func isLink(_ text: String) -> Bool { text.trimmingCharacters(in: .whitespaces).wholeMatch(of: #/https?://\S+/#) != nil }
  private func addLink() { if let text = link, isLink(text) { attach(text.trimmingCharacters(in: .whitespaces)); link = nil } }
  private func shown(_ d: String) -> String { isLink(d) ? d : URL(filePath: d).lastPathComponent }
}

/** One button that makes a project's GitHub repo, private unless you say otherwise: of a folder that has none, or of a new project. */
struct NewRepoView: View {
  let helper: Helper
  /** The folder that has no repo yet; nil for a new project, which gets a folder too. */
  let folder: String?
  let cancel: (() -> Void)?
  @State private var name = ""; @State private var owner = ""; @State private var isPrivate = true
  @FocusState private var isNaming: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(folder.map { "\(URL(filePath: $0).lastPathComponent) isn't on GitHub yet." } ?? "A new project").fontWeight(.semibold)
      HStack {
        if !helper.owners.isEmpty { Picker("Owner", selection: $owner) { ForEach(helper.owners, id: \.self) { Text($0).tag($0) } }.labelsHidden().fixedSize(); Text("/").foregroundStyle(.secondary) }
        TextField("Name", text: $name).textFieldStyle(.roundedBorder).focused($isNaming).onSubmit(create)
        Picker("Who can see it", selection: $isPrivate) { Text("Private").tag(true); Text("Public").tag(false) }.labelsHidden().fixedSize()
      }
      HStack {
        if folder == nil {
          Text(helper.projectsFolder.map { "In \(($0 as NSString).abbreviatingWithTildeInPath)" } ?? "You pick the folder for your projects once.").font(.callout).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
          if helper.projectsFolder != nil { Button("Change…") { _ = pickParent() }.buttonStyle(.link) }
        }
        Spacer()
        if let cancel { Button("Cancel", action: cancel) }
        Button(helper.isCreating ? "Creating…" : folder == nil ? "Create project" : "Create repo", action: create).buttonStyle(.borderedProminent).disabled(helper.isCreating || name.isBlank)
      }
      ForEach(helper.createErrors, id: \.self) { Text($0).foregroundStyle(.orange).textSelection(.enabled) }
    }
    .padding(16).frame(maxWidth: .infinity, alignment: .leading).background(.quaternary.opacity(0.4), in: .rect(cornerRadius: 14))
    .onAppear {
      // GitHub takes no spaces and the like in a name.
      if let folder { name = URL(filePath: folder).lastPathComponent.replacing(#/[^A-Za-z0-9._-]+/#, with: "-") } else { isNaming = true }
      owner = helper.owners.first ?? ""
    }
    .onChange(of: helper.owners) { if !helper.owners.contains(owner) { owner = helper.owners.first ?? "" } }
  }

  private func pickParent() -> String? {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true; panel.canChooseFiles = false; panel.canCreateDirectories = true
    panel.message = "Where should your projects go?"; panel.prompt = "Use this folder"
    guard panel.runModal() == .OK, let url = panel.url else { return nil }
    helper.projectsFolder = url.path(percentEncoded: false)
    return helper.projectsFolder
  }

  private func create() {
    guard !helper.isCreating, !name.isBlank else { return }
    if let folder { helper.createRepo(.folder(folder), name: name, owner: owner, isPrivate: isPrivate) }
    else if let parent = helper.projectsFolder ?? pickParent() { helper.createRepo(.new(parent: parent), name: name, owner: owner, isPrivate: isPrivate) }
  }
}
