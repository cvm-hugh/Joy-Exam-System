import assert from 'node:assert/strict';
import test from 'node:test';
import { localExportStamp, planReportExport } from '../lib/report-export-plan';

test('桌面报告10人及以内保存独立PDF，11人起打包', () => {
  assert.deepEqual(planReportExport(1, true), {
    kind: 'single-pdf', useFolderSession: true, createBatchFolder: false,
  });
  assert.deepEqual(planReportExport(9, true), {
    kind: 'individual-pdfs', useFolderSession: true, createBatchFolder: false,
  });
  assert.deepEqual(planReportExport(10, true), {
    kind: 'individual-pdfs', useFolderSession: true, createBatchFolder: false,
  });
  assert.deepEqual(planReportExport(11, true), {
    kind: 'single-zip', useFolderSession: true, createBatchFolder: false,
  });
  assert.deepEqual(planReportExport(20, true), {
    kind: 'single-zip', useFolderSession: true, createBatchFolder: false,
  });
  assert.deepEqual(planReportExport(21, true), {
    kind: 'split-zips', useFolderSession: true, createBatchFolder: true,
  });
});

test('普通浏览器同样在10人及以内保存独立PDF', () => {
  assert.equal(planReportExport(2, false).kind, 'individual-pdfs');
  assert.equal(planReportExport(10, false).kind, 'individual-pdfs');
  assert.equal(planReportExport(10, false).useFolderSession, false);
  assert.equal(planReportExport(11, false).kind, 'single-zip');
  assert.equal(planReportExport(21, false).kind, 'split-zips');
  assert.equal(planReportExport(21, false).useFolderSession, false);
});

test('批次导出时间戳使用本地时间且适合作为目录名', () => {
  assert.equal(localExportStamp(new Date(2026, 8, 15, 9, 7, 4)), '20260915-090704');
});
