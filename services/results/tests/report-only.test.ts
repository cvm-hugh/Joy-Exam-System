import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import {
  parsePaperTemplateFile,
  makePaperTemplateFile,
} from '../lib/paper-template-file';
import {
  defaultConfig,
  resultFor,
  readiness,
  continuousRules,
} from '../lib/domain';
import { withPaper, incompatibleStudents, paperFrom } from '../lib/templates';
import { parseFile, makeTemplate } from '../lib/importer';
import {
  REPORT_SCORE_HEADERS,
  reportScoreHeaders,
  reportBand,
  reportProfileSchema,
} from '../lib/report-profile';
import { fixture } from './helpers';
import { handleApi } from '../lib/api';

const bundle = () =>
  parsePaperTemplateFile(
    readFileSync(
      new URL(
        '../public/report-templates/26-positioning-english.json',
        import.meta.url,
      ),
      'utf8',
    ),
  );
const csv = (values: unknown[][]) =>
  new TextEncoder().encode(
    [REPORT_SCORE_HEADERS.join(','), ...values.map((r) => r.join(','))].join(
      '\n',
    ),
  );
const row = (
  name = '测试学生',
  scores = [6, 9, 8, 1],
  grade = 'C',
  attended = '✓',
) => [
  name,
  '在读',
  '示例分校',
  '示例课程',
  '',
  attended,
  ...scores,
  scores.reduce((a, b) => a + b, 0),
  '',
  grade,
];
test('原生定位测套卷可跨机导入，保留字体字号；44个分数唯一归档', () => {
  const file = bundle();
  const profile = file.paper.reportOnly!;
  assert.equal(profile.dimensions.length, 4);
  assert.equal(profile.typography.englishFont, 'Baloo 2');
  for (let i = 0; i < 4; i++)
    for (let score = 0; score <= 10; score++)
      assert.ok(reportBand(profile, i, score));
  const config = withPaper(defaultConfig(), file.paper);
  config.reportOnly!.typography.bodySize = 15;
  const restored = parsePaperTemplateFile(
    JSON.stringify(makePaperTemplateFile(file.name, paperFrom(config), [])),
  );
  assert.equal(restored.paper.reportOnly!.typography.bodySize, 15);
  const broken = structuredClone(profile);
  broken.dimensions[0].scoreBands[0].maxScore = 6;
  assert.equal(reportProfileSchema.safeParse(broken).success, false);
});
test('定位测成绩直接读取等级，0分有效，缺考跳过，缺分和同名拒绝', async () => {
  const config = withPaper(defaultConfig(), bundle().paper);
  const students = await parseFile(
    'scores.csv',
    csv([
      row(),
      row('零分学生', [0, 0, 0, 0], 'A'),
      row('缺考学生', [0, 0, 0, 0], 'D', ''),
    ]),
    config.analysis,
    config.reportOnly,
  );
  assert.equal(students.length, 2);
  assert.match(students[0].examNo, /^R26_/);
  const result = resultFor(students[0], config, false);
  assert.equal(result.overallGrade, 'C');
  assert.equal(result.dimensions.length, 4);
  assert.deepEqual(
    result.dimensions.map((d) => d.grade),
    ['良好', '优秀', '良好', '待加强'],
  );
  assert.equal(resultFor(students[1], config, false).overallGrade, 'A');
  assert.equal(result.admission.qualifiedForInterview, false);
  assert.equal('联系方式' in result, false);
  assert.equal('total' in result, false);
  assert.equal(incompatibleStudents(students, config), false);
  const invalid = row();
  invalid[6] = '';
  await assert.rejects(
    parseFile('bad.csv', csv([invalid]), config.analysis, config.reportOnly),
    /导入文件校验失败/,
  );
  await assert.rejects(
    parseFile(
      'dup.csv',
      csv([row(), row()]),
      config.analysis,
      config.reportOnly,
    ),
  );
  const missing = row();
  missing[12] = '';
  await assert.rejects(
    parseFile('bad.csv', csv([missing]), config.analysis, config.reportOnly),
  );
  assert.deepEqual(
    readiness({
      config,
      revision: 0,
      published: 'closed',
      batchId: 'test',
      importedAt: null,
      isDemoData: false,
      count: 2,
    }),
    [],
  );
});
test('截图中的双层Excel表头可直接导入，导出成绩模板移除四列后为9列', async () => {
  const config = withPaper(defaultConfig(), bundle().paper);
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('成绩');
  sheet.addRow([...REPORT_SCORE_HEADERS.slice(0, 6), '英语']);
  sheet.addRow([...Array(6).fill(''), ...REPORT_SCORE_HEADERS.slice(6)]);
  sheet.addRow(row());
  const students = await parseFile(
    'scores.xlsx',
    new Uint8Array((await book.xlsx.writeBuffer()) as ArrayBuffer),
    config.analysis,
    config.reportOnly,
  );
  assert.equal(students.length, 1);
  const downloaded = await makeTemplate(
    'xlsx',
    config.analysis,
    config.reportOnly,
  );
  const out = new ExcelJS.Workbook();
  await out.xlsx.load(downloaded as never);
  assert.deepEqual(
    (out.worksheets[0].getRow(1).values as ExcelJS.CellValue[]).slice(1),
    reportScoreHeaders(config.reportOnly!),
  );
});
test('后台保存套卷、原子导入和报告批次接口贯通，版本冲突不覆盖成绩', async (t) => {
  const f = await fixture();
  t.after(() => f.DB.sqlite.close());
  let cookie = '';
  const call = async (path: string, method = 'GET', data?: unknown) => {
    const headers: Record<string, string> = { 'x-exam-request': '1', cookie };
    if (data && !(data instanceof FormData))
      headers['Content-Type'] = 'application/json';
    return handleApi(
      new Request('http://localhost:3010/api/' + path, {
        method,
        headers,
        ...(data
          ? { body: data instanceof FormData ? data : JSON.stringify(data) }
          : {}),
      }),
      f.env,
    );
  };
  const login = await call('admin/login', 'POST', { password: f.password });
  cookie = login.headers.get('set-cookie')!.split(';')[0];
  const paper = bundle().paper;
  const saved = await call('admin/templates', 'POST', {
    name: '定位测测试',
    payload: { kind: 'paper', data: paper },
  });
  assert.equal(saved.status, 200);
  const { id } = (await saved.json()) as { id: string };
  const form = new FormData();
  form.set('file', new File([csv([row()])], '定位测.csv'));
  form.set('revision', '0');
  form.set('isDemo', 'false');
  form.set('paperTemplateId', id);
  form.set('paperRevision', '0');
  const imported = await call('admin/import', 'POST', form);
  assert.equal(imported.status, 200, await imported.clone().text());
  const state = await f.store.state();
  assert.equal(state.count, 1);
  assert.ok(state.config.reportOnly);
  const report = await call('admin/report-batch', 'POST', {
    revision: state.revision,
    offset: 0,
  });
  assert.equal(report.status, 200);
  const body = (await report.json()) as {
    records: { result: ReturnType<typeof resultFor> }[];
  };
  assert.equal(body.records[0].result.overallGrade, 'C');
  assert.equal(body.records[0].result.dimensions.length, 4);
  const stale = await call('admin/import', 'POST', form);
  assert.equal(stale.status, 409);
  assert.equal((await f.store.state()).count, 1);
  const academicConfig = defaultConfig();
  academicConfig.dimensions.forEach((d) => {
    d.rules = continuousRules();
  });
  const wrongType = await call('admin/papers', 'PUT', {
    id,
    name: '不应改成统考',
    revision: 0,
    data: paperFrom(academicConfig),
  });
  assert.equal(wrongType.status, 400);
  assert.ok(
    (await f.store.template(id))?.data &&
      (await f.store.state()).config.reportOnly,
  );
  const token = 'fictional-positioning-bridge-token-12345';
  const handoffForm = new FormData();
  handoffForm.set('file', new File([csv([row()])], 'wrong-mode.csv'));
  const handoff = await handleApi(
    new Request('http://localhost:3010/api/desktop/handoff', {
      method: 'POST',
      headers: { 'x-joy-desktop-token': token },
      body: handoffForm,
    }),
    { ...f.env, DESKTOP_BRIDGE_TOKEN: token },
  );
  assert.equal(handoff.status, 400);
  assert.equal((await f.store.state()).count, 1);
});

test('定位测新增题型后仍汇总为四项，评分、成绩表、导出和跨机模板一致', async () => {
  const config = withPaper(defaultConfig(), bundle().paper),
    profile = config.reportOnly!;
  const first = profile.parts![0];
  profile.parts!.splice(
    0,
    1,
    {
      id: 'grammar_choice',
      label: '语法选择',
      max: 4,
      dimensionId: first.dimensionId,
    },
    {
      id: 'vocabulary_choice',
      label: '词汇选择',
      max: 6,
      dimensionId: first.dimensionId,
    },
  );
  const { reportScoreHeaders, effectiveAnalysis } =
    await import('../lib/report-profile');
  const headers = reportScoreHeaders(profile);
  assert.equal(headers.length, 10);
  assert.ok(reportProfileSchema.safeParse(profile).success);
  const values = ['新题型学生', '示例分校', '', 3, 3, 9, 8, 1, 24, 'C'];
  const bytes = new TextEncoder().encode(
    [headers.join(','), values.join(',')].join('\n'),
  );
  const students = await parseFile('B卷.csv', bytes, config.analysis, profile);
  const result = resultFor(students[0], config, false);
  assert.equal(result.dimensions.length, 4);
  assert.equal(result.overallGrade, 'C');
  assert.deepEqual(
    result.dimensions.map((d) => d.grade),
    ['良好', '优秀', '良好', '待加强'],
  );
  assert.deepEqual(effectiveAnalysis(config).dimensions[0].parts, [
    'grammar_choice',
    'vocabulary_choice',
  ]);
  const csvTemplate = await makeTemplate('csv', config.analysis, profile);
  assert.match(new TextDecoder().decode(csvTemplate), /语法选择,词汇选择/);
  const { buildDimensionCoefficientWorkbook } =
    await import('../lib/dimension-coefficient-export');
  const out = await buildDimensionCoefficientWorkbook({
    examName: profile.name,
    analysis: effectiveAnalysis(config),
    students,
    reportOnly: true,
  });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(out);
  assert.deepEqual(
    (book.worksheets[0].getRow(1).values as ExcelJS.CellValue[]).slice(1),
    headers,
  );
  assert.equal(book.worksheets[0].getRow(2).getCell(4).text, '3');
  const file = parsePaperTemplateFile(
    JSON.stringify(makePaperTemplateFile('定位测 B卷', paperFrom(config), [])),
  );
  assert.deepEqual(file.paper.reportOnly!.parts, profile.parts);
  const invalid = structuredClone(profile);
  invalid.parts![0].max = 5;
  assert.equal(reportProfileSchema.safeParse(invalid).success, false);
  const changedStandard = structuredClone(profile);
  changedStandard.dimensions[0].scoreBands[0].maxScore = 4;
  changedStandard.dimensions[0].scoreBands[1].minScore = 5;
  assert.equal(reportProfileSchema.safeParse(changedStandard).success, false);
  const missing = values.slice();
  missing[3] = '';
  await assert.rejects(
    parseFile(
      '缺分.csv',
      new TextEncoder().encode(
        [headers.join(','), missing.join(',')].join('\n'),
      ),
      config.analysis,
      profile,
    ),
  );
});

test('两种考试类型在存档中区分，统考A至E卷各自保存且结构一致', async (t) => {
  const f = await fixture();
  t.after(() => f.DB.sqlite.close());
  const { paperExamType, EXAM_TYPES } = await import('../lib/templates');
  assert.deepEqual(
    EXAM_TYPES.map((t) => t.name),
    ['学业水平统考-英语', '护航计划阶段学情摸底测评（定位测）-英语'],
  );
  const cfg = defaultConfig();
  cfg.dimensions.forEach((d) => {
    d.rules = continuousRules();
  });
  const academic = paperFrom(cfg);
  for (const version of ['A', 'B', 'C', 'D', 'E'])
    await f.store.saveTemplate(`统考-${version}卷`, {
      kind: 'paper',
      data: structuredClone(academic),
    });
  await f.store.saveTemplate('定位测当前卷', {
    kind: 'paper',
    data: bundle().paper,
  });
  const saved = await f.store.templates();
  const academicPapers = saved.filter(
    (t) => t.kind === 'paper' && paperExamType(t.data) === 'academic',
  );
  assert.equal(academicPapers.length, 5);
  assert.equal(
    saved.filter(
      (t) => t.kind === 'paper' && paperExamType(t.data) === 'positioning',
    ).length,
    1,
  );
  for (const p of academicPapers) {
    if (p.kind !== 'paper') throw Error();
    assert.deepEqual(p.data.analysis, academic.analysis);
  }
});
