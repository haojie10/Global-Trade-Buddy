import { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import pool from '../../../lib/db';
import { withDb } from '../../../lib/api-handler';
import { getSession } from '../../../lib/auth';
import { resolveAgentRole } from '../../../lib/agent-auth';
import {
  extractApexDomain,
  extractDomainIfUrlLike,
  extractHeadMeta,
  splitAliasesMeta,
} from '../../../lib/entity-matcher';

const ALL_REPORTS_CACHE_TTL_MS = 60_000;

interface AllReportsCacheEntry {
  payload: {
    total: number;
    page: number;
    pageSize: number;
    reports: any[];
  };
  json: string;
  expiresAt: number;
}

const allReportsCache = new Map<string, AllReportsCacheEntry>();
const allReportsInFlight = new Map<string, Promise<AllReportsCacheEntry>>();

export function clearAgentReportsAllCache() {
  allReportsCache.clear();
  allReportsInFlight.clear();
}

function isAuthorized(req: NextApiRequest): boolean {
  if (resolveAgentRole(req)) return true;
  return Boolean(getSession(req));
}

/**
 * 判断是否属于旧版上传脚本的 EntityLinker 全量拉取请求：
 * 后端 POST /api/agent/publish 已统一按三要素规则补注竞品超链接，
 * 拦截旧版 EntityLinker 拉取 10MB+ 全库 JSON 可彻底释放服务器公网出口带宽，
 * 同时避免旧版无国家/域名消歧的模糊匹配造成跨国错链。
 * 如需显式强制拉取全量，传入 ?all=true&force=1 即可放行。
 */
export function shouldShortCircuitLegacyEntityLinker(req: NextApiRequest): boolean {
  const force = req.query?.force;
  if (force === '1' || force === 'true') return false;
  const uaRaw = req.headers?.['user-agent'];
  const ua = Array.isArray(uaRaw) ? uaRaw.join(' ') : String(uaRaw || '');
  return /GTB-Agent-EntityLinker/i.test(ua);
}

const LEGACY_LINKER_EMPTY_PAYLOAD = {
  total: 0,
  page: 1,
  pageSize: 500,
  reports: [] as any[],
  delegatedToServerPublish: true,
};
const LEGACY_LINKER_EMPTY_JSON = JSON.stringify(LEGACY_LINKER_EMPTY_PAYLOAD);

function sendLegacyLinkerShortCircuit(res: NextApiResponse) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-GTB-Entity-Linker', 'delegated-to-server-publish');
  if (typeof (res as any).send === 'function') {
    return res.status(200).send(LEGACY_LINKER_EMPTY_JSON);
  }
  return res.status(200).json(LEGACY_LINKER_EMPTY_PAYLOAD);
}

function getSearchVariants(name: string): string[] {
  const raw = name.trim();
  const variants = new Set<string>();
  if (raw) variants.add(raw);

  // 剥离常见法律后缀与通用停用词
  const cleaned = raw
    .replace(/\b(AG|GmbH|LLC|Inc\.?|Ltd\.?|Corp\.?|PLC|SA|SAS|BV|SE|Co\.,\s*Ltd\.?|S\.p\.A\.|Pty\s*Ltd|Co\.?|Sp\.\s*z\s*o\.\s*o\.)\b/gi, '')
    .replace(/\b(International|Global|Group|Holdings|Holding|Trading|Wholesale|Retail|Distribution|Industries|Enterprise)\b/gi, '')
    .replace(/['’`\"“”]/g, '')
    .replace(/[\(\)\[\]（）\-—_,\.&+/\\:]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');

  if (cleaned && cleaned.length >= 2) {
    variants.add(cleaned);
    const words = cleaned.split(' ').filter(Boolean);
    if (words.length > 1) {
      // 复合词用通配符连接，如 "ISA%Traesko"，可跨越中划线、空格等
      variants.add(words.join('%'));
      // 仅当单个单词长度 >= 4 时才加入独立单字搜索（彻底避免 ISA, CO, THE 等超短词泛匹配泛滥冲垮结果）
      words.forEach(w => {
        if (w.length >= 4) variants.add(w);
      });
    } else if (words.length === 1 && words[0].length >= 2) {
      variants.add(words[0]);
    }
  }
  return Array.from(variants);
}

function extractMetaFromHtml(html: string | null | undefined, name: string): string | null {
  const val = extractHeadMeta(html, name);
  return val || null;
}

function mergeAliases(dbAliases: unknown, reportAliases: unknown, headHtml: string | null | undefined): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  const push = (val: unknown) => {
    if (typeof val !== 'string') return;
    const trimmed = val.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  };

  if (Array.isArray(reportAliases)) {
    reportAliases.forEach(push);
  }
  if (Array.isArray(dbAliases)) {
    dbAliases.forEach(push);
  }
  splitAliasesMeta(extractHeadMeta(headHtml, 'company_aliases')).forEach(push);
  return result;
}

export async function agentReportsHandler(req: NextApiRequest, res: NextApiResponse, dbClient: PoolClient) {
  // 1. 安全校验：允许合法 Agent API Key（master/contributor）或已登录管理员/用户
  if (!isAuthorized(req)) {
    return res.status(401).json({ error: '未经授权的访问，请提供有效的 Agent API Key 或登录凭证' });
  }

  const {
    company,
    website,
    product,
    region,
    search,
    category,
    all,
    page = '1',
    pageSize = '50'
  } = req.query;

  const baseUrl = process.env.SITE_URL || 'https://marketgraphic.cn';

  // 场景 1: 企业研报专属查重 (通过主体公司名、别名或官网根域名)
  if ((company && typeof company === 'string') || (website && typeof website === 'string')) {
    const companyQuery = typeof company === 'string' ? company.trim() : '';
    const websiteQuery = typeof website === 'string' ? website.trim() : '';
    const variants = companyQuery ? getSearchVariants(companyQuery) : [];

    // 兼容传入独立 website 参数或 company 本身即为域名
    const apexDomain = extractApexDomain(websiteQuery) || extractDomainIfUrlLike(companyQuery);
    if (apexDomain && !variants.includes(apexDomain)) {
      variants.push(apexDomain);
    }

    const searchPatterns = variants.map(v => `%${v}%`);
    const domainPattern = apexDomain ? `%${apexDomain}%` : null;

    if (searchPatterns.length === 0 && !domainPattern) {
      return res.status(200).json({ exists: false, count: 0, matched: [] });
    }

    // 构建清洗后主体名称的核心模糊匹配串（如 %ISA%Traesko%），用于结果优先级精准重排序
    const cleanedRaw = companyQuery
      .replace(/\b(AG|GmbH|LLC|Inc\.?|Ltd\.?|Corp\.?|PLC|SA|SAS|BV|SE|Co\.,\s*Ltd\.?|S\.p\.A\.|Pty\s*Ltd|Co\.?|Sp\.\s*z\s*o\.\s*o\.)\b/gi, '')
      .replace(/[\(\)\[\]（）\-—_,\.&+/\\:]/g, ' ')
      .trim()
      .replace(/\s+/g, '%');
    const exactPattern = cleanedRaw ? `%${cleanedRaw}%` : (companyQuery ? `%${companyQuery}%` : (domainPattern || ''));

    // 匹配主体公司实体、全局/报告级别名及官网域名（严格限定 category = 'customer'，防止品类报告被误查重）
    // NOTE: 使用 UNION 分支召回并禁止在 WHERE 中扫描 content_html，确保命中 pg_trgm GIN 索引
    const companyRes = await dbClient.query(`
      WITH matched_ids AS (
        SELECT id FROM (
          SELECT re2.report_id AS id
          FROM entities e2
          JOIN report_entities re2 ON re2.entity_id = e2.id AND re2.role = 'primary'
          JOIN reports r2 ON r2.id = re2.report_id
          WHERE r2.category = 'customer'
            AND e2.canonical_name ILIKE ANY($1::text[])
          UNION
          SELECT re2.report_id AS id
          FROM entities e2
          JOIN report_entities re2 ON re2.entity_id = e2.id AND re2.role = 'primary'
          JOIN reports r2 ON r2.id = re2.report_id
          WHERE $3::text IS NOT NULL
            AND r2.category = 'customer'
            AND e2.website ILIKE $3
          UNION
          SELECT re2.report_id AS id
          FROM entity_aliases ea2
          JOIN report_entities re2 ON re2.entity_id = ea2.entity_id AND re2.role = 'primary'
          JOIN reports r2 ON r2.id = re2.report_id
          WHERE r2.category = 'customer'
            AND ea2.alias_name ILIKE ANY($1::text[])
          UNION
          SELECT rea2.report_id AS id
          FROM report_entity_aliases rea2
          JOIN report_entities re2 ON re2.report_id = rea2.report_id AND re2.entity_id = rea2.entity_id AND re2.role = 'primary'
          JOIN reports r2 ON r2.id = rea2.report_id
          WHERE r2.category = 'customer'
            AND rea2.alias_name ILIKE ANY($1::text[])
          UNION
          SELECT r2.id
          FROM reports r2
          JOIN report_entities re2 ON re2.report_id = r2.id AND re2.role = 'primary'
          WHERE r2.category = 'customer'
            AND r2.title ILIKE ANY($1::text[])
        ) matched
        LIMIT 100
      )
      SELECT r.id, r.title, r.category, r.market_region, r.created_at,
             e.canonical_name AS primary_company,
             e.website AS entity_website,
             ARRAY_REMOVE(ARRAY_AGG(DISTINCT ea.alias_name), NULL) AS entity_aliases,
             ARRAY_REMOVE(ARRAY_AGG(DISTINCT rea.alias_name), NULL) AS report_aliases,
             (
               SELECT STRING_AGG(ind.name, ', ')
               FROM report_industries ri
               JOIN industries ind ON ri.industry_id = ind.id
               WHERE ri.report_id = r.id
             ) AS industry_names,
             SUBSTRING(r.content_html, 1, 6000) AS head_html
      FROM matched_ids m
      JOIN reports r ON r.id = m.id
      JOIN report_entities re ON r.id = re.report_id AND re.role = 'primary'
      JOIN entities e ON re.entity_id = e.id
      LEFT JOIN entity_aliases ea ON e.id = ea.entity_id
      LEFT JOIN report_entity_aliases rea ON r.id = rea.report_id AND rea.entity_id = e.id
      GROUP BY r.id, e.id
      ORDER BY (
        CASE
          WHEN $3::text IS NOT NULL AND (COALESCE(e.website, '') ILIKE $3 OR SUBSTRING(r.content_html, 1, 6000) ILIKE $3) THEN 0
          WHEN e.canonical_name ILIKE $2 THEN 1
          WHEN EXISTS (
            SELECT 1 FROM report_entity_aliases ra_ord
            WHERE ra_ord.report_id = r.id AND ra_ord.alias_name ILIKE $2
          ) OR EXISTS (
            SELECT 1 FROM entity_aliases ea_ord
            WHERE ea_ord.entity_id = e.id AND ea_ord.alias_name ILIKE $2
          ) THEN 2
          WHEN r.title ILIKE $2 THEN 3
          WHEN e.canonical_name ILIKE ANY($1::text[]) THEN 4
          ELSE 5
        END
      ) ASC, r.created_at DESC
      LIMIT 50
    `, [searchPatterns, exactPattern, domainPattern]);

    if (companyRes.rows.length > 0) {
      return res.status(200).json({
        exists: true,
        count: companyRes.rows.length,
        matched: companyRes.rows.map(r => ({
          id: r.id,
          title: r.title,
          category: r.category,
          market_region: r.market_region,
          primary_company: r.primary_company,
          company_name: r.primary_company,
          aliases: mergeAliases(r.entity_aliases, r.report_aliases, r.head_html),
          website: extractMetaFromHtml(r.head_html, 'company_website') || r.entity_website || null,
          products: r.industry_names || extractMetaFromHtml(r.head_html, 'products') || null,
          created_at: new Date(r.created_at).toLocaleDateString('zh-CN'),
          url: `${baseUrl}/reports/${r.id}`
        }))
      });
    }

    return res.status(200).json({
      exists: false,
      count: 0,
      matched: []
    });
  }

  // 场景 2: 品类/产品研报查重 (通过产品词 + 区域/国家)
  if (product && typeof product === 'string') {
    const prodQuery = product.trim();
    const regQuery = typeof region === 'string' ? region.trim() : '';

    const whereClauses = ['(r.title ILIKE $1 OR r.category = \'product\')'];
    const queryParams: any[] = [`%${prodQuery}%`];

    if (regQuery) {
      whereClauses.push(`(r.market_region ILIKE $2 OR r.title ILIKE $2)`);
      queryParams.push(`%${regQuery}%`);
    }

    const prodRes = await dbClient.query(`
      SELECT r.id, r.title, r.category, r.market_region, r.created_at
      FROM reports r
      WHERE ${whereClauses.join(' AND ')}
      ORDER BY r.created_at DESC
      LIMIT 5
    `, queryParams);

    if (prodRes.rows.length > 0) {
      return res.status(200).json({
        exists: true,
        count: prodRes.rows.length,
        matched: prodRes.rows.map(r => ({
          id: r.id,
          title: r.title,
          category: r.category,
          market_region: r.market_region,
          created_at: new Date(r.created_at).toLocaleDateString('zh-CN'),
          url: `${baseUrl}/reports/${r.id}`
        }))
      });
    }

    return res.status(200).json({
      exists: false,
      count: 0,
      matched: []
    });
  }

  // 场景 3: 通用关键词模糊搜索
  if (search && typeof search === 'string') {
    const sQuery = search.trim();
    const searchRes = await dbClient.query(`
      SELECT r.id, r.title, r.category, r.market_region, r.created_at
      FROM reports r
      WHERE r.title ILIKE $1 OR r.market_region ILIKE $1
      ORDER BY r.created_at DESC
      LIMIT 10
    `, [`%${sQuery}%`]);

    return res.status(200).json({
      exists: searchRes.rows.length > 0,
      count: searchRes.rows.length,
      matched: searchRes.rows.map(r => ({
        id: r.id,
        title: r.title,
        category: r.category,
        market_region: r.market_region,
        created_at: new Date(r.created_at).toLocaleDateString('zh-CN'),
        url: `${baseUrl}/reports/${r.id}`
      }))
    });
  }

  // 场景 4: 获取平台全部/分页报告摘要清单 (极低 Token 消耗)
  const isAll = all === 'true' || all === '1';
  const categoryKey = typeof category === 'string' && category && category !== 'All' ? category : 'All';

  if (isAll) {
    if (shouldShortCircuitLegacyEntityLinker(req)) {
      return sendLegacyLinkerShortCircuit(res);
    }
    const entry = await fetchAllReportsWithDb(dbClient, categoryKey, baseUrl);
    return sendCachedAllReports(res, entry);
  }

  const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
  const sizeNum = Math.min(200, Math.max(1, parseInt(pageSize as string, 10) || 50));
  const offset = (pageNum - 1) * sizeNum;

  const hasCategory = categoryKey !== 'All';
  const queryParams: any[] = [];
  let whereCategory = '';

  if (hasCategory) {
    queryParams.push(categoryKey);
    whereCategory = `WHERE r.category = $${queryParams.length}`;
  }

  const countRes = await dbClient.query(
    `SELECT COUNT(*)::int AS total FROM reports r ${whereCategory}`,
    hasCategory ? [categoryKey] : []
  );
  const total = countRes.rows[0]?.total || 0;

  queryParams.push(sizeNum);
  const limitIdx = queryParams.length;
  queryParams.push(offset);
  const offsetIdx = queryParams.length;

  // NOTE: 分页列表仅查当页 <=200 条结构化字段，不解压 content_html，避免 TOAST I/O 与大字段 GROUP BY
  const listQuery = `
    WITH base_reports AS (
      SELECT r.id, r.title, r.category, r.market_region, r.created_at
      FROM reports r
      ${whereCategory}
      ORDER BY r.created_at DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    )
    SELECT b.id, b.title, b.category, b.market_region, b.created_at,
           pe.primary_company,
           pe.entity_website,
           (
             SELECT ARRAY_AGG(DISTINCT ea.alias_name)
             FROM entity_aliases ea
             WHERE ea.entity_id = pe.entity_id
           ) AS entity_aliases,
           (
             SELECT ARRAY_AGG(DISTINCT rea.alias_name)
             FROM report_entity_aliases rea
             WHERE rea.report_id = b.id AND rea.entity_id = pe.entity_id
           ) AS report_aliases,
           (
             SELECT STRING_AGG(ind.name, ', ')
             FROM report_industries ri
             JOIN industries ind ON ri.industry_id = ind.id
             WHERE ri.report_id = b.id
           ) AS industry_names
    FROM base_reports b
    LEFT JOIN LATERAL (
      SELECT e.id AS entity_id, e.canonical_name AS primary_company, e.website AS entity_website
      FROM report_entities re
      JOIN entities e ON e.id = re.entity_id
      WHERE re.report_id = b.id AND re.role = 'primary'
      ORDER BY re.entity_id
      LIMIT 1
    ) pe ON true
    ORDER BY b.created_at DESC
  `;

  const listRes = await dbClient.query(listQuery, queryParams);

  return res.status(200).json({
    total,
    page: pageNum,
    pageSize: sizeNum,
    reports: listRes.rows.map(r => ({
      id: r.id,
      title: r.title,
      category: r.category,
      market_region: r.market_region,
      primary_company: r.primary_company || null,
      company_name: r.primary_company || null,
      aliases: mergeAliases(r.entity_aliases, r.report_aliases, null),
      website: r.entity_website || null,
      products: r.industry_names || null,
      created_at: new Date(r.created_at).toLocaleDateString('zh-CN'),
      url: `${baseUrl}/reports/${r.id}`
    }))
  });
}

/**
 * 全量摘要查询（结构化表预聚合，严禁读取 content_html 或在多对多 JOIN 后对大字段 GROUP BY）
 */
async function fetchAllReportsWithDb(
  dbClient: PoolClient,
  categoryKey: string,
  baseUrl: string
): Promise<AllReportsCacheEntry> {
  const hasCategory = categoryKey !== 'All';
  const queryParams = hasCategory ? [categoryKey] : [];
  const whereCategory = hasCategory ? 'WHERE r.category = $1' : '';

  const listQuery = `
    WITH primary_ent AS (
      SELECT DISTINCT ON (re.report_id)
             re.report_id,
             e.id AS entity_id,
             e.canonical_name AS primary_company,
             e.website AS entity_website
      FROM report_entities re
      JOIN entities e ON e.id = re.entity_id
      WHERE re.role = 'primary'
      ORDER BY re.report_id, re.entity_id
    ),
    ea_agg AS (
      SELECT entity_id, ARRAY_AGG(DISTINCT alias_name) AS entity_aliases
      FROM entity_aliases
      GROUP BY entity_id
    ),
    rea_agg AS (
      SELECT report_id, entity_id, ARRAY_AGG(DISTINCT alias_name) AS report_aliases
      FROM report_entity_aliases
      GROUP BY report_id, entity_id
    ),
    ind_agg AS (
      SELECT ri.report_id, STRING_AGG(ind.name, ', ') AS industry_names
      FROM report_industries ri
      JOIN industries ind ON ind.id = ri.industry_id
      GROUP BY ri.report_id
    )
    SELECT r.id, r.title, r.category, r.market_region, r.created_at,
           pe.primary_company,
           pe.entity_website,
           ea.entity_aliases,
           rea.report_aliases,
           ia.industry_names
    FROM reports r
    LEFT JOIN primary_ent pe ON pe.report_id = r.id
    LEFT JOIN ea_agg ea ON ea.entity_id = pe.entity_id
    LEFT JOIN rea_agg rea ON rea.report_id = r.id AND rea.entity_id = pe.entity_id
    LEFT JOIN ind_agg ia ON ia.report_id = r.id
    ${whereCategory}
    ORDER BY r.created_at DESC
  `;

  const listRes = await dbClient.query(listQuery, queryParams);
  const reports = listRes.rows.map(r => ({
    id: r.id,
    title: r.title,
    category: r.category,
    market_region: r.market_region,
    primary_company: r.primary_company || null,
    company_name: r.primary_company || null,
    aliases: mergeAliases(r.entity_aliases, r.report_aliases, null),
    website: r.entity_website || null,
    products: r.industry_names || null,
    created_at: new Date(r.created_at).toLocaleDateString('zh-CN'),
    url: `${baseUrl}/reports/${r.id}`
  }));

  const payload = {
    total: reports.length,
    page: 1,
    pageSize: 500,
    reports,
  };

  return {
    payload,
    json: JSON.stringify(payload),
    expiresAt: Date.now() + ALL_REPORTS_CACHE_TTL_MS,
  };
}

function sendCachedAllReports(res: NextApiResponse, entry: AllReportsCacheEntry) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'private, max-age=30');
  if (typeof (res as any).send === 'function') {
    return res.status(200).send(entry.json);
  }
  return res.status(200).json(entry.payload);
}

/**
 * 带 60s 内存缓存与 Single-Flight 并发合并的全量拉取入口。
 * 在进入 withDb 借用数据库连接之前拦截，避免多 Agent 并发拉取 all=true 耗尽连接池。
 */
export async function getAllReportsCached(
  categoryKey: string,
  baseUrl: string,
  loader?: () => Promise<AllReportsCacheEntry>
): Promise<AllReportsCacheEntry> {
  const now = Date.now();
  const cached = allReportsCache.get(categoryKey);
  if (cached && cached.expiresAt > now) {
    return cached;
  }

  const existingFlight = allReportsInFlight.get(categoryKey);
  if (existingFlight) {
    return existingFlight;
  }

  const flight = (async () => {
    const start = Date.now();
    if (loader) {
      const entry = await loader();
      allReportsCache.set(categoryKey, entry);
      return entry;
    }
    const dbClient = await pool.connect();
    try {
      if (process.env.NODE_ENV === 'test') {
        const connStr = process.env.TEST_DATABASE_URL || '';
        const match = connStr.match(/search_path%3D([a-zA-Z0-9_]+)/i) || connStr.match(/search_path=([a-zA-Z0-9_]+)/i);
        if (match && match[1]) {
          await dbClient.query(`SET search_path TO ${match[1]}, public`);
        }
      }
      const entry = await fetchAllReportsWithDb(dbClient, categoryKey, baseUrl);
      allReportsCache.set(categoryKey, entry);
      console.log(`[agent/reports] refreshed all=true cache (category=${categoryKey}, count=${entry.payload.total}) in ${Date.now() - start}ms`);
      return entry;
    } finally {
      dbClient.release();
    }
  })().finally(() => {
    allReportsInFlight.delete(categoryKey);
  });

  allReportsInFlight.set(categoryKey, flight);
  return flight;
}

const dbWrappedHandler = withDb(agentReportsHandler, {
  methods: ['GET']
});

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const { company, website, product, search, category, all } = req.query;
  const isAllOnlyRequest =
    !company &&
    !website &&
    !product &&
    !search &&
    (all === 'true' || all === '1');

  if (isAllOnlyRequest) {
    if (!isAuthorized(req)) {
      return res.status(401).json({ error: '未经授权的访问，请提供有效的 Agent API Key 或登录凭证' });
    }
    if (shouldShortCircuitLegacyEntityLinker(req)) {
      return sendLegacyLinkerShortCircuit(res);
    }
    const categoryKey = typeof category === 'string' && category && category !== 'All' ? category : 'All';
    const baseUrl = process.env.SITE_URL || 'https://marketgraphic.cn';
    try {
      const entry = await getAllReportsCached(categoryKey, baseUrl);
      return sendCachedAllReports(res, entry);
    } catch (err: any) {
      console.error('Error in GET /api/agent/reports?all=true:', err);
      const safeMessage = process.env.NODE_ENV === 'production'
        ? '服务器内部错误'
        : (err?.message || 'Internal Server Error');
      return res.status(500).json({ error: safeMessage });
    }
  }

  return dbWrappedHandler(req, res);
}
