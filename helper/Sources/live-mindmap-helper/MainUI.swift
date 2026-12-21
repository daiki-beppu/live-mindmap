import AppKit
import HelperCore
import SwiftUI


func currentMeetingAppChoices() -> [MeetingApp] {
    guard let processes = try? currentAudioProcesses() else { return [] }
    return meetingApps(audioProcesses: processes, runningApps: currentRunningApps())
}

struct MeetingAppPicker: View {
    @Binding var selectedApp: String
    let apps: [MeetingApp]
    let disabled: Bool
    let refresh: () -> Void
    let chooseApplication: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Picker("", selection: $selectedApp) {
                Text(apps.isEmpty ? "音声のあるアプリなし" : "指定なし").tag("")
                ForEach(apps, id: \.bundleID) { app in
                    Text("\(app.name)（\(app.bundleID)）").tag(app.bundleID)
                }
                if !selectedApp.isEmpty && !apps.contains(where: { $0.bundleID == selectedApp }) {
                    Text("\(selectedApp)（今の値）").tag(selectedApp)
                }
            }
            .labelsHidden()
            .pickerStyle(.menu)
            .frame(width: 230)
            .disabled(disabled)
            .accessibilityLabel("会議アプリ")
            Button(action: refresh) {
                Image(systemName: "arrow.clockwise")
            }
            .buttonStyle(.borderless)
            .help("会議アプリを読み直す")
            .disabled(disabled)
            Button("選ぶ…", action: chooseApplication)
                .disabled(disabled)
        }
    }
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
        TabView(selection: $selection) {
            NativeStartView(model: startModel)
                .tabItem { Label("会議を始める", systemImage: "play.circle") }
                .tag(NativeMainTab.start)
            NativeSettingsView(model: settingsModel)
                .tabItem { Label("設定", systemImage: "slider.horizontal.3") }
                .tag(NativeMainTab.settings)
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
