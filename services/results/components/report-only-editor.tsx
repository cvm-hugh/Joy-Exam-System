'use client';
import { useEffect, useRef, useState } from 'react';
import { defaultConfig, resultFor } from '@/lib/domain';
import { reportParts, type ReportProfile } from '@/lib/report-profile';
import { reportPageOverflows } from '@/lib/report-layout';
import { PositioningReport } from './positioning-report';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';

export function ReportOnlyEditor({
  profile,
  disabled,
  onChange,
}: {
  profile: ReportProfile;
  disabled: boolean;
  onChange: (profile: ReportProfile) => void;
}) {
  const [tab, setTab] = useState<'content' | 'style' | 'parts'>('content');
  const preview = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const change = (edit: (value: ReportProfile) => void) => {
    const next = structuredClone(profile);
    edit(next);
    onChange(next);
  };
  useEffect(() => {
    let active = true;
    const check = () => {
      if (active && preview.current)
        setOverflow(
          [
            ...preview.current.querySelectorAll<HTMLElement>(
              '[data-report-page]',
            ),
          ].some(reportPageOverflows),
        );
    };
    void document.fonts.ready.then(check);
    const timer = setTimeout(check, 100);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [profile, tab]);
  const parts = reportParts(profile);
  const cfg = defaultConfig();
  cfg.reportOnly = profile;
  let result: ReturnType<typeof resultFor> | null = null;
  try {
    result = resultFor(
      {
        examNo: 'preview',
        name: '示例学生',
        branch: '示例校区',
        scores: Object.fromEntries(parts.map((p) => [p.id, String(p.max)])),
        total: '0',
        sourceData: { 等级: 'B' },
      },
      cfg,
      true,
    );
  } catch {
    /* Editing ranges may temporarily be incomplete. */
  }
  return (
    <section className="panel stack">
      <h2>定位测卷子配置</h2>
      <p>
        题型可增减，归入四个固定评价项目。每项满分10分、3档评价、共12套建议；整体A/B/C/D直接读取成绩单。报告固定8页、9:16竖屏。
      </p>
      <div className="actions">
        <button type="button" onClick={() => setTab('parts')}>
          本卷题型与归属
        </button>
        <button
          type="button"
          className="template-primary"
          onClick={() => setTab('content')}
        >
          分档与建议
        </button>
        <button type="button" onClick={() => setTab('style')}>
          字体与字号
        </button>
      </div>
      {tab === 'parts' ? (
        <section className="stack">
          <p>
            给每个题型填写成绩表列名、满分及归属。每个评价项目的题型满分合计须为10分；新增题型不会改变四项评分标准及报告页数。
          </p>
          {parts.map((part, i) => (
            <div className="panel positioning-part-row" key={part.id}>
              <label htmlFor={`part-name-${i}`}>
                成绩列名
                <Input
                  id={`part-name-${i}`}
                  value={part.label}
                  disabled={disabled}
                  onChange={(e) =>
                    change((p) => {
                      p.parts = reportParts(p);
                      p.parts[i].label = e.target.value;
                    })
                  }
                />
              </label>
              <label htmlFor={`part-max-${i}`}>
                满分
                <Input
                  id={`part-max-${i}`}
                  type="number"
                  min={1}
                  max={10}
                  value={part.max}
                  disabled={disabled}
                  onChange={(e) =>
                    change((p) => {
                      p.parts = reportParts(p);
                      p.parts[i].max = Number(e.target.value);
                    })
                  }
                />
              </label>
              <label>
                归入评价项目
                <select
                  aria-label={`第${i + 1}个题型归入评价项目`}
                  value={part.dimensionId}
                  disabled={disabled}
                  onChange={(e) =>
                    change((p) => {
                      p.parts = reportParts(p);
                      p.parts[i].dimensionId = e.target
                        .value as typeof part.dimensionId;
                    })
                  }
                >
                  {profile.dimensions.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={disabled || parts.length <= 4}
                onClick={() =>
                  change((p) => {
                    p.parts = reportParts(p).filter((_, j) => i !== j);
                  })
                }
              >
                删除题型
              </button>
            </div>
          ))}
          <button
            type="button"
            disabled={disabled || parts.length >= 60}
            onClick={() =>
              change((p) => {
                p.parts = [
                  ...reportParts(p),
                  {
                    id:
                      'part_' +
                      Array.from({ length: 61 }, (_, i) => i + 1).find(
                        (n) => !parts.some((part) => part.id === 'part_' + n),
                      ),
                    label: '新题型' + (parts.length + 1),
                    max: 1,
                    dimensionId: profile.dimensions[0]
                      .id as (typeof parts)[number]['dimensionId'],
                  },
                ];
              })
            }
          >
            新增题型
          </button>
          {profile.dimensions.map((d) => (
            <p key={d.id}>
              {d.name}：关联满分合计{' '}
              {parts
                .filter((p) => p.dimensionId === d.id)
                .reduce((n, p) => n + p.max, 0)}{' '}
              / 10 分
            </p>
          ))}
        </section>
      ) : tab === 'content' ? (
        profile.dimensions.map((d, i) => (
          <details key={d.id} className="panel">
            <summary>
              {d.name}（满分{d.maxScore}分）
            </summary>
            <p className="mini-label">
              评分区间由考试类型固定，新卷沿用此标准。
            </p>
            {d.scoreBands.map((band, j) => (
              <section key={band.grade} className="stack">
                <h3>{band.grade}</h3>
                <div className="actions">
                  <label htmlFor={`band-min-${i}-${j}`}>
                    最低分
                    <Input
                      id={`band-min-${i}-${j}`}
                      type="number"
                      min={0}
                      max={10}
                      step={1}
                      value={band.minScore}
                      disabled={true}
                      onChange={(e) =>
                        change((p) => {
                          p.dimensions[i].scoreBands[j].minScore = Number(
                            e.target.value,
                          );
                        })
                      }
                    />
                  </label>
                  <label htmlFor={`band-max-${i}-${j}`}>
                    最高分
                    <Input
                      id={`band-max-${i}-${j}`}
                      type="number"
                      min={0}
                      max={10}
                      step={1}
                      value={band.maxScore}
                      disabled={true}
                      onChange={(e) =>
                        change((p) => {
                          p.dimensions[i].scoreBands[j].maxScore = Number(
                            e.target.value,
                          );
                        })
                      }
                    />
                  </label>
                </div>
                {band.paragraphs.map((text, k) => (
                  <label key={k} htmlFor={`band-text-${i}-${j}-${k}`}>
                    {['补知识', '标准步骤', '小技巧'][k]}
                    <Textarea
                      id={`band-text-${i}-${j}-${k}`}
                      rows={4}
                      value={text}
                      maxLength={2000}
                      disabled={disabled}
                      onChange={(e) =>
                        change((p) => {
                          p.dimensions[i].scoreBands[j].paragraphs[k] =
                            e.target.value;
                        })
                      }
                    />
                  </label>
                ))}
              </section>
            ))}
          </details>
        ))
      ) : (
        <>
          <div className="positioning-style-fields">
            <label>
              英文大标题字体
              <select
                aria-label="英文大标题字体"
                value={profile.typography.englishFont}
                disabled={disabled}
                onChange={(e) =>
                  change((p) => {
                    p.typography.englishFont = e.target
                      .value as ReportProfile['typography']['englishFont'];
                  })
                }
              >
                <option>Baloo 2</option>
                <option>Rubik</option>
                <option value="Alibaba Health">阿里健康体85B</option>
              </select>
            </label>
            <label htmlFor="report-english-size">
              英文大标题字号
              <Input
                id="report-english-size"
                aria-label="英文大标题字号"
                type="number"
                min={24}
                max={60}
                value={profile.typography.englishSize}
                disabled={disabled}
                onChange={(e) =>
                  change((p) => {
                    p.typography.englishSize = Number(e.target.value);
                  })
                }
              />
            </label>
            <label>
              中文标题字体
              <select
                aria-label="中文标题字体"
                value={profile.typography.chineseHeadingFont}
                disabled={disabled}
                onChange={(e) =>
                  change((p) => {
                    p.typography.chineseHeadingFont = e.target.value as
                      | '45R'
                      | '85B';
                  })
                }
              >
                <option value="45R">阿里健康体45R</option>
                <option value="85B">阿里健康体85B</option>
              </select>
            </label>
            <label htmlFor="report-heading-size">
              中文标题基准字号
              <Input
                id="report-heading-size"
                aria-label="中文标题字号"
                type="number"
                min={14}
                max={32}
                value={profile.typography.chineseHeadingSize}
                disabled={disabled}
                onChange={(e) =>
                  change((p) => {
                    p.typography.chineseHeadingSize = Number(e.target.value);
                  })
                }
              />
            </label>
            <label>
              正文字体
              <select
                aria-label="正文字体"
                value={profile.typography.bodyFont}
                disabled={disabled}
                onChange={(e) =>
                  change((p) => {
                    p.typography.bodyFont = e.target.value as '45R' | '85B';
                  })
                }
              >
                <option value="45R">阿里健康体45R</option>
                <option value="85B">阿里健康体85B</option>
              </select>
            </label>
            <label htmlFor="report-body-size">
              正文字号
              <Input
                id="report-body-size"
                aria-label="正文字号"
                type="number"
                min={10}
                max={22}
                value={profile.typography.bodySize}
                disabled={disabled}
                onChange={(e) =>
                  change((p) => {
                    p.typography.bodySize = Number(e.target.value);
                  })
                }
              />
            </label>
          </div>
          <p className="mini-label">
            设置随本套卷保存。预览与PDF使用相同字体，字体已随程序打包。中文基准字号按各级标题的既定比例应用。
          </p>
          {overflow && (
            <p className="error" role="alert">
              当前字号使部分文字超出预留区域，请调小字号或缩短正文；超出区域的报告会停止导出。
            </p>
          )}
        </>
      )}
      <details open={tab === 'style'}>
        <summary>报告即时预览（示例信息）</summary>
        <div ref={preview} className="positioning-style-preview">
          {result ? (
            <PositioningReport result={result} />
          ) : (
            <p>请先补齐有效的分数区间，再查看预览。</p>
          )}
        </div>
      </details>
    </section>
  );
}
