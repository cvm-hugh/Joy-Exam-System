import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Compile the production save handler into an isolated WKWebView runner. Only
// startup and the folder picker are replaced; no live service or exam data is opened.
const root = process.cwd();
const out = mkdtempSync(join(tmpdir(), 'joy-native-save-'));
const files = join(out, 'files'); mkdirSync(files);
let source = readFileSync(join(root, 'desktop/UnifiedExamLauncher.swift'), 'utf8');
const startup = source.indexOf('    func applicationDidFinishLaunching(');
const afterStartup = source.indexOf('    private var isIndependent:', startup);
source = source.slice(0, startup) + `    func applicationDidFinishLaunching(_ notification: Notification) {
        buildWindow()
        let url = URL(fileURLWithPath: CommandLine.arguments[1])
        webView.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) { exit(2) }
    }

` + source.slice(afterStartup);
source = source.replace('configuration.userContentController.add(self, name: "workflow")', 'configuration.userContentController.add(self, name: "workflow")\n        configuration.userContentController.add(self, name: "verify")');
source = source.replace('        if message.name == "workflow",', `        if message.name == "verify" {
            if let body = message.body as? [String: Any], let data = try? JSONSerialization.data(withJSONObject: body), let line = String(data: data, encoding: .utf8) {
                print(line); fflush(stdout)
                if body["type"] as? String == "done" { exit(0) }
                if body["type"] as? String == "error" { exit(1) }
            }
            return
        }
        if message.name == "workflow",`);
source = source.replace('    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {', '    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {\n        webView.evaluateJavaScript("window.run(); void 0")');
source = source.replace('            panel.beginSheetModal(for: window) { [weak self] result in', '            let directory = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)\n            let selection: (NSApplication.ModalResponse) -> Void = { [weak self] result in');
source = source.replace('guard result == .OK, let directory = panel.url else', 'guard result == .OK else');
source = source.replace('            }\n            return\n        }\n        guard let session = exportDownloadSession,', '            }\n            selection(session.folderName == "cancel" ? .cancel : .OK)\n            return\n        }\n        guard let session = exportDownloadSession,');
source = source.replace('app.setActivationPolicy(.regular)', 'app.setActivationPolicy(.accessory)');
writeFileSync(join(out, 'Harness.swift'), source);
writeFileSync(join(out, 'index.html'), `<!doctype html><meta charset="utf-8"><script>
const post = message => window.webkit.messageHandlers.exportSession.postMessage(message);
const assert = (ok,message) => { if(!ok) throw Error(message); };
window.run = async () => { try {
  const first=await post({action:'begin',folderName:'round16',createBatchFolder:false});
  assert(first.accepted && first.path,'first path');
  await post({action:'save',sessionId:first.sessionId,fileName:'16-persons.zip',base64:btoa('x'.repeat(26000000))});
  let rejected=false;
  try { await post({action:'save',sessionId:first.sessionId,fileName:'../bad.zip',base64:'eA=='}); } catch { rejected=true; }
  assert(rejected,'unsafe name rejected');
  assert((await post({action:'failure',sessionId:first.sessionId,failure:{name:'虚构学生',examNo:'fake502',message:'模拟渲染失败'}})).recorded,'failure recorded');
  const end1=await post({action:'end',sessionId:first.sessionId,manifest:{expectedStudents:16,generatedStudents:16,failures:[]}});
  assert(end1.savedCount===1 && end1.path===first.path,'first save confirmed');
  const second=await post({action:'begin',folderName:'round21',createBatchFolder:true});
  assert(second.path!==first.path,'second round has its own path');
  await post({action:'save',sessionId:second.sessionId,fileName:'part1.zip',base64:'eHl6'});
  await post({action:'save',sessionId:second.sessionId,fileName:'part2.zip',base64:'MTIz'});
  const end2=await post({action:'end',sessionId:second.sessionId,manifest:{expectedStudents:21,generatedStudents:21,failures:[]}});
  assert(end2.savedCount===2,'both files confirmed');
  const cancel=await post({action:'begin',folderName:'cancel',createBatchFolder:false});
  assert(cancel===false,'cancel accepted');
  let stale=false;
  try { await post({action:'save',sessionId:second.sessionId,fileName:'stale.pdf',base64:'eA=='}); } catch { stale=true; }
  assert(stale,'old session rejected');
  window.webkit.messageHandlers.verify.postMessage({type:'done',first:first.path,second:second.path});
} catch(error) { window.webkit.messageHandlers.verify.postMessage({type:'error',message:String(error)}); } };
</script>`);
const exe = join(out, 'native-save-check');
execFileSync('swiftc', ['-O', '-module-cache-path', join(out, 'swift-cache'), '-framework', 'Cocoa', '-framework', 'WebKit', join(out, 'Harness.swift'), '-o', exe]);
const processResult = await new Promise((resolve, reject) => {
  const child = spawn(exe, [join(out, 'index.html'), files]);
  let stdout='',stderr='';
  child.stdout.on('data', data => {stdout+=data;}); child.stderr.on('data', data => {stderr+=data;});
  child.on('error',reject); child.on('exit', status=>resolve({status,stdout,stderr}));
});
writeFileSync(join(out,'native.log'),processResult.stdout+processResult.stderr);
assert.equal(processResult.status,0,processResult.stdout+processResult.stderr);
assert.equal(statSync(join(files,'16-persons.zip')).size,26000000);
assert.equal(readFileSync(join(files,'round21','part1.zip'),'utf8'),'xyz');
assert.equal(readFileSync(join(files,'round21','part2.zip'),'utf8'),'123');
for(const directory of [files,join(files,'round21')]) {
  const manifests=readdirSync(directory).filter(name=>name.endsWith('.json'));
  assert.equal(manifests.length,1);
  const manifest=JSON.parse(readFileSync(join(directory,manifests[0]),'utf8'));
  assert.equal(manifest.savedPaths.length,directory===files?1:2);
  assert.equal(manifest.generationFailures.length,directory===files?1:0);
  if(directory===files) assert.equal(manifest.generationFailures[0].message,'模拟渲染失败');
}
assert(!readdirSync(files).includes('stale.pdf'));
console.log(JSON.stringify({passed:'原生WK保存确认、26MB数据、连续两轮独立目录、取消及旧会话拒绝、导出清单均通过',output:out}));
