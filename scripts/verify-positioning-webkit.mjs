import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawn } from "node:child_process";
import assert from "node:assert/strict";
if (process.platform !== "darwin") throw new Error("This check requires macOS WKWebView.");
const root = process.cwd(),
  results = join(root, "services/results"),
  require = createRequire(join(results, "package.json"));
const { build } = require("esbuild");
const out = mkdtempSync(join(tmpdir(), "joy-positioning-native-"));
await build({
  stdin: {
    contents: `import {defaultConfig,resultFor} from './lib/domain';import {withPaper} from './lib/templates';import {reportParts} from './lib/report-profile';import {renderReportPdf} from './lib/report-pdf';import file from './public/report-templates/26-positioning-english.json';window.run=async()=>{const send=v=>window.webkit.messageHandlers.verify.postMessage(v);try{const cfg=withPaper(defaultConfig(),file.paper);const p=cfg.reportOnly;const first=p.parts[0];p.parts.splice(0,1,{...first,id:'first_a',label:'基础选择',max:4},{...first,id:'first_b',label:'语法辨析',max:6});const result=resultFor({examNo:'fake',name:'测试学生',branch:'示例分校',scores:Object.fromEntries(reportParts(p).map(p=>[p.id,String(p.max)])),total:'40',sourceData:{等级:'C'}},cfg,false);const blob=await renderReportPdf(result);const encoded=await new Promise(resolve=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.readAsDataURL(blob);});send({type:'file',name:'定位测原生验证.pdf',base64:encoded.split(',')[1]});send({type:'done'});}catch(error){send({type:'error',message:String(error),stack:error.stack});}};`,
    loader: "tsx",
    resolveDir: results,
  },
  bundle: true,
  format: "iife",
  outfile: join(out, "bundle.js"),
  alias: { "@": results },
  define: { "process.env.NODE_ENV": '"production"' },
});
const cssdir = join(results, "dist/client/_next/static/css");
let css = readFileSync(
  join(
    cssdir,
    readdirSync(cssdir).find((n) => n.endsWith(".css")),
  ),
  "utf8",
);
css = css.replace(
  /url\((['"]?)(\/fonts\/[^)'" ]+)\1\)/g,
  (_, q, path) =>
    "url(data:font/" +
    (path.endsWith("woff2") ? "woff2" : "ttf") +
    ";base64," +
    readFileSync(join(results, "public", path)).toString("base64") +
    ")",
);
writeFileSync(
  join(out, "index.html"),
  '<!doctype html><html><head><meta charset="utf-8"><style>' +
    css +
    '</style></head><body><script src="bundle.js"></script></body></html>',
);
const swiftPath = join(out, "Harness.swift");
writeFileSync(
  swiftPath,
  readFileSync(join(root, "scripts/ReportWebKitHarness.swift"), "utf8").replace(
    "webView.loadFileURL(htmlURL, allowingReadAccessTo: htmlURL.deletingLastPathComponent())",
    "webView.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))",
  ),
);
const exe = join(out, "native-check");
execFileSync("swiftc", [
  "-O",
  "-module-cache-path",
  join(out, "swift-cache"),
  "-framework",
  "Cocoa",
  "-framework",
  "WebKit",
  swiftPath,
  "-o",
  exe,
]);
const artifacts = join(out, "artifacts");
mkdirSync(artifacts);
const server = createServer((req, res) => {
  const pathname = new URL(req.url, "http://127.0.0.1").pathname;
  if (pathname.startsWith("/report-templates/")) {
    res.setHeader("Content-Type", pathname.endsWith(".png") ? "image/png" : "image/jpeg");
    res.end(readFileSync(join(results, "public", pathname)));
    return;
  }
  const file = pathname === "/bundle.js" ? "bundle.js" : "index.html";
  res.setHeader("Content-Type", file.endsWith("js") ? "application/javascript" : "text/html");
  res.end(readFileSync(join(out, file)));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const p = await new Promise((resolve) => {
  const child = spawn(exe, ["http://127.0.0.1:" + address.port + "/", artifacts]);
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  child.on("error", (error) => resolve({ error, stdout, stderr }));
  child.on("exit", (status) => resolve({ status, stdout, stderr }));
});
server.close();
writeFileSync(join(out, "native.log"), (p.stdout ?? "") + (p.stderr ?? ""));
assert.ifError(p.error);
assert.equal(p.status, 0, (p.stdout ?? "") + (p.stderr ?? ""));
const pdf = join(artifacts, "定位测原生验证.pdf");
const info = execFileSync("pdfinfo", [pdf], { encoding: "utf8" });
assert.match(info, /Pages:\s+8\b/);
assert.match(info, /450 x 800/);
for (const page of [1, 2, 4, 8])
  execFileSync("pdftoppm", [
    "-f",
    String(page),
    "-l",
    String(page),
    "-r",
    "72",
    "-png",
    "-singlefile",
    pdf,
    join(artifacts, "page" + page),
  ]);
execFileSync(
  join(root, ".venv/bin/python"),
  [
    "-B",
    "-c",
    `from PIL import Image
import sys
from pathlib import Path
root=Path(sys.argv[1])
checks=[(1,'cover',(55,309,390,372),500,True),(1,'logo',(130,700,320,770),100,True),(2,'name',(75,387,375,435),200,False),(2,'branch',(75,515,375,560),200,False),(4,'body',(65,385,385,468),300,False),(8,'back-logo',(90,350,360,445),5000,True)]
for page,label,box,minimum,white in checks:
 im=Image.open(root/f'page{page}.png').convert('RGB').crop(box)
 count=sum(1 for pixel in im.get_flattened_data() if (min(pixel)>220 if white else max(pixel)<220))
 assert count>=minimum,(label,count)
 if white and label!='back-logo': assert count < im.width*im.height//2,('cover must have red background',count)
 print(label,count)
`,
    artifacts,
  ],
  { stdio: "inherit" },
);
console.log(
  JSON.stringify({
    passed: "原生WKWebView真实导出8页450×800，封面中文、学生姓名、校区及评语可见",
    output: out,
  }),
);
