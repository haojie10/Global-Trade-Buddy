import React, { useState } from 'react';
import { GetServerSideProps } from 'next';
import Head from 'next/head';
import dynamic from 'next/dynamic';
import pool from '../../lib/db';
import { getSession } from '../../lib/auth';
import { resolveSsrAuth } from '../../lib/ssr-auth';
import { getHomeStats } from '../../lib/home-stats-cache';
import { queryReportsPage, REPORTS_DEFAULT_PAGE_SIZE } from '../../lib/reports-query';
import ReportList, { PlatformReport } from '../../components/ReportList';
import Navbar from '../../components/Navbar';

const AuthModal = dynamic(() => import('../../components/AuthModal'), { ssr: false });
const FeedbackModal = dynamic(() => import('../../components/FeedbackModal'), { ssr: false });

interface ReportsPageProps {
  reports: PlatformReport[];
  totalCount: number;
  userId: string | null;
  userRole: string;
  quota: number;
  nickname: string;
}

export default function ReportsPage({
  reports: initialReports,
  totalCount: initialTotalCount,
  userId,
  userRole,
  quota: initialQuota,
  nickname,
}: ReportsPageProps) {
  const [reports, setReports] = useState(initialReports);
  const [totalCount, setTotalCount] = useState(initialTotalCount);
  const [quota, setQuota] = useState(initialQuota);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showCustomModal, setShowCustomModal] = useState(false);

  return (
    <div style={{
      background: 'transparent',
      color: 'var(--color-text)',
      minHeight: '100vh',
      position: 'relative'
    }}>
      <Head>
        <title>出海商业研报大厅 | Market Graphic (外贸智友)</title>
        <meta name="description" content="Market Graphic（外贸智友）出海商业研报大厅 — 覆盖欧洲、北美、亚太等全球主要市场的深度品类准入分析研报与买家 360° 供应链穿透洞察，助力外贸制造企业精准出海。" />
        <meta name="keywords" content="出海调研报告, 品类分析, 买家洞察, 供应链穿透, 全球市场研报, 外贸报告, 跨境电商调研, 外贸智友, Market Graphic" />
        <meta name="author" content="外贸智友 Market Graphic" />
        <meta name="robots" content="index, follow" />
        <link rel="canonical" href="https://marketgraphic.cn/reports" />
        {/* Open Graph */}
        <meta property="og:type" content="website" />
        <meta property="og:title" content="出海商业研报大厅 | Market Graphic (外贸智友)" />
        <meta property="og:description" content="覆盖全球主要市场的深度品类准入分析研报与买家 360° 供应链穿透洞察，助力外贸企业精准出海。" />
        <meta property="og:image" content="https://marketgraphic.cn/images/discover_focus_panorama.jpg" />
        <meta property="og:url" content="https://marketgraphic.cn/reports" />
        <meta property="og:site_name" content="Market Graphic (外贸智友)" />
        {/* Twitter Card */}
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content="出海商业研报大厅 | Market Graphic (外贸智友)" />
        <meta name="twitter:description" content="覆盖全球主要市场的深度品类准入分析研报与买家洞察。" />
        <meta name="twitter:image" content="https://marketgraphic.cn/images/discover_focus_panorama.jpg" />

        {/* 结构化数据 */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'BreadcrumbList',
              itemListElement: [
                {
                  '@type': 'ListItem',
                  position: 1,
                  name: '首页',
                  item: 'https://marketgraphic.cn'
                },
                {
                  '@type': 'ListItem',
                  position: 2,
                  name: '出海研报大厅',
                  item: 'https://marketgraphic.cn/reports'
                }
              ]
            })
          }}
        />
      </Head>
      {/* 全局背景流光光源 */}
      <div className="ambient-glow-container">
        <div className="ambient-light ambient-light-1" />
      </div>

      <Navbar
        userId={userId}
        userRole={userRole}
        quota={quota}
        nickname={nickname}
        onShowAuthModal={() => setShowAuthModal(true)}
      />

      <div className="responsive-page-container">
        {/* 页面标题 */}
        <div style={{ marginBottom: '48px' }}>
          <span style={{
            color: 'var(--color-accent)',
            fontSize: '0.85rem',
            letterSpacing: '2px',
            textTransform: 'uppercase',
            fontWeight: 600
          }}>
            Report Library
          </span>
          <h1 className="font-editorial" style={{
            fontSize: '2.8rem',
            margin: '8px 0 0 0',
            fontWeight: 400,
            color: 'var(--color-text)'
          }}>
            报告大厅
          </h1>
          <p style={{
            color: 'var(--color-muted)',
            fontSize: '1rem',
            fontWeight: 300,
            marginTop: '8px'
          }}>
            深度行业洞察，覆盖全球主要市场与渠道的品类准入分析报告。
          </p>
        </div>

        {/* 报告列表（服务端分页：20篇/页） */}
        <ReportList
          reports={reports}
          userId={userId || ''}
          userRole={userRole}
          quota={quota}
          serverMode
          totalCount={totalCount}
          onServerReplace={(nextReports, nextTotal) => {
            setReports(nextReports);
            setTotalCount(nextTotal);
          }}
          onServerAppend={(moreReports, nextTotal) => {
            setReports(prev => {
              const seen = new Set(prev.map(r => r.id));
              const deduped = moreReports.filter(r => !seen.has(r.id));
              return [...prev, ...deduped];
            });
            setTotalCount(nextTotal);
          }}
          onUnlockSuccess={(newQuota, unlockedReportId) => {
            setQuota(newQuota);
            setReports(prev => prev.map(r => r.id === unlockedReportId ? { ...r, isUnlocked: true } : r));
          }}
          onDeleteReport={(reportId) => {
            setReports(prev => prev.filter(r => r.id !== reportId));
            setTotalCount(prev => Math.max(0, prev - 1));
          }}
          onFavoriteToggle={(reportId, isFavorited) => {
            setReports(prev => prev.map(r => r.id === reportId ? { ...r, isFavorited } : r));
          }}
          onRequestCustomReport={() => setShowCustomModal(true)}
        />
      </div>

      {showAuthModal && (
        <AuthModal
          isOpen={showAuthModal}
          onClose={() => setShowAuthModal(false)}
        />
      )}

      {showCustomModal && (
        <FeedbackModal
          isOpen={showCustomModal}
          onClose={() => setShowCustomModal(false)}
          userId={userId}
          onShowAuthModal={() => {
            setShowCustomModal(false);
            setShowAuthModal(true);
          }}
          mode="custom_report"
        />
      )}
    </div>
  );
}

export const getServerSideProps: GetServerSideProps = async (context) => {
  let dbClient: any = null;

  try {
    const hasSession = Boolean(getSession(context.req as any));
    const statsPromise = getHomeStats(pool);

    dbClient = await pool.connect();
    const auth = hasSession ? await resolveSsrAuth(context, dbClient) : null;
    const userId = auth?.userId || null;
    const userRole = auth?.userRole || 'guest';
    const quota = auth?.freeQuota || 0;
    const nickname = auth?.nickname || '';

    const stats = await statsPromise;
    const pageResult = await queryReportsPage(dbClient, {
      page: 1,
      pageSize: REPORTS_DEFAULT_PAGE_SIZE,
      userId,
      userRole,
      cachedTotal: typeof stats?.reports === 'number' ? stats.reports : null,
    });

    if (userId || hasSession) {
      context.res.setHeader('Cache-Control', 'private, no-cache, no-store');
    } else {
      context.res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
    }
    context.res.setHeader('Vary', 'Cookie');

    return {
      props: {
        reports: pageResult.reports,
        totalCount: pageResult.total,
        userId,
        userRole,
        quota,
        nickname,
      }
    };
  } catch (err) {
    console.error('报告大厅 SSR 错误:', err);
    return {
      props: { reports: [], totalCount: 0, userId: null, userRole: 'guest', quota: 0, nickname: '' }
    };
  } finally {
    if (dbClient) dbClient.release();
  }
};
