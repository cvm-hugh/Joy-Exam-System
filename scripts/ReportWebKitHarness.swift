import Cocoa
import WebKit

// Isolated native rendering test. Receives only generated HTML and fictitious
// reports; the application's services and runtime directory are never opened.
final class ReportWebKitRunner: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private var window: NSWindow!
    private var webView: WKWebView!
    private let htmlURL = URL(fileURLWithPath: CommandLine.arguments[1])
    private let outputURL = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)

    func applicationDidFinishLaunching(_ notification: Notification) {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(self, name: "verify")
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1200, height: 900), configuration: configuration)
        webView.navigationDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 900), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "佳音报告测试 · 虚构数据"
        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        webView.loadFileURL(htmlURL, allowingReadAccessTo: htmlURL.deletingLastPathComponent())
        DispatchQueue.main.asyncAfter(deadline: .now() + 90) {
            fputs("WebKit report test timed out\n", stderr)
            exit(2)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.evaluateJavaScript("window.run(); void 0") { _, error in
            if let error {
                fputs("Cannot start report test: \(error)\n", stderr)
                exit(2)
            }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        if type == "file", let name = body["name"] as? String,
           name == URL(fileURLWithPath: name).lastPathComponent,
           let encoded = body["base64"] as? String, let data = Data(base64Encoded: encoded) {
            do { try data.write(to: outputURL.appendingPathComponent(name)) }
            catch { fputs("Cannot save report test: \(error)\n", stderr); exit(2) }
            return
        }
        if let data = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys]),
           let line = String(data: data, encoding: .utf8) {
            print(line)
            fflush(stdout)
        }
        if type == "done" { NSApp.terminate(nil) }
        if type == "error" { exit(1) }
    }
}

guard CommandLine.arguments.count == 3 else {
    fputs("Usage: ReportWebKitHarness HTML OUTPUT_DIRECTORY\n", stderr)
    exit(2)
}
let application = NSApplication.shared
let runner = ReportWebKitRunner()
application.setActivationPolicy(.accessory)
application.delegate = runner
application.run()
