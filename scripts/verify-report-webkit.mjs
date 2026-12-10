import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') throw new Error('This check requires macOS WKWebView.');
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const results = join(project, 'services/results');
const require = createRequire(join(results, 'package.json'));
const { build } = require('esbuild');
const output = mkdtempSync(join(tmpdir(), 'joy-report-webkit-'));
const diagnose = process.argv.includes('--diagnose');
const sourcePath = join(results, 'lib/report-pdf.tsx');
const original = readFileSync(sourcePath, 'utf8');
const sourceCSS = readFileSync(join(results, 'app/globals.css'), 'utf8').replace(/^@import[^;]+;\s*/gm, '');
const counts = { pdfs: 0, coldStarts: 0, recoveredFirstCaptures: 0 };
console.log(`Native report test artifacts: ${output}`);

// Build fixtures from the same validation and result calculation as the app.
await build({
  stdin: { contents: `import {defaultConfig, HEADERS, resultFor} from './lib/domain';
import {validateRows} from './lib/importer'; import {demoRows} from './tests/fixtures';
const student=validateRows([HEADERS,demoRows()[0]])[0];
console.log(JSON.stringify(resultFor(student,defaultConfig(),false)));`, resolveDir: results, loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', outfile: join(output, 'fixture.cjs'),
});
const fixture = JSON.parse(execFileSync(process.execPath, [join(output, 'fixture.cjs')], { encoding: 'utf8' }));
const executable = join(output, 'ReportWebKitHarness');
execFileSync('swiftc', ['-O', '-module-cache-path', join(output, 'swift-cache'), '-framework', 'Cocoa', '-framework', 'WebKit', join(project, 'scripts/ReportWebKitHarness.swift'), '-o', executable], { stdio: 'inherit' });

function replaceOnce(text, before, after) {
  assert.equal(text.split(before).length, 2, `Test instrumentation no longer matches: ${before}`);
  return text.replace(before, after);
}

async function prepare(mode) {
  const directory = join(output, mode);
  mkdirSync(directory);
  let source = replaceOnce(original, 'missing = await missingCoverText(dataUrl, probes);',
    'missing = await missingCoverText(dataUrl, probes); if (isCover) window.recordCapture(dataUrl, missing, attempt);');
  if (['raw', 'system', 'outer-delay', 'svg-delay'].includes(mode))
    source = replaceOnce(source, 'if (!missing.length) return dataUrl;', 'return dataUrl;');
  if (mode === 'outer-delay') source = replaceOnce(source,
    'const fontEmbedCSS = await waitForPageAssets(host, embeddedFonts);',
    'const fontEmbedCSS = await waitForPageAssets(host, embeddedFonts); await new Promise(resolve => setTimeout(resolve, 500));');
  await build({
    entryPoints: [sourcePath], bundle: true, format: 'iife', globalName: 'JoyReportVerify', outfile: join(directory, 'bundle.js'),
    alias: { '@': results }, define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'observe-rasterization', setup(builder) {
      builder.onLoad({ filter: /report-pdf\.tsx$/ }, () => ({ contents: source, loader: 'tsx', resolveDir: join(results, 'lib') }));
      if (mode === 'svg-delay' || mode === 'blocked') builder.onLoad({ filter: /html-to-image\/es\/index\.js$/ }, ({ path }) => {
        let contents = readFileSync(path, 'utf8');
        if (mode === 'svg-delay') contents = replaceOnce(contents, 'const img = await createImage(svg);',
          'const img = await createImage(svg); await new Promise(resolve => setTimeout(resolve, 500));');
        if (mode === 'blocked') contents = replaceOnce(contents, 'return canvas.toDataURL();',
          "if (node.dataset.reportPage === '1') { const c=canvas.getContext('2d'); c.fillStyle='#fff'; c.fillRect(0,0,canvas.width,canvas.height); } return canvas.toDataURL();");
        return { contents, loader: 'js', resolveDir: dirname(path) };
      });
    } }],
  });
  let css = sourceCSS;
  if (mode === 'system') css = css.replace(/@font-face\s*\{[^}]*\}/g, '').replaceAll("'MiSans'", "'PingFang SC'");
  else for (const name of ['MiSans-Regular-4.009-d704c1a9.woff2', 'MiSans-Semibold-4.009-78227c6e.woff2'])
    css = css.replace(`/fonts/${name}`, `data:font/woff2;base64,${readFileSync(join(results, 'public/fonts', name)).toString('base64')}`);
  writeFileSync(join(directory, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>
<p>使用虚构资料验证 macOS 报告绘制。测试完成会自动关闭。</p><script src="bundle.js"></script><script>
const send=value=>window.webkit.messageHandlers.verify.postMessage(value);
const save=(name,data)=>send({type:'file',name,base64:data.split(',')[1]});
window.recordCapture=(data,missing,attempt)=>{save('run'+window.runNumber+'-attempt'+attempt+'.png',data);send({type:'capture',run:window.runNumber,attempt,missing,fonts:document.fonts.status});};
window.run=async()=>{try{
send({type:'start',agent:navigator.userAgent});
for(window.runNumber=0;window.runNumber<3;window.runNumber++){
const result=${JSON.stringify(fixture)};
result.name=['测试甲','验证乙','演示丙'][window.runNumber];
result.className=window.runNumber===0?'':'验证班';
const pdf=await JoyReportVerify.renderReportPdf(result);
const data=await new Promise(resolve=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.readAsDataURL(pdf);});
save('run'+window.runNumber+'.pdf',data);
}send({type:'done'});
}catch(error){send({type:'error',message:String(error),stack:error.stack});}};
</script></body></html>`);
  return directory;
}

function validatePDF(path) {
  const info = execFileSync('pdfinfo', [path], { encoding: 'utf8' });
  assert.match(info, /Pages:\s+9\b/, 'Export must contain nine pages');
  const png = path.replace(/\.pdf$/, '-rendered');
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-r', '72', '-png', '-singlefile', path, png]);
  // Independent PDF decoding, then fixed fixture regions. The name and branch
  // contain only Chinese; these boxes are empty in the reproduced bad PDF.
  execFileSync(join(project, '.venv/bin/python'), ['-B', '-c', `from PIL import Image
import sys
im=Image.open(sys.argv[1]).convert('RGB')
for label,box,minimum in [('title',(100,53,114,69),12),('name',(70,350,320,440),300),('branch',(60,460,330,510),100)]:
    region=im.crop(box)
    count=sum(1 for y in range(region.height) for x in range(region.width) if max(region.getpixel((x,y)))<220)
    assert count>=minimum,(label,count,sys.argv[1])
`, `${png}.png`]);
  counts.pdfs++;
}

function runNative(directory, label, expectedFailure = false) {
  const artifacts = join(output, label);
  mkdirSync(artifacts);
  const processResult = spawnSync(executable, [join(directory, 'index.html'), artifacts], { encoding: 'utf8', timeout: 100000, maxBuffer: 1024 * 1024 });
  writeFileSync(join(artifacts, 'native.log'), `${processResult.stdout ?? ''}${processResult.stderr ?? ''}`);
  assert.ifError(processResult.error);
  const events = (processResult.stdout ?? '').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  if (expectedFailure) {
    assert.equal(processResult.status, 1);
    assert(events.some(event => event.type === 'error' && event.message.includes('已停止导出')));
    assert.equal(readdirSync(artifacts).filter(name => name.endsWith('.pdf')).length, 0);
  } else {
    assert.equal(processResult.status, 0, processResult.stdout + processResult.stderr);
    assert(events.some(event => event.type === 'done'));
  }
  return { events, artifacts };
}

const evidence = [];
if (diagnose) for (const mode of ['raw', 'system', 'outer-delay', 'svg-delay']) {
  const directory = await prepare(mode);
  const { events, artifacts } = runNative(directory, `${mode}-cold`);
  const first = events.find(event => event.type === 'capture');
  evidence.push({ mode, firstCaptureMissing: first?.missing, documentFonts: first?.fonts });
  console.log(`${mode}: first capture missing ${JSON.stringify(first?.missing)}`);
  if (mode === 'system' || mode === 'svg-delay') for (let index = 0; index < 3; index++) validatePDF(join(artifacts, `run${index}.pdf`));
}
const fixed = await prepare('fixed');
for (let cold = 1; cold <= 3; cold++) {
  const { events, artifacts } = runNative(fixed, `fixed-cold${cold}`);
  const captures = events.filter(event => event.type === 'capture');
  for (let index = 0; index < 3; index++) {
    const last = captures.filter(event => event.run === index).at(-1);
    assert.deepEqual(last?.missing, []);
    validatePDF(join(artifacts, `run${index}.pdf`));
  }
  counts.coldStarts++;
  if (captures.some(event => event.missing.length)) counts.recoveredFirstCaptures++;
  console.log(`fixed cold start ${cold}: 3 complete PDFs verified`);
}
const blocked = await prepare('blocked');
runNative(blocked, 'blocked-cold', true);
console.log('persistent missing text: export correctly refused');
writeFileSync(join(output, 'summary.json'), JSON.stringify({ evidence, ...counts, persistentMissingTextRefused: true }, null, 2));
console.log(JSON.stringify({ ...counts, persistentMissingTextRefused: true, output }));
