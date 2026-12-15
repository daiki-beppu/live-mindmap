import AppKit
import HelperCore
import SwiftUI
import UniformTypeIdentifiers

@MainActor
private final class SettingsViewModel: ObservableObject {
    @Published private(set) var status: SettingsStatus?
    @Published private(set) var isLoading = false
    @Published private(set) var saving = false
    @Published private(set) var errorMessage: String?
    @Published private(set) var noticeMessage: String?
    @Published var selectedDefault = "claude"
    @Published var selectedJudge = "jev"
    @Published var selectedApp = ""
    @Published var selectedVocab = ""
    @Published var selectedCriteria = ""
    @Published var selectedAudio = true
    @Published var selectedScreen = true

    private let client: SettingsClient
    private var started = false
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
        Task { await load() }
    }

    func saveTapped() {
        Task { await save() }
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

    func chooseVocab() {
        if let path = chooseFile(message: "語彙ファイルを選んでください") {
            selectedVocab = path
        }
    }

    func chooseCriteria() {
        if let path = chooseFile(message: "判断軸のファイルを選んでください") {
            selectedCriteria = path
        }
    }

    private func chooseFile(message: String) -> String? {
        let panel = NSOpenPanel()
        panel.prompt = "選ぶ"
        panel.message = message
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK else { return nil }
        return panel.url?.path
    }

    private func optionalText(_ value: String) -> String? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private func textPatch(_ selected: String, saved: String?) -> String? {
        let value = optionalText(selected)
        return value == saved ? nil : (value ?? "")
    }

    private func startPatch() -> SettingsStartPatch? {
        guard let loadedStart else { return nil }
        let patch = SettingsStartPatch(
            app: textPatch(selectedApp, saved: loadedStart.app),
            vocab: textPatch(selectedVocab, saved: loadedStart.vocab),
            criteria: textPatch(selectedCriteria, saved: loadedStart.criteria),
            audio: selectedAudio == loadedStart.audio ? nil : selectedAudio,
            screen: selectedScreen == loadedStart.screen ? nil : selectedScreen
        )
        return patch.hasChanges ? patch : nil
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
        isLoading = true
        errorMessage = nil
        noticeMessage = nil
        do {
            apply(try await client.status())
        } catch let error as SettingsClientError {
            status = nil
            errorMessage = error.message
        } catch {
            status = nil
            errorMessage = "設定を読めません\n\(error.localizedDescription)"
        }
        isLoading = false
    }

    private func save() async {
        guard let status, status.valid, !saving else { return }
        saving = true
        errorMessage = nil
        noticeMessage = nil
        let modelChanged = selectedDefault != loadedDefault || selectedJudge != loadedJudge
        do {
            apply(try await client.save(
                defaultName: modelChanged ? selectedDefault : nil,
                judge: modelChanged ? selectedJudge : nil,
                start: startPatch()
            ))
            noticeMessage = "保存しました"
        } catch let error as SettingsClientError {
            errorMessage = error.message
        } catch {
            errorMessage = "設定を保存できません\n\(error.localizedDescription)"
        }
        saving = false
    }
}

private struct NativeSettingsView: View {
    @ObservedObject var model: SettingsViewModel

    var body: some View {
        ZStack {
            Rectangle().fill(.regularMaterial)
                .ignoresSafeArea()
            Color(nsColor: .systemGray).opacity(0.16)
                .ignoresSafeArea()

            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        header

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
                    .padding(EdgeInsets(top: 16, leading: 24, bottom: 24, trailing: 24))
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .scrollContentBackground(.hidden)

                footer
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear { model.start() }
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
                if let status = model.status {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(status.path)
                            .font(.system(.caption, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .textSelection(.enabled)
                        if !status.exists {
                            Text("保存すると作ります")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .frame(maxWidth: 390, alignment: .leading)
                }
                Spacer()
                Button(model.saving ? "保存しています…" : "保存する") { model.saveTapped() }
                    .keyboardShortcut(.defaultAction)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(model.saving || model.status?.valid != true)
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

                fileRow(
                    title: "語彙ファイル",
                    detail: "1 行 1 語。開始時に読む",
                    text: $model.selectedVocab,
                    accessibility: "語彙ファイル",
                    disabled: model.saving || !status.valid,
                    choose: { model.chooseVocab() },
                    clear: { model.selectedVocab = "" }
                )

                rowDivider()

                fileRow(
                    title: "判断軸のファイル",
                    detail: "1 行 1 軸。記載順が優先順",
                    text: $model.selectedCriteria,
                    accessibility: "判断軸のファイル",
                    disabled: model.saving || !status.valid,
                    choose: { model.chooseCriteria() },
                    clear: { model.selectedCriteria = "" }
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

                pickerRow(title: "判定のモデル", detail: "重さに応じた振り分け") {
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

    private func fileRow(
        title: String,
        detail: String,
        text: Binding<String>,
        accessibility: String,
        disabled: Bool,
        choose: @escaping () -> Void,
        clear: @escaping () -> Void
    ) -> some View {
        controlRow(title: title, detail: detail) {
            HStack(spacing: 8) {
                TextField("選ばれていません", text: text)
                    .textFieldStyle(.roundedBorder)
                    .frame(width: 210)
                    .disabled(disabled)
                    .accessibilityLabel(accessibility)
                Button("選ぶ…", action: choose)
                    .disabled(disabled)
                if !text.wrappedValue.isEmpty {
                    Button("外す", action: clear)
                        .disabled(disabled)
                }
            }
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
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

@MainActor
func runSettingsUI(client: SettingsClient) {
    let application = NSApplication.shared
    application.setActivationPolicy(.regular)
    let delegate = SettingsApplicationDelegate()
    application.delegate = delegate

    let model = SettingsViewModel(client: client)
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
    application.activate(ignoringOtherApps: true)

    withExtendedLifetime((delegate, window, hosting)) {
        application.run()
    }
}
