import React, { useEffect, useState } from 'react';
import type { GetServerSideProps } from 'next';
import Head from 'next/head';
import Link from 'next/link';
import pool from '../lib/db';
import { getSession } from '../lib/auth';
import { resolveSsrAuth } from '../lib/ssr-auth';
import { CREDIT_RULES } from '../lib/credit-rules';
import {
  GUIDE_CHANGELOG,
  GUIDE_CHECKLIST,
  GUIDE_FAQS,
  GUIDE_FULL_COURSE,
  GUIDE_LESSONS,
  GUIDE_TRUST_PILLARS,
  GUIDE_WORKFLOWS,
  getGuideImageUrl,
  getGuidePosterUrl,
  getGuideVideoUrl,
  type GuideCta,
  type GuideOrient,
} from '../lib/guide-data';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import AuthModal from '../components/AuthModal';
import FeedbackModal from '../components/FeedbackModal';
import JsonLdScript from '../components/wiki/JsonLdScript';

const SITE_URL = 'https://marketgraphic.cn';
const CANONICAL_URL = `${SITE_URL}/guide`;
const CHECKLIST_STORAGE_KEY = 'gtb_guide_checklist_v1';

interface GuidePageProps {
  userId: string | null;
  userRole: string;
  credits: number;
  downloadQuota: number;
  memberType: string;
  nickname: string;
  userEmail: string;
}

export default function GuidePage({
  userId,
  userRole,
  credits,
  downloadQuota,
  memberType,
  nickname,
  userEmail,
}: GuidePageProps) {
  const [orient, setOrient] = useState<GuideOrient>('h');
  const [activeVideoId, setActiveVideoId] = useState<string>(GUIDE_FULL_COURSE.id);
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>({});
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackMode, setFeedbackMode] = useState<'custom_report' | 'feedback'>('custom_report');
  const [activeSection, setActiveSection] = useState<string>('workflows');

  // 根据屏幕宽度自动选择默认画幅（移动端竖屏 9:16，电脑端横屏 16:9）
  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setOrient('v');
    }
  }, []);

  // 读取新手指引勾选进度（登录后自动勾选第一项“注册账号”）
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(CHECKLIST_STORAGE_KEY);
      const parsed = raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
      if (userId) {
        parsed['chk-signup'] = true;
      }
      setCheckedMap(parsed);
    } catch {
      if (userId) {
        setCheckedMap({ 'chk-signup': true });
      }
    }
  }, [userId]);

  // 监听滚动更新左侧目录高亮
  useEffect(() => {
    const ids = [
      'workflows',
      'checklist',
      'video-cinema',
      ...GUIDE_LESSONS.map((l) => `lesson-${l.id}`),
      'credits-table',
      'trust',
      'faq',
    ];
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target?.id) {
          setActiveSection(visible[0].target.id);
        }
      },
      { rootMargin: '-18% 0px -65% 0px', threshold: 0.01 }
    );
    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    });
    return () => observer.disconnect();
  }, []);

  const toggleChecklist = (id: string) => {
    setCheckedMap((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        window.localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const completedCount = GUIDE_CHECKLIST.filter((c) => checkedMap[c.id]).length;

  const handleAction = (cta: GuideCta) => {
    if (cta.action === 'auth') {
      setShowAuthModal(true);
    } else if (cta.action === 'custom_report') {
      setFeedbackMode('custom_report');
      setFeedbackOpen(true);
    } else if (cta.action === 'feedback') {
      setFeedbackMode('feedback');
      setFeedbackOpen(true);
    }
  };

  const renderCta = (cta: GuideCta, secondary = false) => {
    const className = secondary ? 'guide-btn-ghost' : 'guide-btn-primary';
    if (cta.href) {
      if (cta.href.startsWith('#')) {
        return (
          <a href={cta.href} className={className}>
            {cta.label}
          </a>
        );
      }
      return (
        <Link href={cta.href} className={className}>
          {cta.label}
        </Link>
      );
    }
    return (
      <button type="button" className={className} onClick={() => handleAction(cta)}>
        {cta.label}
      </button>
    );
  };

  const activeLessonMeta =
    activeVideoId === GUIDE_FULL_COURSE.id
      ? {
          id: GUIDE_FULL_COURSE.id,
          title: GUIDE_FULL_COURSE.title,
          subtitle: GUIDE_FULL_COURSE.subtitle,
          duration: orient === 'h' ? GUIDE_FULL_COURSE.durationH : GUIDE_FULL_COURSE.durationV,
        }
      : (() => {
          const found = GUIDE_LESSONS.find((l) => l.id === activeVideoId) || GUIDE_LESSONS[0];
          return {
            id: found.id,
            title: `第 ${String(found.no).padStart(2, '0')} 课 · ${found.title}`,
            subtitle: found.subtitle,
            duration: orient === 'h' ? found.durationH : found.durationV,
          };
        })();

  const breadcrumbJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: '首页', item: SITE_URL },
      { '@type': 'ListItem', position: 2, name: '使用指南', item: CANONICAL_URL },
    ],
  };

  const faqJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: GUIDE_FAQS.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: { '@type': 'Answer', text: item.a },
    })),
  };

  const videoJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: '外贸智友 Market Graphic 全站使用教程（第 1–10 课完整合集）',
    description:
      '系统演示外贸智友六大前台模块操作流程：账号注册、报告大厅搜索筛选、阅读详情与离线下载、采购联系人解锁与补充、个人图谱、每日资讯、行业百科、报告定制与 Credits 规则。',
    thumbnailUrl: getGuidePosterUrl(GUIDE_FULL_COURSE.id, 'h'),
    contentUrl: getGuideVideoUrl(GUIDE_FULL_COURSE.id, 'h'),
    uploadDate: '2026-12-13T00:00:00+08:00',
    duration: GUIDE_FULL_COURSE.durationIsoH,
    inLanguage: 'zh-CN',
  };

  return (
    <div style={{ minHeight: '100vh', position: 'relative', color: 'var(--color-text, #1a1613)' }}>
      <Head>
        <title>使用指南与视频教程 | Market Graphic (外贸智友)</title>
        <meta
          name="description"
          content="外贸智友 Market Graphic 全模块图文与视频使用指南：10 节中文配音实战课，涵盖客户 360° 洞察、采购联系人解锁、个人知识图谱、每日资讯、行业百科与 Credits 点数攻略。"
        />
        <meta
          name="keywords"
          content="外贸智友使用指南, Market Graphic 教程, 外贸客户调研教程, 个人图谱怎么用, 采购联系人解锁, Credits 规则, 行业百科"
        />
        <meta name="robots" content="index, follow" />
        <link rel="canonical" href={CANONICAL_URL} />
        <meta property="og:type" content="website" />
        <meta property="og:title" content="使用指南与视频教程 | Market Graphic (外贸智友)" />
        <meta
          property="og:description"
          content="10 节中文配音视频课 + 3 条外贸实战工作流，3 分钟快速上手外贸智友全部功能模块。"
        />
        <meta property="og:image" content={getGuidePosterUrl('01-overview', 'h')} />
        <meta property="og:url" content={CANONICAL_URL} />
        <meta property="og:site_name" content="Market Graphic (外贸智友)" />
      </Head>

      <JsonLdScript data={breadcrumbJsonLd} />
      <JsonLdScript data={faqJsonLd} />
      <JsonLdScript data={videoJsonLd} />

      {/* 全局背景氛围 */}
      <div className="guide-bg" aria-hidden="true" />

      <Navbar
        userId={userId}
        userRole={userRole}
        credits={credits}
        quota={credits}
        downloadQuota={downloadQuota}
        memberType={memberType}
        nickname={nickname}
        userEmail={userEmail}
        onShowAuthModal={() => setShowAuthModal(true)}
      />

      <div className="guide-shell">
        {/* 左侧粘性目录 + 画幅切换 */}
        <aside className="guide-sidebar" aria-label="使用指南目录">
          <div className="guide-side-title">使用指南导航</div>
          <nav>
            <ul className="guide-toc">
              <li>
                <a href="#workflows" className={activeSection === 'workflows' ? 'active' : ''}>
                  <span className="toc-num">★</span>3 条实战工作流
                </a>
              </li>
              <li>
                <a href="#checklist" className={activeSection === 'checklist' ? 'active' : ''}>
                  <span className="toc-num">✓</span>5 分钟上手清单
                </a>
              </li>
              <li>
                <a href="#video-cinema" className={activeSection === 'video-cinema' ? 'active' : ''}>
                  <span className="toc-num">▶</span>视频课程剧场
                </a>
              </li>
              <li className="toc-divider" aria-hidden="true" />
              {GUIDE_LESSONS.map((l) => (
                <li key={l.id}>
                  <a
                    href={`#lesson-${l.id}`}
                    className={activeSection === `lesson-${l.id}` ? 'active' : ''}
                  >
                    <span className="toc-num">{String(l.no).padStart(2, '0')}</span>
                    {l.title}
                  </a>
                </li>
              ))}
              <li className="toc-divider" aria-hidden="true" />
              <li>
                <a href="#credits-table" className={activeSection === 'credits-table' ? 'active' : ''}>
                  <span className="toc-num">⚡</span>Credits 收支表
                </a>
              </li>
              <li>
                <a href="#trust" className={activeSection === 'trust' ? 'active' : ''}>
                  <span className="toc-num">🛡</span>数据与安全背书
                </a>
              </li>
              <li>
                <a href="#faq" className={activeSection === 'faq' ? 'active' : ''}>
                  <span className="toc-num">?</span>常见问题 FAQ
                </a>
              </li>
            </ul>
          </nav>

          <div className="guide-orient-box">
            <div className="guide-orient-label">教程视频画幅</div>
            <div className="guide-seg" role="group" aria-label="切换视频画幅">
              <button
                type="button"
                aria-pressed={orient === 'h'}
                onClick={() => setOrient('h')}
              >
                横版 16:9
              </button>
              <button
                type="button"
                aria-pressed={orient === 'v'}
                onClick={() => setOrient('v')}
              >
                竖版 9:16
              </button>
            </div>
            <p className="guide-orient-hint">
              已自动匹配当前设备，可随时手动切换。
            </p>
          </div>
        </aside>

        {/* 主内容区 */}
        <main className="guide-main">
          {/* 面包屑 */}
          <nav className="guide-crumb" aria-label="面包屑导航">
            <Link href="/">首页</Link>
            <span>/</span>
            <span>使用指南</span>
          </nav>

          {/* Hero 首屏 */}
          <header className="guide-hero">
            <span className="guide-eyebrow">USER GUIDE &amp; VIDEO ACADEMY</span>
            <h1 className="font-editorial guide-h1">外贸智友使用指南</h1>
            <p className="guide-lead">
              无论你是第一次打开 Market Graphic，还是想把「客户洞察 + 采购联系人 + 个人图谱」串成自己的日常开单工作流，这份图文 + 10 节中文配音视频指南都能帮你 3 分钟上手。
            </p>
            <div className="guide-hero-actions">
              <a href="#video-cinema" className="guide-btn-primary">
                ▶ 直接看视频教程（10 课全集）
              </a>
              {!userId ? (
                <button
                  type="button"
                  className="guide-btn-ghost"
                  onClick={() => setShowAuthModal(true)}
                >
                  🎁 免费注册领 {CREDIT_RULES.SIGNUP_BONUS} Credits
                </button>
              ) : (
                <Link href="/reports" className="guide-btn-ghost">
                  去报告大厅实战 →
                </Link>
              )}
            </div>
            <div className="guide-pills">
              <span className="pill accent">🎁 注册立送 {CREDIT_RULES.SIGNUP_BONUS} Credits</span>
              <span className="pill">📖 全站报告登录免费读</span>
              <span className="pill">🎬 10 课分集 · 横竖屏自适应</span>
              <span className="pill">🆓 行业百科免登录开放</span>
            </div>
          </header>

          {/* 1. 按外贸场景的 3 条实战工作流 */}
          <section id="workflows" className="guide-card">
            <div className="section-head">
              <div>
                <div className="section-kicker">PRACTICAL PLAYBOOKS</div>
                <h2>先别急着背菜单：3 条外贸实战速通路线</h2>
              </div>
              <span className="section-sub">按你今天最想解决的业务问题直接开始</span>
            </div>
            <div className="wf-grid">
              {GUIDE_WORKFLOWS.map((wf) => (
                <article key={wf.id} className="wf-item">
                  <div className="wf-top">
                    <span className="wf-badge">{wf.badge}</span>
                    <span className="wf-time">{wf.time}</span>
                  </div>
                  <h3>{wf.title}</h3>
                  <div className="wf-aud">{wf.audience}</div>
                  <ol className="wf-steps">
                    {wf.steps.map((st, idx) => (
                      <li key={idx}>
                        <a href={`#lesson-${st.lessonId}`}>{st.label}</a>
                      </li>
                    ))}
                  </ol>
                  <div className="wf-foot">{renderCta(wf.cta, true)}</div>
                </article>
              ))}
            </div>
          </section>

          {/* 2. 新用户 5 分钟上手清单 */}
          <section id="checklist" className="guide-card">
            <div className="section-head">
              <div>
                <div className="section-kicker">5-MINUTE ONBOARDING</div>
                <h2>新用户 5 分钟上手清单</h2>
              </div>
              <div className="chk-progress">
                已完成 <b>{completedCount}</b> / {GUIDE_CHECKLIST.length}
              </div>
            </div>
            <div className="chk-bar" aria-hidden="true">
              <div
                className="chk-bar-fill"
                style={{ width: `${(completedCount / GUIDE_CHECKLIST.length) * 100}%` }}
              />
            </div>
            <ul className="chk-list">
              {GUIDE_CHECKLIST.map((item) => {
                const done = Boolean(checkedMap[item.id]);
                return (
                  <li key={item.id} className={done ? 'done' : ''}>
                    <label className="chk-label">
                      <input
                        type="checkbox"
                        checked={done}
                        onChange={() => toggleChecklist(item.id)}
                      />
                      <span className="chk-body">
                        <span className="chk-title">
                          {item.title}
                          {item.badge && <span className="chk-badge">{item.badge}</span>}
                        </span>
                        <span className="chk-desc">{item.desc}</span>
                      </span>
                    </label>
                    <div className="chk-go">
                      {item.action === 'auth' ? (
                        userId ? (
                          <span className="chk-done-tag">已登录 ✓</span>
                        ) : (
                          <button
                            type="button"
                            className="chk-link-btn"
                            onClick={() => setShowAuthModal(true)}
                          >
                            去注册 →
                          </button>
                        )
                      ) : item.href ? (
                        <Link href={item.href} className="chk-link-btn">
                          去完成 →
                        </Link>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* 3. 视频课程剧场（集中点播全部 10 课 + 合集） */}
          <section id="video-cinema" className="guide-card">
            <div className="section-head">
              <div>
                <div className="section-kicker">VIDEO ACADEMY</div>
                <h2>视频课程剧场（AI 中文配音 + 字幕）</h2>
              </div>
              <div className="guide-seg inline" role="group" aria-label="切换播放器画幅">
                <button
                  type="button"
                  aria-pressed={orient === 'h'}
                  onClick={() => setOrient('h')}
                >
                  横版 16:9
                </button>
                <button
                  type="button"
                  aria-pressed={orient === 'v'}
                  onClick={() => setOrient('v')}
                >
                  竖版 9:16
                </button>
              </div>
            </div>

            <div className="cinema-layout">
              <div className={`cinema-stage ${orient === 'v' ? 'vertical' : ''}`}>
                <video
                  key={`${activeVideoId}-${orient}`}
                  controls
                  preload="none"
                  playsInline
                  poster={getGuidePosterUrl(activeVideoId, orient)}
                  src={getGuideVideoUrl(activeVideoId, orient)}
                />
                <div className="cinema-caption">
                  <div>
                    <div className="cinema-title">{activeLessonMeta.title}</div>
                    <div className="cinema-sub">{activeLessonMeta.subtitle}</div>
                  </div>
                  <span className="cinema-dur">{activeLessonMeta.duration}</span>
                </div>
              </div>

              <div className="cinema-playlist" role="list" aria-label="课程播放列表">
                <button
                  type="button"
                  className={`pl-item ${activeVideoId === GUIDE_FULL_COURSE.id ? 'active' : ''}`}
                  onClick={() => setActiveVideoId(GUIDE_FULL_COURSE.id)}
                >
                  <span className="pl-no">全集</span>
                  <span className="pl-name">第 1–10 课完整连播</span>
                  <span className="pl-dur">
                    {orient === 'h' ? GUIDE_FULL_COURSE.durationH : GUIDE_FULL_COURSE.durationV}
                  </span>
                </button>
                {GUIDE_LESSONS.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    className={`pl-item ${activeVideoId === l.id ? 'active' : ''}`}
                    onClick={() => setActiveVideoId(l.id)}
                  >
                    <span className="pl-no">{String(l.no).padStart(2, '0')}</span>
                    <span className="pl-name">{l.title}</span>
                    <span className="pl-dur">{orient === 'h' ? l.durationH : l.durationV}</span>
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* 4. 分模块图文 + 视频详解（第 1–10 课） */}
          {GUIDE_LESSONS.map((lesson) => (
            <section key={lesson.id} id={`lesson-${lesson.id}`} className="guide-card lesson-card">
              <div className="section-head">
                <div>
                  <div className="section-kicker">
                    LESSON {String(lesson.no).padStart(2, '0')} · 视频时长{' '}
                    {orient === 'h' ? lesson.durationH : lesson.durationV}
                  </div>
                  <h2>
                    {lesson.no}. {lesson.title}
                  </h2>
                </div>
                {renderCta(lesson.cta, true)}
              </div>

              <p className="lesson-summary">{lesson.summary}</p>

              {/* 章节内嵌视频 */}
              <div className={`lesson-video-box ${orient === 'v' ? 'vertical' : ''}`}>
                <video
                  key={`sec-${lesson.id}-${orient}`}
                  controls
                  preload="none"
                  playsInline
                  poster={getGuidePosterUrl(lesson.id, orient)}
                  src={getGuideVideoUrl(lesson.id, orient)}
                />
              </div>

              {/* 要点拆解 + 界面示意 */}
              <div className={`lesson-body ${lesson.screenshot ? 'with-shot' : ''}`}>
                <ul className="lesson-bullets">
                  {lesson.bullets.map((b, idx) => (
                    <li key={idx}>
                      <strong>{b.lead}：</strong>
                      <span>{b.text}</span>
                    </li>
                  ))}
                </ul>
                {lesson.screenshot && (
                  <figure className="lesson-shot">
                    <img
                      src={getGuideImageUrl(lesson.screenshot.file)}
                      alt={lesson.screenshot.alt}
                      loading="lazy"
                    />
                    <figcaption>{lesson.screenshot.alt}</figcaption>
                  </figure>
                )}
              </div>

              {lesson.tip && <div className="guide-tip">💡 {lesson.tip}</div>}
            </section>
          ))}

          {/* 5. Credits 点数收支总览表 */}
          <section id="credits-table" className="guide-card">
            <div className="section-head">
              <div>
                <div className="section-kicker">CREDITS PRICING</div>
                <h2>⚡ Credits 统一点数收支规则</h2>
              </div>
              <span className="section-sub">永久有效，不重复扣费</span>
            </div>
            <div className="table-wrapper" tabIndex={0} role="region" aria-label="Credits 收支规则表">
              <table>
                <thead>
                  <tr>
                    <th>行为类型</th>
                    <th>Credits 变动</th>
                    <th>规则与说明</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th>新用户注册</th>
                    <td className="c-plus">+{CREDIT_RULES.SIGNUP_BONUS}</td>
                    <td>注册完成自动到账，永久有效</td>
                  </tr>
                  <tr>
                    <th>邀请好友注册成功</th>
                    <td className="c-plus">双方各 +{CREDIT_RULES.INVITE_BONUS}</td>
                    <td>好友通过您的专属邀请链接完成注册</td>
                  </tr>
                  <tr>
                    <th>在线阅读全站报告 / 收藏 / 笔记 / 个人图谱</th>
                    <td className="c-free">免费</td>
                    <td>登录账号即可无限使用</td>
                  </tr>
                  <tr>
                    <th>下载离线 HTML 完整报告</th>
                    <td className="c-minus">-{CREDIT_RULES.REPORT_DOWNLOAD_COST}</td>
                    <td>同一账号首次下载扣费，后续重复下载同一报告永久免费</td>
                  </tr>
                  <tr>
                    <th>解锁某企业全部采购联系人</th>
                    <td className="c-minus">-{CREDIT_RULES.CONTACT_UNLOCK_COST}</td>
                    <td>按企业一次性打包解锁全部决策人，之后永久免费复看</td>
                  </tr>
                  <tr>
                    <th>补充企业采购联系人（审核通过）</th>
                    <td className="c-plus">+{CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD} / 条</td>
                    <td>须为真实企业官方邮箱（自动拦截公共免费邮箱），可无限累计</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 6. 数据来源与安全合规背书 */}
          <section id="trust" className="guide-card">
            <div className="section-head">
              <div>
                <div className="section-kicker">TRUST &amp; DATA COMPLIANCE</div>
                <h2>数据从哪来？你的客情笔记安全吗？</h2>
              </div>
            </div>
            <div className="trust-grid">
              {GUIDE_TRUST_PILLARS.map((p, idx) => (
                <div key={idx} className="trust-item">
                  <div className="trust-icon">{p.icon}</div>
                  <h3>{p.title}</h3>
                  <p>{p.desc}</p>
                </div>
              ))}
            </div>
          </section>

          {/* 7. 常见问题 FAQ（原生 details 折叠面板） */}
          <section id="faq" className="guide-card guide-accordion" aria-labelledby="guide-faq-title">
            <div className="section-head">
              <div>
                <div className="section-kicker">FAQ</div>
                <h2 id="guide-faq-title">常见问题解答</h2>
              </div>
              <button
                type="button"
                className="guide-btn-ghost"
                onClick={() => {
                  setFeedbackMode('feedback');
                  setFeedbackOpen(true);
                }}
              >
                没找到答案？提交问题反馈 →
              </button>
            </div>
            {GUIDE_FAQS.map((item, idx) => (
              <details key={idx}>
                <summary>{item.q}</summary>
                <div className="faq-ans">{item.a}</div>
              </details>
            ))}
          </section>

          {/* 8. 近期更新日志 + 底部行动栏 */}
          <section className="guide-card">
            <div className="section-head">
              <div>
                <div className="section-kicker">RECENT UPDATES</div>
                <h2>平台近期更新</h2>
              </div>
            </div>
            <ul className="changelog">
              {GUIDE_CHANGELOG.map((c, idx) => (
                <li key={idx}>
                  <span className="cl-date">{c.date}</span>
                  <div>
                    <strong>{c.title}</strong>
                    <p>{c.desc}</p>
                  </div>
                </li>
              ))}
            </ul>
            <div className="bottom-cta">
              <div>
                <h3>准备好开始你的海外市场穿透了吗？</h3>
                <p>还想看哪家海外大客户或特定渠道的调研报告？直接提交定向定制需求。</p>
              </div>
              <div className="bottom-cta-btns">
                <Link href="/reports" className="guide-btn-primary">
                  进入报告大厅
                </Link>
                <button
                  type="button"
                  className="guide-btn-ghost"
                  onClick={() => {
                    setFeedbackMode('custom_report');
                    setFeedbackOpen(true);
                  }}
                >
                  定制专项报告
                </button>
              </div>
            </div>
          </section>
        </main>
      </div>

      <Footer />

      <AuthModal
        isOpen={showAuthModal}
        onClose={() => setShowAuthModal(false)}
      />

      <FeedbackModal
        isOpen={feedbackOpen}
        onClose={() => setFeedbackOpen(false)}
        userId={userId}
        userEmail={userEmail}
        onShowAuthModal={() => {
          setFeedbackOpen(false);
          setShowAuthModal(true);
        }}
        mode={feedbackMode}
      />

      <style jsx>{`
        .guide-bg {
          position: fixed;
          inset: 0;
          z-index: -1;
          pointer-events: none;
          background:
            radial-gradient(ellipse 50% 45% at 85% 10%, rgba(255, 100, 30, 0.09), transparent 70%),
            radial-gradient(ellipse 40% 40% at 10% 90%, rgba(255, 138, 80, 0.07), transparent 70%),
            linear-gradient(rgba(26, 22, 19, 0.03) 1px, transparent 1px),
            linear-gradient(90deg, rgba(26, 22, 19, 0.03) 1px, transparent 1px),
            #fbf9f6;
          background-size: auto, auto, 52px 52px, 52px 52px, auto;
        }
        .guide-shell {
          max-width: 1320px;
          margin: 0 auto;
          padding: 104px 28px 80px;
          display: grid;
          grid-template-columns: 244px minmax(0, 1fr);
          gap: 32px;
          align-items: start;
        }
        .guide-sidebar {
          position: sticky;
          top: 92px;
          max-height: calc(100vh - 112px);
          overflow-y: auto;
          background: rgba(255, 255, 255, 0.88);
          backdrop-filter: blur(14px);
          border: 1px solid rgba(26, 22, 19, 0.08);
          border-radius: 18px;
          padding: 18px 14px;
          box-shadow: 0 12px 32px rgba(80, 40, 10, 0.04);
        }
        .guide-side-title {
          font-size: 0.78rem;
          font-weight: 700;
          letter-spacing: 1.5px;
          color: var(--color-muted, #78716c);
          padding: 0 8px 10px;
          margin-bottom: 6px;
          border-bottom: 1px solid rgba(26, 22, 19, 0.07);
        }
        .guide-toc {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .guide-toc a {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 6px 10px;
          border-radius: 9px;
          font-size: 0.86rem;
          color: #57534e;
          text-decoration: none;
          transition: background 0.15s, color 0.15s;
        }
        .guide-toc a:hover,
        .guide-toc a.active {
          background: rgba(255, 100, 30, 0.1);
          color: var(--color-accent, #ff641e);
          font-weight: 600;
        }
        .toc-num {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 0.75rem;
          min-width: 20px;
          opacity: 0.72;
        }
        .toc-divider {
          height: 1px;
          background: rgba(26, 22, 19, 0.07);
          margin: 6px 8px;
        }
        .guide-orient-box {
          margin-top: 12px;
          padding-top: 12px;
          border-top: 1px solid rgba(26, 22, 19, 0.07);
        }
        .guide-orient-label {
          font-size: 0.78rem;
          font-weight: 600;
          color: #57534e;
          margin-bottom: 6px;
        }
        .guide-orient-hint {
          margin: 6px 0 0;
          font-size: 0.72rem;
          color: #8a8178;
          line-height: 1.4;
        }
        .guide-seg {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 4px;
          background: #f3efe9;
          padding: 3px;
          border-radius: 10px;
        }
        .guide-seg.inline {
          width: 196px;
          flex-shrink: 0;
        }
        .guide-seg button {
          border: none;
          background: transparent;
          padding: 6px 8px;
          border-radius: 8px;
          font-size: 0.78rem;
          font-weight: 600;
          color: #57534e;
          cursor: pointer;
          transition: all 0.15s;
        }
        .guide-seg button[aria-pressed='true'] {
          background: var(--color-accent, #ff641e);
          color: #ffffff;
          box-shadow: 0 4px 12px rgba(255, 100, 30, 0.25);
        }

        .guide-main {
          min-width: 0;
          display: flex;
          flex-direction: column;
          gap: 24px;
        }
        .guide-crumb {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 0.84rem;
          color: #8a8178;
        }
        .guide-crumb :global(a) {
          color: #57534e;
          text-decoration: none;
        }
        .guide-crumb :global(a:hover) {
          color: var(--color-accent, #ff641e);
        }

        .guide-hero {
          background: linear-gradient(135deg, #ffffff 0%, #fff7f2 100%);
          border: 1px solid rgba(255, 100, 30, 0.14);
          border-radius: 22px;
          padding: 34px 36px;
          box-shadow: 0 18px 46px rgba(80, 40, 10, 0.05);
        }
        .guide-eyebrow {
          display: inline-block;
          font-size: 0.76rem;
          font-weight: 700;
          letter-spacing: 2px;
          color: var(--color-accent, #ff641e);
        }
        .guide-h1 {
          margin: 8px 0 12px;
          font-size: clamp(2rem, 3.6vw, 2.75rem);
          font-weight: 500;
          line-height: 1.2;
        }
        .guide-lead {
          margin: 0;
          max-width: 740px;
          font-size: 0.98rem;
          color: #57534e;
          line-height: 1.75;
        }
        .guide-hero-actions {
          display: flex;
          flex-wrap: wrap;
          gap: 12px;
          margin-top: 20px;
        }
        .guide-pills {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          margin-top: 18px;
        }
        .pill {
          font-size: 0.8rem;
          font-weight: 500;
          padding: 5px 12px;
          border-radius: 999px;
          background: rgba(26, 22, 19, 0.05);
          color: #57534e;
        }
        .pill.accent {
          background: rgba(255, 100, 30, 0.12);
          color: var(--color-accent, #ff641e);
          font-weight: 600;
        }

        .guide-card {
          background: rgba(255, 255, 255, 0.94);
          border: 1px solid rgba(26, 22, 19, 0.08);
          border-radius: 20px;
          padding: 28px 30px;
          box-shadow: 0 10px 30px rgba(80, 40, 10, 0.035);
          scroll-margin-top: 96px;
        }
        .section-head {
          display: flex;
          align-items: flex-end;
          justify-content: space-between;
          gap: 16px;
          flex-wrap: wrap;
          padding-bottom: 14px;
          margin-bottom: 18px;
          border-bottom: 1px solid rgba(26, 22, 19, 0.07);
        }
        .section-kicker {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 0.74rem;
          font-weight: 700;
          letter-spacing: 1.6px;
          color: var(--color-accent, #ff641e);
        }
        .section-head h2 {
          margin: 4px 0 0;
          font-size: 1.42rem;
          font-weight: 700;
          line-height: 1.3;
        }
        .section-sub {
          font-size: 0.84rem;
          color: #78716c;
        }

        /* 统一按钮样式 */
        :global(.guide-btn-primary) {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          background: var(--color-accent, #ff641e);
          color: #ffffff;
          border: none;
          padding: 10px 20px;
          border-radius: 10px;
          font-size: 0.9rem;
          font-weight: 600;
          text-decoration: none;
          cursor: pointer;
          transition: transform 0.15s, box-shadow 0.15s;
          box-shadow: 0 8px 20px rgba(255, 100, 30, 0.24);
        }
        :global(.guide-btn-primary:hover) {
          transform: translateY(-1px);
          box-shadow: 0 10px 24px rgba(255, 100, 30, 0.34);
        }
        :global(.guide-btn-ghost) {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          background: #ffffff;
          color: #1a1613;
          border: 1px solid rgba(26, 22, 19, 0.14);
          padding: 9px 16px;
          border-radius: 10px;
          font-size: 0.86rem;
          font-weight: 600;
          text-decoration: none;
          cursor: pointer;
          transition: border-color 0.15s, color 0.15s, background 0.15s;
        }
        :global(.guide-btn-ghost:hover) {
          border-color: var(--color-accent, #ff641e);
          color: var(--color-accent, #ff641e);
          background: #fff9f5;
        }

        /* 工作流卡片 */
        .wf-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 16px;
        }
        .wf-item {
          background: #fcfaf7;
          border: 1px solid rgba(26, 22, 19, 0.08);
          border-radius: 16px;
          padding: 18px;
          display: flex;
          flex-direction: column;
        }
        .wf-top {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 8px;
          margin-bottom: 10px;
        }
        .wf-badge {
          font-size: 0.72rem;
          font-weight: 700;
          color: var(--color-accent, #ff641e);
          background: rgba(255, 100, 30, 0.1);
          padding: 3px 9px;
          border-radius: 999px;
        }
        .wf-time {
          font-size: 0.75rem;
          color: #8a8178;
        }
        .wf-item h3 {
          margin: 0;
          font-size: 1.04rem;
          font-weight: 700;
        }
        .wf-aud {
          font-size: 0.78rem;
          color: #78716c;
          margin: 4px 0 12px;
        }
        .wf-steps {
          margin: 0 0 16px;
          padding-left: 18px;
          display: flex;
          flex-direction: column;
          gap: 6px;
          font-size: 0.86rem;
          flex: 1;
        }
        .wf-steps a {
          color: #44403c;
          text-decoration: none;
        }
        .wf-steps a:hover {
          color: var(--color-accent, #ff641e);
          text-decoration: underline;
        }
        .wf-foot :global(a),
        .wf-foot :global(button) {
          width: 100%;
        }

        /* 上手清单 */
        .chk-progress {
          font-size: 0.88rem;
          color: #57534e;
        }
        .chk-progress b {
          color: var(--color-accent, #ff641e);
          font-size: 1.05rem;
        }
        .chk-bar {
          height: 6px;
          border-radius: 999px;
          background: #efeae2;
          overflow: hidden;
          margin-bottom: 16px;
        }
        .chk-bar-fill {
          height: 100%;
          background: var(--color-accent, #ff641e);
          transition: width 0.25s ease;
        }
        .chk-list {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .chk-list li {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 14px;
          padding: 12px 14px;
          border: 1px solid rgba(26, 22, 19, 0.08);
          border-radius: 12px;
          background: #ffffff;
          transition: background 0.15s;
        }
        .chk-list li.done {
          background: #fafaf8;
          opacity: 0.78;
        }
        .chk-label {
          display: flex;
          align-items: flex-start;
          gap: 12px;
          cursor: pointer;
          flex: 1;
        }
        .chk-label input {
          margin-top: 4px;
          width: 17px;
          height: 17px;
          accent-color: var(--color-accent, #ff641e);
          cursor: pointer;
          flex-shrink: 0;
        }
        .chk-body {
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .chk-title {
          font-size: 0.92rem;
          font-weight: 600;
          color: #1a1613;
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px;
        }
        .chk-list li.done .chk-title {
          text-decoration: line-through;
          color: #78716c;
        }
        .chk-badge {
          font-size: 0.72rem;
          font-weight: 700;
          padding: 2px 8px;
          border-radius: 999px;
          background: rgba(255, 100, 30, 0.1);
          color: var(--color-accent, #ff641e);
          text-decoration: none;
        }
        .chk-desc {
          font-size: 0.82rem;
          color: #78716c;
        }
        .chk-link-btn,
        :global(a.chk-link-btn) {
          white-space: nowrap;
          font-size: 0.82rem;
          font-weight: 600;
          color: var(--color-accent, #ff641e);
          background: rgba(255, 100, 30, 0.08);
          border: none;
          border-radius: 8px;
          padding: 6px 12px;
          text-decoration: none;
          cursor: pointer;
          display: inline-block;
        }
        .chk-done-tag {
          font-size: 0.8rem;
          font-weight: 600;
          color: #16a34a;
          white-space: nowrap;
        }

        /* 视频剧场 */
        .cinema-layout {
          display: grid;
          grid-template-columns: minmax(0, 1fr) 290px;
          gap: 18px;
          align-items: start;
        }
        .cinema-stage {
          background: #171412;
          border-radius: 16px;
          overflow: hidden;
          color: #ffffff;
        }
        .cinema-stage video {
          width: 100%;
          display: block;
          aspect-ratio: 16 / 9;
          background: #000000;
        }
        .cinema-stage.vertical {
          display: flex;
          flex-direction: column;
          align-items: center;
          padding-top: 16px;
        }
        .cinema-stage.vertical video {
          width: 100%;
          max-width: 310px;
          aspect-ratio: 9 / 16;
          border-radius: 12px;
        }
        .cinema-caption {
          width: 100%;
          box-sizing: border-box;
          padding: 14px 18px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
        }
        .cinema-title {
          font-size: 0.96rem;
          font-weight: 700;
        }
        .cinema-sub {
          font-size: 0.8rem;
          color: rgba(255, 255, 255, 0.7);
          margin-top: 2px;
        }
        .cinema-dur {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 0.8rem;
          padding: 3px 9px;
          border-radius: 999px;
          background: rgba(255, 100, 30, 0.22);
          color: #ff9a6a;
          flex-shrink: 0;
        }
        .cinema-playlist {
          display: flex;
          flex-direction: column;
          gap: 6px;
          max-height: 460px;
          overflow-y: auto;
        }
        .pl-item {
          display: flex;
          align-items: center;
          gap: 10px;
          width: 100%;
          text-align: left;
          padding: 10px 12px;
          border-radius: 11px;
          border: 1px solid rgba(26, 22, 19, 0.08);
          background: #ffffff;
          cursor: pointer;
          transition: all 0.15s;
        }
        .pl-item:hover {
          border-color: rgba(255, 100, 30, 0.4);
          background: #fff9f5;
        }
        .pl-item.active {
          border-color: var(--color-accent, #ff641e);
          background: rgba(255, 100, 30, 0.09);
        }
        .pl-no {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 0.74rem;
          font-weight: 700;
          color: var(--color-accent, #ff641e);
          min-width: 28px;
        }
        .pl-name {
          font-size: 0.85rem;
          font-weight: 600;
          color: #1a1613;
          flex: 1;
        }
        .pl-dur {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 0.75rem;
          color: #8a8178;
        }

        /* 分课详解 */
        .lesson-summary {
          margin: 0 0 16px;
          font-size: 0.94rem;
          color: #57534e;
          line-height: 1.75;
        }
        .lesson-video-box {
          background: #f6f2ec;
          border: 1px solid rgba(26, 22, 19, 0.08);
          border-radius: 14px;
          padding: 12px;
          margin-bottom: 18px;
          display: flex;
          justify-content: center;
        }
        .lesson-video-box video {
          width: 100%;
          max-height: 500px;
          border-radius: 10px;
          background: #171412;
        }
        .lesson-video-box.vertical video {
          max-width: 310px;
          max-height: 560px;
        }
        .lesson-body {
          display: grid;
          grid-template-columns: 1fr;
          gap: 18px;
          align-items: start;
        }
        .lesson-body.with-shot {
          grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
        }
        .lesson-bullets {
          margin: 0;
          padding-left: 18px;
          display: flex;
          flex-direction: column;
          gap: 10px;
          font-size: 0.9rem;
          color: #44403c;
          line-height: 1.7;
        }
        .lesson-bullets strong {
          color: #1a1613;
        }
        .lesson-shot {
          margin: 0;
        }
        .lesson-shot img {
          width: 100%;
          border-radius: 12px;
          border: 1px solid rgba(26, 22, 19, 0.1);
          box-shadow: 0 8px 24px rgba(80, 40, 10, 0.08);
          display: block;
        }
        .lesson-shot figcaption {
          margin-top: 6px;
          font-size: 0.76rem;
          color: #8a8178;
          text-align: center;
        }
        .guide-tip {
          margin-top: 14px;
          padding: 11px 15px;
          border-radius: 10px;
          background: #fff9f5;
          border-left: 3px solid var(--color-accent, #ff641e);
          font-size: 0.84rem;
          color: #57534e;
        }

        /* 响应式表格 */
        .table-wrapper {
          overflow: auto;
          max-inline-size: 100%;
          border: 1px solid rgba(26, 22, 19, 0.09);
          border-radius: 12px;
        }
        table {
          width: 100%;
          border-collapse: separate;
          border-spacing: 0;
          font-size: 0.88rem;
        }
        thead th {
          background: #faf6f1;
          text-align: left;
          padding: 11px 14px;
          font-weight: 700;
          border-bottom: 1px solid rgba(26, 22, 19, 0.08);
        }
        tbody th,
        tbody td {
          padding: 11px 14px;
          border-bottom: 1px solid rgba(26, 22, 19, 0.07);
          text-align: left;
          color: #57534e;
        }
        tbody th {
          color: #1a1613;
          font-weight: 600;
        }
        tbody tr:last-child th,
        tbody tr:last-child td {
          border-bottom: none;
        }
        .c-plus {
          color: var(--color-accent, #ff641e);
          font-weight: 800;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          white-space: nowrap;
        }
        .c-free {
          color: #16a34a;
          font-weight: 800;
          white-space: nowrap;
        }
        .c-minus {
          color: #1a1613;
          font-weight: 800;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          white-space: nowrap;
        }

        /* 信任背书 */
        .trust-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 14px;
        }
        .trust-item {
          padding: 18px;
          border-radius: 14px;
          background: #fcfaf7;
          border: 1px solid rgba(26, 22, 19, 0.07);
        }
        .trust-icon {
          font-size: 1.4rem;
          margin-bottom: 6px;
        }
        .trust-item h3 {
          margin: 0 0 6px;
          font-size: 0.96rem;
          font-weight: 700;
        }
        .trust-item p {
          margin: 0;
          font-size: 0.84rem;
          color: #57534e;
          line-height: 1.65;
        }

        /* 原生 details FAQ */
        .guide-accordion details {
          border: 1px solid rgba(26, 22, 19, 0.08);
          border-radius: 12px;
          margin-bottom: 10px;
          background: #ffffff;
        }
        .guide-accordion summary {
          list-style: none;
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 14px 16px;
          font-size: 0.94rem;
          font-weight: 600;
          cursor: pointer;
        }
        .guide-accordion summary::-webkit-details-marker {
          display: none;
        }
        .guide-accordion summary::before {
          content: '▸';
          color: var(--color-accent, #ff641e);
          font-size: 0.9rem;
          transition: transform 0.2s;
        }
        .guide-accordion details[open] > summary::before {
          transform: rotate(90deg);
        }
        .faq-ans {
          padding: 0 16px 14px 34px;
          font-size: 0.88rem;
          color: #57534e;
          line-height: 1.7;
        }

        /* 更新日志 + 底部 CTA */
        .changelog {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .changelog li {
          display: flex;
          gap: 14px;
          align-items: baseline;
          font-size: 0.88rem;
        }
        .cl-date {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 0.78rem;
          font-weight: 700;
          color: var(--color-accent, #ff641e);
          background: rgba(255, 100, 30, 0.1);
          padding: 2px 9px;
          border-radius: 6px;
          flex-shrink: 0;
        }
        .changelog p {
          margin: 3px 0 0;
          color: #57534e;
          font-size: 0.84rem;
        }
        .bottom-cta {
          margin-top: 22px;
          padding: 22px 24px;
          border-radius: 16px;
          background: linear-gradient(135deg, #fff6f0 0%, #ffffff 100%);
          border: 1px solid rgba(255, 100, 30, 0.2);
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          flex-wrap: wrap;
        }
        .bottom-cta h3 {
          margin: 0 0 4px;
          font-size: 1.08rem;
        }
        .bottom-cta p {
          margin: 0;
          font-size: 0.86rem;
          color: #57534e;
        }
        .bottom-cta-btns {
          display: flex;
          gap: 10px;
          flex-wrap: wrap;
        }

        @media (max-width: 1024px) {
          .guide-shell {
            grid-template-columns: 1fr;
            padding: 88px 16px 56px;
          }
          .guide-sidebar {
            position: static;
            max-height: none;
          }
          .guide-toc {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
          .toc-divider {
            display: none;
          }
          .wf-grid,
          .cinema-layout,
          .lesson-body.with-shot,
          .trust-grid {
            grid-template-columns: 1fr;
          }
          .guide-hero,
          .guide-card {
            padding: 22px 18px;
          }
        }
      `}</style>
    </div>
  );
}

export const getServerSideProps: GetServerSideProps<GuidePageProps> = async (context) => {
  const defaultProps: GuidePageProps = {
    userId: null,
    userRole: 'guest',
    credits: 0,
    downloadQuota: 0,
    memberType: 'free',
    nickname: '',
    userEmail: '',
  };

  // 游客免查库：仅当存在登录态 cookie 时再向数据库拉取实时余额与昵称
  let hasSession = false;
  try {
    hasSession = Boolean(getSession(context.req as any));
  } catch {
    hasSession = false;
  }

  if (!hasSession) {
    return { props: defaultProps };
  }

  let dbClient;
  try {
    dbClient = await pool.connect();
    const auth = await resolveSsrAuth(context, dbClient);
    return {
      props: {
        userId: auth.userId,
        userRole: auth.userRole,
        credits: auth.credits,
        downloadQuota: auth.downloadQuota,
        memberType: auth.memberType,
        nickname: auth.nickname,
        userEmail: auth.email,
      },
    };
  } catch (err) {
    console.warn('[GuideSSR] 解析用户态失败，降级为游客展示:', err);
    return { props: defaultProps };
  } finally {
    if (dbClient) dbClient.release();
  }
};
