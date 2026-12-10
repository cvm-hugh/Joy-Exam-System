import Cocoa
import WebKit

private let appTitle = "佳音考试管理"
private let host = "127.0.0.1"
private let launchVersion = String(Int(Date().timeIntervalSince1970))
private let scannerURL = URL(string: "http://\(host):8510")!
private let resultsHomeURL = URL(string: "http://\(host):3010/?desktopBuild=\(launchVersion)")!
private let resultsSessionURL = URL(string: "http://\(host):3010/api/desktop/session")!
private let serviceURLs = [scannerURL, resultsHomeURL]
private let desktopBridgeToken = (UUID().uuidString + UUID().uuidString)
    .replacingOccurrences(of: "-", with: "")
    .lowercased()

private final class ExportDownloadSession {
    let id = UUID().uuidString
    var savedPaths: [String] = []
    var failures: [[String: String]] = []
    let folderName: String
    let createBatchFolder: Bool
    var destinationDirectory: URL?
    var isChoosingDestination = false
    var pendingDownloads: [(String, (URL?) -> Void)] = []

    init(folderName: String, createBatchFolder: Bool) {
        self.folderName = folderName
        self.createBatchFolder = createBatchFolder
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var statusLabel: NSTextField!
    private var spinner: NSProgressIndicator!
    private var stageControl: NSSegmentedControl!
    private var serverProcess: Process?
    private var ownsServer = false
    private var isQuitting = false
    private var exportDownloadSession: ExportDownloadSession?

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMainMenu()
        buildWindow()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if isIndependent {
            let identifier = Bundle.main.bundleIdentifier ?? "com.joyeducation.exam-management.unified"
            let other = NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
                .contains { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
            if other { showFatalError("请先完全退出旧版佳音考试管理，再打开独立版或导入数据。"); return }
            checkServers(requireAll: false) { [weak self] occupied in
                guard let self else { return }
                if occupied { self.showFatalError("本地服务端口正在使用，请先完全退出旧版应用及其服务。"); return }
                if self.prepareIndependentData() { self.startOrConnect() }
            }
        } else { startOrConnect() }
    }

    private var isIndependent: Bool {
        guard let resources = Bundle.main.resourceURL else { return false }
        return FileManager.default.fileExists(atPath: resources.appendingPathComponent("runtime").path)
    }
    private var independentData: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/佳音考试管理/runtime")
    }
    @objc private func showAbout() {
        let version = Bundle.main.object(forInfoDictionaryKey: "JoyVersion") as? String
            ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "未知"
        let alert = NSAlert(); alert.messageText = "佳音考试管理 \(version)"
        alert.informativeText = isIndependent ? "Apple芯片独立版 · 内置运行环境" : "本机开发版"
        alert.runModal()
    }
    @objc private func openDataDirectory() {
        if isIndependent { NSWorkspace.shared.open(independentData) }
    }
    private func lastServiceError() -> String {
        guard isIndependent else { return "请查看项目 .local/logs/unified-server.log。" }
        let path = independentData.appendingPathComponent("logs/unified-server.log")
        guard let handle = try? FileHandle(forReadingFrom: path) else { return "无法读取日志，请从应用菜单打开数据目录。" }
        defer { try? handle.close() }
        let length = (try? handle.seekToEnd()) ?? 0
        try? handle.seek(toOffset: length > 2048 ? length - 2048 : 0)
        let text = String(data: (try? handle.readToEnd()) ?? Data(), encoding: .utf8) ?? ""
        let lines = text.split(separator: "\n").filter { line in
            let lower = line.lowercased()
            return !lower.contains("token") && !lower.contains("credential") && !lower.contains("password")
        }.suffix(5).joined(separator: "\n")
        return lines.isEmpty ? "请从应用菜单打开数据目录查看日志。" : lines
    }
    private func prepareIndependentData() -> Bool {
        guard isIndependent else { return true }
        let manager = FileManager.default
        if manager.fileExists(atPath: independentData.appendingPathComponent(".dev.vars").path) { return true }
        let alert = NSAlert(); alert.messageText = "设置独立版数据"
        alert.informativeText = "新用户可创建本机数据。导入前请完全退出旧版，再选择旧项目的 runtime 文件夹；原数据不会被修改。"
        alert.addButton(withTitle: "创建本机数据"); alert.addButton(withTitle: "导入旧版数据"); alert.addButton(withTitle: "取消")
        let choice = alert.runModal()
        if choice == .alertThirdButtonReturn { NSApp.terminate(nil); return false }
        if choice == .alertFirstButtonReturn { return true }
        let panel = NSOpenPanel(); panel.canChooseDirectories = true; panel.canChooseFiles = false
        panel.prompt = "导入runtime文件夹"
        guard panel.runModal() == .OK, let source = panel.url else { NSApp.terminate(nil); return false }
        guard manager.fileExists(atPath: source.appendingPathComponent(".dev.vars").path),
              manager.fileExists(atPath: source.appendingPathComponent("results").path) else {
            showFatalError("请选择旧版项目的完整runtime文件夹，需包含结果数据与运行配置。")
            return false
        }
        let temporary = independentData.deletingLastPathComponent().appendingPathComponent("import-" + UUID().uuidString)
        do {
            if manager.fileExists(atPath: independentData.path) {
                showFatalError("目标数据目录已经存在，导入已停止，原数据未覆盖。请先检查该目录。")
                return false
            }
            try manager.createDirectory(at: temporary.deletingLastPathComponent(), withIntermediateDirectories: true)
            try manager.copyItem(at: source, to: temporary)
            try manager.moveItem(at: temporary, to: independentData)
            return true
        } catch {
            try? manager.removeItem(at: temporary)
            showFatalError("导入未完成，旧版数据保持原样：" + error.localizedDescription)
            return false
        }
    }

    private func buildMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "关于佳音考试管理", action: #selector(showAbout), keyEquivalent: "")
        appMenu.addItem(withTitle: "打开数据目录", action: #selector(openDataDirectory), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(
            withTitle: "退出\(appTitle)",
            action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q"
        )
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        NSApp.mainMenu = mainMenu
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationWillTerminate(_ notification: Notification) {
        isQuitting = true
        stopOwnedServer()
    }

    func windowWillClose(_ notification: Notification) {
        isQuitting = true
        stopOwnedServer()
    }

    private func buildWindow() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "exportSession")
        configuration.userContentController.add(self, name: "workflow")
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: """
                window.addEventListener('message', function(event) {
                  if (event.data && event.data.type === 'joy-workflow') {
                    window.webkit.messageHandlers.workflow.postMessage(event.data.target || '');
                  }
                });
                """,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
        )
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self

        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1440, height: 920),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = appTitle
        window.minSize = NSSize(width: 1080, height: 720)
        window.center()
        window.delegate = self
        let contentView = NSView()
        contentView.wantsLayer = true
        window.contentView = contentView

        let stageBar = NSVisualEffectView()
        stageBar.material = .headerView
        stageBar.state = .active
        stageBar.translatesAutoresizingMaskIntoConstraints = false

        stageControl = NSSegmentedControl(labels: ["1  阅卷", "2  结果管理"], trackingMode: .selectOne, target: self, action: #selector(changeStage(_:)))
        stageControl.selectedSegment = 0
        stageControl.segmentStyle = .rounded
        stageControl.isEnabled = false
        stageControl.translatesAutoresizingMaskIntoConstraints = false

        let copyLabel = NSTextField(labelWithString: "佳音考试管理 · 本机独立数据")
        copyLabel.textColor = .secondaryLabelColor
        copyLabel.font = .systemFont(ofSize: 12, weight: .medium)
        copyLabel.translatesAutoresizingMaskIntoConstraints = false

        webView.translatesAutoresizingMaskIntoConstraints = false
        stageBar.addSubview(stageControl)
        stageBar.addSubview(copyLabel)
        contentView.addSubview(stageBar)
        contentView.addSubview(webView)
        NSLayoutConstraint.activate([
            stageBar.topAnchor.constraint(equalTo: contentView.topAnchor),
            stageBar.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
            stageBar.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),
            stageBar.heightAnchor.constraint(equalToConstant: 54),
            stageControl.centerXAnchor.constraint(equalTo: stageBar.centerXAnchor),
            stageControl.centerYAnchor.constraint(equalTo: stageBar.centerYAnchor),
            stageControl.widthAnchor.constraint(equalToConstant: 330),
            copyLabel.centerYAnchor.constraint(equalTo: stageBar.centerYAnchor),
            copyLabel.trailingAnchor.constraint(equalTo: stageBar.trailingAnchor, constant: -18),
            webView.topAnchor.constraint(equalTo: stageBar.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor),
        ])

        let loadingPanel = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: 340, height: 128))
        loadingPanel.material = .popover
        loadingPanel.state = .active
        loadingPanel.wantsLayer = true
        loadingPanel.layer?.cornerRadius = 16
        loadingPanel.translatesAutoresizingMaskIntoConstraints = false

        spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.controlSize = .regular
        spinner.startAnimation(nil)
        spinner.translatesAutoresizingMaskIntoConstraints = false

        statusLabel = NSTextField(labelWithString: "正在启动本地服务…")
        statusLabel.font = .systemFont(ofSize: 16, weight: .medium)
        statusLabel.alignment = .center
        statusLabel.translatesAutoresizingMaskIntoConstraints = false

        loadingPanel.addSubview(spinner)
        loadingPanel.addSubview(statusLabel)
        webView.addSubview(loadingPanel)
        NSLayoutConstraint.activate([
            loadingPanel.centerXAnchor.constraint(equalTo: webView.centerXAnchor),
            loadingPanel.centerYAnchor.constraint(equalTo: webView.centerYAnchor),
            loadingPanel.widthAnchor.constraint(equalToConstant: 340),
            loadingPanel.heightAnchor.constraint(equalToConstant: 128),
            spinner.centerXAnchor.constraint(equalTo: loadingPanel.centerXAnchor),
            spinner.topAnchor.constraint(equalTo: loadingPanel.topAnchor, constant: 28),
            statusLabel.leadingAnchor.constraint(equalTo: loadingPanel.leadingAnchor, constant: 20),
            statusLabel.trailingAnchor.constraint(equalTo: loadingPanel.trailingAnchor, constant: -20),
            statusLabel.topAnchor.constraint(equalTo: spinner.bottomAnchor, constant: 14),
        ])
    }

    private func startOrConnect() {
        checkServers { [weak self] available in
            guard let self else { return }
            if available && self.isIndependent {
                self.showFatalError("检测到同端口服务正在运行，请完全退出旧版后再打开独立版。")
                return
            }
            if available {
                self.statusLabel.stringValue = "正在打开管理页面…"
                self.loadSite()
            } else {
                self.launchServer()
            }
        }
    }

    private func launchServer() {
        guard let wrapperURL = Bundle.main.url(forResource: "server-wrapper", withExtension: "sh") else {
            showFatalError("应用缺少启动文件，请重新生成本地应用。")
            return
        }

        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/zsh")
        process.arguments = [wrapperURL.path]
        var environment = ProcessInfo.processInfo.environment
        environment["JOY_DESKTOP_BRIDGE_TOKEN"] = desktopBridgeToken
        if isIndependent { environment["JOY_MERGE_RUNTIME_ROOT"] = independentData.path }
        process.environment = environment
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { [weak self] process in
            DispatchQueue.main.async {
                guard let self, !self.isQuitting else { return }
                self.showFatalError("本地服务已停止（状态 \(process.terminationStatus)）。\n\(self.lastServiceError())")
            }
        }

        do {
            try process.run()
            serverProcess = process
            ownsServer = true
            waitForServer(attempt: 0)
        } catch {
            showFatalError("无法启动本地服务：\(error.localizedDescription)")
        }
    }

    private func waitForServer(attempt: Int) {
        guard !isQuitting else { return }
        if attempt >= 120 {
            showFatalError("本地服务启动超时。请查看应用日志后重试。")
            return
        }
        checkServers { [weak self] available in
            guard let self else { return }
            if available {
                self.statusLabel.stringValue = "正在打开管理页面…"
                self.loadSite()
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                    self.waitForServer(attempt: attempt + 1)
                }
            }
        }
    }

    private func checkServers(requireAll: Bool = true, completion: @escaping (Bool) -> Void) {
        let group = DispatchGroup()
        let lock = NSLock()
        var allAvailable = requireAll

        for url in serviceURLs {
            group.enter()
            var request = URLRequest(url: url)
            request.timeoutInterval = 1
            URLSession.shared.dataTask(with: request) { _, response, _ in
                let ok = (response as? HTTPURLResponse).map { (requireAll ? (200..<500).contains($0.statusCode) : true) } ?? false
                lock.lock()
                allAvailable = requireAll ? (allAvailable && ok) : (allAvailable || ok)
                lock.unlock()
                group.leave()
            }.resume()
        }

        group.notify(queue: .main) { completion(allAvailable) }
    }

    private func loadSite() {
        stageControl.isEnabled = true
        loadStage(index: stageControl.selectedSegment)
    }

    @objc private func changeStage(_ sender: NSSegmentedControl) {
        loadStage(index: sender.selectedSegment)
    }

    private func loadStage(index: Int) {
        let url = index == 0 ? scannerURL : resultsSessionURL
        window.title = index == 0 ? "\(appTitle) — 阅卷" : "\(appTitle) — 结果管理"
        var request = URLRequest(
            url: url,
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: 30
        )
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        if index == 1 {
            request.setValue(desktopBridgeToken, forHTTPHeaderField: "X-Joy-Desktop-Token")
        }
        webView.load(request)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        for view in webView.subviews where view is NSVisualEffectView {
            view.removeFromSuperview()
        }
    }

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        preferences: WKWebpagePreferences,
        decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void
    ) {
        decisionHandler(
            navigationAction.shouldPerformDownload ? .download : .allow,
            preferences
        )
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
    }

    func webView(
        _ webView: WKWebView,
        navigationAction: WKNavigationAction,
        didBecome download: WKDownload
    ) {
        download.delegate = self
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        if message.name == "workflow",
           let target = message.body as? String,
           target == "results" {
            stageControl.selectedSegment = 1
            loadStage(index: 1)
            return
        }
    }

    // Every export explicitly chooses its own directory. Saving is acknowledged
    // only after an atomic write, rather than after clicking a blob download.
    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.name == "exportSession",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else {
            replyHandler(nil, "无法识别报告保存请求"); return
        }
        if action == "begin" {
            guard exportDownloadSession?.isChoosingDestination != true else {
                replyHandler(nil, "请先完成当前保存位置的选择"); return
            }
            let session = ExportDownloadSession(
                folderName: body["folderName"] as? String ?? "学生成绩报告",
                createBatchFolder: body["createBatchFolder"] as? Bool ?? false
            )
            exportDownloadSession = session
            session.isChoosingDestination = true
            stageControl.isEnabled = false
            let panel = NSOpenPanel()
            panel.title = "选择报告保存位置"
            panel.message = session.createBatchFolder
                ? "系统将在所选位置新建本轮报告文件夹。保存完成后会显示实际路径。"
                : "本轮报告将保存到所选文件夹。每轮导出均需重新选择位置。"
            panel.prompt = "选择此文件夹"
            panel.canChooseFiles = false
            panel.canChooseDirectories = true
            panel.canCreateDirectories = true
            panel.allowsMultipleSelection = false
            panel.beginSheetModal(for: window) { [weak self] result in
                guard let self else { replyHandler(nil, "保存窗口已关闭"); return }
                session.isChoosingDestination = false
                guard result == .OK, let directory = panel.url else {
                    if self.exportDownloadSession === session { self.exportDownloadSession = nil }
                    self.stageControl.isEnabled = true
                    self.recordReportExport("cancelled", session: session)
                    replyHandler(false, nil); return
                }
                do {
                    let destination = session.createBatchFolder
                        ? self.uniqueDirectoryURL(in: directory, preferredName: session.folderName) : directory
                    if session.createBatchFolder {
                        try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: false)
                    }
                    session.destinationDirectory = destination
                    self.recordReportExport("begin", session: session)
                    replyHandler(["accepted": true, "sessionId": session.id, "path": destination.path], nil)
                } catch {
                    self.exportDownloadSession = nil
                    self.stageControl.isEnabled = true
                    replyHandler(nil, "无法建立导出文件夹：\(error.localizedDescription)")
                }
            }
            return
        }
        guard let session = exportDownloadSession,
              body["sessionId"] as? String == session.id,
              let directory = session.destinationDirectory else {
            replyHandler(nil, "本轮保存会话已结束，请重新选择保存位置"); return
        }
        do {
            if action == "save" {
                guard let name = body["fileName"] as? String,
                      !name.isEmpty, name != ".", name != "..",
                      name == URL(fileURLWithPath: name).lastPathComponent,
                      !name.contains("\\"),
                      ["pdf", "zip"].contains(URL(fileURLWithPath: name).pathExtension.lowercased()),
                      let encoded = body["base64"] as? String,
                      let data = Data(base64Encoded: encoded), !data.isEmpty else {
                    replyHandler(nil, "报告文件内容或名称无效"); return
                }
                let url = uniqueFileURL(in: directory, suggestedFilename: name)
                try data.write(to: url, options: .atomic)
                let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
                guard (attributes[.size] as? NSNumber)?.intValue == data.count else {
                    throw NSError(domain: "JoyExport", code: 1, userInfo: [NSLocalizedDescriptionKey: "写入后文件大小不一致"])
                }
                session.savedPaths.append(url.path)
                recordReportExport("saved", session: session, extra: ["file": url.path, "bytes": data.count])
                replyHandler(["saved": true, "filePath": url.path], nil)
            } else if action == "failure", let failure = body["failure"] as? [String: String] {
                session.failures.append(failure)
                guard recordReportExport("generation-failed", session: session, extra: ["failure": failure]) else {
                    replyHandler(nil, "无法保存失败原因，已停止本轮导出"); return
                }
                replyHandler(["recorded": true], nil)
            } else if action == "end" {
                var manifest = body["manifest"] as? [String: Any] ?? [:]
                manifest["savedPaths"] = session.savedPaths
                manifest["generationFailures"] = session.failures
                manifest["destination"] = directory.path
                manifest["sessionId"] = session.id
                let name = "导出清单-\(session.id).json"
                let url = directory.appendingPathComponent(name)
                try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys]).write(to: url, options: .atomic)
                recordReportExport("end", session: session, extra: ["savedCount": session.savedPaths.count, "manifest": url.path])
                exportDownloadSession = nil
                stageControl.isEnabled = true
                replyHandler(["savedCount": session.savedPaths.count, "path": directory.path, "manifestPath": url.path], nil)
            } else {
                replyHandler(nil, "无法识别报告保存操作")
            }
        } catch {
            recordReportExport("error", session: session, extra: ["message": error.localizedDescription])
            if action == "end" { exportDownloadSession = nil; stageControl.isEnabled = true }
            replyHandler(nil, "文件未能保存：\(error.localizedDescription)")
        }
    }

    @discardableResult
    private func recordReportExport(_ action: String, session: ExportDownloadSession, extra: [String: Any] = [:]) -> Bool {
        var event = extra
        event["time"] = ISO8601DateFormatter().string(from: Date())
        event["action"] = action
        event["sessionId"] = session.id
        event["directory"] = session.destinationDirectory?.path ?? ""
        do {
            let directory = isIndependent ? independentData.appendingPathComponent("logs")
                : FileManager.default.temporaryDirectory.appendingPathComponent("joy-exam-export-logs")
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let url = directory.appendingPathComponent("report-exports.jsonl")
            let data = try JSONSerialization.data(withJSONObject: event, options: [.sortedKeys]) + Data([10])
            if !FileManager.default.fileExists(atPath: url.path) { try data.write(to: url, options: .atomic) }
            else {
                let file = try FileHandle(forWritingTo: url)
                defer { try? file.close() }
                try file.seekToEnd(); try file.write(contentsOf: data)
            }
            return true
        } catch { NSLog("报告导出日志写入失败：%@", error.localizedDescription); return false }
    }

    func webView(
        _ webView: WKWebView,
        navigationResponse: WKNavigationResponse,
        didBecome download: WKDownload
    ) {
        download.delegate = self
    }

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        if let session = exportDownloadSession {
            queueFolderDownload(
                session: session,
                suggestedFilename: suggestedFilename,
                completionHandler: completionHandler
            )
            return
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.url : nil)
        }
    }

    private func queueFolderDownload(
        session: ExportDownloadSession,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        if let directory = session.destinationDirectory {
            completionHandler(uniqueFileURL(in: directory, suggestedFilename: suggestedFilename))
            return
        }

        session.pendingDownloads.append((suggestedFilename, completionHandler))
        guard !session.isChoosingDestination else { return }
        session.isChoosingDestination = true

        let panel = NSOpenPanel()
        panel.title = "选择报告保存位置"
        panel.message = session.createBatchFolder
            ? "系统将在所选位置新建“\(session.folderName)”文件夹，并自动保存本轮全部压缩包。"
            : "本轮导出的PDF将自动保存到所选文件夹，不再逐个确认。"
        panel.prompt = "选择此文件夹"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.beginSheetModal(for: window) { [weak self, weak session] result in
            guard let self, let session else { return }
            session.isChoosingDestination = false
            guard result == .OK, let selectedDirectory = panel.url else {
                self.cancelFolderDownloads(session)
                return
            }

            do {
                let destination: URL
                if session.createBatchFolder {
                    destination = self.uniqueDirectoryURL(
                        in: selectedDirectory,
                        preferredName: session.folderName
                    )
                    try FileManager.default.createDirectory(
                        at: destination,
                        withIntermediateDirectories: false
                    )
                } else {
                    destination = selectedDirectory
                }
                session.destinationDirectory = destination
                let pending = session.pendingDownloads
                session.pendingDownloads.removeAll()
                for (filename, handler) in pending {
                    handler(self.uniqueFileURL(in: destination, suggestedFilename: filename))
                }
            } catch {
                self.cancelFolderDownloads(session)
                self.showDownloadError("无法建立导出文件夹：\(error.localizedDescription)")
            }
        }
    }

    private func cancelFolderDownloads(_ session: ExportDownloadSession) {
        let pending = session.pendingDownloads
        session.pendingDownloads.removeAll()
        for (_, handler) in pending { handler(nil) }
        if exportDownloadSession === session { exportDownloadSession = nil }
        webView.evaluateJavaScript(
            "window.dispatchEvent(new CustomEvent('desktop-export-cancelled'))"
        )
    }

    private func uniqueDirectoryURL(in parent: URL, preferredName: String) -> URL {
        let safeName = preferredName.replacingOccurrences(of: "/", with: "-")
        var candidate = parent.appendingPathComponent(safeName, isDirectory: true)
        var suffix = 2
        while FileManager.default.fileExists(atPath: candidate.path) {
            candidate = parent.appendingPathComponent("\(safeName)-\(suffix)", isDirectory: true)
            suffix += 1
        }
        return candidate
    }

    private func uniqueFileURL(in directory: URL, suggestedFilename: String) -> URL {
        let original = directory.appendingPathComponent(suggestedFilename)
        guard FileManager.default.fileExists(atPath: original.path) else { return original }
        let fileExtension = original.pathExtension
        let stem = original.deletingPathExtension().lastPathComponent
        var suffix = 2
        var candidate: URL
        repeat {
            let name = fileExtension.isEmpty
                ? "\(stem)-\(suffix)"
                : "\(stem)-\(suffix).\(fileExtension)"
            candidate = directory.appendingPathComponent(name)
            suffix += 1
        } while FileManager.default.fileExists(atPath: candidate.path)
        return candidate
    }

    private func showDownloadError(_ message: String) {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "文件保存失败"
        alert.informativeText = message
        alert.addButton(withTitle: "知道了")
        alert.beginSheetModal(for: window)
    }

    func download(
        _ download: WKDownload,
        didFailWithError error: Error,
        resumeData: Data?
    ) {
        guard !isQuitting else { return }
        showDownloadError(error.localizedDescription)
    }

    private func stopOwnedServer() {
        guard ownsServer, let process = serverProcess, process.isRunning else { return }
        process.terminate()
        let pid = process.processIdentifier
        DispatchQueue.global().asyncAfter(deadline: .now() + 2) {
            if process.isRunning {
                kill(pid, SIGKILL)
            }
        }
    }

    private func showFatalError(_ message: String) {
        spinner.stopAnimation(nil)
        statusLabel.stringValue = "启动失败"
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = appTitle
        alert.informativeText = message
        alert.addButton(withTitle: "关闭")
        alert.runModal()
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
