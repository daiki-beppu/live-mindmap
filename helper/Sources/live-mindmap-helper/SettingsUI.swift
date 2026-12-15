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
        ZStack {
            Rectangle().fill(.regularMaterial)
            Color(nsColor: .systemGray).opacity(0.16)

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
                .padding(EdgeInsets(top: 44, leading: 24, bottom: 24, trailing: 24))
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollContentBackground(.hidden)
        }
        .frame(width: 620, height: 480)
        .ignoresSafeArea()
        .onAppear { model.start() }
    }

    private var header: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 3) {
                Text("設定")
                    .font(.largeTitle)
                    .fontWeight(.bold)
                Text("会議で使う既定のモデル")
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

    @ViewBuilder
    private func settingsContent(_ status: SettingsStatus) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            card {
                VStack(alignment: .leading, spacing: 8) {
                    Label("設定ファイル", systemImage: "doc")
                        .font(.headline)
                    Text(status.path)
                        .font(.system(.callout, design: .monospaced))
                        .textSelection(.enabled)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if !status.exists {
                        Label("まだありません。保存すると作ります", systemImage: "plus.circle")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }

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

                    Divider()
                        .padding(.vertical, 12)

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

            if !status.valid {
                message(status.error ?? "設定ファイルが不正です", color: .red, systemImage: "exclamationmark.triangle.fill")
            }

            HStack {
                Spacer()
                Button(model.saving ? "保存しています…" : "保存する") { model.saveTapped() }
                    .keyboardShortcut(.defaultAction)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(model.saving || !status.valid)
            }
        }
    }

    private func pickerRow<Content: View>(title: String, detail: String, @ViewBuilder picker: () -> Content) -> some View {
        HStack(alignment: .center, spacing: 16) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.headline)
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            picker()
        }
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
            Text(text)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.callout)
        .foregroundStyle(color)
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
    window.styleMask = [.titled, .closable, .miniaturizable, .fullSizeContentView]
    window.titlebarAppearsTransparent = true
    window.titleVisibility = .hidden
    window.titlebarSeparatorStyle = .none
    window.isOpaque = false
    window.backgroundColor = .clear
    window.isMovableByWindowBackground = true
    window.setContentSize(NSSize(width: 620, height: 480))
    window.center()
    window.makeKeyAndOrderFront(nil)
    application.activate(ignoringOtherApps: true)

    withExtendedLifetime((delegate, window, hosting)) {
        application.run()
    }
}
