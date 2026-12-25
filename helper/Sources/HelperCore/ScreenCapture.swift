import CoreAudio
import CoreGraphics
import CoreImage
import CoreMedia
import Foundation
import ScreenCaptureKit

public final class ScreenCapture: NSObject, SCStreamOutput, SCStreamDelegate, SCContentSharingPickerObserver, @unchecked Sendable {
    public var events: AsyncStream<HelperEvent> { emitter.events }
    private let emitter: ScreenEventEmitter
    private let log: (String) -> Void
    private let recorder: ScreenVideoRecorder?
    private let bundleID: String
    private let origin: UInt64
    private let queue = DispatchQueue(label: "live-mindmap.screen-capture")
    private let imageContext = CIContext()
    private var renderedTitle: String?
    private var lastRendered: (luma: [UInt8], image: CGImage)?
    private let usesPicker: Bool

    private let lock = NSLock()
    private var windowID: UInt32 = 0
    private var windowTitle: String?
    private var titleAvailable = false
    private var bypassesMeetingTabRecording = false
    private var ended = false
    private var lost = false
    private var pickedCaptureActive = false
    private var pickerContinuation: CheckedContinuation<SCContentFilter?, Never>?
    private var waitGeneration = 0
    private var waiter: CheckedContinuation<Void, Never>?

    public convenience init(bundleID: String, origin: UInt64, recordingURL: URL? = nil, screenPicker: Bool = false) {
        self.init(
            bundleID: bundleID, origin: origin, emitter: ScreenEventEmitter(bundleID: bundleID), log: printScreenError,
            recorder: recordingURL.map { ScreenVideoRecorder(url: $0) }, screenPicker: screenPicker
        )
    }

    init(bundleID: String, origin: UInt64, emitter: ScreenEventEmitter, log: @escaping (String) -> Void, recorder: ScreenVideoRecorder? = nil, screenPicker: Bool = false) {
        self.bundleID = bundleID
        self.origin = origin
        self.emitter = emitter
        self.log = log
        self.recorder = recorder
        usesPicker = screenPicker
    }

    public func run() async {
        defer { emitter.close() }
        let filter = usesPicker ? await pickContentFilter() : nil
        if !lock.withLock({ ended }) {
            if let filter {
                await capturePickedScreen(filter)
            } else {
                if usesPicker { log("画面が選ばれなかった（会議アプリのウィンドウを使う）") }
                await captureWindows()
            }
        }
        if filter != nil { await deactivatePicker() }
        recorder?.writeEnd(at: offsetSeconds(from: origin, to: AudioGetCurrentHostTime()))
        do {
            try await recorder?.finish()
        } catch {
            log("共有画面の録画を閉じられない: \(error)")
        }
    }

    private func captureWindows() async {
        var state = ScreenWindowSearchState.notStarted
        var announcedRetry = false
        while !lock.withLock({ ended }) {
            let content: SCShareableContent
            do {
                content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
            } catch {
                log("共有画面を取り込めない（音声だけで続ける）: \(error)")
                return
            }
            switch nextScreenWindowAction(bundleID: bundleID, state: state, among: windowCandidates(in: content)) {
            case .nothing:
                return
            case .retry(let seconds):
                if !announcedRetry {
                    log("画面に出ている \(bundleID) のウィンドウが見つからない（見つかるまで \(Int(seconds)) 秒ごとに探し直す）")
                    announcedRetry = true
                }
                await wait(timeout: seconds, wakeOnLost: false)
            case .startCapture(let id):
                guard let window = content.windows.first(where: { $0.windowID == id }) else { continue }
                guard let stream = await startCapture(of: window) else { return }
                state = .capturing(windowID: id)
                let titleRefresh = screenBrowserBundleIDs.contains(bundleID) ? Task { await self.refreshWindowTitle() } : nil
                await wait(timeout: nil, wakeOnLost: true)
                titleRefresh?.cancel()
                try? await stream.stopCapture()
                state = .windowGone
                announcedRetry = true
            }
        }
    }

    public func stop() {
        finish()
    }

    private func finish() {
        lock.lock()
        ended = true
        let waiting = waiter
        waiter = nil
        lock.unlock()
        waiting?.resume()
        completePickedFilter(nil)
        emitter.close()
    }

    private func markWindowLost() {
        lock.lock()
        lost = true
        let waiting = waiter
        waiter = nil
        lock.unlock()
        waiting?.resume()
    }

    private func wait(timeout: Double?, wakeOnLost: Bool) async {
        let generation = lock.withLock { () -> Int in
            waitGeneration += 1
            return waitGeneration
        }
        var timer: Task<Void, Never>?
        await withCheckedContinuation { (waiting: CheckedContinuation<Void, Never>) in
            let wakeNow = lock.withLock { () -> Bool in
                let done = ended || (wakeOnLost && lost)
                if !done { waiter = waiting }
                return done
            }
            if wakeNow {
                waiting.resume()
            } else if let seconds = timeout {
                timer = Task {
                    try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                    if Task.isCancelled { return }
                    self.wakeWaiter(generation: generation)
                }
            }
        }
        timer?.cancel()
    }

    private func wakeWaiter(generation: Int) {
        let waiting = lock.withLock { () -> CheckedContinuation<Void, Never>? in
            guard waitGeneration == generation else { return nil }
            let current = waiter
            waiter = nil
            return current
        }
        waiting?.resume()
    }

    private func refreshWindowTitle() async {
        while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: UInt64(screenTitleRefreshSeconds * 1_000_000_000))
            if Task.isCancelled { return }
            let id = lock.withLock { windowID }
            let content = try? await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
            let window = content?.windows.first(where: { $0.windowID == id })
            lock.withLock {
                if !Task.isCancelled && windowID == id {
                    titleAvailable = window != nil
                    if let window { windowTitle = window.title }
                }
            }
        }
    }

    private func startCapture(of window: SCWindow) async -> SCStream? {
        lock.withLock {
            windowID = window.windowID
            windowTitle = window.title
            titleAvailable = true
            bypassesMeetingTabRecording = false
            lost = false
        }
        return await startCapture(filter: SCContentFilter(desktopIndependentWindow: window))
    }

    private func startCapture(filter: SCContentFilter) async -> SCStream? {
        queue.sync {
            lastRendered = nil
            renderedTitle = nil
        }

        do {
            let stream = try makeStream(for: filter)
            try await stream.startCapture()
            return stream
        } catch {
            log("共有画面を取り込めない（音声だけで続ける）: \(error)")
            return nil
        }
    }

    private func makeStream(for filter: SCContentFilter) throws -> SCStream {
        let info = SCShareableContent.info(for: filter)
        let scale = Double(info.pointPixelScale)
        let size = fitScreenSize(
            width: max(1, Int(info.contentRect.width * scale)),
            height: max(1, Int(info.contentRect.height * scale))
        )
        let configuration = SCStreamConfiguration()
        configuration.width = size.width
        configuration.height = size.height
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(screenFramesPerSecond))
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.showsCursor = false
        configuration.queueDepth = 3

        let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        return stream
    }

    private func windowCandidates(in content: SCShareableContent) -> [ScreenWindowCandidate] {
        content.windows.map {
            ScreenWindowCandidate(
                id: $0.windowID,
                bundleID: $0.owningApplication?.bundleIdentifier,
                isOnScreen: $0.isOnScreen,
                width: $0.frame.width,
                height: $0.frame.height
            )
        }
    }

    public func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sampleBuffer.isValid else { return }
        guard
            let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
            let rawStatus = attachments.first?[.status] as? Int
        else { return }
        let content: ScreenFrameContent
        switch SCFrameStatus(rawValue: rawStatus) {
        case .complete: content = .updated
        case .idle: content = .unchanged
        default: content = .unusable
        }
        guard let rendered = screenFrameToJudge(content, previous: lastRendered, render: { renderFrame(sampleBuffer) }) else { return }
        lastRendered = rendered

        let hostTime = CMClockConvertHostTimeToSystemUnits(sampleBuffer.presentationTimeStamp)
        let time = offsetSeconds(from: origin, to: hostTime)
        let (title, available, id, bypassesTabRecording) = lock.withLock { (windowTitle, titleAvailable, windowID, bypassesMeetingTabRecording) }
        let browser = screenBrowserBundleIDs.contains(bundleID) && !bypassesTabRecording
        // 1秒間隔の題名更新だけでは、タブを切り替えた直後の別タブが録画に入る。
        // idle で再利用するときも、画像を取得したときの題名で照合する。
        if recorder != nil, browser, content == .updated {
            let windows = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]]
            renderedTitle = windows?.first?[kCGWindowName as String] as? String
        }
        let matches = !browser || screenRecordingTitlesMatch(cached: title, rendered: renderedTitle)
        emitter.emit(ScreenFrame(luma: rendered.luma, time: time, title: title), encode: { screenShot(of: rendered.image) }) { visibility in
            if (visibility.showsScreen || bypassesTabRecording) && available && matches {
                recorder?.write(
                    image: rendered.image, at: time, provisionalTitle: visibility.provisionalTitle,
                    isMeet: title.map(screenTitleIsMeeting) == true
                )
            } else {
                recorder?.writeBlack(at: time, provisionalTitle: visibility.provisionalTitle)
            }
        }
    }

    private func capturePickedScreen(_ filter: SCContentFilter) async {
        let pickedWindow = filter.style == .window
            ? filter.includedWindows.first(where: { $0.owningApplication?.bundleIdentifier == bundleID })
            : nil
        lock.withLock {
            pickedCaptureActive = true
            windowID = pickedWindow?.windowID ?? 0
            windowTitle = pickedWindow?.title
            titleAvailable = true
            bypassesMeetingTabRecording = pickedWindow == nil
            lost = false
        }
        guard let stream = await startCapture(filter: filter) else {
            lock.withLock { pickedCaptureActive = false }
            emitter.emitCaptureStopped(at: offsetSeconds(from: origin, to: AudioGetCurrentHostTime()))
            return
        }
        let titleRefresh = pickedWindow != nil && screenBrowserBundleIDs.contains(bundleID) ? Task { await self.refreshWindowTitle() } : nil
        await wait(timeout: nil, wakeOnLost: false)
        titleRefresh?.cancel()
        try? await stream.stopCapture()
        lock.withLock { pickedCaptureActive = false }
    }

    @MainActor
    private func pickContentFilter() async -> SCContentFilter? {
        var presented = false
        let filter: SCContentFilter? = await withCheckedContinuation { continuation in
            // stop() が先に来た場合も待ち続けないよう、終了確認と登録を一緒に行う。
            let registered = lock.withLock {
                guard !ended else { return false }
                pickerContinuation = continuation
                return true
            }
            guard registered else {
                continuation.resume(returning: nil)
                return
            }
            let picker = SCContentSharingPicker.shared
            var configuration = SCContentSharingPickerConfiguration()
            configuration.allowedPickerModes = [.singleWindow, .singleDisplay]
            configuration.allowsChangingSelectedContent = false
            picker.defaultConfiguration = configuration
            picker.maximumStreamCount = 1
            picker.add(self)
            picker.isActive = true
            presented = true
            picker.present()
        }
        if presented && filter == nil { deactivatePicker() }
        return filter
    }

    private func completePickedFilter(_ filter: SCContentFilter?) {
        let continuation = lock.withLock { () -> CheckedContinuation<SCContentFilter?, Never>? in
            let current = pickerContinuation
            pickerContinuation = nil
            return current
        }
        continuation?.resume(returning: filter)
    }

    @MainActor
    private func deactivatePicker() {
        let picker = SCContentSharingPicker.shared
        picker.remove(self)
        picker.isActive = false
    }

    public func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        completePickedFilter(nil)
    }

    public func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
        completePickedFilter(filter)
    }

    public func contentSharingPickerStartDidFailWithError(_ error: any Error) {
        log("画面を選べない（会議アプリのウィンドウを使う）: \(error)")
        completePickedFilter(nil)
    }

    private func renderFrame(_ sampleBuffer: CMSampleBuffer) -> (luma: [UInt8], image: CGImage)? {
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return nil }
        let image = CIImage(cvPixelBuffer: pixelBuffer)
        guard let cgImage = imageContext.createCGImage(image, from: image.extent), let luma = lumaGrid(of: cgImage) else { return nil }
        return (luma: luma, image: cgImage)
    }

    public func stream(_ stream: SCStream, didStopWithError error: Error) {
        Task {
            await self.handleStop(error: error)
        }
    }

    public func streamDidBecomeInactive(_ stream: SCStream) {
        handleStreamInactive()
    }

    /// OS から inactive の通知が来た。ウィンドウが閉じたとは限らず、その後もフレームは届く（Issue #1174）。
    func handleStreamInactive() {
        log("OS から inactive の通知が来た（撮影は続けている）")
    }

    private func reportWindowGone() {
        let time = offsetSeconds(from: origin, to: AudioGetCurrentHostTime())
        recorder?.writeBlack(at: time)
        emitter.emitWindowGone(at: time)
    }

    private func handleStop(error: Error) async {
        if lock.withLock({ pickedCaptureActive }) {
            log("選んだ画面の取り込みが止まった（音声だけで続ける）: \(error)")
            emitter.emitCaptureStopped(at: offsetSeconds(from: origin, to: AudioGetCurrentHostTime()))
            finish()
            return
        }
        let id = lock.withLock { windowID }
        let content = try? await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        let action = content.map {
            nextScreenWindowAction(bundleID: bundleID, state: .capturing(windowID: id), among: windowCandidates(in: $0))
        } ?? .nothing
        if action == .nothing {
            log("共有画面の取り込みが止まった（音声だけで続ける）: \(error)")
            emitter.emitCaptureStopped(at: offsetSeconds(from: origin, to: AudioGetCurrentHostTime()))
            finish()
        } else {
            log("共有していたウィンドウが無くなった（見つかるまで \(Int(screenWindowRetryInterval)) 秒ごとに探し直す）")
            reportWindowGone()
            markWindowLost()
        }
    }
}
