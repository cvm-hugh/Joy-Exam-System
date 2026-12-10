import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { fixture } from './helpers';
import { handleApi } from '../lib/api';
import { defaultConfig, continuousRules, resultFor } from '../lib/domain';
import { paperFrom } from '../lib/templates';
import { reportScoreHeaders } from '../lib/report-profile';
import { parseFile, makeTemplate } from '../lib/importer';
import { parsePaperTemplateFile } from '../lib/paper-template-file';

const positioning = () =>
  parsePaperTemplateFile(
    readFileSync(
      new URL(
        '../public/report-templates/26-positioning-english.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ).paper;
const minimal = (name = '测试学生') => [
  name,
  '示例校区',
  '',
  6,
  9,
  8,
  1,
  24,
  'C',
];

test('定位测9列可直接导入；四个移除字段均不再必填，旧13列仍兼容', async () => {
  const config = defaultConfig();
  config.reportOnly = positioning().reportOnly;
  const headers = reportScoreHeaders(config.reportOnly!);
  assert.equal(headers.length, 9);
  for (const h of ['状态', '课程', '是否参考', '排名'])
    assert.ok(!headers.includes(h));
  const bytes = new TextEncoder().encode(
    [headers.join(','), minimal().join(',')].join('\n'),
  );
  const rows = await parseFile(
    '简表.csv',
    bytes,
    config.analysis,
    config.reportOnly,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].className, '');
  assert.equal(resultFor(rows[0], config, false).overallGrade, 'C');
  const xlsx = await makeTemplate('xlsx', config.analysis, config.reportOnly);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(xlsx as never);
  assert.deepEqual(
    (book.worksheets[0].getRow(1).values as ExcelJS.CellValue[]).slice(1),
    headers,
  );
  const broken = minimal();
  broken[4] = '';
  await assert.rejects(
    parseFile(
      '缺分.csv',
      new TextEncoder().encode(
        [headers.join(','), broken.join(',')].join('\n'),
      ),
      config.analysis,
      config.reportOnly,
    ),
  );
});

test('换卷原子存档并清空；同结构新卷也清空；取消/旧版本/开放状态不改变数据；历史可恢复', async (t) => {
  const f = await fixture();
  t.after(() => f.DB.sqlite.close());
  const cfg = defaultConfig();
  cfg.dimensions.forEach((d) => (d.rules = continuousRules()));
  const a = await f.store.saveTemplate('统考A卷', {
    kind: 'paper',
    data: paperFrom(cfg),
  });
  cfg.paperSource = { id: a, name: '统考A卷', revision: 0 };
  const students = Array.from({ length: 8 }, (_, i) => ({
    examNo: String(i + 1).padStart(6, '0'),
    name: '原学生' + i,
    branch: '原校区',
    scores: Object.fromEntries(cfg.analysis.parts.map((p) => [p.id, '0'])),
    total: '0',
    sourceData: { 原始信息: '保留' },
  }));
  await f.store.replace(students, 0, false, cfg, undefined, '原8人成绩.xlsx');
  const p = await f.store.saveTemplate('定位测当前卷', {
    kind: 'paper',
    data: positioning(),
  });
  let cookie = '';
  const call = async (path: string, data?: unknown) =>
    handleApi(
      new Request('http://localhost:3010/api/admin/' + path, {
        method: data ? 'POST' : 'GET',
        headers: {
          'x-exam-request': '1',
          'content-type': 'application/json',
          cookie,
        },
        ...(data ? { body: JSON.stringify(data) } : {}),
      }),
      f.env,
    );
  const login = await call('login', { password: f.password });
  cookie = login.headers.get('set-cookie')!.split(';')[0];
  let state = await f.store.state();
  const oldState = structuredClone(state);
  const stale = await call('papers/apply', {
    revision: state.revision,
    paperTemplateId: p,
    paperRevision: 7,
    confirmApply: true,
  });
  assert.equal(stale.status, 409);
  assert.deepEqual(
    await f.store.allStudents(),
    students.map((s) => ({
      ...s,
      className: '',
      examSession: '',
      yearLevel: '',
    })),
  );
  const applied = await call('papers/apply', {
    revision: state.revision,
    paperTemplateId: p,
    paperRevision: 0,
    confirmApply: true,
  });
  assert.equal(applied.status, 200, await applied.clone().text());
  state = await f.store.state();
  assert.equal(state.count, 0);
  assert.ok(state.config.reportOnly);
  assert.equal(state.batchId, null);
  assert.equal(state.sourceFileName, null);
  const archives = await f.store.archives();
  assert.equal(archives.length, 1);
  assert.equal(archives[0].count, 8);
  const first = await f.store.archive(archives[0].id as string);
  assert.deepEqual(
    JSON.parse(first!.students),
    students.map((s) => ({
      ...s,
      className: '',
      examSession: '',
      yearLevel: '',
    })),
  );
  const again = await call('papers/apply', {
    revision: state.revision,
    paperTemplateId: p,
    paperRevision: 0,
    confirmApply: true,
  });
  assert.equal(again.status, 200);
  assert.equal((await f.store.state()).revision, state.revision);
  assert.equal((await f.store.archives()).length, 1);
  const head = reportScoreHeaders(state.config.reportOnly!);
  const incoming = await parseFile(
    '新名单.csv',
    new TextEncoder().encode([head.join(','), minimal().join(',')].join('\n')),
    state.config.analysis,
    state.config.reportOnly,
  );
  await f.store.replace(
    incoming,
    state.revision,
    false,
    state.config,
    { id: p, revision: 0 },
    '新名单.csv',
  );
  const b = await f.store.saveTemplate('定位测另一卷', {
    kind: 'paper',
    data: positioning(),
  });
  state = await f.store.state();
  const sameStructure = await call('papers/apply', {
    revision: state.revision,
    paperTemplateId: b,
    paperRevision: 0,
    confirmApply: true,
  });
  assert.equal(sameStructure.status, 200);
  assert.equal((await f.store.state()).count, 0);
  assert.equal((await f.store.archives()).length, 2);
  state = await f.store.state();
  const restored = await call('archives/restore', {
    id: archives[0].id,
    revision: state.revision,
    confirmRestore: true,
  });
  assert.equal(restored.status, 200);
  state = await f.store.state();
  assert.equal(state.count, 8);
  assert.deepEqual(state.config, oldState.config);
  assert.equal(state.sourceFileName, '原8人成绩.xlsx');
  await f.store.publish('demo', state.revision);
  const closedBefore = await f.store.state();
  const forbidden = await call('papers/apply', {
    revision: closedBefore.revision,
    paperTemplateId: p,
    paperRevision: 0,
    confirmApply: true,
  });
  assert.equal(forbidden.status, 409);
  assert.deepEqual(await f.store.state(), closedBefore);
});

test('清空时发生数据库错误，存档和名单及卷子状态一并回滚', async (t) => {
  const f = await fixture();
  t.after(() => f.DB.sqlite.close());
  const cfg = defaultConfig();
  await f.store.replace(
    [{ examNo: '000001', name: '保留学生', scores: {}, total: '0' }],
    0,
    false,
    cfg,
  );
  const before = await f.store.state();
  f.DB.sqlite.exec(
    "CREATE TRIGGER prevent_test_delete BEFORE DELETE ON students BEGIN SELECT RAISE(ABORT,'injected failure'); END",
  );
  await assert.rejects(f.store.switchPaper(cfg, before.revision));
  assert.deepEqual(await f.store.state(), before);
  assert.equal((await f.store.archives()).length, 0);
});
