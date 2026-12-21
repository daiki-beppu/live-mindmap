import AppKit
import HelperCore
import Observation
import SwiftUI
import UniformTypeIdentifiers

@MainActor
@Observable
private final class SettingsViewModel {
    private(set) var status: SettingsStatus?
    private(set) var isLoading = false
    private(set) var saving = false
    private(set) var errorMessage: String?
    private(set) var noticeMessage: String?
    var selectedDefault = "claude"
    var selectedJudge = "jev"
    var selectedApp = ""
    var selectedVocab = ""
    var selectedCriteria = ""
    var selectedAudio = true
    var selectedScreen = true

    private let client: SettingsClient
    private var started = false
    private var loadTask: Task<Void, Never>?
    private var saveTask: Task<Void, Never>?
    private var loadedDefault: String?
    private var loadedJudge: String?
    private var loadedStart: SettingsStart?

    init(client: SettingsClient) {
        self.client = client
    }

    func start() {
        guard !started else { return }
        started = true
        reload()
    }

    func reload() {
        guard saveTask == nil else { return }
        loadTask?.cancel()
        loadTask = Task { await load() }
    }

    func cancelRequests() {
        loadTask?.cancel()
        saveTask?.cancel()
    }

    func saveTapped() {
        guard loadTask == nil, saveTask == nil else { return }
        saveTask = Task {
            await self.save()
            self.saveTask = nil
        }
    }

    func saveModelDefinition(_ definition: SettingsModelDefinitionPatch) {
        saveDefinitions(models: SettingsModelsPatch(upsert: [definition]))
    }

    func deleteModelDefinition(_ name: String) {
        saveDefinitions(models: SettingsModelsPatch(remove: [name]))
    }

    func saveJudgeDefinition(_ definition: SettingsJudgeDefinitionPatch) {
        saveDefinitions(judges: SettingsJudgesPatch(upsert: [definition]))
    }

    func deleteJudgeDefinition(_ name: String) {
        saveDefinitions(judges: SettingsJudgesPatch(remove: [name]))
    }

    private func saveDefinitions(models: SettingsModelsPatch? = nil, judges: SettingsJudgesPatch? = nil) {
        guard loadTask == nil, saveTask == nil else { return }
        saveTask = Task {
            await self.saveDefinitionPatch(models: models, judges: judges)
            self.saveTask = nil
        }
    }

    func chooseApplication() {
        let panel = NSOpenPanel()
        panel.prompt = "選ぶ"
        panel.message = "会議に使うアプリケーションを選んでください"
        panel.allowedContentTypes = [.application]
        panel.directoryURL = URL(fileURLWithPath: "/Applications")
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK, let url = panel.url else { return }
        guard let bundle = Bundle(url: url), let identifier = bundle.bundleIdentifier else {
            errorMessage = "アプリの bundle id を読めません: \(url.path)"
            return
        }
        errorMessage = nil
        selectedApp = identifier
    }

    private func startPatch() -> SettingsStartPatch? {
        guard let loadedStart else { return nil }
        let patch = SettingsStartPatch(
            app: SettingsStartPatch.appChange(selectedApp, saved: loadedStart.app),
            vocab: SettingsStartPatch.multilineChange(selectedVocab, saved: loadedStart.vocab),
            criteria: SettingsStartPatch.multilineChange(selectedCriteria, saved: loadedStart.criteria),
            audio: selectedAudio == loadedStart.audio ? nil : selectedAudio,
            screen: selectedScreen == loadedStart.screen ? nil : selectedScreen
        )
        return patch.hasChanges ? patch : nil
    }

    var hasChanges: Bool {
        selectedDefault != loadedDefault || selectedJudge != loadedJudge || startPatch() != nil
    }

    private func apply(_ status: SettingsStatus) {
        self.status = status
        selectedDefault = status.`default`
        selectedJudge = status.judge
        selectedApp = status.start.app ?? ""
        selectedVocab = status.start.vocab ?? ""
        selectedCriteria = status.start.criteria ?? ""
        selectedAudio = status.start.audio
        selectedScreen = status.start.screen
        loadedDefault = status.`default`
        loadedJudge = status.judge
        loadedStart = status.start
    }

    private func load() async {
        guard !Task.isCancelled else { return }
        isLoading = true
        defer {
            if !Task.isCancelled {
                isLoading = false
                loadTask = nil
            }
        }
        errorMessage = nil
        noticeMessage = nil
        do {
            let loaded = try await withSettingsTimeout { [client] in try await client.status() }
            try Task.checkCancellation()
            apply(loaded)
        } catch is CancellationError {
        } catch let error as SettingsClientError {
            guard !Task.isCancelled else { return }
            status = nil
            errorMessage = error.message
        } catch {
            guard !Task.isCancelled else { return }
            status = nil
            errorMessage = "設定を読めません\n\(error.localizedDescription)"
        }
    }

    private func saveDefinitionPatch(models: SettingsModelsPatch?, judges: SettingsJudgesPatch?) async {
        guard !Task.isCancelled, status?.valid == true, !saving else { return }
        saving = true
        defer { saving = false }
        errorMessage = nil
        noticeMessage = nil
        let tokenPath = status?.modelTransferTokenPath
        do {
            let saved = try await withSettingsTimeout { [client] in
                try await client.save(defaultName: nil, judge: nil, start: nil, models: models, judges: judges, modelTransferTokenPath: tokenPath)
            }
            try Task.checkCancellation()
            let selection = (selectedDefault, selectedJudge, selectedApp, selectedVocab, selectedCriteria, selectedAudio, selectedScreen)
            apply(saved)
            selectedDefault = selection.0
            selectedJudge = selection.1
            selectedApp = selection.2
            selectedVocab = selection.3
            selectedCriteria = selection.4
            selectedAudio = selection.5
            selectedScreen = selection.6
            noticeMessage = "定義を保存しました"
        } catch is CancellationError {
        } catch let error as SettingsClientError {
            errorMessage = error.message
        } catch {
            errorMessage = "定義を保存できません\n\(error.localizedDescription)"
        }
    }

    private func save() async {
        guard !Task.isCancelled, let status, status.valid, !saving, hasChanges else { return }
        saving = true
        defer { saving = false }
        errorMessage = nil
        noticeMessage = nil
        let modelChanged = selectedDefault != loadedDefault || selectedJudge != loadedJudge
        let defaultName = modelChanged ? selectedDefault : nil
        let judge = modelChanged ? selectedJudge : nil
        let patch = startPatch()
        let tokenPath = status.modelTransferTokenPath
        do {
            let saved = try await withSettingsTimeout { [client] in
                try await client.save(defaultName: defaultName, judge: judge, start: patch, modelTransferTokenPath: tokenPath)
            }
            try Task.checkCancellation()
            apply(saved)
            noticeMessage = "保存しました"
        } catch is CancellationError {
        } catch let error as SettingsClientError {
            errorMessage = error.message
        } catch {
            errorMessage = "設定を保存できません\n\(error.localizedDescription)"
        }
    }
}


private func withSettingsTimeout<T: Sendable>(_ operation: @escaping @Sendable () async throws -> T) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask(operation: operation)
        group.addTask {
            try await Task.sleep(for: .seconds(5))
            throw SettingsClientError("設定サーバーとの通信が時間切れです")
        }
        defer { group.cancelAll() }
        guard let result = try await group.next() else { throw CancellationError() }
        return result
    }
}

private func apiKeyEnvError(_ text: String, required: Bool) -> String? {
    let name = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if name.isEmpty && !required { return nil }
    return name.wholeMatch(of: #/[A-Za-z_][A-Za-z0-9_]*/#) == nil
        ? "apiKeyEnv には環境変数名を入力してください（例: MY_API_KEY）" : nil
}

private struct ModelDefinitionDraft: Identifiable, Equatable {
    var originalName: String?
    var name = ""
    var route = "claude"
    var model = ""
    var url = ""
    var apiKeyEnv = ""
    var effort = ""
    var imagesMode = 0
    var maxTokens = ""
    var error: String?

    var id: String { originalName ?? "new-model" }
    var isNew: Bool { originalName == nil }

    init(definition: SettingsModelDefinition? = nil) {
        originalName = definition?.name
        name = definition?.name ?? ""
        route = definition?.route ?? "claude"
        model = definition?.model ?? ""
        url = definition?.url ?? ""
        apiKeyEnv = definition?.apiKeyEnv ?? ""
        effort = definition?.effort ?? ""
        if let images = definition?.images { imagesMode = images ? 1 : 2 }
        maxTokens = definition?.maxTokens.map(String.init) ?? ""
    }

    func validationError(existingNames: Set<String>) -> String? {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedName.isEmpty { return "名前を入力してください" }
        if name != trimmedName { return "名前の前後に空白は入れられません" }
        if isNew && existingNames.contains(trimmedName) { return "同じ名前のモデルがあります" }
        if ["claude", "apple", "local"].contains(trimmedName) { return "組み込みの名前は使えません" }
        if model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "モデル名を入力してください" }
        if route == "openai-compatible" && url.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "URL を入力してください" }
        if route == "openai-compatible", let error = apiKeyEnvError(apiKeyEnv, required: false) { return error }
        if route == "openai-compatible" && !maxTokens.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            guard let value = Int(maxTokens.trimmingCharacters(in: .whitespacesAndNewlines)), value > 0 else { return "maxTokens は 1 以上の整数にしてください" }
        }
        return nil
    }

    func patch() -> SettingsModelDefinitionPatch {
        let nonempty = { (text: String) -> String? in
            let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
            return value.isEmpty ? nil : value
        }
        let images: Bool? = imagesMode == 1 ? true : imagesMode == 2 ? false : nil
        return SettingsModelDefinitionPatch(
            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            route: route,
            model: nonempty(model),
            url: route == "openai-compatible" ? nonempty(url) : nil,
            apiKeyEnv: route == "openai-compatible" ? nonempty(apiKeyEnv) : nil,
            effort: route == "antigravity" ? nonempty(effort) : nil,
            images: route == "claude" ? images : nil,
            maxTokens: route == "openai-compatible" ? Int(maxTokens.trimmingCharacters(in: .whitespacesAndNewlines)) : nil
        )
    }
}

private struct JudgeDefinitionDraft: Identifiable, Equatable {
    var originalName: String?
    var name = ""
    var apiKeyEnv = ""
    var model = ""
    var url = ""
    var timeoutMs = ""
    var error: String?

    var id: String { originalName ?? "new-judge" }
    var isNew: Bool { originalName == nil }

    init(definition: SettingsJudgeDefinition? = nil) {
        originalName = definition?.name
        name = definition?.name ?? ""
        apiKeyEnv = definition?.apiKeyEnv ?? ""
        model = definition?.model ?? ""
        url = definition?.url ?? ""
        timeoutMs = definition?.timeoutMs.map(String.init) ?? ""
    }

    func validationError(existingNames: Set<String>) -> String? {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedName.isEmpty { return "名前を入力してください" }
        if name != trimmedName { return "名前の前後に空白は入れられません" }
        if isNew && existingNames.contains(trimmedName) { return "同じ名前の判定のモデルがあります" }
        if ["jev", "clef-flash", "clef", "off"].contains(trimmedName) { return "組み込みの名前は使えません" }
        if let error = apiKeyEnvError(apiKeyEnv, required: true) { return error }
        if !timeoutMs.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            guard let value = Int(timeoutMs.trimmingCharacters(in: .whitespacesAndNewlines)), value > 0 else { return "時間切れは 1 以上の整数（ms）にしてください" }
        }
        return nil
    }

    func patch() -> SettingsJudgeDefinitionPatch {
        let nonempty = { (text: String) -> String? in
            let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
            return value.isEmpty ? nil : value
        }
        return SettingsJudgeDefinitionPatch(
            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            apiKeyEnv: apiKeyEnv.trimmingCharacters(in: .whitespacesAndNewlines),
            model: nonempty(model),
            url: nonempty(url),
            timeoutMs: Int(timeoutMs.trimmingCharacters(in: .whitespacesAndNewlines))
        )
    }
}

private struct ModelDefinitionEditor: View {
    @State var draft: ModelDefinitionDraft
    let existingNames: Set<String>
    let saving: Bool
    let onSave: (SettingsModelDefinitionPatch) -> Void
    let onDelete: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(draft.isNew ? "モデルを追加" : "モデルを変更")
                .font(.title2)
                .fontWeight(.bold)
            if let error = draft.error {
                Text(error)
                    .font(.callout)
                    .foregroundStyle(.red)
            }
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 10) {
                GridRow {
                    Text("名前")
                    TextField("my-model", text: $draft.name)
                        .textFieldStyle(.roundedBorder)
                        .disabled(!draft.isNew || saving)
                }
                GridRow {
                    Text("経路")
                    Picker("", selection: $draft.route) {
                        Text("Claude").tag("claude")
                        Text("OpenAI 互換").tag("openai-compatible")
                        Text("ChatGPT").tag("chatgpt")
                        Text("Antigravity").tag("antigravity")
                        Text("Devin").tag("devin")
                    }
                    .labelsHidden()
                    .disabled(saving)
                }
                GridRow {
                    Text("モデル")
                    TextField(modelPlaceholder, text: $draft.model)
                        .textFieldStyle(.roundedBorder)
                        .disabled(saving)
                }
                if draft.route == "openai-compatible" {
                    GridRow {
                        Text("URL")
                        TextField("http://127.0.0.1:11434/v1", text: $draft.url)
                            .textFieldStyle(.roundedBorder)
                            .disabled(saving)
                    }
                    GridRow {
                        Text("apiKeyEnv")
                        TextField("MY_RUNTIME_KEY", text: $draft.apiKeyEnv)
                            .textFieldStyle(.roundedBorder)
                            .disabled(saving)
                    }
                }
                if draft.route == "antigravity" {
                    GridRow {
                        Text("effort")
                        Picker("", selection: $draft.effort) {
                            Text("既定").tag("")
                            Text("low").tag("low")
                            Text("medium").tag("medium")
                            Text("high").tag("high")
                            Text("xhigh").tag("xhigh")
                            Text("max").tag("max")
                        }
                        .labelsHidden()
                        .disabled(saving)
                    }
                }
                if draft.route == "claude" {
                    GridRow {
                        Text("画像")
                        Picker("", selection: $draft.imagesMode) {
                            Text("既定").tag(0)
                            Text("送る").tag(1)
                            Text("送らない").tag(2)
                        }
                        .labelsHidden()
                        .disabled(saving)
                    }
                }
                if draft.route == "openai-compatible" {
                    GridRow {
                        Text("maxTokens")
                        TextField("600", text: $draft.maxTokens)
                            .textFieldStyle(.roundedBorder)
                            .disabled(saving)
                    }
                }
            }
            Text("apiKeyEnv には環境変数の名前だけを入れます。API キーそのものは入れません。extraBody はこの画面では編集せず、同じ経路の変更では保持します。")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                if !draft.isNew {
                    Button("削除する", role: .destructive) {
                        onDelete(draft.name)
                        dismiss()
                    }
                    .disabled(saving)
                }
                Spacer()
                Button("キャンセル", role: .cancel) { dismiss() }
                    .disabled(saving)
                Button("保存する") {
                    if let message = draft.validationError(existingNames: existingNames) {
                        draft.error = message
                    } else {
                        onSave(draft.patch())
                        dismiss()
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(saving)
            }
        }
        .padding(20)
        .frame(width: 480)
    }

    private var modelPlaceholder: String {
        switch draft.route {
        case "claude": return "claude-haiku-5-5"
        case "openai-compatible": return "your-installed-model"
        case "chatgpt": return "gpt-6-luna"
        case "antigravity": return "gemini-4-neon-medium"
        default: return "swe"
        }
    }
}

private struct JudgeDefinitionEditor: View {
    @State var draft: JudgeDefinitionDraft
    let existingNames: Set<String>
    let saving: Bool
    let onSave: (SettingsJudgeDefinitionPatch) -> Void
    let onDelete: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(draft.isNew ? "判定のモデルを追加" : "判定のモデルを変更")
                .font(.title2)
                .fontWeight(.bold)
            if let error = draft.error {
                Text(error)
                    .font(.callout)
                    .foregroundStyle(.red)
            }
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 10) {
                GridRow {
                    Text("名前")
                    TextField("my-judge", text: $draft.name)
                        .textFieldStyle(.roundedBorder)
                        .disabled(!draft.isNew || saving)
                }
                GridRow {
                    Text("apiKeyEnv")
                    TextField("MY_JUDGE_API_KEY", text: $draft.apiKeyEnv)
                        .textFieldStyle(.roundedBorder)
                        .disabled(saving)
                }
                GridRow {
                    Text("model")
                    TextField("省略可", text: $draft.model)
                        .textFieldStyle(.roundedBorder)
                        .disabled(saving)
                }
                GridRow {
                    Text("url")
                    TextField("https://judge.example.com/v1/systemone", text: $draft.url)
                        .textFieldStyle(.roundedBorder)
                        .disabled(saving)
                }
                GridRow {
                    Text("時間切れ")
                    TextField("1000", text: $draft.timeoutMs)
                        .textFieldStyle(.roundedBorder)
                        .disabled(saving)
                }
            }
            Text("経路は system-one です。apiKeyEnv には環境変数の名前だけを入れ、API キーそのものは入れません。")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                if !draft.isNew {
                    Button("削除する", role: .destructive) {
                        onDelete(draft.name)
                        dismiss()
                    }
                    .disabled(saving)
                }
                Spacer()
                Button("キャンセル", role: .cancel) { dismiss() }
                    .disabled(saving)
                Button("保存する") {
                    if let message = draft.validationError(existingNames: existingNames) {
                        draft.error = message
                    } else {
                        onSave(draft.patch())
                        dismiss()
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(saving)
            }
        }
        .padding(20)
        .frame(width: 500)
    }
}

private struct NativeSettingsView: View {
    @Bindable var model: SettingsViewModel
    @State private var modelDraft: ModelDefinitionDraft?
    @State private var judgeDraft: JudgeDefinitionDraft?

    var body: some View {
        ZStack {
            Rectangle().fill(.regularMaterial)
                .ignoresSafeArea()
            Color(nsColor: .systemGray).opacity(0.16)
                .ignoresSafeArea()

            VStack(spacing: 0) {
                header
                    .padding(.horizontal, 24)
                    .padding(.top, 16)

                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        if let errorMessage = model.errorMessage {
                            message(errorMessage, color: .red, systemImage: "exclamationmark.triangle.fill")
                        }
                        if let noticeMessage = model.noticeMessage {
                            message(noticeMessage, color: .green, systemImage: "checkmark.circle.fill")
                        }

                        if model.isLoading && model.status == nil {
                            HStack(spacing: 8) {
                                ProgressView()
                                    .controlSize(.small)
                                Text("設定を読んでいます…")
                            }
                            .frame(maxWidth: .infinity, alignment: .center)
                            .padding(.vertical, 40)
                        } else if let status = model.status {
                            settingsContent(status)
                        } else {
                            HStack {
                                Spacer()
                                Button("もう一度読む") { model.reload() }
                                    .buttonStyle(.bordered)
                                Spacer()
                            }
                            .padding(.vertical, 32)
                        }
                    }
                    .padding(EdgeInsets(top: 18, leading: 24, bottom: 24, trailing: 24))
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .scrollContentBackground(.hidden)

                footer
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear { model.start() }
        .sheet(item: $modelDraft) { draft in
            ModelDefinitionEditor(
                draft: draft,
                existingNames: Set(model.status?.modelDefinitions.map(\.name) ?? []),
                saving: model.saving,
                onSave: { definition in model.saveModelDefinition(definition) },
                onDelete: { name in model.deleteModelDefinition(name) }
            )
        }
        .sheet(item: $judgeDraft) { draft in
            JudgeDefinitionEditor(
                draft: draft,
                existingNames: Set(model.status?.judgeDefinitions.map(\.name) ?? []),
                saving: model.saving,
                onSave: { definition in model.saveJudgeDefinition(definition) },
                onDelete: { name in model.deleteJudgeDefinition(name) }
            )
        }
    }

    private var header: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 3) {
                Text("設定")
                    .font(.largeTitle)
                    .fontWeight(.bold)
                Text("会議を始めるときの既定")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Image(systemName: "slider.horizontal.3")
                .font(.title2)
                .foregroundStyle(.secondary)
                .frame(width: 38, height: 38)
                .background(.ultraThinMaterial, in: Circle())
        }
    }

    private var footer: some View {
        VStack(spacing: 0) {
            Divider()
                .opacity(0.35)
            HStack(spacing: 10) {
                if model.isLoading && model.status != nil {
                    ProgressView()
                        .controlSize(.small)
                }
                Spacer()
                Button(model.saving ? "保存しています…" : "保存する") { model.saveTapped() }
                    .keyboardShortcut(.defaultAction)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(model.saving || model.status?.valid != true || !model.hasChanges)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(.thinMaterial)
        }
    }

    @ViewBuilder
    private func settingsContent(_ status: SettingsStatus) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            meetingCard(status)
            modelCard(status)
            definitionsCard(status)

            if !status.valid {
                message(status.error ?? "設定ファイルが不正です", color: .red, systemImage: "exclamationmark.triangle.fill")
            }
        }
    }

    private func meetingCard(_ status: SettingsStatus) -> some View {
        card {
            VStack(alignment: .leading, spacing: 0) {
                controlRow(title: "会議アプリ", detail: "開始時に取り込むアプリの bundle id") {
                    HStack(spacing: 8) {
                        TextField("us.zoom.xos", text: $model.selectedApp)
                            .textFieldStyle(.roundedBorder)
                            .frame(width: 180)
                            .disabled(model.saving || !status.valid)
                            .accessibilityLabel("会議アプリの bundle id")
                        Button("選ぶ…") { model.chooseApplication() }
                            .disabled(model.saving || !status.valid)
                    }
                }

                rowDivider()

                textAreaRow(
                    title: "語彙",
                    detail: "1 行 1 語。表記\t読み で読みを指定できる",
                    placeholder: "港南店\nZendesk\tゼンデスク",
                    text: $model.selectedVocab,
                    accessibility: "語彙",
                    disabled: model.saving || !status.valid
                )

                rowDivider()

                textAreaRow(
                    title: "判断軸",
                    detail: "1 行 1 軸。記載順が優先順",
                    placeholder: "運用負荷\n品質",
                    text: $model.selectedCriteria,
                    accessibility: "判断軸",
                    disabled: model.saving || !status.valid
                )

                rowDivider()

                toggleRow(
                    title: "録音を残す",
                    detail: "相手.m4a・自分.m4a をセッションに残す",
                    isOn: $model.selectedAudio,
                    accessibility: "録音を残す",
                    disabled: model.saving || !status.valid
                )

                rowDivider()

                toggleRow(
                    title: "共有画面を使う",
                    detail: "画面の変化をマップの入力に入れる。solo では使わない",
                    isOn: $model.selectedScreen,
                    accessibility: "共有画面を使う",
                    disabled: model.saving || !status.valid
                )
            }
        }
    }

    private func modelCard(_ status: SettingsStatus) -> some View {
        card {
            VStack(alignment: .leading, spacing: 0) {
                pickerRow(title: "差分更新のモデル", detail: "次の会議から使う既定") {
                    Picker("", selection: $model.selectedDefault) {
                        ForEach(status.models) { choice in
                            Text(modelLabel(choice)).tag(choice.name)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .accessibilityLabel("差分更新のモデル")
                    .frame(width: 190)
                    .disabled(model.saving || !status.valid)
                }
                if let envModel = status.envModel {
                    envNote("LIVE_MINDMAP_MODEL=\(envModel) が設定ファイルより優先されます")
                        .padding(.top, 10)
                }

                rowDivider()

                pickerRow(title: "判定のモデル", detail: model.selectedDefault == "apple" ? "apple では判定なし。off または jev（既定）を選択" : "重さに応じた振り分け") {
                    Picker("", selection: $model.selectedJudge) {
                        ForEach(status.judges) { choice in
                            Text(judgeLabel(choice)).tag(choice.name)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .accessibilityLabel("判定のモデル")
                    .frame(width: 190)
                    .disabled(model.saving || !status.valid)
                }
                if let envJudge = status.envJudge {
                    envNote("LIVE_MINDMAP_JUDGE=\(envJudge) が設定ファイルより優先されます")
                        .padding(.top, 10)
                }
            }
        }
    }

    private func definitionsCard(_ status: SettingsStatus) -> some View {
        card {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .center) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("カスタムの差分更新モデル")
                            .font(.headline)
                        Text("追加・変更・削除はすぐ設定ファイルへ保存する")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("追加") { modelDraft = ModelDefinitionDraft() }
                        .disabled(model.saving || !status.valid)
                }

                if status.modelDefinitions.filter({ !$0.builtIn }).isEmpty {
                    Text("カスタム定義はまだありません")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(status.modelDefinitions.filter { !$0.builtIn }) { definition in
                        HStack(alignment: .center, spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(definition.name)
                                    .font(.body.weight(.medium))
                                Text(modelDefinitionSummary(definition))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(2)
                            }
                            Spacer()
                            if definition.editable {
                                Button("変更") { modelDraft = ModelDefinitionDraft(definition: definition) }
                                    .disabled(model.saving || !status.valid)
                            } else {
                                Text("手動の上書き")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }

                Divider()
                    .padding(.vertical, 4)

                HStack(alignment: .center) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("カスタムの判定モデル")
                            .font(.headline)
                        Text("apiKeyEnv は環境変数の名前だけ。API キーは扱わない")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("追加") { judgeDraft = JudgeDefinitionDraft() }
                        .disabled(model.saving || !status.valid)
                }

                if status.judgeDefinitions.filter({ !$0.builtIn }).isEmpty {
                    Text("カスタム定義はまだありません")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(status.judgeDefinitions.filter { !$0.builtIn }) { definition in
                        HStack(alignment: .center, spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(definition.name)
                                    .font(.body.weight(.medium))
                                Text(judgeDefinitionSummary(definition))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(2)
                            }
                            Spacer()
                            if definition.editable {
                                Button("変更") { judgeDraft = JudgeDefinitionDraft(definition: definition) }
                                    .disabled(model.saving || !status.valid)
                            } else {
                                Text("手動の上書き")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }

                Text("組み込みの claude・apple・jev・clef-flash・clef・off は、この画面から変更・削除できません。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func modelDefinitionSummary(_ definition: SettingsModelDefinition) -> String {
        var parts = [definition.route]
        if let model = definition.model { parts.append(model) }
        if let url = definition.url { parts.append(url) }
        if let apiKeyEnv = definition.apiKeyEnv { parts.append("apiKeyEnv: \(apiKeyEnv)") }
        return parts.joined(separator: " / ")
    }

    private func judgeDefinitionSummary(_ definition: SettingsJudgeDefinition) -> String {
        var parts: [String] = []
        if let model = definition.model { parts.append(model) }
        if let url = definition.url { parts.append(url) }
        if let apiKeyEnv = definition.apiKeyEnv { parts.append("apiKeyEnv: \(apiKeyEnv)") }
        if let timeoutMs = definition.timeoutMs { parts.append("\(timeoutMs)ms") }
        return parts.isEmpty ? "system-one" : parts.joined(separator: " / ")
    }

    private func controlRow<Content: View>(title: String, detail: String, @ViewBuilder control: () -> Content) -> some View {
        HStack(alignment: .center, spacing: 16) {
            rowLabel(title: title, detail: detail)
            Spacer()
            control()
        }
    }

    private func pickerRow<Content: View>(title: String, detail: String, @ViewBuilder picker: () -> Content) -> some View {
        controlRow(title: title, detail: detail, control: picker)
    }

    private func textAreaRow(
        title: String,
        detail: String,
        placeholder: String,
        text: Binding<String>,
        accessibility: String,
        disabled: Bool
    ) -> some View {
        HStack(alignment: .top, spacing: 16) {
            rowLabel(title: title, detail: detail)
                .padding(.top, 5)
            Spacer()
            ZStack(alignment: .topLeading) {
                TextEditor(text: text)
                    .scrollContentBackground(.hidden)
                    .font(.body)
                    .padding(4)
                    .frame(width: 246, height: 76)
                    .disabled(disabled)
                    .accessibilityLabel(accessibility)
                if text.wrappedValue.isEmpty {
                    Text(placeholder)
                        .font(.body)
                        .foregroundStyle(.tertiary)
                        .padding(.top, 12)
                        .padding(.leading, 9)
                        .allowsHitTesting(false)
                }
            }
            .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .stroke(Color(nsColor: .separatorColor), lineWidth: 1)
            )
        }
    }

    private func toggleRow(title: String, detail: String, isOn: Binding<Bool>, accessibility: String, disabled: Bool) -> some View {
        controlRow(title: title, detail: detail) {
            Toggle("", isOn: isOn)
                .labelsHidden()
                .toggleStyle(.switch)
                .disabled(disabled)
                .accessibilityLabel(accessibility)
        }
    }

    private func rowLabel(title: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.headline)
            Text(detail)
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(width: 190, alignment: .leading)
    }

    private func rowDivider() -> some View {
        Divider()
            .padding(.vertical, 12)
    }

    private func card<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        content()
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                ZStack {
                    RoundedRectangle(cornerRadius: 16, style: .continuous).fill(.thinMaterial)
                    RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color(nsColor: .controlBackgroundColor).opacity(0.46))
                }
            )
            .overlay(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .stroke(Color.primary.opacity(0.08), lineWidth: 1)
            )
            .shadow(color: Color.black.opacity(0.05), radius: 8, y: 2)
    }

    private func envNote(_ text: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "terminal")
            Text(text)
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(Color.primary.opacity(0.06), in: Capsule())
    }

    private func modelLabel(_ choice: SettingsModelChoice) -> String {
        choice.local ? "\(choice.name)（ローカル）" : "\(choice.name)（\(choice.route)）"
    }

    private func judgeLabel(_ choice: SettingsJudgeChoice) -> String {
        choice.name == "off" ? "off（判定なし）" : choice.name
    }

    private func message(_ text: String, color: Color, systemImage: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: systemImage)
                .foregroundStyle(color)
            Text(text)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.callout)
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(color.opacity(0.1), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(color.opacity(0.16), lineWidth: 1)
        )
    }
}

private final class SettingsApplicationDelegate: NSObject, NSApplicationDelegate {
    var model: SettingsViewModel?

    func applicationWillTerminate(_ notification: Notification) {
        model?.cancelRequests()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

// The command-line helper has no main nib to provide standard editing shortcuts.
@MainActor
private func settingsMenu() -> NSMenu {
    let menu = NSMenu()
    let app = NSMenu()
    let appItem = NSMenuItem()
    menu.addItem(appItem)
    appItem.submenu = app
    app.addItem(withTitle: "設定を終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

    let edit = NSMenu(title: "編集")
    let editItem = NSMenuItem()
    menu.addItem(editItem)
    editItem.submenu = edit
    edit.addItem(withTitle: "取り消す", action: Selector(("undo:")), keyEquivalent: "z")
    edit.addItem(withTitle: "やり直す", action: Selector(("redo:")), keyEquivalent: "Z")
    edit.addItem(.separator())
    edit.addItem(withTitle: "カット", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "コピー", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "ペースト", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "すべてを選択", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    return menu
}

@MainActor
func runSettingsUI(client: SettingsClient) {
    let application = NSApplication.shared
    application.setActivationPolicy(.regular)
    let delegate = SettingsApplicationDelegate()
    application.delegate = delegate
    application.mainMenu = settingsMenu()

    let model = SettingsViewModel(client: client)
    delegate.model = model
    let hosting = NSHostingController(rootView: NativeSettingsView(model: model))
    let window = NSWindow(contentViewController: hosting)
    window.title = "live-mindmap 設定"
    window.styleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
    window.titlebarAppearsTransparent = true
    window.titleVisibility = .hidden
    window.titlebarSeparatorStyle = .none
    window.isOpaque = false
    window.backgroundColor = .clear
    window.isMovableByWindowBackground = true
    window.setContentSize(NSSize(width: 680, height: 640))
    window.contentMinSize = NSSize(width: 620, height: 560)
    window.center()
    window.makeKeyAndOrderFront(nil)
    application.activate()

    withExtendedLifetime((delegate, window, hosting)) {
        application.run()
    }
}
