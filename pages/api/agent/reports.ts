import { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../lib/api-handler';
import { getSession } from '../../../lib/auth';
import { resolveAgentRole } from '../../../lib/agent-auth';
import {
  extractApexDomain,
  extractDomainIfUrlLike,
  extractHeadMeta,
  splitAliasesMeta,
} from '../../../lib/entity-matcher';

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
  const agentRole = resolveAgentRole(req);

  if (!agentRole) {
    const session = getSession(req);
    if (!session) {
      return res.status(401).json({ error: '未经授权的访问，请提供有效的 Agent API Key 或登录凭证' });
    }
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
  const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
  const sizeNum = isAll ? 500 : Math.min(200, Math.max(1, parseInt(pageSize as string, 10) || 50));
  const offset = (pageNum - 1) * sizeNum;

  const hasCategory = Boolean(category && category !== 'All');
  const queryParams: any[] = [];
  let whereCategory = '';

  if (hasCategory) {
    queryParams.push(category);
    whereCategory = `WHERE r.category = $${queryParams.length}`;
  }

  const countRes = await dbClient.query(
    `SELECT COUNT(*)::int AS total FROM reports r ${whereCategory}`,
    hasCategory ? [category] : []
  );
  const total = countRes.rows[0]?.total || 0;

  let paginationClause = '';
  if (!isAll) {
    queryParams.push(sizeNum);
    const limitIdx = queryParams.length;
    queryParams.push(offset);
    const offsetIdx = queryParams.length;
    paginationClause = `LIMIT $${limitIdx} OFFSET $${offsetIdx}`;
  }

  const listQuery = `
    WITH base_reports AS (
      SELECT r.id, r.title, r.category, r.market_region, r.created_at,
             SUBSTRING(r.content_html, 1, 6000) AS head_html
      FROM reports r
      ${whereCategory}
      ORDER BY r.created_at DESC
      ${paginationClause}
    )
    SELECT b.id, b.title, b.category, b.market_region, b.created_at, b.head_html,
           e.canonical_name AS primary_company,
           e.website AS entity_website,
           ARRAY_REMOVE(ARRAY_AGG(DISTINCT ea.alias_name), NULL) AS entity_aliases,
           ARRAY_REMOVE(ARRAY_AGG(DISTINCT rea.alias_name), NULL) AS report_aliases,
           (
             SELECT STRING_AGG(ind.name, ', ') 
             FROM report_industries ri 
             JOIN industries ind ON ri.industry_id = ind.id 
             WHERE ri.report_id = b.id
           ) AS industry_names
    FROM base_reports b
    LEFT JOIN report_entities re ON b.id = re.report_id AND re.role = 'primary'
    LEFT JOIN entities e ON re.entity_id = e.id
    LEFT JOIN entity_aliases ea ON e.id = ea.entity_id
    LEFT JOIN report_entity_aliases rea ON b.id = rea.report_id AND rea.entity_id = e.id
    GROUP BY b.id, b.title, b.category, b.market_region, b.created_at, b.head_html, e.canonical_name, e.website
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
      aliases: mergeAliases(r.entity_aliases, r.report_aliases, r.head_html),
      website: extractMetaFromHtml(r.head_html, 'company_website') || r.entity_website || null,
      products: r.industry_names || extractMetaFromHtml(r.head_html, 'products') || null,
      created_at: new Date(r.created_at).toLocaleDateString('zh-CN'),
      url: `${baseUrl}/reports/${r.id}`
    }))
  });
}

export default withDb(agentReportsHandler, {
  methods: ['GET']
});
