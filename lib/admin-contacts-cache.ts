/**
 * 后台「买手联系人」页的报告引用映射 & 全局统计缓存
 *
 * 背景（2026-12 生产实测）：每次请求都对 9000+ 篇报告（757MB HTML）跑正则，耗时 ~11s；
 * 全局统计全表扫描 ~0.9s。这里改为：
 *   1. 只截取 HTML 头部（meta 标签位于前 ~1.5KB）做正则，PG 只需解压前缀；
 *   2. 结果在进程内存中缓存，过期后先返回旧值、后台刷新（stale-while-revalidate）。
 *
 * 引用判定规则与 crm-service.ts 前台报告页保持一致：
 *   优先级 1: 报告企业官网根域名 == 买手 website_domain
 *   优先级 2: 报告纯净公司名 == 买手 clean_company_name
 */
import { extractRootDomain, cleanCompanyNameForLookup } from './domain-utils';

export interface ReportRef {
  id: string;
  title: string;
  category: string;
  market_region: string;
}

export interface ReportMaps {
  byDomain: Record<string, ReportRef[]>;
  byName: Record<string, ReportRef[]>;
  domains: string[];
  names: string[];
}

export interface ReportMetaRow {
  id: string;
  title: string | null;
  category: string | null;
  market_region: string | null;
  canonical_name: string | null;
  meta_site: string | null;
  meta_comp: string | null;
}

export interface ContactStats {
  total_contacts: number;
  total_domains: number;
  valid_contacts: number;
  unverified_contacts: number;
}

const MAX_REPORTS_PER_KEY = 3;

/** 只截取报告 HTML 头部参与正则（meta 标签在前 ~1.5KB，留足 10 倍余量） */
export const REPORT_HEAD_CHARS = 16000;

export const REPORT_META_SQL = `
  SELECT r.id, r.title, r.category, r.market_region,
         e.canonical_name,
         SUBSTRING(LEFT(r.content_html, ${REPORT_HEAD_CHARS}) FROM 'company_website["''][^>]*?content=["'']([^"'']+)["'']') AS meta_site,
         SUBSTRING(LEFT(r.content_html, ${REPORT_HEAD_CHARS}) FROM 'company_name["''][^>]*?content=["'']([^"'']+)["'']') AS meta_comp
  FROM reports r
  LEFT JOIN entities e ON r.primary_entity_id = e.id
  WHERE r.content_html IS NOT NULL
`;

export const CONTACT_STATS_SQL = `
  SELECT
    COUNT(*)::int AS total_contacts,
    COUNT(DISTINCT website_domain)::int AS total_domains,
    COUNT(CASE WHEN verify_status = 'valid' THEN 1 END)::int AS valid_contacts,
    COUNT(CASE WHEN verify_status = 'unverified' THEN 1 END)::int AS unverified_contacts
  FROM crm_contacts
`;

export function buildReportMaps(rows: ReportMetaRow[]): ReportMaps {
  const byDomain: Record<string, ReportRef[]> = {};
  const byName: Record<string, ReportRef[]> = {};

  for (const r of rows) {
    const item: ReportRef = {
      id: r.id,
      title: r.title as string,
      category: r.category as string,
      market_region: r.market_region as string,
    };

    const domain = extractRootDomain(r.meta_site || '');
    if (domain) {
      const list = (byDomain[domain] ||= []);
      if (list.length < MAX_REPORTS_PER_KEY) list.push(item);
    }

    const rawComp = r.meta_comp || r.canonical_name || (r.title ? r.title.split(/ - | 360°/)[0].trim() : '');
    const cleanName = cleanCompanyNameForLookup(rawComp);
    if (cleanName && cleanName.length >= 3) {
      const list = (byName[cleanName] ||= []);
      if (list.length < MAX_REPORTS_PER_KEY) list.push(item);
    }
  }

  return { byDomain, byName, domains: Object.keys(byDomain), names: Object.keys(byName) };
}

export function matchReportsForContact(
  maps: ReportMaps,
  contact: { website_domain?: string | null; clean_company_name?: string | null }
): ReportRef[] {
  const dom = (contact.website_domain || '').toLowerCase().trim();
  if (dom && maps.byDomain[dom]) return maps.byDomain[dom];
  const name = (contact.clean_company_name || '').toLowerCase().trim();
  if (name && maps.byName[name]) return maps.byName[name];
  return [];
}

export interface SwrCache<T> {
  get(opts?: { force?: boolean }): Promise<T>;
  invalidate(): void;
}

/**
 * 进程内 stale-while-revalidate 缓存：
 * - 无值：等待加载（并发请求共享同一次加载）
 * - 未过期：直接返回
 * - 已过期：立即返回旧值，后台刷新；刷新失败保留旧值
 * - force：等待最新数据
 */
export function createSwrCache<T>(loader: () => Promise<T>, ttlMs: number, now: () => number = Date.now): SwrCache<T> {
  let value: { data: T; at: number } | null = null;
  let inflight: Promise<T> | null = null;
  const retryMs = Math.min(30_000, ttlMs);

  const load = (): Promise<T> => {
    if (!inflight) {
      inflight = loader()
        .then(data => {
          value = { data, at: now() };
          return data;
        })
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  };

  return {
    async get(opts) {
      if (opts?.force || !value) return load();
      if (now() - value.at >= ttlMs) {
        load().catch(err => {
          console.warn('[SWR Cache] 后台刷新失败，继续使用旧数据:', err?.message || err);
          // 退避：失败后至少间隔 retryMs 再重试，避免每个请求都触发重查询
          if (value) value = { data: value.data, at: now() - ttlMs + retryMs };
        });
      }
      return value.data;
    },
    invalidate() {
      value = null;
    },
  };
}

type Queryable = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

const REPORT_MAPS_TTL_MS = 10 * 60 * 1000;
const STATS_TTL_MS = 5 * 60 * 1000;

// 挂在 global 上，避免 Next.js 开发模式热更新时重复创建
const g = global as typeof globalThis & {
  __gtbAdminContactsCaches?: { reportMaps: SwrCache<ReportMaps>; stats: SwrCache<ContactStats> };
};

export function getAdminContactsCaches(db: Queryable) {
  if (!g.__gtbAdminContactsCaches) {
    g.__gtbAdminContactsCaches = {
      reportMaps: createSwrCache(async () => {
        const res = await db.query(REPORT_META_SQL);
        return buildReportMaps(res.rows);
      }, REPORT_MAPS_TTL_MS),
      stats: createSwrCache(async () => {
        const res = await db.query(CONTACT_STATS_SQL);
        return (
          res.rows[0] || { total_contacts: 0, total_domains: 0, valid_contacts: 0, unverified_contacts: 0 }
        );
      }, STATS_TTL_MS),
    };
  }
  return g.__gtbAdminContactsCaches;
}
