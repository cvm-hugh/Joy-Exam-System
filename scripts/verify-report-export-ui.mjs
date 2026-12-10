import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const results = join(project, 'services/results');
const require = createRequire(join(results, 'package.json'));
const { build } = require('esbuild');
const { PDFDocument } = require('pdf-lib');
const output = mkdtempSync(join(tmpdir(), 'joy-report-export-ui-'));
const pdf = await PDFDocument.create();
for (let page = 0; page < 9; page++) pdf.addPage([390, 844]);
const pdfBase64 = Buffer.from(await pdf.save()).toString('base64');

// The native WebKit check separately exercises real report rendering. Here a
// valid nine-page test PDF isolates the real export component's download/ZIP
// orchestration, without running services or using any exam records.
await build({
  stdin: { contents: `import {createElement} from 'react'; import {createRoot} from 'react-dom/client';
import JSZip from 'jszip'; import {ReportExport} from './components/report-export';
window.JSZip=JSZip;
window.mount=count=>createRoot(document.getElementById('root')).render(createElement(ReportExport,{
count,revision:1,batchId:'fictional-batch',examName:'虚构考试',sourceFileName:'虚构名单.csv',disabled:false,
onBusyChange:()=>{},onFillInformation:async()=>{throw new Error('Unexpected information editor');}}));`, loader: 'tsx', resolveDir: results },
  bundle: true, format: 'iife', outfile: join(output, 'bundle.js'), alias: { '@': results },
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'isolate-renderer', setup(builder) {
    builder.onLoad({ filter: /report-pdf\.tsx$/ }, () => ({ loader: 'js', contents: `
export async function renderReportPdf(){window.renderCalls++;if(window.testMode==='render-error'&&window.renderCalls===2)throw Error('模拟单份报告生成失败');return new Blob([Uint8Array.from(atob(window.testPDF),c=>c.charCodeAt(0))],{type:'application/pdf'});}
export function reportPdfFileName(result,examNo){return 'verification-'+examNo+'.pdf';}` }));
  } }],
});
const browser = await chromium.launch({ executablePath: process.env.JOY_TEST_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const checks = [];
try {
  for (const [count, desktop, mode = 'ok'] of [[1,true],[9,true],[10,true],[11,true],[16,true],[21,true],[676,true],[10,false],[11,false],[16,true,'cancel'],[16,true,'disk-error'],[21,true,'render-error']]) {
    const page = await browser.newPage();
    await page.route('http://joy-report.test/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div>'});
      if (url.pathname === '/api/admin/export-information') return route.fulfill({json:{count,studentCount:0,issueCount:0,items:[]}});
      if (url.pathname === '/api/admin/report-batch') {
        const {offset} = request.postDataJSON();
        return route.fulfill({json:{count,records:Array.from({length:Math.min(10,count-offset)},(_,index)=>({examNo:String(offset+index+1).padStart(6,'0'),result:{name:'虚构学生'+(offset+index+1)}}))}});
      }
      throw new Error(`Unexpected request: ${url.pathname}`);
    });
    await page.goto('http://joy-report.test/');
    await page.evaluate(({desktop,pdfBase64,mode}) => {
      window.testMode=mode;
      window.testPDF=pdfBase64; window.renderCalls=0; window.downloads=[]; window.sessions=[];
      const blobs=new Map();
      URL.createObjectURL=blob=>{const url='blob:verification-'+blobs.size;blobs.set(url,blob);return url;};
      URL.revokeObjectURL=()=>{};
      HTMLAnchorElement.prototype.click=function(){window.downloads.push({name:this.download,blob:blobs.get(this.getAttribute('href'))});};
      if(desktop) window.joyDesktop={exportSession:{postMessage:async message=>{
        window.sessions.push(message);
        if(message.action==='begin'&&mode==='cancel') return false;
        if(message.action==='begin') return {accepted:true,sessionId:'fixture-session',path:'/fictional/export'};
        if(message.action==='save') {
          if(mode==='disk-error') throw Error('模拟磁盘写入失败');
          await new Promise(resolve=>setTimeout(resolve,5));
          const bytes=Uint8Array.from(atob(message.base64),c=>c.charCodeAt(0));
          window.downloads.push({name:message.fileName,blob:new Blob([bytes],{type:message.fileName.endsWith('.pdf')?'application/pdf':'application/zip'})});
          return {saved:true,filePath:'/fictional/export/'+message.fileName};
        }
        if(message.action==='failure') return {recorded:true};
        if(message.action==='end') return {savedCount:window.downloads.length,path:'/fictional/export'};
        throw Error('Unexpected desktop message');
      }}};
    }, {desktop,pdfBase64,mode});
    await page.addScriptTag({path:join(output,'bundle.js')});
    await page.evaluate(count=>window.mount(count),count);
    await page.getByRole('button',{name:'导出全部学生PDF',exact:true}).click();
    if(mode==='cancel'||mode==='disk-error') {
      if(mode==='cancel') await page.getByText('已取消保存位置，本轮导出已停止。',{exact:true}).waitFor();
      else await page.getByRole('alert').filter({hasText:'模拟磁盘写入失败'}).waitFor();
      const failed=await page.evaluate(()=>({renderCalls:window.renderCalls,files:window.downloads.length,sessions:window.sessions,status:document.querySelector('output')?.textContent}));
      assert.equal(failed.files,0);
      assert.equal(failed.renderCalls,mode==='cancel'?0:count);
      assert(!failed.status?.startsWith('导出完成'));
      if(mode==='disk-error') assert.match(failed.sessions.find(m=>m.action==='end').manifest.error,/模拟磁盘/);
      checks.push({mode,...failed});
      console.log(`${mode}: no false completion or saved files`);
      await page.close(); continue;
    }
    await page.waitForFunction(()=>document.querySelector('output')?.textContent?.startsWith(window.testMode==='render-error'?'部分完成':'导出完成'));
    const observed = await page.evaluate(async()=>({
      renderCalls:window.renderCalls,
      sessions:window.sessions,
      status:document.querySelector('output').textContent,
      files:await Promise.all(window.downloads.map(async({name,blob})=>({name,type:blob.type,entries:name.endsWith('.zip')?Object.keys((await window.JSZip.loadAsync(await blob.arrayBuffer())).files):[]}))),
    }));
    assert.equal(observed.renderCalls,count);
    const successful=count-(mode==='render-error'?1:0);
    if(count<=10){
      assert.equal(observed.files.length,count);
      assert(observed.files.every(file=>file.name.endsWith('.pdf')&&file.type==='application/pdf'));
    }else{
      assert.equal(observed.files.length,Math.ceil(successful/20));
      assert(observed.files.every(file=>file.name.endsWith('.zip')));
      assert.equal(observed.files.flatMap(file=>file.entries).length,successful);
      assert(observed.files.flatMap(file=>file.entries).every(name=>name.endsWith('.pdf')));
    }
    assert.equal(observed.sessions.filter(message=>message.action==='begin').length,desktop?1:0);
    if(desktop) {
      assert.equal(observed.sessions.filter(message=>message.action==='end').length,1);
      const manifest=observed.sessions.find(message=>message.action==='end').manifest;
      assert.equal(manifest.generatedStudents,successful);
      assert.equal(manifest.expectedStudents,count);
      assert.equal(manifest.failures.length,mode==='render-error'?1:0);
      if(mode==='render-error') assert(observed.sessions.some(message=>message.action==='failure'&&message.failure.message==='模拟单份报告生成失败'));
      assert.match(observed.status,/已保存/);
      assert.match(observed.status,/保存位置：\/fictional\/export/);
    }
    if(count===676) assert.equal(observed.files.at(-1).entries.length,16);
    checks.push({count,desktop,files:observed.files.map(({name,entries})=>({name,pdfEntries:entries.length}))});
    console.log(`${desktop?'desktop':'browser'} ${count} students: ${observed.files.length} ${count<=10?'PDFs':'ZIPs'} verified`);
    await page.close();
  }
} finally { await browser.close(); }
writeFileSync(join(output,'summary.json'),JSON.stringify(checks,null,2));
console.log(`Export UI test artifacts: ${output}`);
