import { ADMIN_STANDARD_COUNTRIES, normalizeRegionName } from './region-country-mapper';
import type { PlatformReport } from '../components/ReportList';

export const REPORTS_DEFAULT_PAGE_SIZE = 20;
export const REPORTS_MAX_PAGE_SIZE = 50;

export interface ReportsFilterInput {
  q?: string;
  category?: string;
  region?: string;
  industry?: string;
}

export interface ReportsQueryOptions extends ReportsFilterInput {
  page?: number;
  pageSize?: number;
  userId?: string | null;
  userRole?: string;
  /** 无筛选条件时可选传入已缓存的总条数，跳过全表 COUNT(*) 扫描 */
  cachedTotal?: number | null;
}

export interface ReportsPageResult {
  reports: PlatformReport[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

type Queryable = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

const EXTRA_REGION_TOKENS: Record<string, string[]> = {
  北美洲: ['北美'],
  南美洲: ['南美'],
  欧洲: ['欧盟'],
  东南亚: ['东南亚', '新加坡', '越南', '泰国', '印度尼西亚', '马来西亚', '菲律宾'],
  中东: ['中东', '沙特阿拉伯', '阿联酋', '土耳其', '以色列', '卡塔尔', '科威特'],
};

const REGION_TEXT_PATTERNS: Record<string, string[]> = {
  欧洲: ['%欧洲%', '%欧盟%'],
  北美洲: ['%北美%', '%美国%'],
};

/**
 * 将目标大区展开为可匹配 reports.market_region 的全部 token（与前端 isNodeInRegion 保持一致）
 */
export function getRegionTokens(targetRegion: string): string[] {
  const trimmed = (targetRegion || '').trim();
  if (!trimmed || trimmed === 'All') return [];

  const normalized = normalizeRegionName(trimmed);
  const tokens = new Set<string>(['全球', trimmed, normalized]);

  for (const extra of EXTRA_REGION_TOKENS[normalized] || []) {
    tokens.add(extra);
  }

  for (const country of ADMIN_STANDARD_COUNTRIES) {
    if (normalizeRegionName(country.region) === normalized) {
      tokens.add(country.name);
    }
  }

  return Array.from(tokens);
}

/**
 * 构建参数化的 reports WHERE 子句，杜绝 SQL 注入
 */
export function buildReportsWhereClause(filters: ReportsFilterInput): {
  whereSql: string;
  params: any[];
  hasFilters: boolean;
} {
  const clauses: string[] = [];
  const params: any[] = [];
  let idx = 1;

  const q = (filters.q || '').trim();
  if (q) {
    clauses.push(`(r.title ILIKE $${idx} OR r.summary ILIKE $${idx})`);
    params.push(`%${q}%`);
    idx++;
  }

  const category = (filters.category || 'All').trim();
  if (category && category !== 'All') {
    clauses.push(`r.category = $${idx}`);
    params.push(category);
    idx++;
  }

  const region = (filters.region || 'All').trim();
  if (region && region !== 'All') {
    const tokens = getRegionTokens(region);
    const normalized = normalizeRegionName(region);
    const textPatterns = REGION_TEXT_PATTERNS[normalized];

    if (textPatterns && textPatterns.length > 0) {
      const tokenIdx = idx++;
      const textIdx = idx++;
      clauses.push(
        `(EXISTS (
          SELECT 1
          FROM unnest(string_to_array(COALESCE(r.market_region, ''), ',')) AS seg
          WHERE btrim(seg) = ANY($${tokenIdx}::text[])
        ) OR r.title ILIKE ANY($${textIdx}::text[]) OR r.summary ILIKE ANY($${textIdx}::text[]))`
      );
      params.push(tokens, textPatterns);
    } else {
      const tokenIdx = idx++;
      clauses.push(
        `EXISTS (
          SELECT 1
          FROM unnest(string_to_array(COALESCE(r.market_region, ''), ',')) AS seg
          WHERE btrim(seg) = ANY($${tokenIdx}::text[])
        )`
      );
      params.push(tokens);
    }
  }

  const industry = (filters.industry || 'All').trim();
  if (industry && industry !== 'All') {
    const indIdx = idx++;
    clauses.push(
      `(EXISTS (
        SELECT 1
        FROM report_industries ri
        JOIN industries ind ON ind.id = ri.industry_id
        WHERE ri.report_id = r.id AND ind.name ILIKE $${indIdx}
      ) OR r.title ILIKE $${indIdx} OR r.summary ILIKE $${indIdx})`
    );
    params.push(`%${industry}%`);
  }

  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    hasFilters: clauses.length > 0,
  };
}

function truncateSummary(summary: unknown): string {
  if (typeof summary !== 'string' || !summary) return '';
  return summary.length > 150 ? summary.slice(0, 150) + '...' : summary;
}

/**
 * 统一的分页查询入口（供 /reports SSR 与 /api/reports/list 共用）
 */
export async function queryReportsPage(
  db: Queryable,
  options: ReportsQueryOptions = {}
): Promise<ReportsPageResult> {
  const page = Math.max(1, Math.floor(Number(options.page) || 1));
  const rawPageSize = Math.floor(Number(options.pageSize) || REPORTS_DEFAULT_PAGE_SIZE);
  const pageSize = Math.min(REPORTS_MAX_PAGE_SIZE, Math.max(1, rawPageSize));
  const offset = (page - 1) * pageSize;

  const userId = options.userId || null;
  const userRole = options.userRole || 'guest';

  const { whereSql, params, hasFilters } = buildReportsWhereClause(options);

  let total: number;
  if (!hasFilters && typeof options.cachedTotal === 'number' && options.cachedTotal >= 0) {
    total = options.cachedTotal;
  } else {
    const countRes = await db.query(
      `SELECT COUNT(*)::int AS total FROM reports r ${whereSql}`,
      params
    );
    total = Number(countRes.rows[0]?.total || 0);
  }

  const listParams = [...params];
  let extraSelect = '';
  if (userId && userRole === 'admin') {
    const userIdx = listParams.push(userId);
    extraSelect = `,
      EXISTS(SELECT 1 FROM favorites f WHERE f.user_id = $${userIdx} AND f.report_id = r.id) AS is_favorited`;
  } else if (userId) {
    const userIdx = listParams.push(userId);
    extraSelect = `,
      EXISTS(SELECT 1 FROM unlocks u WHERE u.user_id = $${userIdx} AND u.report_id = r.id) AS is_unlocked,
      EXISTS(SELECT 1 FROM favorites f WHERE f.user_id = $${userIdx} AND f.report_id = r.id) AS is_favorited`;
  }

  const limitIdx = listParams.push(pageSize);
  const offsetIdx = listParams.push(offset);

  const listRes = await db.query(
    `SELECT r.id, r.title, r.category, r.market_region, r.summary,
            ARRAY_TO_STRING(ARRAY(
              SELECT name FROM industries
              JOIN report_industries ON industries.id = report_industries.industry_id
              WHERE report_id = r.id
            ), ', ') AS industries${extraSelect}
     FROM reports r
     ${whereSql}
     ORDER BY r.created_at DESC
     LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    listParams
  );

  const reports: PlatformReport[] = (listRes.rows || []).map((row: any) => ({
    id: row.id,
    title: row.title,
    category: row.category,
    market_region: row.market_region,
    summary: truncateSummary(row.summary),
    industries: row.industries || '',
    isUnlocked: userId ? (userRole === 'admin' ? true : Boolean(row.is_unlocked)) : false,
    isFavorited: userId ? Boolean(row.is_favorited) : false,
  }));

  return {
    reports,
    total,
    page,
    pageSize,
    hasMore: offset + reports.length < total,
  };
}
