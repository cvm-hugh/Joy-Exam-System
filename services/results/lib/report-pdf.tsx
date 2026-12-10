'use client';

import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { getFontEmbedCSS, toPng } from 'html-to-image';
import { PDFDocument } from 'pdf-lib';
import { ReportPages } from '@/components/report-pages';
import { fitReportPages, reportPageOverflows } from './report-layout';
import type { Result } from './domain';

const PAGE_WIDTH = 390;
const PAGE_HEIGHT = 844;
// WKWebView can finish decoding the SVG while its embedded MiSans glyphs are
// still invisible. document.fonts.ready only covers the outer HTML document.
// Check the rasterized cover and recapture after the SVG font cache is ready.
// Reproduction and native regression: scripts/verify-report-webkit.mjs.
const COVER_CAPTURE_ATTEMPTS = 3;

type TextProbe = { label: string; x: number; y: number; width: number; height: number; light: boolean; pageWidth:number; pageHeight:number };
const COVER_TEXT_SELECTORS = [
  ['考试名称', '.standard-exam-name'],
  ['学生姓名', '.standard-student-identity h1'],
  ['分校', '.standard-student-identity p'],
  ['测评名称', '.positioning-cover-intro'],
  ['报告标题', '.positioning-cover-title h1'],
  ['英文标题', '.positioning-cover-title p'],
] as const;

function cleanFilePart(value: string) {
  return value
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();
}

export function reportPdfFileName(result: Result, examNo: string) {
  return [result.branch, result.className, result.name, examNo]
    .map(cleanFilePart)
    .join('-') + '.pdf';
}

// Preserve the accepted Windows PDF fix: mount first, load the actual text's
// fonts, then embed and decode them before html-to-image draws each report page.
const ASSET_TIMEOUT_MS = 15000;
let embeddedFontSerial = 0;

function withAbort<T>(operation: Promise<T>, signal: AbortSignal, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new Error(message));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    operation.then((value) => {
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    }, (error) => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
    if (signal.aborted) onAbort();
  });
}

async function loadReportImage(image: HTMLImageElement, signal: AbortSignal) {
  const failure = '报告图片加载失败，请检查试卷模板中的图片后重试';
  const timeout = '报告图片加载超时，请检查试卷模板中的图片后重试';
  if (!image.complete) await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      image.removeEventListener('load', onLoad);
      image.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const onLoad = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error(failure)); };
    const onAbort = () => { cleanup(); reject(new Error(timeout)); };
    image.addEventListener('load', onLoad, { once: true });
    image.addEventListener('error', onError, { once: true });
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    else if (image.complete) onLoad();
  });
  if (!image.naturalWidth || !image.naturalHeight) throw new Error(failure);
  if (image.decode) {
    try { await withAbort(image.decode(), signal, timeout); }
    catch (error) {
      throw signal.aborted ? error : new Error('报告图片解码失败，请检查试卷模板中的图片后重试');
    }
  }
}

async function loadReportFonts(container: HTMLElement, signal: AbortSignal) {
  const fonts = new Map<string, Set<string>>();
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement || !node.textContent?.trim()) continue;
    const style = getComputedStyle(node.parentElement);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const text = fonts.get(font) ?? new Set<string>();
    for (const character of node.textContent) text.add(character);
    fonts.set(font, text);
  }
  const timeout = '报告字体加载超时，请重新打开结果管理后重试';
  try {
    await withAbort(Promise.all(Array.from(fonts, ([font, text]) =>
      document.fonts.load(font, Array.from(text).join('')))), signal, timeout);
    await withAbort(document.fonts.ready, signal, timeout);
  } catch (error) {
    throw signal.aborted ? error : new Error('报告字体加载失败，请检查报告字体文件或重新打开结果管理后重试');
  }
}

function embeddedFontUrls(css: string) {
  const urls = new Set<string>();
  const matches = css.matchAll(/url\(\s*(?:(["'])([\s\S]*?)\1|([^)]*?))\s*\)/gi);
  for (const match of matches) {
    const url = (match[2] ?? match[3]).trim();
    if (!/^data:[^,]*,\s*\S/i.test(url))
      throw new Error('报告字体嵌入失败，请检查报告字体文件后重试');
    urls.add(url);
  }
  return Array.from(urls);
}

async function waitForPageAssets(container: HTMLElement, embeddedFonts: FontFace[]) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ASSET_TIMEOUT_MS);
  let frame = 0;
  try {
    container.getBoundingClientRect();
    const images = Array.from(container.querySelectorAll('img'));
    await Promise.all([loadReportFonts(container, controller.signal),
      ...images.map((image) => loadReportImage(image, controller.signal))]);
    await withAbort(new Promise<void>((resolve) => {
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => resolve()); });
    }), controller.signal, '报告页面渲染超时，请保持结果管理窗口打开后重试');
    try {
      const css = await withAbort(getFontEmbedCSS(container, {
        cacheBust: false, fetchRequestInit: { signal: controller.signal },
      }), controller.signal, '报告字体嵌入超时，请检查报告字体文件后重试');
      const fonts = embeddedFontUrls(css).map((url) => {
        const font = new FontFace(`Joy PDF Embedded ${++embeddedFontSerial}`, `url(${JSON.stringify(url)})`);
        embeddedFonts.push(font);
        document.fonts.add(font);
        return font;
      });
      await withAbort(Promise.all(fonts.map((font) => font.load())), controller.signal,
        '报告字体嵌入超时，请检查报告字体文件后重试');
      return css;
    } catch (error) {
      throw controller.signal.aborted ? error : new Error('报告字体嵌入失败，请检查报告字体文件后重试');
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (frame) cancelAnimationFrame(frame);
  }
}

function assertPageFits(page: HTMLElement) {
  const title = page.dataset.reportTitle ?? '报告';
  if (reportPageOverflows(page)) {
    const advice = page.dataset.reportLayout === 'overflow'
      ? '已自动调整版式，正文仍无法在不小于10px的条件下完整显示，请精简本页文案'
      : '请精简本页文字或调小已配置的标题字号';
    throw new Error(`${title}页内容超出当前报告页面，${advice}`);
  }
}

function coverTextProbes(page: HTMLElement): TextProbe[] {
  const pageRect = page.getBoundingClientRect();
  return COVER_TEXT_SELECTORS.flatMap(([label, selector]) => {
    const element = page.querySelector<HTMLElement>(selector);
    const node = element?.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) return [];
    // Prefer a Chinese glyph: the observed WebKit failure kept Latin text but
    // silently omitted every Chinese glyph on the first captured page.
    const chinese = /[\u3400-\u9fff]/u.exec(node.textContent);
    const index = chinese?.index ?? node.textContent.search(/\S/u);
    if (index < 0) return [];
    const range = document.createRange();
    range.setStart(node, index);
    range.setEnd(node, index + (chinese?.[0].length ?? 1));
    const rect = range.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return [];
    const color=getComputedStyle(element!).color.match(/[\d.]+/g)?.slice(0,3).map(Number) ?? [];
    return [{ label, light:color.length===3 && color.every(channel=>channel>220),pageWidth:page.offsetWidth,pageHeight:page.offsetHeight, x: rect.left - pageRect.left, y: rect.top - pageRect.top,
      width: rect.width, height: rect.height }];
  });
}

async function missingCoverText(dataUrl: string, probes: TextProbe[]): Promise<string[]> {
  if (!probes.length) return [];
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('无法检查报告封面图片');
  context.drawImage(image, 0, 0);
  return probes.filter((probe) => {
    const scaleX = canvas.width / probe.pageWidth;
    const scaleY = canvas.height / probe.pageHeight;
    const x = Math.max(0, Math.floor(probe.x * scaleX) + 2);
    const y = Math.max(0, Math.floor(probe.y * scaleY) + 2);
    const right = Math.min(canvas.width, Math.ceil((probe.x + probe.width) * scaleX) - 2);
    const bottom = Math.min(canvas.height, Math.ceil((probe.y + probe.height) * scaleY) - 2);
    if (right <= x || bottom <= y) return true;
    const { data } = context.getImageData(x, y, right - x, bottom - y);
    let ink = 0;
    for (let offset = 0; offset < data.length; offset += 4) {
      const isInk=probe.light
        ? data[offset]>220 && data[offset+1]>220 && data[offset+2]>220
        : data[offset]<220 && data[offset+1]<220 && data[offset+2]<220;
      if (isInk && ++ink >= 6)
        return false;
    }
    return true;
  }).map((probe) => probe.label);
}

async function captureReportPage(page: HTMLElement, fontEmbedCSS: string): Promise<string> {
  const isCover = page.dataset.reportPage === '1';
  const probes = isCover ? coverTextProbes(page) : [];
  const expectedProbes = isCover ? COVER_TEXT_SELECTORS.filter(([,selector]) => page.querySelector(selector)?.textContent?.trim()).length : 0;
  if (isCover && probes.length !== expectedProbes)
    throw new Error('学生信息页的文字位置无法检查，请重新打开结果管理后重试');
  let missing: string[] = [];
  for (let attempt = 0; attempt < (isCover ? COVER_CAPTURE_ATTEMPTS : 1); attempt++) {
    const dataUrl = await toPng(page, {
      width: page.offsetWidth,
      height: page.offsetHeight,
      pixelRatio: 2,
      backgroundColor: getComputedStyle(page).backgroundColor,
      cacheBust: true,
      fontEmbedCSS,
      skipAutoScale: true,
    });
    missing = await missingCoverText(dataUrl, probes);
    if (!missing.length) return dataUrl;
    if (attempt + 1 < COVER_CAPTURE_ATTEMPTS)
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
  throw new Error(`学生信息页图片缺少${missing.join('、')}，已停止导出以避免生成不完整报告。请重新打开结果管理后重试`);
}

// WKWebView can omit raster images inside an SVG foreignObject. Keep branding
// in the HTML preview, but draw its original bytes directly into the PDF.
async function positioningLogo(page:HTMLElement, pdf:PDFDocument) {
  if (!page.classList.contains('positioning-page')) return null;
  const element=page.querySelector<HTMLImageElement>('.positioning-cover-logo, .positioning-back-logo');
  if (!element) return null;
  const bounds=element.getBoundingClientRect(), parent=page.getBoundingClientRect();
  const response=await fetch(element.currentSrc || element.src,{signal:AbortSignal.timeout(ASSET_TIMEOUT_MS)});
  if (!response.ok) throw new Error('报告标志图片读取失败，已停止导出');
  const bytes=await response.arrayBuffer();
  const image=element.classList.contains('positioning-cover-logo') ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
  return {element,image,visibility:element.style.visibility,x:bounds.left-parent.left,y:page.offsetHeight-(bounds.top-parent.top)-bounds.height,width:bounds.width,height:bounds.height};
}

export async function renderReportPdf(result: Result): Promise<Blob> {
  const width = result.reportProfile ? 450 : PAGE_WIDTH;
  const height = result.reportProfile ? 800 : PAGE_HEIGHT;
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.setAttribute('data-pdf-rendering', 'true');
  Object.assign(host.style, {
    position: 'fixed',
    left: '-10000px',
    top: '0',
    width: `${width}px`,
    pointerEvents: 'none',
    zIndex: '-1',
  });
  document.body.appendChild(host);
  const root = createRoot(host);
  const embeddedFonts: FontFace[] = [];
  try {
    flushSync(() => root.render(createElement(ReportPages, { result })));
    const fontEmbedCSS = await waitForPageAssets(host, embeddedFonts);
    fitReportPages(host);
    const pages = Array.from(host.querySelectorAll<HTMLElement>('[data-report-page]'));
    const expected = result.reportProfile ? 8 : 9;
    if (pages.length !== expected) throw new Error(`报告页数量异常，必须为${expected}页`);
    const pdf = await PDFDocument.create();
    pdf.setTitle(`${result.name}考试结果`);
    pdf.setSubject(result.examName.replace(/\n/g, ' '));
    pdf.setCreator('考试结果管理');
    for (const page of pages) {
      assertPageFits(page);
      const logo=await positioningLogo(page,pdf);
      if (logo) logo.element.style.visibility='hidden';
      try {
        const dataUrl = await captureReportPage(page, fontEmbedCSS);
        const image = await pdf.embedPng(dataUrl);
        const pdfPage = pdf.addPage([width, height]);
        pdfPage.drawImage(image, { x: 0, y: 0, width, height });
        if (logo) pdfPage.drawImage(logo.image,{x:logo.x,y:logo.y,width:logo.width,height:logo.height});
      } finally {
        if (logo) logo.element.style.visibility=logo.visibility;
      }
    }
    const bytes = await pdf.save({ useObjectStreams: true });
    const output = new Uint8Array(bytes.byteLength);
    output.set(bytes);
    return new Blob([output.buffer], { type: 'application/pdf' });
  } finally {
    for (const font of embeddedFonts) document.fonts.delete(font);
    root.unmount();
    host.remove();
  }
}
