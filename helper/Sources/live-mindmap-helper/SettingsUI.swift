import AppKit
import HelperCore
import SwiftUI

@MainActor
private final class SettingsViewModel: ObservableObject {
    @Published private(set) var status: SettingsStatus?
    @Published private(set) var isLoading = false
    @Published private(set) var saving = false
    @Published private(set) var errorMessage: String?
    @Published private(set) var noticeMessage: String?
    @Published var selectedDefault = "claude"
    @Published var selectedJudge = "jev"

    private let client: SettingsClient
    private var started = false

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

    private func apply(_ status: SettingsStatus) {
        self.status = status
        selectedDefault = status.`default`
        selectedJudge = status.judge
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
        do {
            apply(try await client.save(defaultName: selectedDefault, judge: selectedJudge))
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
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("設定")
                    .font(.title2)
                    .fontWeight(.semibold)

                if let errorMessage = model.errorMessage {
                    message(errorMessage, color: .red)
                }
                if let noticeMessage = model.noticeMessage {
                    message(noticeMessage, color: .secondary)
                }

                if model.isLoading && model.status == nil {
                    HStack(spacing: 8) {
                        ProgressView()
                            .controlSize(.small)
                        Text("設定を読んでいます…")
                    }
                } else if let status = model.status {
                    settingsContent(status)
                } else {
                    Button("もう一度読む") { model.reload() }
                }
            }
            .padding(24)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(width: 600, height: 430)
        .onAppear { model.start() }
    }

    @ViewBuilder
    private func settingsContent(_ status: SettingsStatus) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text("設定ファイル")
                    .font(.headline)
                Text(status.path)
                    .textSelection(.enabled)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if !status.exists {
                    Text("まだありません。保存すると作ります")
                        .foregroundStyle(.secondary)
                }
            }

            Picker("差分更新のモデル", selection: $model.selectedDefault) {
                ForEach(status.models) { choice in
                    Text(modelLabel(choice)).tag(choice.name)
                }
            }
            .disabled(model.saving || !status.valid)
            if let envModel = status.envModel {
                Text("LIVE_MINDMAP_MODEL=\(envModel) が設定ファイルより優先されます")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }

            Picker("判定のモデル", selection: $model.selectedJudge) {
                ForEach(status.judges) { choice in
                    Text(judgeLabel(choice)).tag(choice.name)
                }
            }
            .disabled(model.saving || !status.valid)
            if let envJudge = status.envJudge {
                Text("LIVE_MINDMAP_JUDGE=\(envJudge) が設定ファイルより優先されます")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }

            if !status.valid {
                message(status.error ?? "設定ファイルが不正です", color: .red)
            }

            HStack {
                Spacer()
                Button(model.saving ? "保存しています…" : "保存する") { model.saveTapped() }
                    .keyboardShortcut(.defaultAction)
                    .buttonStyle(.borderedProminent)
                    .disabled(model.saving || !status.valid)
            }
        }
    }

    private func modelLabel(_ choice: SettingsModelChoice) -> String {
        choice.local ? "\(choice.name)（ローカル）" : "\(choice.name)（\(choice.route)）"
    }

    private func judgeLabel(_ choice: SettingsJudgeChoice) -> String {
        choice.name == "off" ? "off（判定なし）" : choice.name
    }

    private func message(_ text: String, color: Color) -> some View {
        Text(text)
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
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
    window.styleMask = [.titled, .closable, .miniaturizable]
    window.setContentSize(NSSize(width: 600, height: 430))
    window.center()
    window.makeKeyAndOrderFront(nil)
    application.activate(ignoringOtherApps: true)

    withExtendedLifetime((delegate, window, hosting)) {
        application.run()
    }
}
