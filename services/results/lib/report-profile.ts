import { z } from 'zod';

export const REPORT_PART_IDS = [
  'single_choice',
  'cloze',
  'reading',
  'word_usage',
] as const;
export const REPORT_SCORE_HEADERS = [
  '学生姓名',
  '状态',
  '分校',
  '课程',
  '联系方式',
  '是否参考',
  '单项选择',
  '完形填空',
  '阅读理解',
  '词语运用',
  '总分',
  '排名',
  '等级',
];
export const reportTypographySchema = z
  .object({
    englishFont: z
      .enum(['Baloo 2', 'Rubik', 'Alibaba Health'])
      .default('Baloo 2'),
    englishSize: z.number().int().min(24).max(60).default(43),
    chineseHeadingFont: z.enum(['45R', '85B']).default('85B'),
    chineseHeadingSize: z.number().int().min(14).max(32).default(20),
    bodyFont: z.enum(['45R', '85B']).default('45R'),
    bodySize: z.number().int().min(10).max(22).default(13),
  })
  .strict();
export const DEFAULT_REPORT_TYPOGRAPHY = reportTypographySchema.parse({});
const bandSchema = z
  .object({
    minScore: z.number().int().min(0).max(10),
    maxScore: z.number().int().min(0).max(10),
    grade: z.enum(['待加强', '良好', '优秀']),
    paragraphs: z.tuple([
      z.string().trim().min(1).max(2000),
      z.string().trim().min(1).max(2000),
      z.string().trim().min(1).max(2000),
    ]),
  })
  .strict();
export const reportProfileSchema = z
  .object({
    kind: z.literal('positioning-english'),
    name: z.string().trim().min(1).max(80),
    styleId: z.literal('26-english-red-white-portrait'),
    typography: reportTypographySchema.default(() => ({
      ...DEFAULT_REPORT_TYPOGRAPHY,
    })),
    parts: z
      .array(
        z
          .object({
            id: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/),
            label: z.string().trim().min(1).max(80),
            max: z.number().int().min(1).max(10),
            dimensionId: z.enum(REPORT_PART_IDS),
          })
          .strict(),
      )
      .min(4)
      .max(60)
      .optional(),
    dimensions: z
      .array(
        z
          .object({
            id: z.string(),
            name: z.string().trim().min(1).max(80),
            maxScore: z.literal(10),
            scoreBands: z.array(bandSchema).length(3),
          })
          .strict(),
      )
      .length(4),
  })
  .strict()
  .superRefine((profile, ctx) => {
    if (profile.parts) {
      const issue = (message: string) =>
        ctx.addIssue({ code: 'custom', message });
      if (new Set(profile.parts.map((p) => p.id)).size !== profile.parts.length)
        issue('题型编号不可重复');
      if (
        new Set(profile.parts.map((p) => p.label)).size !== profile.parts.length
      )
        issue('题型名称不可重复');
      const reserved = REPORT_SCORE_HEADERS.filter((_, i) => i < 6 || i > 9);
      if (profile.parts.some((p) => reserved.includes(p.label)))
        issue('题型名称不能与学生信息、总分、排名或等级字段重复');
      for (const d of profile.dimensions) {
        if (
          profile.parts
            .filter((p) => p.dimensionId === d.id)
            .reduce((sum, p) => sum + p.max, 0) !== 10
        )
          issue(`${d.name}关联题型的满分合计须为10分，以沿用现有评分标准`);
      }
    }
    if (new Set(profile.dimensions.map((d) => d.name)).size !== 4)
      ctx.addIssue({ code: 'custom', message: '四个题型名称不可重复' });
    profile.dimensions.forEach((d, index) => {
      const fixedRanges = [
        [
          [0, 5],
          [6, 6],
          [7, 10],
        ],
        [
          [0, 6],
          [7, 8],
          [9, 10],
        ],
        [
          [0, 7],
          [8, 9],
          [10, 10],
        ],
        [
          [0, 2],
          [3, 4],
          [5, 10],
        ],
      ];
      if (
        d.scoreBands.some(
          (band, i) =>
            band.minScore !== fixedRanges[index][i][0] ||
            band.maxScore !== fixedRanges[index][i][1],
        )
      )
        ctx.addIssue({
          code: 'custom',
          message: `${d.name}须沿用本考试类型的固定评分区间`,
        });
      if (d.id !== REPORT_PART_IDS[index])
        ctx.addIssue({ code: 'custom', message: '定位测题型标识或顺序不正确' });
      if (new Set(d.scoreBands.map((b) => b.grade)).size !== 3)
        ctx.addIssue({
          code: 'custom',
          message: `${d.name}须包含三个不同等级`,
        });
      for (let score = 0; score <= 10; score++)
        if (
          d.scoreBands.filter((b) => b.minScore <= score && score <= b.maxScore)
            .length !== 1
        )
          ctx.addIssue({
            code: 'custom',
            message: `${d.name}的${score}分须且只能属于一个等级`,
          });
      if (d.scoreBands.some((b) => b.minScore > b.maxScore))
        ctx.addIssue({ code: 'custom', message: '分数区间上下限不正确' });
      for (const [i, grade] of ['待加强', '良好', '优秀'].entries())
        if (d.scoreBands[i].grade !== grade)
          ctx.addIssue({
            code: 'custom',
            message: '分档须按待加强、良好、优秀排列',
          });
    });
  });
export type ReportProfile = z.infer<typeof reportProfileSchema>;
export function reportParts(profile: ReportProfile) {
  return (
    profile.parts ??
    profile.dimensions.map((d) => ({
      id: d.id,
      label: d.name,
      max: d.maxScore,
      dimensionId: d.id as (typeof REPORT_PART_IDS)[number],
    }))
  );
}
export function reportScoreHeaders(profile: ReportProfile) {
  return [
    '学生姓名',
    '分校',
    '联系方式',
    ...reportParts(profile).map((p) => p.label),
    '总分',
    '等级',
  ];
}
export function reportDimensionScore(
  profile: ReportProfile,
  dimensionId: string,
  scores: Record<string, string>,
) {
  return reportParts(profile)
    .filter((p) => p.dimensionId === dimensionId)
    .reduce((sum, p) => sum + Number(scores[p.id]), 0);
}
export function reportBand(
  profile: ReportProfile,
  dimensionIndex: number,
  score: number,
) {
  const matches = profile.dimensions[dimensionIndex].scoreBands.filter(
    (b) => b.minScore <= score && score <= b.maxScore,
  );
  if (!Number.isInteger(score) || matches.length !== 1)
    throw new Error('题型成绩缺失、越界或未能唯一匹配等级');
  return matches[0];
}
export function effectiveAnalysis(config: {
  analysis: {
    parts: { id: string; label: string; max: number }[];
    dimensions: { id: string; name: string; parts: string[] }[];
  };
  reportOnly?: ReportProfile;
}) {
  if (!config.reportOnly) return config.analysis;
  return {
    parts: reportParts(config.reportOnly).map(({ id, label, max }) => ({
      id,
      label,
      max,
    })),
    dimensions: config.reportOnly.dimensions.map((d) => ({
      id: d.id,
      name: d.name,
      parts: reportParts(config.reportOnly!)
        .filter((p) => p.dimensionId === d.id)
        .map((p) => p.id),
    })),
  };
}
