import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const root = process.cwd(),
  results = join(root, "services/results");
const require = createRequire(join(root, "package.json"));
const { chromium } = require("playwright");
const local = createRequire(join(results, "package.json"));
const { build } = local("esbuild");
const { PDFDocument } = local("pdf-lib");
const out = mkdtempSync(join(tmpdir(), "joy-positioning-report-"));
await build({
  stdin: {
    contents: `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';import {ReportOnlyEditor} from './components/report-only-editor';import {PositioningReport} from './components/positioning-report';import {defaultConfig,resultFor} from './lib/domain';import {withPaper} from './lib/templates';import {renderReportPdf} from './lib/report-pdf';import {reportPageOverflows} from './lib/report-layout';import {reportParts} from './lib/report-profile';import file from './public/report-templates/26-positioning-english.json';
const cfg=withPaper(defaultConfig(),file.paper);window.profile=cfg.reportOnly;
function Editor(){const [profile,setProfile]=useState(window.profile);window.profile=profile;return <ReportOnlyEditor profile={profile} disabled={false} onChange={setProfile}/>;}
const root=createRoot(document.getElementById('root'));window.editor=()=>flushSync(()=>root.render(<Editor/>));window.result=(profile=window.profile)=>resultFor({examNo:'fake',name:'测试学生',branch:'示例分校',scores:Object.fromEntries(reportParts(profile).map(p=>[p.id,String(p.max)])),total:'24',sourceData:{等级:'C'}},{...cfg,reportOnly:profile},false);window.render=profile=>flushSync(()=>root.render(<PositioningReport result={window.result(profile)}/>));window.overflow=()=>[...document.querySelectorAll('[data-report-page]')].filter(reportPageOverflows).map(p=>p.dataset.reportPage);window.pdf=async()=>Array.from(new Uint8Array(await (await renderReportPdf(window.result())).arrayBuffer()));`,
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
const css = readFileSync(
  join(
    cssdir,
    readdirSync(cssdir).find((n) => n.endsWith(".css")),
  ),
  "utf8",
);
const browser = await chromium.launch({
  executablePath:
    process.env.JOY_TEST_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
});
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
  page.on("pageerror", (e) => console.log("PAGE ERROR", e.message));
  await page.route("http://joy-style.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
    if (path === "/style.css") return route.fulfill({ contentType: "text/css", body: css });
    const clean = path.split("?")[0];
    if (!clean.startsWith("/fonts/") && !clean.startsWith("/report-templates/"))
      throw Error("unexpected path " + path);
    return route.fulfill({
      body: readFileSync(join(results, "public", clean)),
      contentType: clean.endsWith(".ttf")
        ? "font/ttf"
        : clean.endsWith(".png")
          ? "image/png"
          : "image/jpeg",
    });
  });
  await page.goto("http://joy-style.test/");
  await page.addStyleTag({ url: "http://joy-style.test/style.css" });
  await page.addScriptTag({ path: join(out, "bundle.js") });
  await page.evaluate(() => window.editor());
  await page.getByRole("button", { name: "本卷题型与归属", exact: true }).click();
  await page.getByLabel("满分", { exact: true }).nth(0).fill("4");
  await page.getByRole("button", { name: "新增题型", exact: true }).click();
  await page.getByLabel("成绩列名", { exact: true }).last().fill("语法辨析");
  await page.getByLabel("满分", { exact: true }).last().fill("6");
  assert.equal(await page.evaluate(() => window.profile.parts.length), 5);
  assert.equal(await page.locator("[data-report-page]").count(), 8);
  assert.equal(await page.locator(".positioning-axis").count(), 4);
  await page.getByRole("button", { name: "字体与字号", exact: true }).click();
  await page.evaluate(() => document.fonts.ready);
  assert.deepEqual(await page.evaluate(() => window.overflow()), []);
  await page.getByLabel("英文大标题字体", { exact: true }).selectOption("Rubik");
  await page.getByLabel("英文大标题字号", { exact: true }).fill("38");
  await page.getByLabel("中文标题字号", { exact: true }).fill("19");
  await page.getByLabel("正文字号", { exact: true }).fill("12");
  await page.evaluate(() => document.fonts.ready);
  const changed = await page.evaluate(() => ({
    profile: window.profile,
    english: getComputedStyle(document.querySelector(".positioning-heading h1")).fontFamily,
    body: getComputedStyle(document.querySelector(".positioning-advice-section p")).fontSize,
    overflow: window.overflow(),
  }));
  assert.equal(changed.profile.typography.englishFont, "Rubik");
  assert.equal(changed.profile.typography.englishSize, 38);
  assert.equal(changed.english, '"Joy Rubik"');
  assert.equal(changed.body, "12px");
  assert.deepEqual(changed.overflow, []);
  const bytes = await page.evaluate(() => window.pdf());
  const pdf = await PDFDocument.load(new Uint8Array(bytes));
  assert.equal(pdf.getPageCount(), 8);
  assert.equal(pdf.getPage(0).getWidth(), 450);
  assert.equal(pdf.getPage(0).getHeight(), 800);
  writeFileSync(join(out, "字体字号修改后.pdf"), Buffer.from(bytes));
  execFileSync("pdftoppm", [
    "-f",
    "1",
    "-l",
    "1",
    "-r",
    "72",
    "-png",
    "-singlefile",
    join(out, "字体字号修改后.pdf"),
    join(out, "封面检查"),
  ]);
  execFileSync(join(root, ".venv/bin/python"), [
    "-B",
    "-c",
    `from PIL import Image
import sys
im=Image.open(sys.argv[1]).convert('RGB')
r,g,b=im.getpixel((225,500))
assert r>150 and g<70 and b<70,('PDF cover background must remain red',r,g,b)
`,
    join(out, "封面检查.png"),
  ]);
  await page.getByLabel("正文字号", { exact: true }).fill("22");
  await page.getByRole("alert").waitFor();
  assert.ok((await page.evaluate(() => window.overflow())).length);
  const error = await page.evaluate(async () => {
    try {
      await window.pdf();
      return "";
    } catch (e) {
      return e.message;
    }
  });
  assert.match(error, /超出/);
  const p = await page.evaluate(() => window.profile);
  p.typography = {
    englishFont: "Baloo 2",
    englishSize: 43,
    chineseHeadingFont: "85B",
    chineseHeadingSize: 20,
    bodyFont: "45R",
    bodySize: 13,
  };
  for (const d of p.dimensions) {
    const longest = [0, 1, 2].map(
      (j) => d.scoreBands.map((b) => b.paragraphs[j]).sort((a, b) => b.length - a.length)[0],
    );
    for (const band of d.scoreBands) band.paragraphs = longest;
  }
  await page.evaluate((p) => window.render(p), p);
  await page.evaluate(() => document.fonts.ready);
  assert.deepEqual(await page.evaluate(() => window.overflow()), []);
  await page.locator('[data-report-page="4"]').screenshot({ path: join(out, "最长评语.png") });
  console.log(
    JSON.stringify({
      passed: [
        "后台增加题型后仍为四项评价和8页报告",
        "PDF封面保留红色背景",
        "三组字体字号控件实时生效",
        "修改后真实PDF为8页450×800",
        "字号过大提示并阻止导出",
        "各题型最长三段评语默认字号完整容纳",
      ],
      output: out,
    }),
  );
} finally {
  await browser.close();
}
