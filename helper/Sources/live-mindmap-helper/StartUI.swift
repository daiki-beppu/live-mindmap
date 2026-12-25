import AppKit
import HelperCore
import Observation
import SwiftUI

private let liveMapURL = URL(string: "http://localhost:5173")!
private let missingMeetingAppMessage = "会議アプリを選んでください"
private let serverMissingMeetingAppPrefix = "会議アプリの bundle id がありません"
private let safariBrowserBundleID = "com.apple.Safari"
private let firefoxBrowserBundleID = "org.mozilla.firefox"
private let chromiumBrowserBundleIDs = Set(screenBrowserBundleIDs).subtracting([
    safariBrowserBundleID,
    firefoxBrowserBundleID,
])

@MainActor
private func openLiveMapInNewApplicationInstance() {
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.createsNewApplicationInstance = true
    NSWorkspace.shared.open(liveMapURL, configuration: configuration) { _, _ in }
}

@MainActor
private func openLiveMap() {
    guard let application = NSWorkspace.shared.urlForApplication(toOpen: liveMapURL),
          let bundleID = Bundle(url: application)?.bundleIdentifier else {
        openLiveMapInNewApplicationInstance()
        return
    }
    let arguments: [String]?
    if chromiumBrowserBundleIDs.contains(bundleID) {
        arguments = ["--new-window", liveMapURL.absoluteString]
    } else {
        arguments = nil
    }
    guard let arguments else {
        openLiveMapInNewApplicationInstance()
        return
    }
    // NSWorkspace だけでは既存ウィンドウの新規タブに開くブラウザがあるため、明示的な new-window 引数を渡す。
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    process.arguments = ["-na", application.path, "--args"] + arguments
    do {
        try process.run()
    } catch {
        openLiveMapInNewApplicationInstance()
    }
}

private func effortChoicesFor(_ status: SettingsStatus, modelName: String) -> [String] {
    status.modelDefinitions.first(where: { $0.name == modelName })?.efforts
        ?? ["low", "medium", "high", "xhigh", "max"]
}

@MainActor
@Observable
final class StartViewModel {
    private(set) var status: SettingsStatus?
    private(set) var isLoading = false
    private(set) var validating = false
    private(set) var starting = false
    private var serverValidationError: String?
    var validationError: String? {
        guard loaded, selectedApp.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return serverValidationError
        }
        guard let serverValidationError, serverValidationError != missingMeetingAppMessage else {
            return missingMeetingAppMessage
        }
        return "\(missingMeetingAppMessage)\n\(serverValidationError)"
    }
    private(set) var errorMessage: String?
    private(set) var noticeMessage: String?
    private(set) var didStartMeeting = false
    private(set) var warnings: [String] = []
    var selectedApp = ""
    var selectedTitle = ""
    var selectedModel = "claude"
    var selectedJudge = "jev"
    var selectedEffort = ""
    var selectedVocab = ""
    var selectedCriteria = ""
    var selectedAgenda = ""
    var selectedAudio = true
    var selectedScreen = true
    var selectedScreenPicker = false

    private let client: SettingsClient
    private var started = false
    private var loaded = false
    private var loadTask: Task<Void, Never>?
    private var validateTask: Task<Void, Never>?
    private var startTask: Task<Void, Never>?
    private var validationGeneration = 0
    private var baselineApp = ""
    private var baselineVocab = ""
    private var baselineCriteria = ""
    private var baselineAudio = true
    private var baselineScreen = true
    private var modelExplicitlySelected = false
    private var judgeExplicitlySelected = false

    init(client: SettingsClient) {
        self.client = client
    }

    func start() {
        guard !started else { return }
        started = true
        reload()
    }

    func reload() {
        guard startTask == nil else { return }
        loadTask?.cancel()
        validateTask?.cancel()
        loadTask = Task { await load() }
    }

    func cancelRequests() {
        loadTask?.cancel()
        validateTask?.cancel()
        startTask?.cancel()
    }

    var canStart: Bool {
        loaded && status?.valid == true && !starting && !validating && validationError == nil
            && !selectedApp.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func fieldChanged() {
        guard loaded, startTask == nil else { return }
        validationGeneration += 1
        let generation = validationGeneration
        validating = true
        validateTask?.cancel()
        validateTask = Task {
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else {
                if generation == validationGeneration { validating = false }
                return
            }
            await validate(generation: generation)
        }
    }

    func startTapped() {
        guard canStart, startTask == nil else { return }
        startTask = Task {
            await startMeeting()
            startTask = nil
        }
    }

    func selectModel(_ name: String) {
        modelExplicitlySelected = true
        if selectedModel != name { selectedEffort = "" }
        selectedModel = name
    }

    func selectJudge(_ name: String) {
        judgeExplicitlySelected = true
        selectedJudge = name
    }

    private func requestBody() -> ConfiguredMeetingStart {
        let app = selectedApp.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = selectedTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        let route = status?.models.first(where: { $0.name == selectedModel })?.route
        let effort = route == "antigravity" && !selectedEffort.isEmpty ? selectedEffort : nil
        return ConfiguredMeetingStart(
            app: app.isEmpty ? nil : app,
            title: title.isEmpty ? nil : title,
            model: modelExplicitlySelected ? selectedModel : nil,
            judge: judgeExplicitlySelected ? selectedJudge : nil,
            effort: effort,
            vocab: selectedVocab,
            criteria: selectedCriteria,
            agenda: selectedAgenda,
            audio: selectedAudio,
            screen: selectedScreen,
            screenPicker: selectedScreenPicker
        )
    }

    private func apply(_ status: SettingsStatus, preserveChanges: Bool = false) {
        let previousModel = selectedModel
        let nextModel = status.envModel ?? status.`default`
        let nextJudge = status.envJudge ?? status.judge
        self.status = status
        if !preserveChanges || selectedApp == baselineApp { selectedApp = status.start.app ?? "" }
        if !preserveChanges || selectedVocab == baselineVocab { selectedVocab = status.start.vocab ?? "" }
        if !preserveChanges || selectedCriteria == baselineCriteria { selectedCriteria = status.start.criteria ?? "" }
        if !preserveChanges || selectedAudio == baselineAudio { selectedAudio = status.start.audio }
        if !preserveChanges || selectedScreen == baselineScreen { selectedScreen = status.start.screen }
        let selectedModelMissing = !status.models.contains(where: { $0.name == selectedModel })
        if !preserveChanges || !modelExplicitlySelected || selectedModelMissing {
            selectedModel = nextModel
        }
        if selectedModelMissing { modelExplicitlySelected = false }
        let selectedJudgeMissing = !status.judges.contains(where: { $0.name == selectedJudge })
        if !preserveChanges || !judgeExplicitlySelected || selectedJudgeMissing {
            selectedJudge = nextJudge
        }
        if selectedJudgeMissing { judgeExplicitlySelected = false }
        baselineApp = status.start.app ?? ""
        baselineVocab = status.start.vocab ?? ""
        baselineCriteria = status.start.criteria ?? ""
        baselineAudio = status.start.audio
        baselineScreen = status.start.screen
        if !preserveChanges {
            modelExplicitlySelected = false
            judgeExplicitlySelected = false
        }
        let isAntigravity = status.models.contains { $0.name == selectedModel && $0.route == "antigravity" }
        let effortStillValid = isAntigravity && effortChoicesFor(status, modelName: selectedModel).contains(selectedEffort)
        if selectedModel != previousModel || !effortStillValid { selectedEffort = "" }
        loaded = true
    }

    func settingsSaved(_ status: SettingsStatus) {
        guard startTask == nil else { return }
        // A pending reload can still return the pre-save settings.
        loadTask?.cancel()
        loadTask = nil
        isLoading = false
        apply(status, preserveChanges: true)
        if started { fieldChanged() }
    }

    private func load() async {
        guard !Task.isCancelled else { return }
        isLoading = true
        loaded = false
        defer {
            if !Task.isCancelled {
                isLoading = false
                loadTask = nil
            }
        }
        errorMessage = nil
        noticeMessage = nil
        serverValidationError = nil
        do {
            let loadedStatus = try await withSettingsTimeout { [client] in try await client.status() }
            try Task.checkCancellation()
            apply(loadedStatus)
            fieldChanged()
        } catch is CancellationError {
        } catch let error as SettingsClientError {
            guard !Task.isCancelled else { return }
            status = nil
            errorMessage = displayMessage(error.message, fallback: "設定を読み込めません")
        } catch {
            guard !Task.isCancelled else { return }
            status = nil
            errorMessage = "設定を読めません\n\(error.localizedDescription)"
        }
    }

    private func displayMessage(_ message: String, fallback: String) -> String {
        guard message.hasPrefix("Expected ") else { return message }
        return "\(fallback)\nサーバーとアプリを同じ版に更新してください"
    }

    private func validate(generation: Int) async {
        guard generation == validationGeneration else { return }
        validating = true
        defer {
            if generation == validationGeneration { validating = false }
        }
        let body = requestBody()
        do {
            _ = try await withSettingsTimeout { [client, body] in try await client.checkMeeting(body) }
            try Task.checkCancellation()
            guard generation == validationGeneration else { return }
            serverValidationError = nil
        } catch is CancellationError {
        } catch let error as SettingsClientError {
            guard !Task.isCancelled, generation == validationGeneration else { return }
            if error.message.hasPrefix(serverMissingMeetingAppPrefix) {
                serverValidationError = body.app == nil ? nil : missingMeetingAppMessage
            } else {
                serverValidationError = displayMessage(error.message, fallback: "開始前の確認の入力がサーバーと合いません")
            }
        } catch {
            guard !Task.isCancelled, generation == validationGeneration else { return }
            serverValidationError = "開始前の確認ができません\n\(error.localizedDescription)"
        }
    }

    private func startMeeting() async {
        starting = true
        defer { starting = false }
        errorMessage = nil
        noticeMessage = nil
        didStartMeeting = false
        warnings = []
        let body = requestBody()
        do {
            let started = try await client.startMeeting(body, modelTransferTokenPath: status?.modelTransferTokenPath)
            try Task.checkCancellation()
            didStartMeeting = true
            warnings = started.warnings ?? []
            openLiveMap()
            noticeMessage = "会議を始めました"
        } catch is CancellationError {
        } catch let error as SettingsClientError {
            errorMessage = displayMessage(error.message, fallback: "会議開始の入力がサーバーと合いません")
        } catch {
            errorMessage = "会議を開始できません\n\(error.localizedDescription)"
        }
    }
}

struct NativeStartView: View {
    @Bindable var model: StartViewModel
    let isActive: Bool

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
                        if let validationError = model.validationError {
                            message(validationError, color: .orange, systemImage: "exclamationmark.triangle.fill")
                        }
                        if let noticeMessage = model.noticeMessage {
                            message(noticeMessage, color: .green, systemImage: "checkmark.circle.fill")
                        }
                        if !model.warnings.isEmpty {
                            message(model.warnings.joined(separator: "\n"), color: .orange, systemImage: "exclamationmark.triangle")
                        }
                        if model.didStartMeeting {
                            HStack(alignment: .center, spacing: 10) {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("ブラウザで見る URL")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                    Text(liveMapURL.absoluteString)
                                        .font(.callout)
                                        .textSelection(.enabled)
                                }
                                Spacer()
                                Button("開く") { openLiveMap() }
                                    .buttonStyle(.bordered)
                                    .accessibilityLabel("ブラウザでマップを開く")
                            }
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.green.opacity(0.08), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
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
                            startContent(status)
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
        .onChange(of: model.selectedApp) { _, _ in model.fieldChanged() }
        .onChange(of: model.selectedTitle) { _, _ in model.fieldChanged() }
        .onChange(of: model.selectedModel) { _, _ in
            model.selectedEffort = ""
            model.fieldChanged()
        }
        .onChange(of: model.selectedJudge) { _, _ in model.fieldChanged() }
        .onChange(of: model.selectedEffort) { _, _ in model.fieldChanged() }
        .onChange(of: model.selectedVocab) { _, _ in model.fieldChanged() }
        .onChange(of: model.selectedCriteria) { _, _ in model.fieldChanged() }
        .onChange(of: model.selectedAgenda) { _, _ in model.fieldChanged() }
        .onChange(of: model.selectedAudio) { _, _ in model.fieldChanged() }
        .onChange(of: model.selectedScreen) { _, _ in model.fieldChanged() }
        .onChange(of: model.selectedScreenPicker) { _, _ in model.fieldChanged() }
    }

    private var header: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 3) {
                Text("会議を始める")
                    .font(.largeTitle)
                    .fontWeight(.bold)
                Text("この画面の変更は今回だけ。永続の既定は設定画面で変える")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Image(systemName: "play.circle")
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
                if model.validating {
                    ProgressView()
                        .controlSize(.small)
                    Text("確認しています…")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button(model.starting ? "開始しています…" : "会議を開始") { model.startTapped() }
                    .keyboardShortcut(.defaultAction)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(!isActive || !model.canStart)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(.thinMaterial)
        }
    }

    @ViewBuilder
    private func startContent(_ status: SettingsStatus) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            meetingCard(status)
            modelCard(status)
            agendaCard(status)

            if !status.valid {
                message(status.error ?? "設定ファイルが不正です", color: .red, systemImage: "exclamationmark.triangle.fill")
            }
        }
    }

    private func meetingCard(_ status: SettingsStatus) -> some View {
        card {
            VStack(alignment: .leading, spacing: 0) {
                controlRow(title: "会議アプリ", detail: "Meet・Slack・Zoom・Teams から選ぶ") {
                    MeetingAppPicker(
                        selectedApp: $model.selectedApp,
                        disabled: model.starting || !status.valid
                    )
                }

                rowDivider()

                controlRow(title: "題名", detail: "空なら開始時刻") {
                    TextField("週次レビュー", text: $model.selectedTitle)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 246)
                        .disabled(model.starting || !status.valid)
                        .accessibilityLabel("会議の題名")
                }

                rowDivider()

                textAreaRow(
                    title: "語彙",
                    detail: "1 行 1 語。今回だけに使う",
                    placeholder: "港南店\nZendesk\tゼンデスク",
                    text: $model.selectedVocab,
                    accessibility: "今回の語彙",
                    disabled: model.starting || !status.valid
                )

                rowDivider()

                textAreaRow(
                    title: "判断軸",
                    detail: "1 行 1 軸。今回だけに使う",
                    placeholder: "運用負荷\n品質",
                    text: $model.selectedCriteria,
                    accessibility: "今回の判断軸",
                    disabled: model.starting || !status.valid
                )

                rowDivider()

                toggleRow(
                    title: "録音・録画を残す",
                    detail: "相手.m4a・自分.m4a（共有画面を使うときは画面.mp4も）を残す",
                    isOn: $model.selectedAudio,
                    accessibility: "録音・録画を残す",
                    disabled: model.starting || !status.valid
                )

                rowDivider()

                toggleRow(
                    title: "共有画面を使う",
                    detail: "画面の変化をマップの入力に入れる",
                    isOn: $model.selectedScreen,
                    accessibility: "共有画面を使う",
                    disabled: model.starting || !status.valid
                )

                rowDivider()

                pickerRow(title: "撮る画面", detail: "開始時に選ぶと macOS の画面選択 UI が出る") {
                    Picker("", selection: $model.selectedScreenPicker) {
                        Text("会議アプリのウィンドウ").tag(false)
                        Text("開始時に選ぶ").tag(true)
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .accessibilityLabel("撮る画面")
                    .frame(width: 246)
                    .disabled(model.starting || !status.valid || !model.selectedScreen)
                }
            }
        }
    }

    private func modelCard(_ status: SettingsStatus) -> some View {
        card {
            VStack(alignment: .leading, spacing: 0) {
                pickerRow(title: "差分更新のモデル", detail: "CLI と同じ名前解決をサーバーが行う") {
                    Picker("", selection: Binding(get: { model.selectedModel }, set: { model.selectModel($0) })) {
                        ForEach(status.models) { choice in
                            Text(modelLabel(choice, status: status)).tag(choice.name)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .accessibilityLabel("差分更新のモデル")
                    .frame(width: 260)
                    .disabled(model.starting || !status.valid)
                }
                if let envModel = status.envModel {
                    envNote("LIVE_MINDMAP_MODEL=\(envModel) が初期値です。ここで変えると今回だけ上書きします")
                        .padding(.top, 10)
                }

                if status.models.first(where: { $0.name == model.selectedModel })?.route == "antigravity" {
                    rowDivider()

                    pickerRow(title: "effort", detail: effortDetail(status)) {
                        Picker("", selection: $model.selectedEffort) {
                            Text("定義の既定").tag("")
                            ForEach(effortChoices(status), id: \.self) { effort in
                                Text(effort).tag(effort)
                            }
                        }
                        .labelsHidden()
                        .pickerStyle(.menu)
                        .accessibilityLabel("差分更新の effort")
                        .frame(width: 190)
                        .disabled(model.starting || !status.valid)
                    }
                }

                rowDivider()

                pickerRow(title: "判定のモデル", detail: "組み合わせは開始前にサーバーへ確認する") {
                    Picker("", selection: Binding(get: { model.selectedJudge }, set: { model.selectJudge($0) })) {
                        ForEach(status.judges) { choice in
                            Text(judgeLabel(choice)).tag(choice.name)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .accessibilityLabel("判定のモデル")
                    .frame(width: 260)
                    .disabled(model.starting || !status.valid)
                }
                if let envJudge = status.envJudge {
                    envNote("LIVE_MINDMAP_JUDGE=\(envJudge) が初期値です。ここで変えると今回だけ上書きします")
                        .padding(.top, 10)
                }
            }
        }
    }


    private func effortChoices(_ status: SettingsStatus) -> [String] {
        effortChoicesFor(status, modelName: model.selectedModel)
    }

    private func effortDetail(_ status: SettingsStatus) -> String {
        guard let effort = status.modelDefinitions.first(where: { $0.name == model.selectedModel })?.effort else {
            return "Antigravity にだけ使う。今回だけの上書き"
        }
        return "定義は \(effort)。今回だけ上書きできる"
    }

    private func agendaCard(_ status: SettingsStatus) -> some View {
        card {
            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("議題")
                        .font(.headline)
                    Text("1 行目は `目的: …`。2 行目から 1 行 1 議題、末尾に (15分)。`論点: …` は直前の議題の子")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                ZStack(alignment: .topLeading) {
                    TextEditor(text: $model.selectedAgenda)
                        .scrollContentBackground(.hidden)
                        .font(.body)
                        .padding(4)
                        .frame(height: 112)
                        .disabled(model.starting || !status.valid)
                        .accessibilityLabel("議題")
                    if model.selectedAgenda.isEmpty {
                        Text("目的: 導入方針を決める\n1. 現状確認 (5分)\n  - 論点: 何を確認するか\n2. 導入案の比較")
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

    private func modelLabel(_ choice: SettingsModelChoice, status: SettingsStatus) -> String {
        settingsModelLabel(choice, status: status)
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

@MainActor
func runStartUI(client: SettingsClient) {
    runMainUI(client: client, initialTab: .start)
}
