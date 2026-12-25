import { ADMIN_STANDARD_COUNTRIES, normalizeRegionName } from './region-country-mapper';
import {
  decodeHtmlEntities,
  escapeRegex,
  parseSearchIntent,
  type ParsedSearchToken,
} from './report-search-intent';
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

export interface BuiltReportsQuery {
  fromSql: string;
  whereSql: string;
  orderBySql: string;
  /** WHERE 子句绑定的参数（供 COUNT(*) 与列表查询共用） */
  params: any[];
  /** ORDER BY 相关性打分追加的参数（仅列表查询使用，索引紧跟 params 之后） */
  orderParams: any[];
  hasFilters: boolean;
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

/** PostgreSQL 紧凑归一表达式（去空白、连字符、标点，对齐 normalizeCompact） */
function pgCompact(expr: string): string {
  return `regexp_replace(lower(COALESCE(${expr}, '')), '[[:space:]\\-_.''’&/()（）]+', '', 'g')`;
}

/** 构造带多正则 OR 匹配的 SQL 片段并压入参数 */
function buildRegexOrSql(
  targetExpr: string,
  patterns: string[],
  paramBucket: any[],
  nextIdx: () => number
): string {
  const parts = patterns.map((pat) => {
    const pIdx = nextIdx();
    paramBucket.push(pat);
    return `${targetExpr} ~* $${pIdx}`;
  });
  return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`;
}

/** 构造单个 token 在 r.title 上的防误伤匹配表达式 */
function buildTokenTitleMatchSql(
  token: ParsedSearchToken,
  paramBucket: any[],
  nextIdx: () => number
): string {
  let titleExpr = 'r.title';
  if (token.negativePhrases.length > 0) {
    const negIdx = nextIdx();
    paramBucket.push(token.negativePhrases.map(escapeRegex).join('|'));
    titleExpr = `regexp_replace(r.title, $${negIdx}, ' ', 'gi')`;
  }
  return buildRegexOrSql(titleExpr, token.regexPatterns, paramBucket, nextIdx);
}

/** 构造前缀词边界正则（确保 target 命中 Target Australia 但不命中 Targetti） */
function buildPrefixWordRegex(variants: string[]): string {
  const branches = variants
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean)
    .map((v) => {
      const escaped = escapeRegex(v)
        .replace(/&/g, '(?:&|&amp;)')
        .replace(/'/g, "(?:'|&#x27;|&#39;)");
      return /[a-z0-9]$/.test(v) ? `${escaped}(?:[^a-z0-9]|$)` : escaped;
    });
  return `^(?:${branches.join('|')})`;
}

/**
 * 构建参数化的 reports FROM / WHERE / ORDER BY 子句：
 * - 彻底不检索摘要 summary，也不检索非主体关系实体（channel/competitor/supplier）
 * - 搜索产品/行业词（且无公司词、未显式选 customer）时自动锁定 category='product'
 * - 有搜索词时启用分层相关性打分排序：公司本尊(100) > 子公司前缀(85) > 产品标题(75) > 客户标题(65) > 渠道品类(60) > 品类行业大类(30)
 */
export function buildReportsWhereClause(filters: ReportsFilterInput): BuiltReportsQuery {
  const clauses: string[] = [];
  const params: any[] = [];
  const orderParams: any[] = [];
  let idx = 1;
  const nextWhereIdx = () => idx++;

  const rawCategory = (filters.category || 'All').trim();
  const intent = parseSearchIntent(filters.q || '', rawCategory);
  const hasSearch = intent.tokens.length > 0;

  const fromSql = hasSearch
    ? 'FROM reports r LEFT JOIN entities pe ON r.primary_entity_id = pe.id'
    : 'FROM reports r';

  // 记录非地区主题 token 在标题中的匹配表达式（供 ORDER BY 判断品类标题直连命中）
  const themeTitleMatchTokens: ParsedSearchToken[] = [];

  if (hasSearch) {
    if (intent.autoCategoryLock === 'product') {
      clauses.push(`r.category = 'product'`);
    }

    for (const token of intent.tokens) {
      if (token.kind === 'region') {
        const regIdx = nextWhereIdx();
        params.push(token.regionTokens);
        const titleHit = buildTokenTitleMatchSql(token, params, nextWhereIdx);
        clauses.push(
          `(EXISTS (
            SELECT 1
            FROM unnest(string_to_array(COALESCE(r.market_region, ''), ',')) AS seg
            WHERE btrim(seg) = ANY($${regIdx}::text[])
          ) OR ${titleHit})`
        );
        continue;
      }

      themeTitleMatchTokens.push(token);

      if (token.kind === 'industry') {
        const titleHit = buildTokenTitleMatchSql(token, params, nextWhereIdx);
        const indIdx = nextWhereIdx();
        params.push(token.matchedIndustries);
        clauses.push(
          `(${titleHit} OR (r.category = 'product' AND EXISTS (
            SELECT 1
            FROM report_industries ri
            JOIN industries ind ON ind.id = ri.industry_id
            WHERE ri.report_id = r.id AND ind.name = ANY($${indIdx}::text[])
          )))`
        );
        continue;
      }

      if (token.kind === 'product') {
        const titleHit = buildTokenTitleMatchSql(token, params, nextWhereIdx);
        clauses.push(titleHit);
        continue;
      }

      // general（公司/品牌词）：只匹配标题、主实体、主实体别称，绝不查摘要与非主体渠道实体
      const titleHit = buildTokenTitleMatchSql(token, params, nextWhereIdx);
      const primaryRegexHit = buildRegexOrSql(
        `COALESCE(pe.canonical_name, '')`,
        token.regexPatterns,
        params,
        nextWhereIdx
      );
      const aliasRegexHit = buildRegexOrSql(
        `COALESCE(ea.alias_name, '')`,
        token.regexPatterns,
        params,
        nextWhereIdx
      );

      const compactList = token.compactVariants.filter((c) => c.length >= 2);
      let primaryCompactClause = '';
      let aliasCompactClause = '';
      if (compactList.length > 0) {
        const cIdx = nextWhereIdx();
        params.push(compactList);
        primaryCompactClause = ` OR ${pgCompact('pe.canonical_name')} = ANY($${cIdx}::text[])`;
        aliasCompactClause = ` OR ${pgCompact('ea.alias_name')} = ANY($${cIdx}::text[])`;
      }

      clauses.push(
        `(${titleHit} OR (r.category = 'customer' AND (${primaryRegexHit}${primaryCompactClause} OR EXISTS (
          SELECT 1
          FROM entity_aliases ea
          WHERE ea.entity_id = r.primary_entity_id
            AND (${aliasRegexHit}${aliasCompactClause})
        ))))`
      );
    }
  }

  if (rawCategory && rawCategory !== 'All') {
    const catIdx = nextWhereIdx();
    clauses.push(`r.category = $${catIdx}`);
    params.push(rawCategory);
  }

  const region = (filters.region || 'All').trim();
  if (region && region !== 'All') {
    const tokens = getRegionTokens(region);
    const normalized = normalizeRegionName(region);
    const textPatterns = REGION_TEXT_PATTERNS[normalized];

    if (textPatterns && textPatterns.length > 0) {
      const tokenIdx = nextWhereIdx();
      const textIdx = nextWhereIdx();
      clauses.push(
        `(EXISTS (
          SELECT 1
          FROM unnest(string_to_array(COALESCE(r.market_region, ''), ',')) AS seg
          WHERE btrim(seg) = ANY($${tokenIdx}::text[])
        ) OR r.title ILIKE ANY($${textIdx}::text[]))`
      );
      params.push(tokens, textPatterns);
    } else {
      const tokenIdx = nextWhereIdx();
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
    const indIdx = nextWhereIdx();
    clauses.push(
      `(EXISTS (
        SELECT 1
        FROM report_industries ri
        JOIN industries ind ON ind.id = ri.industry_id
        WHERE ri.report_id = r.id AND ind.name ILIKE $${indIdx}
      ) OR r.title ILIKE $${indIdx})`
    );
    params.push(`%${industry}%`);
  }

  // 构建相关性打分 ORDER BY（仅在有搜索词时启用；参数索引严格紧跟 params 之后）
  let orderBySql = 'ORDER BY r.created_at DESC';
  if (hasSearch) {
    let orderIdx = params.length + 1;
    const nextOrderIdx = () => orderIdx++;

    const fullCompactIdx = nextOrderIdx();
    orderParams.push(intent.fullCompactVariants);

    const prefixIdx = nextOrderIdx();
    orderParams.push(buildPrefixWordRegex(intent.fullTextVariants));

    const titleCompanyExpr = `regexp_replace(r.title, '\\s*[-—|｜]?\\s*360°.*$', '', 'i')`;

    const themeTitleConds = themeTitleMatchTokens.map((t) =>
      buildTokenTitleMatchSql(t, orderParams, nextOrderIdx)
    );
    const allThemeInTitleSql = themeTitleConds.length > 0 ? themeTitleConds.join(' AND ') : 'TRUE';
    const productTitleScore = intent.hasGeneralIntent ? 60 : 75;

    orderBySql = `ORDER BY (
      CASE
        WHEN r.category = 'customer' AND (
          ${pgCompact('pe.canonical_name')} = ANY($${fullCompactIdx}::text[])
          OR ${pgCompact(titleCompanyExpr)} = ANY($${fullCompactIdx}::text[])
          OR EXISTS (
            SELECT 1 FROM entity_aliases ea
            WHERE ea.entity_id = r.primary_entity_id
              AND ${pgCompact('ea.alias_name')} = ANY($${fullCompactIdx}::text[])
          )
        ) THEN 100
        WHEN r.category = 'customer' AND (
          COALESCE(pe.canonical_name, '') ~* $${prefixIdx}
          OR r.title ~* $${prefixIdx}
        ) THEN 85
        WHEN r.category = 'product' AND (${allThemeInTitleSql}) THEN ${productTitleScore}
        WHEN r.category = 'customer' THEN 65
        WHEN r.category = 'product' THEN 30
        ELSE 10
      END
    ) DESC, r.created_at DESC`;
  }

  return {
    fromSql,
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    orderBySql,
    params,
    orderParams,
    hasFilters: clauses.length > 0,
  };
}

function truncateSummary(summary: unknown): string {
  if (typeof summary !== 'string' || !summary) return '';
  const decoded = decodeHtmlEntities(summary);
  return decoded.length > 150 ? decoded.slice(0, 150) + '...' : decoded;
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

  const { fromSql, whereSql, orderBySql, params, orderParams, hasFilters } = buildReportsWhereClause(options);

  let total: number;
  if (!hasFilters && typeof options.cachedTotal === 'number' && options.cachedTotal >= 0) {
    total = options.cachedTotal;
  } else {
    const countRes = await db.query(
      `SELECT COUNT(*)::int AS total ${fromSql} ${whereSql}`,
      params
    );
    total = Number(countRes.rows[0]?.total || 0);
  }

  const listParams = [...params, ...orderParams];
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
     ${fromSql}
     ${whereSql}
     ${orderBySql}
     LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    listParams
  );

  const reports: PlatformReport[] = (listRes.rows || []).map((row: any) => ({
    id: row.id,
    title: decodeHtmlEntities(row.title || ''),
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
