import React, { useState } from 'react';
import Link from 'next/link';
import { STANDARD_CATEGORIES } from '../lib/category-mapper';
import { isNodeInRegion } from '../lib/region-country-mapper';
import {
  decodeHtmlEntities,
  parseSearchIntent,
  scoreLocalReportMatch,
} from '../lib/report-search-intent';

export interface PlatformReport {
  id: string;
  title: string;
  category: string;
  market_region: string;
  summary: string;
  industries?: string;
  isUnlocked: boolean;
  isFavorited?: boolean;
}

export const FIXED_REGIONS = ['All', '欧洲', '北美洲', '亚洲', '东南亚', '中东', '南美洲', '大洋洲', '非洲'];

export function filterReports(
  reports: PlatformReport[],
  searchQuery: string,
  category: string,
  region: string,
  industry: string = 'All'
): PlatformReport[] {
  const intent = parseSearchIntent(searchQuery, category);
  const hasSearch = intent.tokens.length > 0;

  const scored: Array<{ report: PlatformReport; score: number }> = [];
  for (const r of reports) {
    const matchCat = category === 'All' || r.category === category;
    if (!matchCat) continue;

    // 市场大区智能筛选：仅依据 market_region 与标题，不再匹配摘要噪音
    const matchRegion =
      region === 'All' ||
      isNodeInRegion(r.market_region, region) ||
      (region === '欧洲' && (r.title.includes('欧洲') || r.title.includes('欧盟'))) ||
      (region === '北美洲' && (r.title.includes('北美') || r.title.includes('美国')));
    if (!matchRegion) continue;

    // 相关行业筛选：仅依据结构化行业标签与标题，不再匹配摘要噪音
    const reportIndustries = r.industries
      ? r.industries.split(',').map(s => s.trim()).filter(Boolean)
      : [];
    const matchIndustry =
      industry === 'All' ||
      reportIndustries.includes(industry) ||
      (r.industries && r.industries.includes(industry)) ||
      r.title.includes(industry);
    if (!matchIndustry) continue;

    if (!hasSearch) {
      scored.push({ report: r, score: 1 });
      continue;
    }

    const score = scoreLocalReportMatch(r, intent);
    if (score > 0) {
      scored.push({ report: r, score });
    }
  }

  if (hasSearch) {
    scored.sort((a, b) => b.score - a.score);
  }
  return scored.map(item => item.report);
}

interface ReportListProps {
  reports: PlatformReport[];
  userId: string;
  userRole: string;
  quota: number;
  onUnlockSuccess: (newQuota: number, unlockedReportId: string) => void;
  onDeleteReport?: (reportId: string) => void;
  onFavoriteToggle?: (reportId: string, isFavorited: boolean) => void;
  /** 启用服务端分页/筛选模式（用于万级报告大厅）；未传时保持原有前端本地筛选行为（如个人图谱） */
  serverMode?: boolean;
  totalCount?: number;
  onServerReplace?: (reports: PlatformReport[], total: number) => void;
  onServerAppend?: (reports: PlatformReport[], total: number) => void;
  /** 空状态点击「申请定制报告」回调 */
  onRequestCustomReport?: (keyword: string) => void;
}

export default function ReportList({
  reports,
  userId,
  userRole,
  quota,
  onUnlockSuccess,
  onDeleteReport,
  onFavoriteToggle,
  serverMode = false,
  totalCount,
  onServerReplace,
  onServerAppend,
  onRequestCustomReport,
}: ReportListProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedRegion, setSelectedRegion] = useState('All');
  const [selectedIndustry, setSelectedIndustry] = useState('All');
  const INITIAL_COUNT = 20;
  const STEP_COUNT = 12;
  const [visibleCount, setVisibleCount] = useState(INITIAL_COUNT);
  const [serverPage, setServerPage] = useState(1);
  const [isLoadingFilter, setIsLoadingFilter] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState('');
  const observerRef = React.useRef<HTMLDivElement | null>(null);
  const isFirstFilterRunRef = React.useRef(true);
  const requestSeqRef = React.useRef(0);
  const abortRef = React.useRef<AbortController | null>(null);
  const onServerReplaceRef = React.useRef(onServerReplace);
  const onServerAppendRef = React.useRef(onServerAppend);
  onServerReplaceRef.current = onServerReplace;
  onServerAppendRef.current = onServerAppend;

  const filtered = serverMode
    ? reports
    : filterReports(reports, searchQuery, selectedCategory, selectedRegion, selectedIndustry);

  const effectiveTotal = serverMode ? (totalCount ?? reports.length) : filtered.length;
  const hasMore = serverMode
    ? reports.length < effectiveTotal
    : visibleCount < filtered.length;

  const buildApiUrl = React.useCallback(
    (page: number) => {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('pageSize', String(INITIAL_COUNT));
      if (searchQuery.trim()) params.set('q', searchQuery.trim());
      if (selectedCategory !== 'All') params.set('category', selectedCategory);
      if (selectedRegion !== 'All') params.set('region', selectedRegion);
      if (selectedIndustry !== 'All') params.set('industry', selectedIndustry);
      return `/api/reports/list?${params.toString()}`;
    },
    [searchQuery, selectedCategory, selectedRegion, selectedIndustry]
  );

  // 本地模式：筛选条件变化时复位显示数量
  React.useEffect(() => {
    if (!serverMode) {
      setVisibleCount(INITIAL_COUNT);
    }
  }, [serverMode, searchQuery, selectedCategory, selectedRegion, selectedIndustry]);

  // 服务端模式：筛选或搜索变更时请求第 1 页（搜索框防抖 300ms，跳过首次挂载复用 SSR 首屏）
  const prevSearchRef = React.useRef(searchQuery);
  React.useEffect(() => {
    if (!serverMode) return;
    if (isFirstFilterRunRef.current) {
      isFirstFilterRunRef.current = false;
      prevSearchRef.current = searchQuery;
      return;
    }

    const searchChanged = prevSearchRef.current !== searchQuery;
    prevSearchRef.current = searchQuery;
    const delay = searchChanged ? 300 : 0;

    const timer = setTimeout(async () => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++requestSeqRef.current;

      setIsLoadingFilter(true);
      setLoadError('');
      try {
        const res = await fetch(buildApiUrl(1), { signal: controller.signal });
        if (!res.ok) throw new Error('加载报告列表失败');
        const data = await res.json();
        if (seq !== requestSeqRef.current) return;
        setServerPage(1);
        onServerReplaceRef.current?.(data.reports || [], Number(data.total || 0));
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        if (seq === requestSeqRef.current) {
          setLoadError('加载失败，请稍后重试');
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setIsLoadingFilter(false);
        }
      }
    }, delay);

    return () => clearTimeout(timer);
  }, [serverMode, searchQuery, selectedCategory, selectedRegion, selectedIndustry, buildApiUrl]);

  const loadNextServerPage = React.useCallback(async () => {
    if (!serverMode || isLoadingFilter || isLoadingMore || !hasMore) return;
    const nextPage = serverPage + 1;
    const seq = requestSeqRef.current;
    setIsLoadingMore(true);
    setLoadError('');
    try {
      const res = await fetch(buildApiUrl(nextPage));
      if (!res.ok) throw new Error('加载更多报告失败');
      const data = await res.json();
      if (seq !== requestSeqRef.current) return;
      setServerPage(nextPage);
      onServerAppendRef.current?.(data.reports || [], Number(data.total || 0));
    } catch {
      if (seq === requestSeqRef.current) {
        setLoadError('加载更多失败，请重试');
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setIsLoadingMore(false);
      }
    }
  }, [serverMode, isLoadingFilter, isLoadingMore, hasMore, serverPage, buildApiUrl]);

  // 触底无限加载：当哨兵进入视口时加载下一页
  React.useEffect(() => {
    if (!hasMore || isLoadingFilter || isLoadingMore) return;

    const target = observerRef.current;
    if (!target) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          if (serverMode) {
            loadNextServerPage();
          } else {
            setVisibleCount(prev => Math.min(prev + STEP_COUNT, filtered.length));
          }
        }
      },
      { rootMargin: '300px 0px' }
    );

    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, isLoadingFilter, isLoadingMore, serverMode, loadNextServerPage, filtered.length]);

  const displayedReports = serverMode ? reports : filtered.slice(0, visibleCount);
  
  // 搜索日志追踪（防抖，用户停止输入 1 秒后且 query 不为空时上报）
  React.useEffect(() => {
    if (!searchQuery.trim() || isLoadingFilter) return;

    const timer = setTimeout(() => {
      fetch('/api/track/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: searchQuery,
          results_count: effectiveTotal
        })
      }).catch(err => console.error('Error tracking search:', err));
    }, 1000);

    return () => clearTimeout(timer);
  }, [searchQuery, effectiveTotal, isLoadingFilter]);
  
  // 固定市场大区选项，不包含具体国家
  const regions = FIXED_REGIONS;

  const handleUnlock = async (e: React.MouseEvent, reportId: string) => {
    e.preventDefault();
    if (!userId) {
      alert('请先登录后再解锁！');
      return;
    }
    try {
      const res = await fetch('/api/user/unlock-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, reportId }),
      });
      const data = await res.json();
      if (data.success) {
        alert('解锁成功！');
        onUnlockSuccess(quota - 1, reportId);
      } else {
        alert(data.error || '解锁失败，请充值额度');
      }
    } catch (err) {
      alert('连接支付网关失败');
    }
  };

  const handleDelete = async (e: React.MouseEvent, reportId: string, reportTitle: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (!window.confirm(`确定要彻底删除报告《${reportTitle}》吗？\n删除后所有用户的解锁记录和该报告的图谱拓扑关系将自动被一并清理，此操作不可撤销。`)) {
      return;
    }
    try {
      const res = await fetch('/api/admin/reports/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportId }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        alert('报告删除成功！');
        if (onDeleteReport) {
          onDeleteReport(reportId);
        }
      } else {
        alert(data.error || '删除失败，请重试');
      }
    } catch (err) {
      alert('连接删除服务失败');
    }
  };

  const handleToggleFavorite = async (e: React.MouseEvent, reportId: string, currentFav: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    if (!userId) {
      alert('请先登录后收藏报告');
      return;
    }
    try {
      const res = await fetch('/api/user/favorite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportId }),
      });
      const data = await res.json();
      if (res.ok && (data.status === 'added' || data.status === 'removed')) {
        const isNowFav = data.status === 'added';
        if (onFavoriteToggle) {
          onFavoriteToggle(reportId, isNowFav);
        }
      } else {
        alert(data.error || '收藏操作失败');
      }
    } catch (err) {
      alert('连接收藏服务失败');
    }
  };

  const inputStyle = {
    background: 'rgba(255, 255, 255, 0.65)',
    border: '1px solid rgba(18, 18, 18, 0.08)',
    borderRadius: 'var(--border-radius)',
    padding: '12px 16px',
    fontSize: '0.85rem',
    color: 'var(--color-text)',
    outline: 'none',
    transition: 'box-shadow 0.3s ease',
  };

  return (
    <div>
      {/* 筛选栏 */}
      <div style={{
        display: 'flex',
        gap: '16px',
        marginBottom: '40px',
        alignItems: 'center',
        flexWrap: 'wrap',
        background: 'rgba(255, 255, 255, 0.45)',
        backdropFilter: 'blur(15px)',
        WebkitBackdropFilter: 'blur(15px)',
        border: '1px solid rgba(18, 18, 18, 0.05)',
        padding: '16px 24px',
        borderRadius: 'var(--border-radius)',
        boxShadow: '0 10px 40px rgba(0, 0, 0, 0.01)'
      }}>
        <input
          type="text"
          placeholder="搜索公司名、产品品类（如 Walmart、台灯、美国 台灯）..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          style={{ ...inputStyle, flex: 1, minWidth: '240px' }}
        />
        
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <span style={{ fontSize: '0.85rem', color: 'var(--color-muted)', fontWeight: 500 }}>报告类别</span>
          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            style={{ ...inputStyle, padding: '8px 12px', cursor: 'pointer' }}
          >
            <option value="All">全部类别</option>
            <option value="customer">客户洞察</option>
            <option value="product">品类分析</option>
          </select>
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <span style={{ fontSize: '0.85rem', color: 'var(--color-muted)', fontWeight: 500 }}>市场区域</span>
          <select
            value={selectedRegion}
            onChange={(e) => setSelectedRegion(e.target.value)}
            style={{ ...inputStyle, padding: '8px 12px', cursor: 'pointer' }}
          >
            {regions.map(r => (
              <option key={r} value={r}>
                {r === 'All' ? '全部市场区域' : r}
              </option>
            ))}
          </select>
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <span style={{ fontSize: '0.85rem', color: 'var(--color-muted)', fontWeight: 500 }}>相关行业</span>
          <select
            value={selectedIndustry}
            onChange={(e) => setSelectedIndustry(e.target.value)}
            style={{ ...inputStyle, padding: '8px 12px', cursor: 'pointer' }}
          >
            <option value="All">全部行业</option>
            {STANDARD_CATEGORIES.map(ind => (
              <option key={ind} value={ind}>
                {ind}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 列表网格 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '24px', opacity: isLoadingFilter ? 0.55 : 1, transition: 'opacity 0.2s ease' }}>
        {displayedReports.length > 0 ? (
          displayedReports.map((report) => (
            <Link 
              href={`/reports/${report.id}`} 
              key={report.id}
              prefetch={false}
              style={{ textDecoration: 'none' }}
            >
              <div 
                className="report-card"
                style={{
                  border: '1px solid rgba(18, 18, 18, 0.05)',
                  borderRadius: 'var(--border-radius)',
                  padding: '28px',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  height: '260px',
                  boxShadow: '0 6px 20px rgba(0, 0, 0, 0.01)'
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <span style={{
                        fontSize: '0.75rem',
                        fontWeight: 'var(--btn-font-weight)',
                        letterSpacing: 'var(--btn-letter-spacing)',
                        color: report.category === 'customer' ? 'var(--color-accent)' : 'var(--color-muted)',
                        background: report.category === 'customer' ? 'rgba(255, 100, 30, 0.05)' : 'rgba(122, 117, 111, 0.08)',
                        padding: '5px 12px',
                        borderRadius: 'var(--border-radius)'
                      }}>
                        {report.category === 'customer' ? '客户洞察' : '品类分析'}
                      </span>
                      {report.industries && (
                        <span style={{
                          fontSize: '0.72rem',
                          color: '#2e5bff',
                          background: 'rgba(46, 91, 255, 0.05)',
                          border: '1px solid rgba(46, 91, 255, 0.12)',
                          padding: '4px 8px',
                          borderRadius: 'var(--border-radius)'
                        }}>
                          {report.industries.split(',')[0].trim()}
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      {/* 收藏按钮（星星样式） */}
                      <button
                        onClick={(e) => handleToggleFavorite(e, report.id, !!report.isFavorited)}
                        title={report.isFavorited ? '取消收藏' : '收藏报告'}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: '4px',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: report.isFavorited ? '#eab308' : 'rgba(18, 18, 18, 0.3)',
                          borderRadius: '4px',
                          transition: 'all 0.2s',
                          outline: 'none'
                        }}
                        onMouseOver={(e) => {
                          if (!report.isFavorited) {
                            e.currentTarget.style.color = '#eab308';
                          }
                        }}
                        onMouseOut={(e) => {
                          if (!report.isFavorited) {
                            e.currentTarget.style.color = 'rgba(18, 18, 18, 0.3)';
                          }
                        }}
                      >
                        <svg 
                          width="14" 
                          height="14" 
                          viewBox="0 0 24 24" 
                          fill={report.isFavorited ? 'currentColor' : 'none'} 
                          stroke="currentColor" 
                          strokeWidth="1.8" 
                          strokeLinecap="round" 
                          strokeLinejoin="round"
                        >
                          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                        </svg>
                      </button>

                      <span style={{ fontSize: '0.8rem', color: 'var(--color-muted)', fontWeight: 300, display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                          <circle cx="12" cy="10" r="3" />
                        </svg>
                        {report.market_region}
                      </span>
                      {userRole === 'admin' && (
                        <button
                          onClick={(e) => handleDelete(e, report.id, report.title)}
                          title="删除此报告"
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: '4px',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'rgba(18, 18, 18, 0.4)',
                            borderRadius: 'var(--border-radius)',
                            transition: 'all 0.2s',
                            outline: 'none'
                          }}
                          onMouseOver={(e) => {
                            e.currentTarget.style.color = '#ef4444';
                            e.currentTarget.style.background = 'rgba(239, 68, 68, 0.08)';
                          }}
                          onMouseOut={(e) => {
                            e.currentTarget.style.color = 'rgba(18, 18, 18, 0.4)';
                            e.currentTarget.style.background = 'none';
                          }}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="3 6 5 6 21 6" />
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                            <line x1="10" y1="11" x2="10" y2="17" />
                            <line x1="14" y1="11" x2="14" y2="17" />
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                  <h4 style={{
                    margin: '0 0 10px 0',
                    fontSize: '1.05rem',
                    color: 'var(--color-text)',
                    fontWeight: 500,
                    lineHeight: 1.4,
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden'
                  }}>
                    {decodeHtmlEntities(report.title)}
                  </h4>
                  <p style={{
                    margin: 0,
                    fontSize: '0.85rem',
                    color: 'var(--color-muted)',
                    lineHeight: 1.5,
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                    fontWeight: 300
                  }}>
                    {decodeHtmlEntities(report.summary)}
                  </p>
                </div>
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginTop: '16px',
                  borderTop: '1px solid rgba(18, 18, 18, 0.05)',
                  paddingTop: '16px'
                }}>
                  {report.isUnlocked ? (
                    <>
                      <span className="unlocked-tag" style={{
                        fontSize: '0.75rem',
                        fontWeight: 300,
                        padding: '4px 10px',
                        borderRadius: 'var(--border-radius)',
                        background: 'rgba(18, 18, 18, 0.05)',
                        color: '#555555',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                        transition: 'all 0.3s'
                      }}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                        已解锁
                      </span>
                      <span className="read-now-label" style={{ fontSize: '0.8rem', color: '#555555', fontWeight: 'var(--btn-font-weight)', letterSpacing: 'var(--btn-letter-spacing)', transition: 'all 0.2s' }}>
                        立即阅读 →
                      </span>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={(e) => handleUnlock(e, report.id)}
                        style={{
                          background: 'transparent',
                          border: '1px solid rgba(18, 18, 18, 0.15)',
                          color: '#555555',
                          fontSize: '0.75rem',
                          fontWeight: 300,
                          padding: '4px 10px',
                          borderRadius: 'var(--border-radius)',
                          cursor: 'pointer',
                          transition: 'all 0.2s',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                        onMouseOver={(e) => {
                          e.currentTarget.style.borderColor = 'var(--color-accent)';
                          e.currentTarget.style.color = 'var(--color-accent)';
                          e.currentTarget.style.background = 'rgba(255, 100, 30, 0.05)';
                        }}
                        onMouseOut={(e) => {
                          e.currentTarget.style.borderColor = 'rgba(18, 18, 18, 0.15)';
                          e.currentTarget.style.color = '#555555';
                          e.currentTarget.style.background = 'transparent';
                        }}
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                          <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                        </svg>
                        未解锁
                      </button>
                      <span className="preview-unlock-label" style={{ fontSize: '0.8rem', color: '#555555', fontWeight: 'var(--btn-font-weight)', letterSpacing: 'var(--btn-letter-spacing)', transition: 'all 0.2s' }}>
                        立即预览与解锁 →
                      </span>
                    </>
                  )}
                </div>
              </div>
            </Link>
          ))
        ) : (
          <div style={{ gridColumn: '1 / -1', padding: '72px 32px', textAlign: 'center', color: 'var(--color-muted)', fontWeight: 300 }}>
            {searchQuery.trim() ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px' }}>
                <div style={{ fontSize: '0.95rem', color: 'var(--color-text)', fontWeight: 400 }}>
                  暂未收录与「{searchQuery.trim()}」直接相关的专属报告
                </div>
                <div style={{ fontSize: '0.85rem', color: 'var(--color-muted)' }}>
                  可尝试更换公司英文名/品类关键词，或直接提交定制需求由研究团队为您生成。
                </div>
                {onRequestCustomReport && (
                  <button
                    type="button"
                    onClick={() => onRequestCustomReport(searchQuery.trim())}
                    className="sand-btn"
                    style={{
                      marginTop: '4px',
                      padding: '10px 24px',
                      fontSize: '0.85rem',
                      cursor: 'pointer',
                      border: '1px solid var(--color-accent)',
                      color: 'var(--color-accent)',
                      background: 'rgba(255, 100, 30, 0.05)',
                      borderRadius: 'var(--border-radius)',
                    }}
                  >
                    申请定制「{searchQuery.trim()}」报告
                  </button>
                )}
              </div>
            ) : (
              '没有符合筛选条件的报告。'
            )}
          </div>
        )}
      </div>

      {/* 滚动无限加载哨兵与状态提示 */}
      {loadError && (
        <div style={{ textAlign: 'center', padding: '16px 0', color: '#ef4444', fontSize: '0.85rem' }}>
          {loadError}
        </div>
      )}

      {hasMore && (
        <div
          ref={observerRef}
          style={{
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            padding: '36px 0 48px',
            color: 'var(--color-muted)',
            fontSize: '0.85rem'
          }}
        >
          <div style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '10px',
            background: 'rgba(255, 255, 255, 0.55)',
            backdropFilter: 'blur(12px)',
            WebkitBackdropFilter: 'blur(12px)',
            padding: '10px 22px',
            borderRadius: '24px',
            border: '1px solid rgba(18, 18, 18, 0.06)',
            boxShadow: '0 4px 16px rgba(0, 0, 0, 0.02)'
          }}>
            <span style={{
              display: 'inline-block',
              width: '14px',
              height: '14px',
              border: '2px solid var(--color-accent)',
              borderTopColor: 'transparent',
              borderRadius: '50%',
              animation: 'spin 0.8s linear infinite'
            }} />
            <span>
              {isLoadingMore
                ? '正在加载更多报告...'
                : `向下滚动自动加载更多报告（已加载 ${displayedReports.length} / ${effectiveTotal.toLocaleString()}）`}
            </span>
          </div>
        </div>
      )}

      {effectiveTotal > 0 && !hasMore && !isLoadingFilter && (
        <div style={{
          textAlign: 'center',
          padding: '36px 0 48px',
          color: 'var(--color-muted)',
          fontSize: '0.85rem',
          letterSpacing: '0.5px'
        }}>
          已加载全部 {effectiveTotal.toLocaleString()} 篇报告
        </div>
      )}
    </div>
  );
}