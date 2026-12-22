import AppKit
import HelperCore
import SwiftUI


private let fixedMeetingAppChoices = [
    MeetingApp(bundleID: "com.google.Chrome", name: "Google Meet（Chrome）"),
    MeetingApp(bundleID: "com.apple.Safari", name: "Google Meet（Safari）"),
    MeetingApp(bundleID: "com.microsoft.edgemac", name: "Google Meet（Edge）"),
    MeetingApp(bundleID: "company.thebrowser.Browser", name: "Google Meet（Arc）"),
    MeetingApp(bundleID: "com.brave.Browser", name: "Google Meet（Brave）"),
    MeetingApp(bundleID: "org.mozilla.firefox", name: "Google Meet（Firefox）"),
    MeetingApp(bundleID: "com.tinyspeck.slackmacgap", name: "Slack"),
    MeetingApp(bundleID: "us.zoom.xos", name: "Zoom"),
    MeetingApp(bundleID: "com.microsoft.teams2", name: "Microsoft Teams"),
]

struct MeetingAppPicker: View {
    @Binding var selectedApp: String
    let disabled: Bool

    var body: some View {
        Picker("", selection: $selectedApp) {
            Text("指定なし").tag("")
            ForEach(fixedMeetingAppChoices, id: \.bundleID) { app in
                Text(app.name).tag(app.bundleID)
            }
            if !selectedApp.isEmpty && !fixedMeetingAppChoices.contains(where: { $0.bundleID == selectedApp }) {
                Text("\(selectedApp)（保存済み）").tag(selectedApp)
            }
        }
        .labelsHidden()
        .pickerStyle(.menu)
        .frame(width: 230)
        .disabled(disabled)
        .accessibilityLabel("会議アプリ")
    }
}


private func builtInModelLabel(name: String, model: String) -> String? {
    switch (name, model) {
    case ("claude", "claude-sonnet-5-5"): return "Claude Sonnet 5.5"
    case ("claude-sonnet-5-6", "claude-sonnet-5-6"): return "Claude Sonnet 5.6"
    case ("claude-opus-5-6", "claude-opus-5-6"): return "Claude Opus 5.6"
    case ("claude-haiku-5-5", "claude-haiku-5-5"): return "Claude Haiku 5.5"
    case ("claude-fable-5-2", "claude-fable-5-2"): return "Claude Fable 5.2"
    case ("chatgpt", "gpt-6-luna"): return "GPT-6 Luna"
    case ("chatgpt-astra", "gpt-6.3-astra"): return "GPT-6.3 Astra"
    case ("chatgpt-astra-6-2", "gpt-6.2-astra"): return "GPT-6.2 Astra"
    case ("chatgpt-sol", "gpt-6.2-sol"): return "GPT-6.2 Sol"
    case ("chatgpt-terra", "gpt-6.1-terra"): return "GPT-6.1 Terra"
    case ("antigravity", "gemini-4-neon-medium"): return "Gemini 4 Neon"
    case ("antigravity-carbon", "gemini-4-carbon-medium"): return "Gemini 4 Carbon"
    case ("antigravity-helium", "gemini-helium-high"): return "Gemini Helium"
    case ("antigravity-hydrogen", "gemini-4-hydrogen-medium"): return "Gemini 4 Hydrogen"
    case ("antigravity-claude-sonnet", "claude-sonnet-5-5-medium"): return "Claude Sonnet 5.5（Antigravity）"
    case ("antigravity-claude-opus", "claude-opus-5-5-medium"): return "Claude Opus 5.5（Antigravity）"
    case ("devin", "swe"): return "Devin SWE"
    case ("devin-opus", "opus"): return "Devin Opus"
    case ("devin-gpt", "gpt"): return "Devin GPT"
    default: return nil
    }
}

func settingsModelLabel(_ choice: SettingsModelChoice, status: SettingsStatus) -> String {
    let definition = status.modelDefinitions.first(where: { $0.name == choice.name })
    if let model = definition?.model, let label = builtInModelLabel(name: choice.name, model: model) {
        return label
    }
    let route = choice.local ? "ローカル" : choice.route
    let routeIsRedundant = !choice.local && (choice.name == choice.route || choice.name.hasPrefix("\(choice.route)-"))
    guard let model = definition?.model else {
        return routeIsRedundant ? choice.name : "\(choice.name)（\(route)）"
    }
    if model == choice.name { return choice.name }
    return routeIsRedundant ? "\(choice.name)（\(model)）" : "\(choice.name)（\(route)・\(model)）"
}

enum NativeMainTab: Hashable {
    case start
    case settings
}

struct NativeMainView: View {
    @State private var selection: NativeMainTab
    let startModel: StartViewModel
    let settingsModel: SettingsViewModel

    init(initialTab: NativeMainTab, startModel: StartViewModel, settingsModel: SettingsViewModel) {
        self.startModel = startModel
        self.settingsModel = settingsModel
        _selection = State(initialValue: initialTab)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Picker("", selection: $selection) {
                    Label("会議を始める", systemImage: "play.circle")
                        .tag(NativeMainTab.start)
                    Label("設定", systemImage: "slider.horizontal.3")
                        .tag(NativeMainTab.settings)
                }
                .labelsHidden()
                .pickerStyle(.segmented)
                .controlSize(.large)
                .frame(width: 320)
                .accessibilityLabel("画面")
                Spacer()
            }
            .padding(.horizontal, 24)
            .padding(.top, 18)
            .padding(.bottom, 12)
            .background(.regularMaterial)

            ZStack {
                NativeStartView(model: startModel, isActive: selection == .start)
                    .opacity(selection == .start ? 1 : 0)
                    .disabled(selection != .start)
                    .allowsHitTesting(selection == .start)
                    .accessibilityHidden(selection != .start)
                NativeSettingsView(model: settingsModel)
                    .opacity(selection == .settings ? 1 : 0)
                    .disabled(selection != .settings)
                    .allowsHitTesting(selection == .settings)
                    .accessibilityHidden(selection != .settings)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

private final class MainApplicationDelegate: NSObject, NSApplicationDelegate {
    var cancelRequests: (() -> Void)?

    func applicationWillTerminate(_ notification: Notification) {
        cancelRequests?()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

// The command-line helper has no main nib to provide standard editing shortcuts.
@MainActor
private func mainMenu() -> NSMenu {
    let menu = NSMenu()
    let app = NSMenu()
    let appItem = NSMenuItem()
    menu.addItem(appItem)
    appItem.submenu = app
    app.addItem(withTitle: "live-mindmap を終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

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
func runMainUI(client: SettingsClient, initialTab: NativeMainTab) {
    let application = NSApplication.shared
    application.setActivationPolicy(.regular)
    let delegate = MainApplicationDelegate()
    application.delegate = delegate
    application.mainMenu = mainMenu()

    let startModel = StartViewModel(client: client)
    let settingsModel = SettingsViewModel(client: client)
    settingsModel.onSaved = { status in
        startModel.settingsSaved(status)
    }
    delegate.cancelRequests = {
        startModel.cancelRequests()
        settingsModel.cancelRequests()
    }
    let hosting = NSHostingController(rootView: NativeMainView(initialTab: initialTab, startModel: startModel, settingsModel: settingsModel))
    let window = NSWindow(contentViewController: hosting)
    window.title = "live-mindmap"
    window.styleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
    window.titlebarAppearsTransparent = true
    window.titleVisibility = .hidden
    window.titlebarSeparatorStyle = .none
    window.isOpaque = false
    window.backgroundColor = .clear
    window.isMovableByWindowBackground = true
    window.setContentSize(NSSize(width: 720, height: 760))
    window.contentMinSize = NSSize(width: 640, height: 620)
    window.center()
    window.makeKeyAndOrderFront(nil)
    application.activate()

    withExtendedLifetime((delegate, window, hosting)) {
        application.run()
    }
}
