import type { ReportPreviewScale } from '@/components/report-preview-scale';

const BODY_SIZE = 14;
const MIN_BODY_SIZE = 10;
const FIT_FONT_SIZES = [10, 13, 14, 15, 21] as const;

function roundedPreviewSize(size: number, previewScale: ReportPreviewScale) {
  const ratio = previewScale / 100;
  return Math.round(size * ratio) / ratio;
}

export function reportPageOverflows(page: HTMLElement) {
  return [page, ...page.querySelectorAll<HTMLElement>('.standard-evaluation-card, [data-report-fit-region]')]
    .some((node) => node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1);
}

// Fit only learning/evaluation pages. Page geometry, template values, content,
// grades and the student's identity page remain unchanged.
export function fitReportPages(container: HTMLElement, previewScale: ReportPreviewScale = 100) {
  for (const page of container.querySelectorAll<HTMLElement>('.standard-evaluation-page')) {
    if (!page.clientWidth || !page.clientHeight) continue;
    const heading = page.querySelector<HTMLElement>('[data-report-heading-size]');
    const headingSize = Number(heading?.dataset.reportHeadingSize);
    const apply = (scale: number) => {
      page.style.setProperty('--report-layout-scale', String(scale));
      for (const size of FIT_FONT_SIZES)
        page.style.setProperty(`--report-layout-font-${size}`, `${roundedPreviewSize(size * scale, previewScale)}px`);
      if (Number.isFinite(headingSize) && headingSize > 0)
        page.style.setProperty('--report-layout-heading-size', `${roundedPreviewSize(headingSize * scale, previewScale)}px`);
    };
    apply(1);
    if (!reportPageOverflows(page)) {
      page.dataset.reportLayout = 'original';
      continue;
    }
    let low = MIN_BODY_SIZE / BODY_SIZE;
    let high = 1;
    apply(low);
    if (reportPageOverflows(page)) {
      // Keep the readable minimum. The export guard must still reject overflow.
      page.dataset.reportLayout = 'overflow';
      continue;
    }
    for (let iteration = 0; iteration < 12; iteration++) {
      const middle = (low + high) / 2;
      apply(middle);
      if (reportPageOverflows(page)) high = middle;
      else low = middle;
    }
    apply(low);
    page.dataset.reportLayout = 'fitted';
  }
}
