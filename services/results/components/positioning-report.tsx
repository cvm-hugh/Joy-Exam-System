'use client';
// PDF capture requires embedded original image URLs rather than an optimization service.
/* oxlint-disable next/no-img-element */
import type { CSSProperties, ReactNode } from 'react';
import type { Result } from '@/lib/domain';

export const REPORT_FONTS = {
  '45R': 'Joy Health Regular',
  '85B': 'Joy Health Bold',
  'Baloo 2': 'Joy Baloo',
  Rubik: 'Joy Rubik',
  'Alibaba Health': 'Joy Health Bold',
};

export function PositioningReport({ result }: { result: Result }) {
  const profile = result.reportProfile!;
  const typography = profile.typography;
  const font = {
    fontFamily: REPORT_FONTS[typography.bodyFont],
    fontSize: typography.bodySize,
  };
  const heading = {
    fontFamily: REPORT_FONTS[typography.chineseHeadingFont],
    fontSize: typography.chineseHeadingSize,
  };
  const center = (top: number): CSSProperties => ({
    position: 'absolute',
    top,
    left: 30,
    right: 30,
    textAlign: 'center',
  });
  const page = (
    number: number,
    title: string,
    children: ReactNode,
    branded = false,
  ) => (
    <article
      key={number}
      data-report-page={number}
      data-report-title={title}
      className={`standard-report-page positioning-page${branded ? ' positioning-brand' : ''}`}
    >
      {children}
    </article>
  );
  const header = (title: string, subtitle: string) => (
    <header className="positioning-heading" data-report-fit-region>
      <h1
        style={{
          fontFamily: REPORT_FONTS[typography.englishFont],
          fontSize: typography.englishSize,
        }}
      >
        {title}
      </h1>
      <p style={{ ...font, fontSize: typography.bodySize + 4 }}>{subtitle}</p>
    </header>
  );
  const decorations = (
    <div
      aria-hidden="true"
      style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}
    >
      <i className="positioning-wave positioning-wave-top" />
      <i className="positioning-wave positioning-wave-bottom" />
    </div>
  );
  const points = (values: number[]) =>
    values
      .map((v, i) =>
        [
          225 + Math.sin((i * Math.PI) / 2) * 130 * v,
          505 - Math.cos((i * Math.PI) / 2) * 130 * v,
        ].join(','),
      )
      .join(' ');
  return (
    <div
      className="standard-report-pages positioning-report-pages"
      style={font}
    >
      {page(
        1,
        '报告封面',
        <>
          {decorations}
          <div className="positioning-cover-intro" style={{ ...center(214), fontSize: 26 }}>
            2027护航计划
            <br />
            阶段学情摸底测评
          </div>
          <div className="positioning-cover-title">
            <h1
              style={{
                ...heading,
                fontSize: typography.chineseHeadingSize * 2.45,
              }}
            >
              英语测评报告
            </h1>
            <p
              style={{
                fontFamily: REPORT_FONTS[typography.englishFont],
                fontSize: (typography.englishSize * 25) / 43,
              }}
            >
              ASSESSMENT REPORT
            </p>
          </div>
          <img
            className="positioning-cover-logo"
            src="/report-templates/positioning/cover-logo.png"
            alt="佳音英语"
          />
        </>,
        true,
      )}
      {page(
        2,
        '个人信息',
        <>
          {header('Personal\nInformation', '个人信息')}
          <div style={center(348)}>&lt; 学生姓名 &gt;</div>
          <h2
            style={{
              ...center(387),
              ...heading,
              fontSize: typography.chineseHeadingSize * 1.5,
            }}
          >
            {result.name}
          </h2>
          <div style={center(475)}>&lt; 就读校区 &gt;</div>
          <h2
            style={{
              ...center(515),
              ...heading,
              fontSize: typography.chineseHeadingSize * 1.5,
            }}
          >
            {result.branch}
          </h2>
          <div style={center(607)}>&lt; 本次英语测评的等级 &gt;</div>
          <strong
            style={{
              ...center(650),
              ...heading,
              fontSize: 48,
              color: '#ed1722',
            }}
          >
            {result.overallGrade}
          </strong>
        </>,
      )}
      {page(
        3,
        '四大题型评价',
        <>
          {header('Your Ability\nAnalysis', '四大题型评价')}
          <svg
            className="positioning-radar"
            viewBox="0 0 450 800"
            aria-label="四题型档位雷达图，虚线分隔待加强、良好、优秀"
          >
            <line x1="86" x2="364" y1="505" y2="505" stroke="#e3e9e5" />
            <line x1="225" x2="225" y1="366" y2="644" stroke="#e3e9e5" />
            <polygon
              points={points(result.dimensions.map((d) => d.percent / 100))}
              fill="#2d72b4"
              fillOpacity=".18"
              stroke="none"
            />
            {[0.25, 0.75].map((v) => (
              <polygon
                key={v}
                points={points([v, v, v, v])}
                fill="none"
                stroke="#929b96"
                strokeDasharray="4 4"
                strokeWidth=".9"
              />
            ))}
            <polygon
              points={points(result.dimensions.map((d) => d.percent / 100))}
              fill="none"
              stroke="#2d72b4"
              strokeWidth=".9"
            />
            {result.dimensions.map((d, i) => (
              <circle
                key={d.id}
                cx={225 + (Math.sin((i * Math.PI) / 2) * 130 * d.percent) / 100}
                cy={505 - (Math.cos((i * Math.PI) / 2) * 130 * d.percent) / 100}
                r="3"
                fill="white"
                stroke="#2d72b4"
              />
            ))}
          </svg>
          {result.dimensions.map((d, i) => (
            <div
              key={d.id}
              className={`positioning-axis positioning-axis-${i}`}
            >
              <span>{d.name}</span>
            </div>
          ))}
        </>,
      )}
      {result.dimensions.map((d, i) =>
        page(
          i + 4,
          d.name,
          <>
            {header('Your Learning\nSuggestions', '四大题型评价与学习建议')}
            <div className="positioning-advice-card">
              <h2
                data-report-fit-region
                style={{
                  ...heading,
                  fontFamily: REPORT_FONTS[typography.bodyFont],
                }}
              >
                {d.name}
              </h2>
              <strong
                className="positioning-grade"
                style={{
                  ...heading,
                  fontSize: typography.chineseHeadingSize * 0.8,
                }}
              >
                {d.grade}
              </strong>
              <hr className="positioning-card-rule" />
              {d.evaluation.paragraphs.map((text, j) => (
                <section
                  key={j}
                  className={`positioning-advice-section positioning-advice-section-${j}`}
                >
                  <h3
                    data-report-fit-region
                    style={{
                      ...heading,
                      fontSize: typography.chineseHeadingSize * 0.85,
                    }}
                  >
                    {['补知识', '标准步骤', '小技巧'][j]}
                  </h3>
                  <p
                    data-report-fit-region
                    style={{
                      ...font,
                      lineHeight: (typography.bodySize * 19) / 13 + 'px',
                    }}
                  >
                    {text}
                  </p>
                  <hr />
                </section>
              ))}
            </div>
          </>,
        ),
      )}
      {page(
        8,
        '封底',
        <>
          {decorations}
          <img
            className="positioning-back-logo"
            src="/report-templates/positioning/back-logo.jpg"
            alt="佳音英语，爱学英语，畅享未来"
          />
        </>,
        true,
      )}
    </div>
  );
}
